const db = require('../config/db');
const { asyncHandler } = require('../middleware/errorHandler');
const { siteUrl } = require('./provision');
const resolveTenant = asyncHandler(async (req,res,next) => {
  let slug = req.organizationSlug;
  const hostname = req.hostname.toLowerCase();
  const base = process.env.BASE_DOMAIN?.toLowerCase();
  if (!slug && base && hostname.endsWith('.' + base)) slug = hostname.slice(0, -(base.length+1));
  if (!slug && base && ![base,'localhost','127.0.0.1'].includes(hostname)) return res.status(404).json({success:false,message:'Website not found.'});
  const [rows] = await db.platform.query(slug ? 'SELECT * FROM organizations WHERE slug=?' : 'SELECT * FROM organizations WHERE is_legacy=TRUE LIMIT 1', slug ? [slug] : []);
  const org = rows[0];
  if (!org || !['active','suspended'].includes(org.status)) return res.status(404).json({success:false,message:'Website not found.'});
  // Suspended accounts retain read access and check-in. New bookings and other writes stop.
  const bookingRecovery = req.method === 'POST' && /^\/bookings\/[^/]+\/access-link$/.test(req.path);
  if (org.status==='suspended' && !bookingRecovery && !['GET','HEAD'].includes(req.method) && !['/auth/login','/admin/tickets/checkin','/admin/scanner/verify','/admin/scanner/checkin','/booking-payments/verify','/booking-payments/status'].includes(req.path)) return res.status(403).json({success:false,message:'This organizer is suspended. New sales and changes are paused. Contact support.'});
  req.organization=org;
  req.siteUrl=siteUrl(org);
  db.run(org, next);
});
// Shared across workers and restarts through platform MariaDB counters. The bucket is scoped by
// organizer, method and the mounted route pattern (never the slug or raw URL), and keyed by a
// digest of req.ip, which already honours only the configured trust-proxy setting.
const coordination = require('../services/runtimeCoordination');
// Fails closed: if the shared counter cannot answer, the request gets a controlled 503 (never a bypass).
// A limiter mounted with router.use() (no req.route, e.g. /auth) is one bucket for everything under
// the mount regardless of method; a route-level limiter is scoped to its method and route pattern.
function rateLimit(limit, windowMs) {
  return asyncHandler(async (req,res,next) => {
    const now = Date.now();
    const mount = String(req.baseUrl || '').replace(/^\/api(\/o\/[^/]+)?/, '');
    const scope = [req.organization ? req.organization.id : 'platform', ...(req.route ? ['route', req.method, mount, req.route.path] : ['mount', mount]), limit, windowMs].join('|');
    const bucket = coordination.bucketFor(scope, req.ip || req.socket?.remoteAddress || '');
    let count, retryMs;
    try {
      count = await coordination.hit(bucket, windowMs, now);
      if (count > limit) retryMs = await coordination.retryAfterMs(bucket, now);
    } catch (error) {
      const unavailable = new Error('Rate limiter unavailable (' + String(error.code || 'ERROR').replace(/[^A-Z0-9_]/gi, '').slice(0, 40) + ')');
      unavailable.statusCode = 503;
      throw unavailable;
    }
    if (count > limit) { res.set('Retry-After',String(Math.max(1,Math.ceil(retryMs/1000))));return res.status(429).json({success:false,message:'Too many attempts. Please try again later.'}); }
    next();
  });
}
module.exports={resolveTenant,rateLimit};
