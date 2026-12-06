import assert from 'node:assert/strict';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createServer} from 'vite';
import {fileURLToPath} from 'node:url';
globalThis.window={location:new URL('http://localhost/o/fixture/admin/check-in')};
const server=await createServer({root:fileURLToPath(new URL('..',import.meta.url)),server:{middlewareMode:true,hmr:false,ws:false},appType:'custom'});
try{
 const {default:CheckIn}=await server.ssrLoadModule('/src/admin/CheckIn.jsx');
 const page=renderToStaticMarkup(React.createElement(CheckIn));
 assert.match(page,/Loading events/);
 assert.match(page,/Search published events/);
 assert.match(page,/<button[^>]*disabled[^>]*>Lookup<\/button>/,'lookup is disabled until an event is chosen');
 assert.doesNotMatch(page,/Check in this ticket/);
 console.log('PASS: check-in screen requires an event selection before lookup or admission.');
}finally{await server.close();}
