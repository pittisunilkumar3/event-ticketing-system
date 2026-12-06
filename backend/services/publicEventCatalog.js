const crypto = require('node:crypto');
const db = require('../config/db');
const Event = require('../models/Event');
// Lightweight banner for small cards; cards fall back to the full image when it is absent.
function smallBanner(row) {
  if (row.banner_image && /\.webp$/.test(row.banner_image)) {
    const small = row.banner_image.replace(/\.webp$/, '-760.webp');
    try { require('fs').accessSync(require('path').join(__dirname, '..', 'uploads', decodeURIComponent(small.replace(/^\/uploads\//, '')))); return { ...row, banner_small: small }; } catch (_) {}
  }
  return row;
}
const {card} = require('./publicData');
const coordination=require('./runtimeCoordination');
const cache=coordination.singleFlightCache({ttlMs:5000,maxEntries:64});
const slugCache=coordination.singleFlightCache({ttlMs:5000,maxEntries:256});
// Active membership plus each organizer's revision: suspending, activating or mutating any
// organizer yields a new key, so a cached result can never outlive a visibility change.
async function activeOrganizations(includeLegacy) {
  const [rows] = await db.platform.query("SELECT o.id,o.slug,o.db_name,o.is_legacy,COALESCE(r.revision,0) revision FROM organizations o LEFT JOIN runtime_revisions r ON r.scope=CONCAT('org:',o.id) WHERE o.status='active'"+(includeLegacy?'':' AND o.is_legacy=FALSE')+' ORDER BY o.id');
  return rows;
}
const membershipKey=rows=>rows.map(row=>row.id+'.'+row.revision).join(',');
const tenant=({id,slug,db_name,is_legacy})=>({id,slug,db_name,is_legacy});
async function list(filters={}) {
  const organizations=await activeOrganizations(true);
  const key=crypto.createHash('sha256').update(JSON.stringify([filters.category??null,filters.city??null,filters.search??null,membershipKey(organizations)])).digest('hex');
  return cache(key,()=>load(organizations.map(tenant),filters));
}
async function load(organizations,filters) {
  const events=[], categories=new Set(), cities=new Set();
  // Bound concurrent tenant reads; only published public card data leaves each tenant.
  for(let start=0;start<organizations.length;start+=4) {
    const results=await Promise.all(organizations.slice(start,start+4).map(org=>db.run(org,async()=>{
      const rows=await Event.findAll({...filters,status:'published',visibility:'listed',archived:false,limit:100});
      const choices=await Event.distinctFilters();
      return {choices,rows:rows.map(row=>smallBanner({...card(row),public_key:org.id+':'+row.id,public_path:(org.is_legacy?'':'/o/'+encodeURIComponent(org.slug))+'/events/'+encodeURIComponent(row.slug)}))};
    })));
    for(const result of results){events.push(...result.rows);result.choices.categories.forEach(c=>categories.add(c));result.choices.cities.forEach(c=>cities.add(c));}
  }
  events.sort((a,b)=>String(b.start_datetime).localeCompare(String(a.start_datetime))||a.public_key.localeCompare(b.public_key));
  return {events:events.slice(0,100),filters:{categories:[...categories].sort(),cities:[...cities].sort()}};
}
// Resolve old/shared platform links without mixing organizer databases. Slugs are
// unique within an organizer only, so never pick an arbitrary cross-tenant match.
async function findBySlug(slug) {
  const organizations=await activeOrganizations(false);
  const key=crypto.createHash('sha256').update(JSON.stringify([String(slug),membershipKey(organizations)])).digest('hex');
  // Callers mutate the returned event, so every caller receives its own copy.
  return structuredClone(await slugCache(key,()=>resolveSlug(organizations.map(tenant),slug)));
}
async function resolveSlug(organizations,slug) {
  const matches=[];
  for(let start=0;start<organizations.length;start+=4) {
    const results=await Promise.all(organizations.slice(start,start+4).map(organization=>db.run(organization,async()=>{
      const event=await Event.findBySlug(slug);
      return event?.status==='published' && !event.archived_at ? {organization,event} : null;
    })));
    matches.push(...results.filter(Boolean));
    if(matches.length>1) {
      const error=new Error('More than one organizer uses this event link. Please choose your event from Explore events.');
      error.statusCode=409;
      throw error;
    }
  }
  return matches[0] || null;
}
module.exports={list,findBySlug};
