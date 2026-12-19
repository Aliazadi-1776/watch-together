const {chromium}=await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
const {TEST_URL,TEST_USER,TEST_PASSWORD,TEST_DIR} = process.env;
const resume=process.env.TEST_CHOICE==='resume';
const begin=Date.now();
const log = (event,data={})=>console.log(JSON.stringify({event,at:Date.now(),elapsed:(Date.now()-begin)/1000,...data}));
let browser,monitor,step='config';
const until=async(fn,ms=12000)=>{
  const end=Date.now()+ms;
  while (Date.now()<end) { if (await fn()) return true; await sleep(250); }
  return false;
};
const check=(condition,reason)=>{if(!condition) { step=reason; throw Error('expectation'); }};
const source=raw=>{
  const {pathname:p}=new URL(raw);
  if(p.includes('/api/catalog/play/series/')) return p.endsWith('/1/1')?'episode':'series';
  if(p.includes('/api/catalog/search')) return 'search';
  if(p.includes('/api/subtitles/')) return 'subtitle';
  if(p.includes('/api/quality/')) return p.endsWith('.m3u8')?'manifest':'segment';
  if(/\.(mkv|mp4|webm|mov|m4v|m3u8)$/i.test(p)) return 'media';
  if(p.endsWith('/api/login')) return 'login';
};
function chunkID(url){
  const m=new URL(url).pathname.match(/\/quality\/[^/]+\/(144|240|360|480|720)\/(\d{1,5})\.ts$/);
  return m?{level:+m[1],part:+m[2]}:{};
}
let samples=[],errors=0,stalls=0,frozen=0,subsAt=Infinity,playAt=Infinity;
try {
  check(TEST_URL&&TEST_DIR&&TEST_USER&&TEST_PASSWORD,'test-options');
  const url=new URL(TEST_URL);
  check(['127.0.0.1','localhost','[::1]'].includes(url.hostname)&&url.pathname.startsWith('/watch'),'test-endpoint');
  step='launch';
  browser=await chromium.launch({executablePath:process.env.CHROME_PATH || '/opt/google/chrome/chrome',headless:true,
    args:['--disable-dev-shm-usage','--disable-background-networking','--disable-extensions']});
  const page=await browser.newPage({viewport:{width:1366,height:768},locale:'fa-IR'});
  page.setDefaultTimeout(30000);
  // Observe presentation callbacks without changing autoplay, player clocks or media APIs.
  await page.addInitScript(()=>{
    const seen=new WeakSet();window.viewedFrames=0;
    function observeVideo(el){
      if(!(el instanceof HTMLVideoElement)||seen.has(el)||!el.requestVideoFrameCallback)return;
      seen.add(el);
      let prevFrames=0;
      const mark=(_,info)=>{
        if(el.isConnected&&el.matches('.player video')){
          // A single rVFC callback can summarize multiple frames. Use the
          // compositor's own counter delta to avoid undercounting them.
          window.viewedFrames+=Math.max(1,(info.presentedFrames||0)-prevFrames);
          window.lastPresented={at:Date.now(),t:+info.mediaTime.toFixed(2),h:info.height};
          window.firstFrame??=window.lastPresented;
        }
        prevFrames=info.presentedFrames||0;
        el.requestVideoFrameCallback(mark);
      };
      el.requestVideoFrameCallback(mark);
    }
    document.addEventListener('loadstart',e=>observeVideo(e.target),true);
    // Replacement players finish initial loading before reaching the DOM.
    // Listen for the handoff so those elements get a presentation probe too.
    const observer=new MutationObserver(records=>{
      for(const row of records)for(const node of row.addedNodes) {
        if(node instanceof HTMLVideoElement)observeVideo(node);
        else node.querySelectorAll?.('video').forEach(observeVideo);
      }
    });
    observer.observe(document,{subtree:true,childList:true});
  });
  const loc=s=>page.locator(s);
  const button=(name)=>page.getByRole('button',{name,exact:true});
  const starts=new WeakMap(),counts={};
  page.on('pageerror',e=>{errors++; log('js-error',{type:e.name});});
  page.on('request',q=>starts.set(q,Date.now()));
  page.on('requestfailed',q=>{
    const type=source(q.url());
    if(type) log('request-failed',{type,...chunkID(q.url()),ms:Date.now()-starts.get(q),reason:/^net::[A-Z_]+$/.test(q.failure()?.errorText)?q.failure().errorText:'other'});
  });
  page.on('response',resp=>{
    const type=source(resp.url());
    if(!type) return;
    counts[type]=(counts[type]||0)+1;
    if(type!=='media'||resp.status()>=400||counts[type]<=3)
      log('http',{type,...chunkID(resp.url()),ms:Date.now()-starts.get(resp.request()),status:resp.status()});
  });
  step='login';
  await page.goto(TEST_URL,{waitUntil:'domcontentloaded'});
  await loc('#room-username').fill(TEST_USER);
  await loc('#room-password').fill(TEST_PASSWORD);
  await loc('.login-box button[type="submit"]').click();
  await loc('.room .player').waitFor();
  const members=loc('.room-side-tabs button').filter({hasText:'اعضا'}).locator('span');
  check(await until(async()=>/[1-9۱-۹]/.test(await members.innerText()),30000),'presence');
  writeFileSync(join(TEST_DIR,'one.ready'),String(Date.now()),{mode:0o600});
  log('ready');
  let clickAt,play,sourceMeta;
  if(!resume){
  step='wait-partner';
  check(await until(()=>existsSync(join(TEST_DIR,'two.ready')),240000),'partner-unavailable');
  check(await until(async()=>/[۲2]/.test(await members.innerText()),150000),'not-two');
  step='open-catalog';
  await loc('.empty-catalog, .toolbar-add:not(.invite)').first().click();
  const search=loc('.catalog-dialog[open] [role=search] input');
  await search.fill('Silicon Valley');
  await loc('.catalog-genres').getByRole('button',{name:'سریال',exact:true}).click();
  step='find-series';
  const cards=loc('.catalog-dialog[open] .catalog-card').filter({has:loc('strong').filter({hasText:/^Silicon Valley$/i})});
  for(let tries=0;tries<3;tries++) {
    if(await until(async()=>await cards.count()||await loc('.catalog-dialog[open] .catalog-feedback button').isVisible()||await loc('.catalog-dialog[open] .catalog-empty').isVisible(),30000)&&await cards.count())break;
    if(tries===2)break;
    log('retry-search');
    const retry=loc('.catalog-dialog[open] .catalog-feedback button');
    if(await retry.isVisible())await retry.click();
    else {await search.fill(''); await sleep(450); await search.fill(tries?'Silicon Valley':'silicon valley');}
  }
  check(await cards.count(),'missing-series');
  const byYear=cards.filter({hasText:/2014|۲۰۱۴/});
  log('catalog-results',{exact:await cards.count(),byYear:await byYear.count()});
  await (await byYear.count()?byYear:cards).first().click();
  step='select-episode';
  const season=loc('.catalog-seasons select');
  const ep1=loc('.episode-numbers [aria-label="قسمت ۱"]');
  const retry=loc('.catalog-episode-error button');
  play=loc('.catalog-dock .catalog-source-actions .primary');
  let confirmed=false,tries=0;
  check(await until(async()=>{
    if(!confirmed && await season.isVisible()) {
      if(await season.inputValue()!=='1')await season.selectOption('1');
      await ep1.click();
      confirmed=(await ep1.getAttribute('aria-pressed')==='true'&&await season.inputValue()==='1');
      log('season-episode',{confirmed});
    }
    if(confirmed && await play.isVisible()) return true;
    if(tries<2 && await retry.isVisible()) {tries++; log('retry-catalog',{tries}); await retry.click();}
  },95000),'episode-timeout');
  step='play';
  const selectedSource=loc('.catalog-choices [aria-pressed=true]');
  sourceMeta=async()=>{
    const name=await selectedSource.innerText();
    return {options:await loc('.catalog-source-name').count(),provider:/ccloud/i.test(name)?'cCloud':/film2media/i.test(name)?'Film2Media':'other',
            hevc:/HEVC|265/i.test(name),resolution:name.match(/[0-9]{3,4}p/i)?.[0],format:name.match(/MKV|MP4|WEBM/i)?.[0]};
  };
  log('default-source',await sourceMeta());
  if(process.env.TEST_CHOICE==='Film2Media'){
    const alt=loc('.catalog-source-name').filter({hasText:/Film2Media/i}).filter({hasText:/720/i}).filter({hasNotText:/HEVC|265/i});
    check(await alt.count(),'no-alternate-option');
    await alt.first().click();
    log('manual-source',await sourceMeta());
  }
  if(process.env.TEST_CHOICE==='cCloud'){
    const cloud=loc('.catalog-source-name').filter({hasText:/cCloud/i});
    check(await cloud.count(),'no-cloud-option');
    await cloud.first().click();
    log('manual-source',await sourceMeta());
  }
  clickAt=Date.now();log('play-click');
  await play.click();
  } else {step='wait-partner-resume';log(step);}
  await loc('.player video').waitFor({state:'attached',timeout:resume?180000:30000});
  if(resume){clickAt=Date.now();log('peer-selected');}
  await page.evaluate(()=>{
    window.testEvents=[];
    for (const kind of ['playing','waiting','pause','error','seeking','seeked','stalled','emptied','ended']) {
      document.addEventListener(kind,e=>{
        if(e.target.matches?.('.player video'))window.testEvents.push([kind,Math.round(performance.now()),+e.target.currentTime.toFixed(2),e.target.error?.code]);
      },true);
    }
  });
  async function sample(){
    const row=await page.evaluate(()=>{
      const el=s=>document.querySelector(s), v=el('.player video');
      if(!v)return {missing:true};
      const cap=el('.subtitle-layer'), span=cap?.querySelector('span'), rect=span?.getBoundingClientRect();
      const hasSubs=!!(rect?.width&&rect.height&&rect.y>=0&&rect.bottom<=innerHeight&&span.checkVisibility({opacityProperty:true,visibilityProperty:true}));
      const tracks=[...v.textTracks].filter(track=>track.mode!=='disabled');
      let ahead=0;
      for(let i=0;i<v.buffered.length;i++) if(v.buffered.start(i)<=v.currentTime+0.1&&v.buffered.end(i)>=v.currentTime) ahead=v.buffered.end(i)-v.currentTime;
      const q=v.getVideoPlaybackQuality();
      const last=window.lastPresented;
      const latency=el('.room-ping bdi')?.textContent?.match(/\d+/)?.[0];
      return {t:+v.currentTime.toFixed(2),h:v.videoHeight,paused:v.paused,ready:v.readyState,mode:el('.bitrate-trigger')?.dataset.mode,
        shown:last?.t,idleMs:last?Date.now()-last.at:undefined,ping:latency?+latency:null,rate:+v.playbackRate.toFixed(3),
        ahead:+ahead.toFixed(1),frames:q.totalVideoFrames,dropped:q.droppedVideoFrames,muted:v.muted,presented:window.viewedFrames,first:window.firstFrame,
        waiting:!!el('.buffer-hold'),buffering:!!el('.buffering-status'),error:v.error?.code||!!el('.video-recovery'),
        cues:tracks.reduce((n,t)=>n+(t.cues?.length||0),0),subtitle:hasSubs,persian:hasSubs&&/[\u0600-\u06FF]/u.test(cap.textContent),
        events:window.testEvents.splice(0)};
    });
    const prev=samples.at(-1), now=Date.now();
    if(row.t>0&&row.h>0&&row.frames>0&&!row.paused&&playAt===Infinity) {playAt=now;log('first-moving-video',{first:row.first,firstMs:row.first?.at-clickAt});}
    delete row.first;
    if(playAt<now&&prev&&row.t===prev.t&&row.h&&!(prev.paused&&row.paused))frozen++;
    stalls+=row.events?.filter(([name])=>name==='waiting'&&playAt<now).length||0;
    log('watch',row); samples.push({...row,at:now});
  }
  await sample();
  monitor=setInterval(()=>sample().catch(()=>log('monitor-unavailable')),2000);
  const unlock=async()=>{
    const allow=button('فعال کردن پخش روی این دستگاه');
    if(await allow.isVisible()){log('user-play');await allow.click();return true;}
  };
  step='start';
  let recover=0, clickedAt=Date.now();
  const recoverPlay=async()=>{
    if(await unlock())return;
    if(resume)return;
    const failed=await loc('.video-recovery').isVisible();
    if((failed||(!Number.isFinite(playAt)&&Date.now()-clickedAt>30000)) && recover<2) {
      log(failed?'visible-playback-error':'no-moving-frames',{recover});
      recover++;
      if(failed&&Date.now()-clickedAt<30000&&recover===1)await loc('.video-recovery').getByRole('button',{name:'تلاش دوباره',exact:true}).click();
      else if(failed) {
        await button('انتخاب نسخهٔ دیگر').click();
        const sources=loc('.catalog-source-name[aria-pressed=false]');
        await sources.first().waitFor({timeout:40000});
        const alt=sources.filter({hasText:/ccloud/i});
        await (await alt.count()?alt:sources).first().click();
        log('alternate-source',await sourceMeta());
        await play.click();
      } else if(recover===1)await button('همگام‌سازی').click();
      clickedAt=Date.now();
      await sleep(1500);
    }
  };
  check(await until(async()=>{await recoverPlay();return Number.isFinite(playAt);},95000),'no-video');
  step='subtitle';
  const subtitle=async()=>{
    await loc('.player').hover();
    await button('زیرنویس').click();
    const dialog=loc('.caption-dialog[open]');
    const input=dialog.getByRole('searchbox').first();
    if((await input.inputValue()).toLowerCase()!=='silicon valley')await input.fill('Silicon Valley');
    if(!(await dialog.locator('.caption-episode').isVisible()))await dialog.getByRole('button',{name:'سریال',exact:true}).click();
    for(const field of ['فصل','قسمت']) {
      const el=dialog.getByLabel(field,{exact:true});
      if(await el.inputValue()!=='1')await el.fill('1');
    }
    const titles=dialog.locator('.caption-title strong');
    await titles.first().waitFor({timeout:30000});
    const exact=/^silicon valley\s*(?:[-–]\s*)?(?:first season|season 1|\(2014\))/i;
    const match=titles.filter({hasText:exact});
    log('subtitle-ranking',{titles:await titles.count(),firstCorrect:exact.test(await titles.first().innerText())});
    await match.first().click();
    const releases=dialog.locator('.caption-version');
    await releases.first().waitFor({timeout:30000});
    const episode=releases.filter({hasText:/S0?1E0?1|همین قسمت/i});
    log('subtitle-options',{total:await releases.count(),episodes:await episode.count()});
    const submit=dialog.locator('footer .primary');
    for(let i=0;i<Math.min(2,await episode.count());i++){
      await episode.nth(i).click();
      await submit.click();
      await until(async()=>!(await dialog.isVisible())||await dialog.locator('[role="alert"]').isVisible(),26000);
      if(!(await dialog.isVisible())){subsAt=Date.now();log('subtitle-enabled',{option:i});return;}
      log('subtitle-retry',{option:i});
    }
    throw Error('no matching subtitle');
  };
  try {if(!resume)await subtitle();}
  catch(e) {log('subtitle-failed',{type:e.name});if(await loc('.caption-dialog[open]').isVisible())await page.keyboard.press('Escape');}
  step='watch';
  let jumped=false,seekRequestTime;
  while(Date.now()<Math.max(playAt+(resume?38000:75000),Number.isFinite(subsAt)?subsAt+26000:0)){
    await recoverPlay();
    if(!resume&&!jumped && Date.now()>=playAt+45000) {
      await loc('.player').hover();
      seekRequestTime=await page.evaluate(()=>performance.now());
      await page.keyboard.press('ArrowRight'); jumped=true;
      log('seek-forward-10',{from:samples.at(-1)?.t});
    }
    await sleep(600);
  }
  clearInterval(monitor); await sample();
  const after=samples.filter(s=>s.at>=(resume?playAt:subsAt));
  const waits=[];
  let waitingAt=null;
  for(const [name,ts] of samples.flatMap(s=>s.events??[])){
    if(name==='waiting')waitingAt??=ts;
    if(name==='playing'&&waitingAt!==null) {
      waits.push({durationMs:ts-waitingAt,manual:waitingAt>=seekRequestTime&&waitingAt<=seekRequestTime+1500});
      waitingAt=null;
    }
  }
  const disruptive=waits.filter(x=>!x.manual&&x.durationMs>=500);
  log('waits',{waits,disruptive:disruptive.length,pending:waitingAt!==null});
  const result={duration:Math.round((Date.now()-playAt)/1000),finalTime:samples.at(-1).t,stalls,frozen,
    seeked:jumped,recover,errors,subtitlesApplied:Number.isFinite(subsAt),persianSamples:after.filter(s=>s.persian).length,
    frames:samples.at(-1).frames,presented:samples.at(-1).presented,http:counts};
  log('result',result);
  const continuous=result.presented>=20*(resume?38:70)&&result.frozen<=2&&result.stalls<=3&&playAt-clickAt<15000
    &&disruptive.length===0&&waitingAt===null;
  const passed=continuous&&(resume||result.persianSamples>0)&&result.frames>0&&result.finalTime>=(resume?35:70)&&!errors&&!samples.at(-1)?.error;
  log('verdict',{passed,continuous});
  if(!passed)process.exitCode=2;
  await loc('.toolbar-profile').click();
  await loc('.room-menu-panel').getByRole('button',{name:'خروج از اتاق'}).click();
  await sleep(500);
} catch(e) {
  log('failure',{step,type:e.name});process.exitCode=1;
} finally {
  clearInterval(monitor);
  await browser?.close();
}
