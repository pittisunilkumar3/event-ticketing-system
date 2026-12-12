/**
 * Customer-facing routes; booking details require a scoped access token.
 * Mounted at: /api
 */
const router = require('express').Router();
const Event = require('../models/Event');
const TicketType = require('../models/TicketType');
const Order = require('../models/Order');
const Ticket = require('../models/Ticket');
const orderController = require('../controllers/orderController');
const { asyncHandler } = require('../middleware/errorHandler');
const Studio = require('../models/Studio');
const publicData = require('../services/publicData');
const bookingAccess = require('../services/bookingAccess');
const { socialLinks } = require('../services/studioValidation');
router.use(['/site-settings','/social-links','/pages','/events'],(_req,res,next)=>{res.set('Cache-Control','no-store');next();});
// POST /events/:id/udyam-certificate — pre-book certificate upload; returns a
// short-lived reference the booking request sends instead of the file itself.
const certificateUpload=require('multer')({storage:require('multer').memoryStorage(),limits:{fileSize:2*1024*1024,files:1,fields:4}}).single('certificate');
router.post('/events/:id/udyam-certificate',require('../saas/tenancy').rateLimit(12,60000),(req,res,next)=>{certificateUpload(req,res,error=>{if(error){const tooBig=error.code==='LIMIT_FILE_SIZE';return res.status(tooBig?413:400).json({success:false,message:tooBig?'The Udyam certificate must be 2 MB or smaller.':(error.message||'Certificate upload failed.')});}next();});},asyncHandler(async(req,res)=>{
  const policy=await require('../services/udyam').publicConfig(Number(req.params.id));
  if(!policy.enabled||!policy.certificate_required)return res.status(400).json({success:false,message:'Certificates are not required for this event.'});
  if(!req.file)return res.status(400).json({success:false,message:'Attach the certificate file to upload.'});
  const info=await require('../config/db').run(req.organization,()=>require('../services/udyamUploads').save(req.organization.id,req.file));
  res.status(201).json({success:true,data:{upload_id:info.id,name:info.name,size:info.size}});
}));

router.get('/site-settings', asyncHandler(async (req,res) => {
  const settings = require('../services/siteSettings').publicSiteSettings(req.organization.is_legacy ? await require('../saas/website').brand() : await Studio.getSetting('brand'));
  res.json({success:true,data:{settings:{...settings,is_organizer:!req.organization.is_legacy}}});
}));

router.get('/social-links', asyncHandler(async (req, res) => {
  res.json({ success: true, data: { socialLinks: req.organization.is_legacy ? await require('../saas/website').social() : socialLinks(await Studio.getSetting('social_links')) } });
}));

router.get('/pages', asyncHandler(async (req, res) => {
  const pages = (await (req.organization.is_legacy ? require('../saas/website').pages(true) : Studio.pages(true))).map(({ slug, title }) => ({ slug, title }));
  res.json({ success: true, data: { pages } });
}));
router.get('/pages/:slug', asyncHandler(async (req, res) => {
  const page = (await (req.organization.is_legacy ? require('../saas/website').pages(true) : Studio.pages(true))).find(p => p.slug === req.params.slug);
  if (!page) return res.status(404).json({ success: false, message: 'This page has not been published yet.' });
  res.json({ success: true, data: { page } });
}));

// GET /api/events — browse published events
router.get(
  '/events',
  asyncHandler(async (req, res) => {
    const { category, city, search } = req.query;
    if(req.organization.is_legacy) return res.json({success:true,data:await require('../services/publicEventCatalog').list({category,city,search})});
    const events = await Event.findAll({ status: 'published', visibility: 'listed', category, city, search, limit: 100 });
    const filters = await Event.distinctFilters();
    res.json({ success: true, data: { events: events.map(publicData.card), filters } });
  })
);

router.get('/events/stream',require('../services/eventUpdates').stream);

// GET /api/events/filters — available categories & cities
router.get(
  '/events/filters',
  asyncHandler(async (req, res) => {
    if(req.organization.is_legacy) return res.json({success:true,data:(await require('../services/publicEventCatalog').list()).filters});
    const filters = await Event.distinctFilters();
    res.json({ success: true, data: filters });
  })
);

// GET /api/events/:slug — event detail with ticket types & availability
router.get(
  '/events/:slug',
  asyncHandler(async (req, res) => {
    let event = await Event.findBySlug(req.params.slug);
    let organization = req.organization;
    if ((!event || event.status !== 'published' || event.archived_at) && req.organization.is_legacy) {
      const match = await require('../services/publicEventCatalog').findBySlug(req.params.slug);
      if (match) ({event,organization} = match);
    }
    if (!event || event.status !== 'published' || event.archived_at) {
      return res.status(404).json({ success: false, message: 'Event not found' });
    }
    // Ticket IDs and form IDs can overlap across tenants. Read every detail in
    // the resolved organizer and send checkout to that same organizer's app.
    await require('../config/db').run(organization, async () => {
      const ticketTypes = await TicketType.findByEventId(event.id);
      const now = new Date();
      const types = ticketTypes.filter(tt=>!tt.archived_at && Number(tt.is_active)===1).map(tt => publicData.ticket(tt, event, now));
      const [taxRows] = await require('../config/db').query('SELECT price_mode,ticket_type_ids FROM event_tax_profiles WHERE event_id=? AND enabled=1 AND deleted_at IS NULL LIMIT 1',[event.id]);
      const tax = taxRows.length ? { price_mode: taxRows[0].price_mode, ticket_type_ids: JSON.parse(taxRows[0].ticket_type_ids||'[]') } : null;
      const forms=require('../services/registrationForms'),ticketForms=await forms.forTickets(event.id);
      if (event.banner_image && /\.webp$/.test(event.banner_image)) {
        const small = event.banner_image.replace(/\.webp$/, '-760.webp');
        try { require('fs').accessSync(require('path').join(__dirname, '..', 'uploads', decodeURIComponent(small.replace(/^\/uploads\//, '')))); event.banner_small = small; } catch (_) {}
      }
      const checkout = organization.id !== req.organization.id
        ? {checkout_path:'/o/'+encodeURIComponent(organization.slug)+'/checkout/'+encodeURIComponent(event.slug)} : {};
      res.json({ success: true, data: { event: publicData.event(event), ...checkout, udyamDiscount:await require('../services/udyam').publicConfig(event.id), ticketTypes: types.map(type=>({...type,registrationForm:forms.publicForm(ticketForms.get(type.id),now)})), payment:publicData.payment(require('../saas/paymentSettings').safe(await require('../saas/paymentSettings').get())), registrationForm:forms.publicForm(await forms.get(event.id),now), tax, couponsEnabled:await require('../services/coupons').enabled(event.id), bookingNoticeEnabled:await require('../services/siteSettings').bookingNoticeEnabled(event.id) } });
    });
  })
);

router.post('/checkout/quote',require('../saas/tenancy').rateLimit(60,60000),asyncHandler(async(req,res)=>{res.set('Cache-Control','no-store');res.json({success:true,data:await require('../services/pricing').preview(req.body)});}));


router.post('/coupons/validate',require('../saas/tenancy').rateLimit(30,60000),asyncHandler(async(req,res)=>{res.set('Cache-Control','no-store');res.json({success:true,data:await require('../services/coupons').preview(req.body)});}));

// POST /api/orders — checkout (create order + issue tickets)
router.post('/orders', require('../saas/tenancy').rateLimit(20,60000), require('../middleware/registrationUpload'), orderController.createPublicOrder);


router.post('/booking-payments/verify', require('../saas/tenancy').rateLimit(60,60000), asyncHandler(async(req,res)=>res.json({success:true,data:publicData.checkout(await require('../services/bookingPayments').verify(req.get('x-booking-token'),req.body))})));
router.post('/booking-payments/status', require('../saas/tenancy').rateLimit(60,60000), asyncHandler(async(req,res)=>res.json({success:true,data:publicData.checkout(await require('../services/bookingPayments').resume(req.get('x-booking-token')))})));

router.post('/bookings/:ref/access-link', require('../saas/tenancy').rateLimit(5,15*60000), asyncHandler(async (req, res) => {
  await bookingAccess.sendAccessLink(req.params.ref.trim().toUpperCase(), req.body.email);
  res.status(202).json({success:true,message:'If the reference and booking email match, a secure link has been sent. Check your inbox and spam folder.'});
}));

// A reference identifies a booking; it does not authorize access to it.
router.get('/bookings/:ref', require('../saas/tenancy').rateLimit(60,60000), asyncHandler(async (req, res) => {
  const reference = req.params.ref.trim().toUpperCase();
  const claims = bookingAccess.authorize(req.get('x-booking-access'), reference);
  const order = await Order.findByRef(reference);
  if (!order || order.id !== claims.order_id) return res.status(404).json({success:false,message:'Booking not available.'});
  const tickets = await Ticket.findByOrderId(order.id);
  res.json({success:true,data:publicData.booking(order, tickets)});
}));

module.exports = router;
