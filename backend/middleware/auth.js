const tokens = require('../services/authTokens');

/** Verify JWT and attach admin to req — protects admin routes. */
async function authenticate(req, res, next, allowScanner = false) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ success: false, message: 'Access denied. No token provided.' });
  }
  const token = header.slice(7);
  try {
    const decoded = tokens.verify(token, 'organizer');
    if(decoded.type==='platform' || !req.organization || decoded.organization_id!==req.organization.id) {
      return res.status(403).json({success:false,code:'TENANT_MISMATCH',message:'Sign in to this organizer’s workspace.'});
    }
    const record = await require('../models/Admin').findForAuthentication(decoded.id);
    if (!tokens.current(decoded, record)) return res.status(401).json({success:false,message:'Your session is no longer valid. Please sign in again.'});
    const {password_hash, ...admin} = record;
    if(!['super_admin','staff',...(allowScanner ? ['scanner'] : [])].includes(admin.role)) return res.status(403).json({success:false,message:'This account does not have access to the organization dashboard.'});
    req.admin = admin;
    next();
  } catch (err) {
    return res.status(401).json({ success: false, message: 'Invalid or expired token.' });
  }
}

/** Read the current role from the database; an old JWT cannot retain revoked privileges. */
async function requireSuperAdmin(req, res, next) {
  try {
    const admin = await require('../models/Admin').findById(req.admin.id);
    if (!admin || admin.role !== 'super_admin') return res.status(403).json({ success: false, message: 'Superadmin access is required.' });
    req.admin = admin;
    next();
  } catch (err) { next(err); }
}

const verifyToken = (req,res,next) => authenticate(req,res,next);
const verifyScannerToken = (req,res,next) => authenticate(req,res,next,true);
module.exports = { verifyToken, verifyScannerToken, requireSuperAdmin };
