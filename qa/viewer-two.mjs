const {chromium}=await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
import { writeFile, access } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

const {TEST_URL,TEST_USER,TEST_PASSWORD,TEST_DIR} = process.env;
const resume=process.env.TEST_RESUME==='1';
const log = (event,data={}) => console.log(JSON.stringify({at:Date.now(),viewer:2,event,...data}));
let stage='environment',browser;
const round=n=>Math.round(n*100)/100;
const route = (url) => {
  const {pathname:p}=new URL(url);
  if(p.endsWith('.m3u8')) return 'manifest';
  if(p.endsWith('.ts')) return 'fragment';
  if(p.includes('/api/media/')||/\.(mkv|mp4|webm)$/i.test(p)) return 'movie';
  return ['login','session','subtitles','catalog','quality','socket.io'].find(s=>p.includes('/'+s)) || 'other';
};
try {
  if(![TEST_DIR,TEST_PASSWORD,TEST_USER,TEST_URL].every(Boolean)) throw Error('missing');
  const target=new URL(TEST_URL);
  if(!['127.0.0.1','localhost','[::1]'].includes(target.hostname) || target.pathname!=='/watch/') throw Error('non-local');
  stage='browser';
  browser=await chromium.launch({executablePath:process.env.CHROME_PATH || '/opt/google/chrome/chrome',headless:true,
    args:['--disable-dev-shm-usage','--disable-background-networking','--disable-extensions']});
  const ctx=await browser.newContext({viewport:{width:390,height:844},deviceScaleFactor:2,
    hasTouch:true,isMobile:true,locale:'fa-IR',timezoneId:'Asia/Tehran',
    userAgent:'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/'+browser.version().split('.')[0]+'.0.0.0 Mobile Safari/537.36'});
  const page=await ctx.newPage();
  page.setDefaultTimeout(7500);
  const cdp=await ctx.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions',{offline:false,latency:100,downloadThroughput:200000,uploadThroughput:96000,connectionType:'cellular3g'});
  const http={};
  page.on('response',r=>{
    const type=route(r.url());
    if(type==='other')return;
    const k=type+'_'+r.status();
    http[k]=(http[k]||0)+1;
    if(r.status()>=400 || type==='login' || (http[k]===1 && ['fragment','movie','manifest'].includes(type))) {
      log('http',{type,code:r.status(),request:r.request().resourceType(),ms:round(r.request().timing().responseStart)});
    }
  });
  page.on('requestfailed',r=>{
    const type=route(r.url());
    if(type==='other')return;
    const why=r.failure()?.errorText?.match(/ERR_[A-Z_]+/)?.[0]||'unknown';
    const k=type+'_'+why;
    http[k]=(http[k]||0)+1;
    if(http[k]<=3)log('network-error',{type,why});
  });
  page.on('pageerror',()=>log('script-error'));
  await page.addInitScript(()=>{
    // Observe the active player only. Retiring a media element on a
    // successful quality switch is separate from a user's pause.
    const log=window.viewerProbe={events:[],videos:new WeakMap(),n:0,lines:0,fa:0};
    for (const kind of ['loadstart','loadedmetadata','error','playing','waiting','stalled','pause','seeking','seeked','ended','resize']) {
      document.addEventListener(kind,e=>{
        const v=e.target;
        if (!(v instanceof HTMLVideoElement) || !v.closest('.viewport'))return;
        if (!log.videos.has(v))log.videos.set(v,++log.n);
        log.events.push({at:Date.now(),kind,id:log.videos.get(v),s:+v.currentTime.toFixed(2),h:v.videoHeight,err:v.error?.code||0});
      },true);
    }
    let last='';
    new MutationObserver(()=>{
      const line=document.querySelector('.subtitle-layer')?.textContent?.trim() || '';
      if(line && line!==last){
        log.lines++;
        if(/[\u0600-\u06ff]/u.test(line))log.fa++;
      }
      last=line;
    }).observe(document,{subtree:true,childList:true,characterData:true});
  });
  stage='login';
  await page.goto(TEST_URL,{waitUntil:'domcontentloaded',timeout:45000});
  await page.locator('#room-username').waitFor({timeout:30000});
  if (new URL(page.url()).origin!==target.origin) throw Error('redirect');
  await page.locator('#room-username').fill(TEST_USER);
  await page.locator('#room-password').fill(TEST_PASSWORD);
  await page.locator('.login-box button[type=submit]').tap();
  stage='connect';
  await page.locator('.connection.online').first().waitFor({state:'attached',timeout:35000});
  await page.locator('.player').waitFor();
  log('ready',await page.evaluate(()=>({compact:document.querySelector('.cinema-layout')?.dataset.compact,downlink:navigator.connection?.downlink,effective:navigator.connection?.effectiveType})));
  await writeFile(join(TEST_DIR,'two.ready'),String(Date.now()),{mode:0o600});
  let historyAt,firstPosition;
  if(resume){
    stage='partner';
    const deadline=Date.now()+120000;
    while(!await access(join(TEST_DIR,'one.ready')).then(()=>true,()=>false)){
      if(Date.now()>deadline)throw Error('partner');
      await wait(300);
    }
    stage='history';
    await page.getByRole('button',{name:'تاریخچهٔ تماشا',exact:true}).tap();
    const entry=page.locator('.watch-history .history-resume').filter({hasText:/silicon valley/i}).first();
    await entry.waitFor({timeout:15000});
    const meta=await entry.evaluate(el=>({
      saved:Number(el.querySelector('progress')?.value),
      duration:Number(el.querySelector('progress')?.max),
      displayed:el.querySelector('.history-time bdi')?.textContent?.split(':').reduce((n,t)=>n*60+Number(t),0),
      fits:el.scrollWidth<=el.clientWidth+1
    }));
    historyAt=meta.saved;
    log('history',meta);
    if(!historyAt || historyAt===meta.duration || Math.floor(historyAt)!==meta.displayed)throw Error('no-progress');
    await entry.tap();
    log('resume-click');
    await page.locator('.watch-history').waitFor({state:'hidden',timeout:30000});
  }
  stage='await-source';
  await page.locator('.player[data-source=loaded]').waitFor({timeout:210000});
  const selectedAt=Date.now();
  log('source');
  let playingAt=0,retries=0,unblocks=0,failedAt=0,lastRetry=0;
  const video=page.locator('.viewport video');
  const player=page.locator('.player');
  const controls=async(selector)=>{
    for(let i=0;i<2;i++){
      if(await player.getAttribute('data-controls')==='hidden') {
        try { await video.tap({timeout:1500}); }
        catch(e){
          if(!await page.locator('.buffer-hold').isVisible())throw e;
          // A group wait prompt may cover the center during a seek. A
          // viewer can try again on a clear part of the picture.
          log('blocked-center-tap',{stage});
          const box=await video.boundingBox();
          if(box && await player.getAttribute('data-controls')==='hidden'){
            await video.tap({position:{x:box.width*0.18,y:box.height*0.3},timeout:1500});
          }
        }
      }
      try {await page.locator(selector).first().tap({timeout:1600}); return;}
      catch(e){if(i===1||await page.locator('dialog[open]').count())throw e;}
    }
  };
  const actions={};
  const choose=async value=>{
    await controls('.bitrate-trigger');
    const current=await page.locator('.quality-row[aria-pressed=true]').first().getAttribute('data-value',{timeout:1500});
    const fallback=await page.locator('.quality-error').isVisible();
    await page.locator('.quality-row[data-value="'+value+'"]').tap({timeout:2300});
    actions[value]=true;
    log('quality',{current,value,fallback});
  };
  const checkEmbedded=async()=>{
    await controls('.icon.captions');
    await page.locator('.caption-tabs button').last().tap({timeout:2500});
    const rows=page.locator('.caption-list .caption-row');
    const report=await rows.evaluateAll(items=>({
      tracks:Math.max(0,items.length-1),
      selected:items.findIndex(i=>i.ariaPressed==='true')-1,
      hint:(()=>{const t=document.querySelector('.caption-hint')?.textContent||'';
        return !t?'none':t.includes('در حال')?'loading':t.includes('دسترسی')?'range':t.includes('نمایه')?'index':'other';})()
    }));
    log('embedded',report);
    if(report.selected<0 && report.tracks>0){
      await rows.nth(1).tap({timeout:1500});
      log('choose-internal');
    }else{
      await page.locator('dialog[open] .catalog-close').tap({timeout:1500});
    }
  };
  const observe=()=>page.evaluate(()=>{
    const v=document.querySelector('.viewport video');
    const probe=window.viewerProbe;
    const seen={events:probe.events.splice(0),lines:probe.lines,fa:probe.fa,
      mode:document.querySelector('.bitrate-trigger')?.dataset.mode,
      selected:!!document.querySelector('.captions[data-active=true]'),
      roomHold:!!document.querySelector('.buffer-hold'),
      spinner:!!document.querySelector('.buffering-status'),
      online:!!document.querySelector('.connection.online'),
      retry:!!document.querySelector('.video-recovery'),
      blocked:!!document.querySelector('.video-overlay .primary')};
    if(!v)return seen;
    const s=v.currentTime;
    let ahead=0;
    for(let i=0;i<v.buffered.length;i++) if(v.buffered.start(i)<s+.08 && v.buffered.end(i)>s)ahead=v.buffered.end(i)-s;
    return {...seen,s:+s.toFixed(2),h:v.videoHeight,paused:v.paused,ready:v.readyState,id:probe.videos.get(v),
      rate:v.playbackRate,err:v.error?.code||0,ahead:+ahead.toFixed(1),display:!!document.querySelector('.subtitle-layer span'),
      tracks:Array.from(v.textTracks).filter(t=>t.mode!=='disabled').map(t=>t.cues?.length??0),
      frames:v.getVideoPlaybackQuality?.().totalVideoFrames,dropped:v.getVideoPlaybackQuality?.().droppedVideoFrames};
  });
  stage='watch';
  let nextSample=0,stuck=0,lastSec=-1,dropouts=0,groupHolds=0,lastHold=false;
  const schedule=resume?[]:[{at:12,action:'inspect-first',fn:checkEmbedded},
    {at:25,action:'240',fn:()=>choose('240')},{at:55,action:'auto',fn:()=>choose('auto')},
    {at:63,action:'inspect-last',fn:checkEmbedded}];
  let last;
  while(Date.now()-selectedAt<155000){
    const state=await observe();
    const now=Date.now();
    const elapsed=round((now-selectedAt)/1000);
    if(state.roomHold&&!lastHold)groupHolds++;
    lastHold=state.roomHold;
    if(!playingAt&&state.h>0&&state.frames>0&&state.s>0&&!state.paused&&state.ready>1){
      playingAt=now;firstPosition=state.s;log('first-picture',{elapsed,s:state.s,h:state.h,delta:resume?round(state.s-historyAt):undefined});
    }
    const watched=playingAt?round((now-playingAt)/1000):0;
    if(state.events.length)log('media',{events:state.events});
    delete state.events;
    if(now>=nextSample){
      if(playingAt&&Math.abs(state.s-lastSec)<.1) {stuck++; if(stuck===1)dropouts++;}
      else stuck=0;
      lastSec=state.s;
      last=state;
      log('sample',{elapsed,watched,...state});
      nextSample=nextSample?nextSample+2000:now+2000;
    }
    if(watched>=(resume?38:70)||(!playingAt&&elapsed>82))break;
    if(!state.retry)failedAt=0;
    if(state.retry&&!failedAt)failedAt=now;
    try {
      if(state.blocked&&!state.retry&&unblocks<4){
        await page.getByRole('button',{name:'فعال کردن پخش روی این دستگاه'}).tap({timeout:1800});
        unblocks++;log('allow-play');
      }else if(state.retry && now-failedAt>2500 && now-lastRetry>15000 && retries<2){
        await page.locator('.video-recovery').getByRole('button',{name:'تلاش دوباره',exact:true}).tap({timeout:1600});
        retries++;lastRetry=now;log('retry',{retries});
      }else if(schedule[0]?.at<=watched && !state.retry){
        const a=schedule.shift();
        stage=a.action;
        await a.fn();
        stage='watch';
      }
    } catch (e) {
      log('action-failed',{stage,timeout:e.name==='TimeoutError'});
      const close=page.locator('dialog[open] .catalog-close').first();
      if (await close.isVisible())await close.tap({timeout:1300}).catch(()=>{});
      stage='watch';
    }
    await wait(250);
  }
  log('end',{started:!!playingAt,firstMs:playingAt?playingAt-selectedAt:null,retries,unblocks,dropouts,groupHolds,actions,http,last});
  if(!playingAt||(!resume&&(!actions.auto||!actions['240']))||!last?.frames||last?.retry||last?.paused)process.exitCode=2;
  if(resume){
    const aligned=Math.abs(firstPosition-historyAt)<=1.5, advanced=last?.s-historyAt;
    log('resume-result',{aligned,advanced:round(advanced),saved:historyAt,firstPosition});
    if(!aligned || !(advanced>=30))process.exitCode=2;
  }
} catch(e) {
  log('stop',{stage,timeout:e.name==='TimeoutError'});
  process.exitCode=1;
} finally {
  await browser?.close();
}
