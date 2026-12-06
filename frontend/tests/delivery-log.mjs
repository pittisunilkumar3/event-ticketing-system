import assert from 'node:assert/strict';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createServer} from 'vite';
import {fileURLToPath} from 'node:url';
globalThis.window={location:new URL('http://localhost/o/fixture/admin/studio/delivery')};
const server=await createServer({root:fileURLToPath(new URL('..',import.meta.url)),server:{middlewareMode:true,hmr:false,ws:false},appType:'custom'});
try{
  const {DeliveryStatus}=await server.ssrLoadModule('/src/admin/studio/DeliveryLog.jsx');
  const render=log=>renderToStaticMarkup(React.createElement(DeliveryStatus,{log}));
  assert.match(render({status:'pending',next_attempt_at:'2035-01-01 10:00:00',delivery_class:'transient'}),/Retry scheduled/);
  assert.doesNotMatch(render({status:'pending',next_attempt_at:'2035-01-01 10:00:00'}),/>sent</);
  for(const delivery_class of ['ambiguous','interrupted'])assert.match(render({status:'failed',delivery_class}),/Review delivery/);
  assert.match(render({status:'sent'}),/>sent</);
  assert.match(render({status:'pending',next_attempt_at:null}),/>pending</);
  console.log('PASS delivery statuses distinguish scheduled retries, uncertain outcomes and SMTP acceptance');
}finally{await server.close();}
