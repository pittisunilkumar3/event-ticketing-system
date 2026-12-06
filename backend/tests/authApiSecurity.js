const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

// Exercise the actual registered HTTP methods, not a source-text/middleware assertion.
const tenantRouters = [
  ['/admin/dashboard','dashboardRoutes'], ['/admin/events','eventRoutes'],
  ['/admin/ticket-types','ticketTypeRoutes'], ['/admin/orders','orderRoutes'],
  ['/admin/orders/tickets','ticketReportRoutes'], ['/admin/tickets','ticketRoutes'],
  ['/admin/scanner','scannerRoutes'], ['/admin/studio','studioRoutes'],
  ['/admin/registration-forms','registrationFormRoutes'], ['/admin/coupons','couponRoutes'],
  ['/admin/taxes','taxRoutes'], ['/admin/wallet','walletRoutes'],
  ['/admin/messages','organizerMessageRoutes'], ['/admin/email-templates','emailTemplateRoutes'],
  ['/admin/bulk-emails','bulkEmailRoutes'], ['/auth','authRoutes'],
];
const ownerPrefixes = ['/admin/studio','/admin/registration-forms','/admin/coupons','/admin/taxes','/admin/wallet','/admin/messages','/admin/email-templates','/admin/bulk-emails'];
function endpoints(router, prefix) {
  return router.stack.flatMap(layer => layer.route ? Object.keys(layer.route.methods).filter(method => layer.route.methods[method]).flatMap(method => [].concat(layer.route.path).map(path => ({method:method.toUpperCase(),path:prefix+(path==='/'?'':path)}))) : []);
}
function example(path) {
  return path.replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, (_match,key) => ({code:'TCK-AAAA-BBBB-CCCC',slug:'privacy-policy',field:'f_name',key:'organization_welcome'}[key] || '1'));
}
function privateIdentity(value) {
  assert.equal(value.password_hash,undefined);
  assert.equal(value.credential_stamp,undefined);
}

async function run({db,request,a,b,admin,password}) {
  const labels=[];
  const saas = require('../saas/routes');
  const routes = tenantRouters.flatMap(([prefix,name]) => endpoints(require('../routes/'+name),prefix)).filter(route => route.path !== '/auth/login');
  routes.push(...endpoints(saas.organizer,'/admin/saas'));
  const platformRoutes = [...endpoints(saas.platform,'/api/platform'),...endpoints(require('../saas/websiteRoutes'),'/api/platform/website'),...endpoints(require('../saas/platformMailRoutes'),'/api/platform/email')].filter(route=>route.path!=='/api/platform/login');
  for (const route of routes) {
    const path=a.path+example(route.path);
    const body=['GET','HEAD'].includes(route.method)?undefined:{};
    await request(path,{method:route.method,body,status:401});
    await request(path,{method:route.method,body,headers:{Authorization:'Bearer invalid-token'},status:401});
    await request(path,{method:route.method,body,headers:{Authorization:'Bearer '+b.token},status:403});
    if(ownerPrefixes.some(prefix=>route.path===prefix||route.path.startsWith(prefix+'/')) || (route.path.startsWith('/admin/saas/')&&route.path!=='/admin/saas/account')) {
      await request(path,{method:route.method,body,headers:{Authorization:'Bearer '+a.staff},status:403});
    }
  }
  for(const route of platformRoutes) {
    const path=example(route.path),body=['GET','HEAD'].includes(route.method)?undefined:{};
    await request(path,{method:route.method,body,status:401});
    await request(path,{method:route.method,body,headers:admin,status:401});
  }
  labels.push(`${routes.length} organizer/scanner/auth and ${platformRoutes.length} platform HTTP endpoints reject anonymous and wrong-scope access; owner-only routes reject managers`);

  const scanner={Authorization:'Bearer '+a.scanner};
  await request(a.path+'/admin/scanner/events',{headers:scanner});
  await request(a.path+'/admin/scanner/guests?event_id=1',{headers:scanner});
  for(const path of ['/admin/events','/admin/orders','/admin/dashboard','/admin/saas/account']) await request(a.path+path,{headers:scanner,status:403});
  privateIdentity((await request(a.path+'/auth/me',{headers:scanner})).data.admin);
  await request(a.path+'/admin/events',{headers:{Cookie:'admin_token='+a.token},status:401});
  await request(a.path+'/admin/events',{method:'HEAD',status:401});
  labels.push('scanner permissions remain restricted; cookie-only requests cannot authorize private APIs');

  const claims=jwt.decode(a.token);
  const invalidTokens=[
    jwt.sign({...claims,iss:'another-service'},process.env.JWT_SECRET),
    jwt.sign({...claims,aud:'platform'},process.env.JWT_SECRET),
    jwt.sign(claims,process.env.JWT_SECRET,{algorithm:'HS512'}),
    jwt.sign({...claims,exp:Math.floor(Date.now()/1000)-1},process.env.JWT_SECRET),
    jwt.sign({id:1,organization_id:a.org.id},process.env.JWT_SECRET),
  ];
  for(const token of invalidTokens) await request(a.path+'/auth/me',{headers:{Authorization:'Bearer '+token},status:401});
  await request(a.path+'/auth/me',{headers:admin});
  labels.push('wrong issuer/audience/algorithm, expired tokens and legacy unbound tokens cannot authenticate');

  const sharedLogin=(body,status=200)=>request('/api/auth/login',{method:'POST',body:{email:'owner@fixture.test',...body},status});
  await sharedLogin({password:'Incorrect-current-password'},401);
  const choices=(await sharedLogin({password})).data;
  assert.deepEqual(choices.workspaces.map(workspace=>workspace.id).sort((x,y)=>x-y),[a.org.id,b.org.id].sort((x,y)=>x-y));
  assert.equal(choices.token,undefined);
  const selected=(await sharedLogin({password,workspace_id:a.org.id})).data;
  privateIdentity(selected.admin);
  await request(a.path+'/auth/me',{headers:{Authorization:'Bearer '+selected.token}});
  await sharedLogin({password,workspace_id:999999},401);
  labels.push('shared login reveals workspace choices only after password verification and issues tenant-bound sessions');

  const login=(email,secret,status=200)=>request(a.path+'/auth/login',{method:'POST',body:{email,password:secret},status});
  const signed=(await login('owner@fixture.test',password)).data;
  privateIdentity(signed.admin);
  await request(a.path+'/auth/me',{headers:{Authorization:'Bearer '+signed.token}});
  for(const new_password of ['short','é'.repeat(37),{bad:'type'},password]) await request(a.path+'/auth/password',{method:'PATCH',headers:admin,body:{current_password:password,new_password},status:400});
  await request(a.path+'/auth/password',{method:'PATCH',headers:admin,body:{current_password:['invalid'],new_password:'Security-rotated-fixture-2026'},status:400});
  await request(a.path+'/auth/password',{method:'PATCH',headers:admin,body:{current_password:'Incorrect-current-password',new_password:'Security-rotated-fixture-2026'},status:401});
  const nextPassword='Security-rotated-fixture-2026';
  const changed=(await request(a.path+'/auth/password',{method:'PATCH',headers:admin,body:{current_password:password,new_password:nextPassword}})).data;
  await request(a.path+'/auth/me',{headers:admin,status:401});
  await request(a.path+'/auth/me',{headers:{Authorization:'Bearer '+signed.token},status:401});
  a.token=changed.token;
  admin.Authorization='Bearer '+a.token;
  privateIdentity((await request(a.path+'/auth/me',{headers:admin})).data.admin);
  await login('owner@fixture.test',password,401);
  await login('owner@fixture.test',nextPassword);
  labels.push('password changes enforce the signup policy, revoke prior sessions and return a working replacement session');

  await db.run(a.org,()=>db.query("UPDATE admins SET role='staff' WHERE id=1"));
  await request(a.path+'/admin/saas/team',{headers:admin,status:403});
  await request(a.path+'/admin/events',{headers:admin});
  await db.run(a.org,()=>db.query("UPDATE admins SET role='super_admin' WHERE id=1"));
  const member=(await request(a.path+'/admin/saas/team',{method:'POST',headers:admin,body:{name:'Temporary fixture manager',email:'temporary@fixture.test',password,role:'staff'}})).data.member;
  const memberLogin=(await login('temporary@fixture.test',password)).data;
  await request(a.path+'/auth/me',{headers:{Authorization:'Bearer '+memberLogin.token}});
  await request(a.path+'/admin/saas/team/'+member.id,{method:'DELETE',headers:admin});
  await request(a.path+'/auth/me',{headers:{Authorization:'Bearer '+memberLogin.token},status:401});
  labels.push('role revocation and team deletion immediately remove access from already-issued sessions');

  const platformLogin=(secret,status=200)=>request('/api/platform/login',{method:'POST',body:{email:'platform@fixture.test',password:secret},status});
  const platformSession=(await platformLogin(password)).data;
  privateIdentity(platformSession.admin);
  const platformHeaders={Authorization:'Bearer '+platformSession.token};
  await request('/api/platform/overview',{headers:platformHeaders});
  await request(a.path+'/admin/events',{headers:platformHeaders,status:401});
  await db.platform.query('UPDATE platform_admins SET password_hash=? WHERE id=1',[await bcrypt.hash(nextPassword,4)]);
  await request('/api/platform/overview',{headers:platformHeaders,status:401});
  await platformLogin(password,401);
  const freshPlatform=(await platformLogin(nextPassword)).data;
  await request('/api/platform/overview',{headers:{Authorization:'Bearer '+freshPlatform.token}});
  await db.platform.query('UPDATE platform_admins SET active=FALSE WHERE id=1');
  await request('/api/platform/overview',{headers:{Authorization:'Bearer '+freshPlatform.token},status:401});
  await db.platform.query('UPDATE platform_admins SET active=TRUE WHERE id=1');
  labels.push('platform sessions cannot enter organizer APIs and are revoked by password reset or account deactivation');

  for(const signature of ['', '0'.repeat(64)]) {
    const headers={'x-razorpay-signature':signature};
    await request('/api/saas/razorpay/webhook',{method:'POST',headers,body:{event:'payment.captured',payload:{}},status:400});
    await request('/api/saas/razorpayx/webhook',{method:'POST',headers,body:{event:'payout.processed',payload:{}},status:401});
  }
  labels.push('payment and payout webhooks reject missing or forged signatures');
  return labels;
}
module.exports={run};
