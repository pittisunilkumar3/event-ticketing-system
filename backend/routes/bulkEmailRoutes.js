const router = require('express').Router();
const multer = require('multer');
const { verifyToken, requireSuperAdmin } = require('../middleware/auth');
const { asyncHandler, errorHandler } = require('../middleware/errorHandler');
const controller = require('../services/bulkEmail');
const campaignController = require('../controllers/campaignTemplateController');
const { fail } = require('../services/studioValidation');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });
const imageUpload = require('../middleware/upload');
router.use(verifyToken, requireSuperAdmin, (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

router.get('/', asyncHandler(async (req, res) => res.json({ success: true, data: { campaigns: await controller.list() } })));

// Campaign template library — must be declared before the /:id routes.
router.get('/templates/footer-data', campaignController.footerData);
router.get('/templates', campaignController.list);
router.post('/templates', campaignController.create);
router.put('/templates/:id', campaignController.update);
router.patch('/templates/:id/toggle', campaignController.toggle);
router.delete('/templates/:id', campaignController.remove);
router.post('/templates/upload', imageUpload.single('image'), campaignController.uploadImage);
router.delete('/templates/upload', campaignController.deleteImage);
router.post('/templates/send-test', campaignController.sendTest);

router.post('/test', asyncHandler(async (req, res) => res.json({ success: true, data: await controller.testSend(req.admin, req.body) })));
router.post('/', asyncHandler(async (req, res) => res.status(201).json({ success: true, data: { id: await controller.create(req.admin.id, req.body) } })));
router.post('/:id/recipients', asyncHandler(async (req, res) => {
  // Large paste bodies can arrive with the tenant ALS context lost across
  // middleware boundaries; re-establish the store explicitly from req.organization.
  const result = await require('../config/db').run(req.organization, async () => {
    await controller.exists(req.params.id);
    const fromText = controller.extractNamed(req.body.text || '');
    const fromList = Array.isArray(req.body.emails)
      ? controller.extract(req.body.emails.join(' ')).emails.map(e => ({ email: e, name: null }))
      : [];
    const all = [...fromText.entries, ...fromList];
    const added = await controller.addEmails(req.params.id, all);
    const invalidList = Array.isArray(req.body.emails) ? controller.extract(req.body.emails.join(' ')).invalid : [];
    return { added, invalid: fromText.invalid.length + invalidList.length };
  });
  res.json({ success: true, data: result });
}));
router.post('/:id/file', upload.single('file'), asyncHandler(async (req, res) => {
  // Same hardening as /:id/recipients — large multipart bodies can arrive with
  // the tenant ALS context lost across the multer stream boundary.
  const result = await require('../config/db').run(req.organization, async () => {
    await controller.exists(req.params.id);
    if (!req.file) fail('Choose a CSV or XLSX file to upload.');
    const parsed = controller.parseFile(req.file.buffer, req.file.originalname);
    const added = await controller.addEmails(req.params.id, parsed.entries);
    return { ...added, invalid: parsed.invalid.length, found: parsed.entries.length };
  });
  res.json({ success: true, data: result });
}));
router.get('/:id', asyncHandler(async (req, res) => res.json({ success: true, data: await controller.detail(req.params.id, req.query) })));
router.post('/:id/send', require('../saas/tenancy').rateLimit(20, 60000), asyncHandler(async (req, res) => res.json({ success: true, data: await controller.send(req.params.id, req.body.limit) })));
router.post('/:id/retry-failed', asyncHandler(async (req, res) => res.json({ success: true, data: await controller.retryFailed(req.params.id) })));
router.delete('/:id', asyncHandler(async (req, res) => res.json({ success: true, data: await controller.removeCampaign(req.params.id) })));
// errorHandler must come after routes but router.use(errorHandler) would swallow others; keep parity with couponRoutes.
router.use((err, _req, res, _next) => errorHandler(err, _req, res, () => {}));
module.exports = router;
