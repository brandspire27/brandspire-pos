/* Cache only public billing HTML and versioned assets; never API/auth traffic. */
const CACHE='brandspire-pos-shell-v1';
const BILLING=['/owner/billing','/staff/billing'];
// This launch page contains no account data. Opening a saved shell still requires
// BillingWorkspace's current Firebase user, role, subscription and snapshot checks.
async function offlineLaunch(){
  let prepared=[];
  try{
    const cache=await caches.open(CACHE);
    prepared=(await Promise.all(BILLING.map(async path=>await cache.match(path)?path:null))).filter(Boolean);
  }catch{/* Storage may be unavailable; retain a useful reconnect screen. */}
  const links=prepared.map(path=>`<a class="billing" href="${path}">${path==='/owner/billing'?'Owner billing':'Staff billing'} <span aria-hidden="true">&rarr;</span></a>`).join('');
  const message=prepared.length
    ?'Open the billing screen for your login. Your account and saved offline access will be checked before billing.'
    :'Connect to the internet and open Offline billing setup on your Dashboard to prepare offline billing.';
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#3157d5"><meta name="robots" content="noindex"><title>Brandspire POS - Offline</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f5f7fb;color:#172033;font:16px/1.55 system-ui,sans-serif}main{box-sizing:border-box;width:min(100%,440px);padding:32px 24px}b{color:#3157d5}h1{font-size:28px;line-height:1.2;margin:16px 0}p{color:#526078}a{display:block;padding:16px 18px;margin-top:12px;border-radius:14px;text-decoration:none;font-weight:700;text-align:center}a:focus-visible{outline:3px solid #172033;outline-offset:3px}.billing{color:white;background:#3157d5}.billing span{float:right}.retry{color:#3157d5;border:1px solid #cbd5e1;background:white}small{display:block;margin-top:22px;color:#526078}</style></head><body><main><b>Brandspire POS</b><h1>You are offline</h1><p>${message}</p>${links}<a class="retry" href="/app">Try connection again</a><small>Saved billing access may expire. Signing out removes access to saved shop data.</small></main></body></html>`,{status:200,headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'}});
}
self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()));
self.addEventListener('message',event=>{
  if(event.data?.type!=='PREPARE'||!BILLING.includes(event.data.path))return;
  event.waitUntil((async()=>{
    try{
      const cache=await caches.open(CACHE);
      const page=await fetch(event.data.path,{cache:'reload',headers:{Accept:'text/html'}});
      if(!page.ok||!page.headers.get('content-type')?.includes('text/html')||new URL(page.url).pathname!==event.data.path)throw new Error('Invalid shell');
      const html=await page.clone().text();
      const references=[...html.matchAll(/(?:src|href)=["']([^"']+)["']/g)].map(match=>match[1]);
      const urls=[...new Set([...references,...(event.data.assets??[])].map(value=>new URL(value,self.location.origin)).filter(url=>url.origin===self.location.origin&&url.pathname.startsWith('/_next/static/')).map(url=>url.href))];
      if(!urls.length)throw new Error('Missing application assets');
      await cache.addAll(urls);
      await cache.put(event.data.path,page);
      event.ports[0]?.postMessage({ok:true});
    }catch{event.ports[0]?.postMessage({ok:false});}
  })());
});
self.addEventListener('fetch',event=>{
  const request=event.request,url=new URL(request.url);
  if(request.method!=='GET'||url.origin!==self.location.origin)return;
  if(url.pathname.startsWith('/_next/static/')){
    event.respondWith((async()=>{const cache=await caches.open(CACHE);const hit=await cache.match(request);if(hit)return hit;const response=await fetch(request);if(response.ok)await cache.put(request,response.clone());return response;})());
  }else if(request.mode==='navigate'&&(url.pathname==='/app'||url.pathname==='/app/')){
    event.respondWith(fetch(request).catch(offlineLaunch));
  }else if(request.mode==='navigate'&&BILLING.includes(url.pathname)){
    event.respondWith(fetch(request).catch(async()=>{
      const cached=await (await caches.open(CACHE)).match(url.pathname);
      return cached??new Response('Reconnect and open Offline billing setup on your Dashboard.',{status:503,headers:{'Content-Type':'text/plain; charset=utf-8'}});
    }));
  }
});
