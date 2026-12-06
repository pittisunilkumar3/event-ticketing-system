const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const issuer = 'ticketflow-session';

function credentialStamp(passwordHash) {
  if (typeof passwordHash !== 'string' || !passwordHash) throw new Error('Account credentials are unavailable.');
  return crypto.createHmac('sha256', process.env.JWT_SECRET).update('ticketflow-credentials:').update(passwordHash).digest('base64url');
}
function issue(admin, claims, audience, expiresIn) {
  return jwt.sign({...claims, credential_stamp: credentialStamp(admin.password_hash)}, process.env.JWT_SECRET, {algorithm:'HS256', issuer, audience, expiresIn});
}
function organizer(admin, organizationId) {
  if (!Number.isSafeInteger(organizationId) || organizationId < 1) throw new Error('Organizer context is required.');
  return issue(admin, {id:admin.id,name:admin.name,email:admin.email,role:admin.role,organization_id:organizationId}, 'organizer', process.env.JWT_EXPIRES_IN || '1d');
}
function platform(admin) {
  return issue(admin, {id:admin.id,type:'platform'}, 'platform', '4h');
}
function verify(token, audience) {
  if (typeof token !== 'string' || token.length > 4096) throw new Error('Invalid session.');
  const claims = jwt.verify(token, process.env.JWT_SECRET, {algorithms:['HS256'], issuer, audience});
  if (!Number.isSafeInteger(claims.id) || claims.id < 1 || typeof claims.credential_stamp !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(claims.credential_stamp)) throw new Error('Invalid session.');
  if (audience === 'organizer' && (!Number.isSafeInteger(claims.organization_id) || claims.organization_id < 1)) throw new Error('Invalid organizer session.');
  return claims;
}
function current(claims, admin) {
  if (!admin) return false;
  const actual = Buffer.from(claims.credential_stamp || '');
  const expected = Buffer.from(credentialStamp(admin.password_hash));
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}
module.exports = {organizer, platform, verify, current};
