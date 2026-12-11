import assert from 'node:assert/strict';
import {createServer} from 'vite';
const reloads=[],store=new Map(),listeners={};
globalThis.window={location:{pathname:'/o/fixture/confirmation/TKT-TEST1',reload(){reloads.push(Date.now());}},addEventListener(type,handler){listeners[type]=handler;}};
globalThis.sessionStorage={getItem:key=>store.get(key)??null,setItem:(key,value)=>store.set(key,String(value))};
Object.defineProperty(globalThis,'navigator',{value:{onLine:true},configurable:true,writable:true});
const server=await createServer({server:{middlewareMode:true,hmr:false,ws:false},appType:'custom'});
try {
 const {default:AppBoundary,isStaleBuildError,reloadStaleBuild}=await server.ssrLoadModule('/src/components/AppBoundary.jsx');
 assert.equal(typeof AppBoundary.getDerivedStateFromError,'function');
 for(const message of ['Failed to fetch dynamically imported module: https://ticket.cinica.org/assets/Confirmation-7U1pEY0P.js','Importing a module script failed.','error loading dynamically imported module','Unable to preload CSS for /assets/Checkout-1.css'])
  assert.equal(isStaleBuildError(new TypeError(message)),true,message);
 assert.equal(isStaleBuildError(new TypeError("Cannot read properties of undefined (reading 'total_amount')")),false,'a page bug is not treated as a stale build');
 assert.equal(isStaleBuildError(undefined),false);
 // Vite's own preload failure must reload through the same guarded path.
 assert.equal(typeof listeners['vite:preloadError'],'function');
 listeners['vite:preloadError']();
 assert.equal(reloads.length,1,'a failed preload reloads the page once');
 assert.equal(reloadStaleBuild(),false);assert.equal(reloads.length,1,'a second failure right after a reload must not loop');
 store.clear();navigator.onLine=false;
 assert.equal(reloadStaleBuild(),false);assert.equal(reloads.length,1,'no reload while offline: it would only show the browser error page');
 navigator.onLine=true;
 assert.equal(reloadStaleBuild(),true);assert.equal(reloads.length,2,'a later failure on a new page reloads again');
 console.log('PASS stale-build errors are recognised and reload once per page, offline pages are left alone, and Vite preload failures use the same recovery.');
} finally {await server.close();}
