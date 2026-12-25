/* Study Guide offline helper.
   Pages: try the network first (so updates arrive), fall back to the saved copy when offline.
   Fonts and libraries: use the saved copy, refresh it in the background. */
const V='sg-v10';
const CORE=['./','./index.html','./manifest.webmanifest','./icon-192.png','./icon-512.png','./apple-touch-icon.png'];
self.addEventListener('install',e=>{e.waitUntil(caches.open(V).then(c=>c.addAll(CORE)).then(()=>self.skipWaiting()))});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==V).map(k=>caches.delete(k)))).then(()=>self.clients.claim()))});
const STATIC=/^https:\/\/(fonts\.googleapis\.com|fonts\.gstatic\.com|www\.gstatic\.com\/firebasejs)\//;
self.addEventListener('fetch',e=>{const r=e.request;if(r.method!=='GET')return;const u=new URL(r.url);if(/\.(mp4|webm)$/.test(u.pathname))return;
 if(r.mode==='navigate'||(u.origin===location.origin&&/\/(index\.html)?$/.test(u.pathname))){
  e.respondWith((async()=>{const c=await caches.open(V);try{const ctl=new AbortController(),t=setTimeout(()=>ctl.abort(),4000);const n=await fetch(r,{signal:ctl.signal});clearTimeout(t);if(n.ok)c.put('./index.html',n.clone());return n}catch(err){return (await c.match('./index.html'))||(await c.match('./'))||Response.error()}})());return}
 if(u.origin===location.origin||STATIC.test(r.url)){
  e.respondWith((async()=>{const c=await caches.open(V),hit=await c.match(r);const net=fetch(r).then(n=>{if(n&&(n.ok||n.type==='opaque'))c.put(r,n.clone());return n}).catch(()=>hit);return hit||net})())}});
