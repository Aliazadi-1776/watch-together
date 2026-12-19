// Local-only Chromium test for the built app, using the production CSP.
import assert from 'node:assert/strict';
import express from 'express';
import {readFileSync} from 'node:fs';
import {once} from 'node:events';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const app=express();
const csp=readFileSync('nginx/watch-static-headers.conf','utf8').match(/Content-Security-Policy "([^"]+)"/)[1];
const apiHits=[];
app.use((req,res,next)=>{ res.setHeader('Content-Security-Policy',csp); next(); });
app.get('/watch/api/session',(req,res)=>{apiHits.push('session');res.json({user:null,settings:{name:'تماشای جمعی'}})});
app.get('/watch/api/quality/fixture/144/0.ts',(req,res)=>{
  apiHits.push('chunk');res.status(req.headers.range?206:200).type('video/mp2t').send('frame');
});
app.get('/watch/socket.io/',(req,res)=>{apiHits.push('socket');res.send('handshake')});
app.get('/watch/admin',(req,res)=>res.sendFile('frontend/dist/index.html',{root:process.cwd()}));
app.use('/watch',express.static('frontend/dist'));
const server=app.listen(0,'127.0.0.1');
await once(server,'listening');
const root='http://127.0.0.1:'+server.address().port+'/watch/';
// Chromium disallows installation in private contexts. An empty profile
// path gives this check an ordinary disposable browser profile.
const ctx=await chromium.launchPersistentContext('',{executablePath:process.env.CHROME_PATH||'/opt/google/chrome/chrome',headless:true,
  args:['--disable-background-networking','--disable-extensions','--disable-dev-shm-usage']});
const browser=ctx.browser();
const errors=[];
const record=p=>{
  p.on('pageerror',e=>errors.push(e.message));
  p.on('console',e=>{if(e.text().includes('Content Security Policy')) errors.push(e.text())});
  p.setDefaultTimeout(9000);
};
const snap=async(p,n)=>{if(process.env.QA_SHOTS)await p.screenshot({path:process.env.QA_SHOTS+'/'+n+'.png',animations:'disabled'})};
const install=p=>p.getByRole('button',{name:'نصب برنامه',exact:true});
const screen=async p=>assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
try {
  const p=await ctx.newPage();record(p);
  await p.goto(root);
  await install(p).waitFor();
  await p.waitForFunction(()=>navigator.serviceWorker.controller);
  const cdp=await ctx.newCDPSession(p);
  await cdp.send('Page.enable');
  const manifest=await cdp.send('Page.getAppManifest');
  assert.equal(manifest.url,root+'pwa/manifest.webmanifest');
  assert.deepEqual(manifest.errors,[]);
  const m=JSON.parse(manifest.data);
  assert.equal(m.start_url,'/watch/'); assert.equal(m.id,m.scope); assert.equal(m.scope,m.start_url);
  assert.equal(m.display,'standalone');
  assert.deepEqual(m.icons.map(i=>[i.src,i.purpose]),[['ascii-192.png','any'],['ascii-512.png','any'],['ascii-mask-512.png','maskable']]);
  const touch=await p.locator('link[rel=apple-touch-icon]').getAttribute('href');
  const favicon=await p.locator('link[rel=icon]').getAttribute('href');
  assert.equal(touch,'/watch/pwa/ascii-touch-180.png');
  assert.equal(favicon,'/watch/pwa/ascii-64.png');
  assert.deepEqual(await p.evaluate(async list=>Promise.all(list.map(async url=>{
    const img=new Image();img.src=url;await img.decode();
    const size=img.naturalWidth;
    const canvas=document.createElement('canvas');canvas.width=canvas.height=size;
    const ctx=canvas.getContext('2d');ctx.drawImage(img,0,0);
    const pix=ctx.getImageData(0,0,size,size).data;
    let radius=0, amber=0;
    for(let k=0;k<pix.length;k+=4) {
      if(pix[k+3]!==255) throw Error('Unexpected transparency');
      if(pix[k]>25){
        const x=(k/4%size+.5)/size-.5, y=(Math.floor(k/4/size)+.5)/size-.5;
        radius=Math.max(radius,Math.hypot(x,y));
        if(pix[k]>pix[k+2]) amber++;
      }
    }
    if(pix[0]+pix[1]+pix[2]!==0 || amber<size*size*.04 || (url.includes('mask') && radius>.40))
      throw Error('Icon bounds or color incorrect '+url+' '+radius);
    return [size,img.naturalHeight];
  })),[...m.icons.map(i=>'/watch/pwa/'+i.src),touch,favicon]),[[192,192],[512,512],[512,512],[180,180],[64,64]]);
  const check=await cdp.send('Page.getInstallabilityErrors');
  console.log('Chrome installability',check);
  assert.deepEqual(check.installabilityErrors,[]);
  await screen(p);await snap(p,'desktop');
  const requests=await p.evaluate(async()=>{
    const results=[];
    for (const [url,options] of [['api/session'],['api/quality/fixture/144/0.ts',{headers:{Range:'bytes=0-4'}}],['socket.io/']]) {
      const r=await fetch(url,options);
      results.push(r.status);
    }
    const reg=await navigator.serviceWorker.ready;
    const keys=await caches.keys();
    const cached=await Promise.all(keys.map(async k=>(await (await caches.open(k)).keys()).map(req=>req.url)));
    return {scope:reg.scope,results,cached:cached.flat()};
  });
  assert.deepEqual(requests,{scope:root,results:[200,206,200],cached:[root+'pwa/offline.html']});
  assert.deepEqual(apiHits.slice(-3),['session','chunk','socket']);
  console.log('PASS scope, icons, manifest, network bypass');
  await ctx.setOffline(true);
  await p.goto(root);
  await p.getByText('ارتباط با سینما قطع شد').waitFor();
  assert.equal(await p.locator('input').count(),0);
  await snap(p,'offline');
  await ctx.setOffline(false);
  await p.getByText('تلاش دوباره').click();
  await install(p).waitFor();
  assert.equal(await p.locator('#room-username').count(),1);
  console.log('PASS offline and retry');
  await p.evaluate(()=>{
    window.promptCount=0;
    window.ask=result=>{
      const event=new Event('beforeinstallprompt',{cancelable:true});
      event.prompt=async()=>{window.promptCount++};
      event.userChoice=Promise.resolve({outcome:result});
      window.dispatchEvent(event);
    };
    window.ask('dismissed');
  });
  await install(p).click();
  assert.equal(await p.evaluate(()=>window.promptCount),1);
  await p.evaluate(()=>window.ask('accepted'));
  await install(p).click();
  await install(p).waitFor({state:'hidden'});
  assert.equal(await p.evaluate(()=>window.promptCount),2);
  await p.close();
  console.log('PASS simulated install prompt, cancel, retry and accept');
  for (const device of ['ios','android','standalone','desktop','landscape']) {
    const ios=device==='ios', desk=device==='desktop';
    const c=await browser.newContext({
      viewport:desk?{width:1240,height:780}:device==='landscape'?{width:740,height:360}:{width:ios?390:320,height:ios?844:568},
      hasTouch:!desk,isMobile:!desk,
      userAgent:ios?'Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 Version/18.4 Mobile/15E148 Safari/604.1':
        desk?'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36':
        'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/140.0.0.0 Mobile Safari/537.36'
    });
    const q=await c.newPage();record(q);
    await q.addInitScript(mode=>{
      if(mode==='standalone')Object.defineProperty(navigator,'standalone',{value:true});
      window.addEventListener('beforeinstallprompt',event=>{event.stopImmediatePropagation();event.preventDefault()});
    },device);
    await q.goto(root);
    await q.locator('#room-username').waitFor();
    await screen(q);await snap(q,device+'-login');
    if(device==='standalone') assert.equal(await install(q).count(),0);
    else {
      await install(q).click();
      const d=q.locator('.install-guide[open]'); await d.waitFor();
      assert.equal(await d.locator('img').getAttribute('src'),'/watch/pwa/ascii-192.png');
      await d.locator('img').evaluate(img=>img.decode());
      assert.match(await d.innerText(),ios?/Add to Home Screen/:desk?/Edge/:/افزودن به صفحهٔ اصلی/);
      assert(await d.evaluate(el=>el.scrollWidth<=el.clientWidth && el.getBoundingClientRect().top>=0));
      if(device==='landscape') assert(await d.evaluate(el=>el.scrollHeight<=el.clientHeight));
      await snap(q,device+'-help');
      await q.keyboard.press('Escape');await d.waitFor({state:'hidden'});
      await q.evaluate(()=>window.dispatchEvent(new Event('appinstalled')));
      await install(q).waitFor({state:'hidden'});
    }
    await c.close();console.log('PASS',device);
  }
  assert.deepEqual(errors,[]);
  console.log('PASS PWA');
} finally {await ctx.close();server.close();server.closeAllConnections()}
