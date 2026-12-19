const {chromium}=await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';
import {randomBytes} from 'node:crypto';
import {spawn,execFileSync} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const mode=process.argv[2]||'stress';
assert.ok(['native','nativeRelay','stress','movies','relay'].includes(mode));
const relay=mode.toLowerCase().includes('relay');
if (relay && !(process.env.VOICE_TURN_URLS && process.env.VOICE_TURN_SECRET)) {
  throw Error('Relay tests need a test TURN server. See docs/TESTING.md.');
}
const passwords={presenter:randomBytes(20).toString('hex'),viewer:randomBytes(20).toString('hex')};
const dir=await mkdtemp(join(tmpdir(),'watch-display-'));
let app,root;

// Always create a disposable SQLite installation. Never sign into an existing room.
async function startRoom(){
  const server=createServer().listen(0,'127.0.0.1');
  await once(server,'listening');
  const port=server.address().port;
  await new Promise(resolve=>server.close(resolve));
  const origin='http://127.0.0.1:'+port;
  root=origin+'/watch/';
  const env={
    PATH:process.env.PATH,HOST:'127.0.0.1',PORT:String(port),PUBLIC_ORIGIN:origin,
    WATCH_DB:'sqlite',WATCH_SQLITE_FILE:join(dir,'room.sqlite'),WATCH_HISTORY_DIR:dir
  };
  if(relay){
    env.VOICE_TURN_URLS=process.env.VOICE_TURN_URLS;
    env.VOICE_TURN_SECRET=process.env.VOICE_TURN_SECRET;
  }
  execFileSync(process.execPath,['backend/dist/cli.js','bootstrap','presenter','Host'],
    {env,input:passwords.presenter+'\n'});
  app=spawn(process.execPath,['backend/dist/main.js'],{env,stdio:['ignore','ignore','inherit']});
  for(let i=0;i<100;i++){
    if(app.exitCode!=null) throw Error('Test server exited');
    if(await fetch(root+'api/health').then(r=>r.ok,()=>false))break;
    await wait(100);
  }
  const headers={'Content-Type':'application/json',Origin:origin};
  const post=(path,data)=>fetch(root+'api/'+path,{method:'POST',headers,body:JSON.stringify(data)});
  const login=await post('login',{username:'presenter',password:passwords.presenter});
  assert.equal(login.status,200);
  headers.Cookie=login.headers.get('set-cookie').split(';')[0];
  const created=await post('admin/users',{username:'viewer',displayName:'Guest',password:passwords.viewer});
  assert.equal(created.status,201);
  await post('logout',{});
}
const args=['--no-first-run','--disable-extensions','--disable-dev-shm-usage','--disable-background-networking','--disable-background-timer-throttling','--disable-renderer-backgrounding','--disable-backgrounding-occluded-windows'];
const launched=[];
const log=(...s)=>console.log(new Date().toISOString().slice(11,19),...s);
const issues=[];
async function launch(host) {
  const b=await chromium.launch({
    ...(host && mode.startsWith('native')?{ignoreDefaultArgs:['--mute-audio'],env:{...process.env,PULSE_SERVER:'unix:'+join(dir,'silent-output')}}:{}),
    executablePath:process.env.CHROME_PATH||'/opt/google/chrome/chrome',headless:true,
    args:[...args,...(host&&mode.startsWith('native')?['--alsa-output-device=invalid_wt_headless','--enable-usermedia-screen-capturing','--auto-select-tab-capture-source-by-title=Signal Demo Video']:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream'])]});
  launched.push(b);
  const c=await b.newContext({viewport:host?{width:1440,height:900}:{width:844,height:390},hasTouch:!host,isMobile:!host,permissions:mode==='stress'?['microphone']:[]});
  if(host&&mode.startsWith('native')){
    const source=await c.newPage();
    await source.route('**/signal-demo',r=>r.fulfill({contentType:'text/html',body:`<!doctype html><title>Signal Demo Video</title><style>body{margin:0;background:#0a1a2a}canvas{width:100%;height:100vh}</style><canvas width="960" height="540"></canvas>`}));
    await source.goto(root+'signal-demo');
    await source.evaluate(()=>window.generator=true);
    await source.mouse.click(15,15);await source.evaluate(pattern);
    await wait(500);log('tone',await source.evaluate(()=>[fixtureAudio.audio.state,fixtureAudio.audio.currentTime]));
  }
  const p=await c.newPage();p.setDefaultTimeout(25000);
  p.on('pageerror',e=>{issues.push(e.message);log('error',e.message.slice(0,120))});
  p.on('response',r=>{if(r.status()>=400 && !r.url().includes('/catalog/'))log('HTTP',r.status(),new URL(r.url()).pathname.slice(0,65))});
  p.on('console',m=>{if(m.text().startsWith('fixture:'))log(m.text().slice(0,140))});
  await p.addInitScript(({host,mode})=>{
    const rtc=window.RTCPeerConnection;
    window.rtc=[];
    window.RTCPeerConnection=class extends rtc{constructor(conf){super(mode.toLowerCase().includes('relay')?{...conf,iceTransportPolicy:'relay'}:conf);window.rtc.push(this);
        this.addEventListener('icecandidate',e=>{if(e.candidate?.type==='relay')console.log('fixture:relay ready')});
        this.addEventListener('connectionstatechange',()=>console.log('fixture:state '+this.connectionState));
      }};
    if(host){
      window.tracks=[];
      const capture=navigator.mediaDevices.getDisplayMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getDisplayMedia=async (opts)=>{
        try{
          const stream=await(mode.startsWith('native')?capture(opts):window.fixture());
          console.log('fixture:tracks '+stream.getTracks().map(t=>t.kind+'/'+(t.getSettings().displaySurface||'-')).join(','));
          if(stream.getAudioTracks().length){
            const ac=new AudioContext(),an=ac.createAnalyser();
            ac.createMediaStreamSource(stream).connect(an);ac.resume();
            window.toneAnalyser={ac,an};
          }
          window.tracks.push(...stream.getTracks());return stream;
        }catch(e){console.log('fixture:'+e.name+' '+e.message);throw e}
      }
    }
  },{host,mode});
  // The fake MP4 lives inside the browser only. The server cannot transcode fixture.example.
  if(mode==='movies')await p.addInitScript(()=>localStorage.setItem('watch:movie-quality','original'));
  await p.route('**/watch/api/catalog/**',route=>route.fulfill({status:200,json:{items:[]}}));
  await p.goto(root,{waitUntil:'domcontentloaded'});
  const name=host?'presenter':'viewer';
  await p.locator('#room-username').fill(name);
  await p.locator('#room-password').fill(passwords[name]);
  await p.locator('.login-box button[type="submit"]').click();
  await p.locator('.room .player').waitFor();
  await p.waitForFunction(()=>document.querySelector('.connection.online,.cinema-layout .player')!==null);
  if(host&&!mode.startsWith('native'))await p.evaluate(pattern);
  log('login',name);
  return p;
}
function pattern() {
  const canvas=document.querySelector('canvas')||document.createElement('canvas');
  canvas.width=960;canvas.height=540;
  const g=canvas.getContext('2d');let n=0;
  setInterval(()=>{
    ++n;
    g.fillStyle='#0b1a2c';g.fillRect(0,0,960,540);
    for(let i=0;i<6;i++) {g.fillStyle=['#7ddac7','#ffab69','#3465a3','#faca76','#d76550','#6288a6'][i];g.fillRect(65+140*i,150,124,165+55*Math.sin(i+0.12*n))}
    g.fillStyle='#fff7ec';g.font='600 42px sans-serif';g.fillText('Cinema     /     Screen test',64,95);
    g.font='32px monospace';g.fillText('Frame   '+String(n).padStart(6,'0'),66,451);
    g.fillStyle='#7ddac7';g.fillRect(66,486,Math.max(3,(n*8)%830),6);
  },40);
  const audio=new AudioContext(),oscillator=audio.createOscillator(),gain=audio.createGain();gain.gain.value=.18;
  oscillator.frequency.value=523;oscillator.connect(gain);oscillator.start();audio.resume();
  window.fixtureAudio={audio,oscillator,gain};
  if(window.generator)gain.connect(audio.destination);
  window.fixture=()=>{
    if(window.cancelTest)throw new DOMException('cancelled','NotAllowedError');
    const stream=canvas.captureStream(25);
    if(!window.silent){
      const dst=audio.createMediaStreamDestination();gain.connect(dst);stream.addTrack(dst.stream.getAudioTracks()[0]);
    }
    return stream;
  };
}
async function inspect(p) {
  return p.evaluate(async()=>{
    const v=document.querySelector('.viewport video');
    const rows=[];
    for (const pc of window.rtc) {
      if(pc.connectionState==='closed')continue;
      for(const report of (await pc.getStats()).values()){
        if(report.type==='inbound-rtp') rows.push([report.kind,report.packetsReceived,report.framesDecoded,report.totalAudioEnergy]);
      }
    }
    return {size:v?.videoWidth,frames:v?.getVideoPlaybackQuality()?.totalVideoFrames,time:v?.currentTime,paused:v?.paused,muted:v?.muted,rows,tracks:v?.srcObject?.getTracks().map(t=>t.kind+':'+t.readyState)};
  });
}
async function start(p,withAudio=true,observer=null) {
  await p.locator('.room-header-actions .display-trigger').click();
  await p.locator('.display-picker .primary').click();
  await p.locator('.display-preview video').waitFor({timeout:18000});
  if(withAudio)await p.waitForFunction(()=>document.querySelector('.display-meter small')?.textContent==='صدا دریافت می‌شود',null,{timeout:7500});
  if(mode.startsWith('native'))await wait(400);
  if(observer){
    await wait(750);
    assert.equal(await observer.locator('.viewport video').count(),0);
    assert.equal(await observer.evaluate(()=>window.rtc.length),0);
    log('PASS preview private');
  }
  const sound=await p.locator('.display-audio').getAttribute('data-sound');
  log('audio detection',sound);
  assert.equal(sound,String(withAudio));
  await p.locator('.display-picker .primary').click();
  await p.locator('.display-trigger.is-sharing').first().waitFor();
}
async function received(p) {
  await p.waitForFunction(()=>document.querySelector('.viewport video')?.videoWidth>0,{},{timeout:27000});
  const first=await inspect(p);
  const detected=await p.evaluate(async()=>{
    const audio = new AudioContext();
    const media=document.querySelector('.viewport video').srcObject;
    const an=audio.createAnalyser();
    an.fftSize=4096;
    const input=audio.createMediaStreamSource(media);
    input.connect(an);
    await audio.resume();await new Promise(r=>setTimeout(r,500));
    const data=new Uint8Array(an.frequencyBinCount);an.getByteFrequencyData(data);await audio.close();
    return [Math.max(...data),data.indexOf(Math.max(...data))*audio.sampleRate/an.fftSize];
  });log('decoded tone',detected);
  assert.ok(detected[0]>80 && Math.abs(detected[1]-523)<20);
  await wait(2300);
  const last=await inspect(p);log('receiver',JSON.stringify(last));
  assert.ok(last.frames>first.frames+5 && last.time>first.time+0.6 && !last.paused);
  assert.ok(last.rows.some(r=>r[0]==='video' && r[2]>5));
  assert.ok(last.rows.some(r=>r[0]==='audio' && r[3]>.0001));
  assert.ok(!last.muted);
}
async function keyboard(a,b) {
  await b.keyboard.press('f');
  await b.locator('.player[data-immersive=true]').waitFor();
  if(!await b.locator('.mobile-player-navigation').isVisible())await b.locator('.viewport video').tap();
  await b.locator('.mobile-player-navigation button').filter({hasText:'چت'}).tap();
  const field=b.locator('.mobile-room-sheet textarea');
  await field.fill('تصویر و صدا رسید');
  for(const height of [190,148,118]){
    await b.evaluate(height=>{
      Object.defineProperty(visualViewport,'height',{value:height,configurable:true});
      visualViewport.dispatchEvent(new Event('resize'));
    },height);
    await wait(380);
    const geo=await b.evaluate(()=>{
      const pos=sel=>{const el=document.querySelector('.mobile-room-sheet '+sel);const r=el.getBoundingClientRect();return [r.y,r.bottom,r.height,el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))]};
      return {field:pos('textarea'),send:pos('.send-message'),hist:pos('.chat-history'),nav:pos('.mobile-navigation')};
    });
    log('keyboard',height,geo);
    assert.ok(geo.field[0]>=0 && geo.field[1]<=height && geo.field[2]>=40 && geo.field[3]);
    assert.ok(geo.send[0]>=0 && geo.send[1]<=height && geo.send[2]>=40 && geo.send[3]);
  }
  await b.locator('.mobile-room-sheet .send-message').tap();
  await a.locator('.chat-column .chat-message').filter({hasText:'تصویر و صدا رسید'}).first().waitFor();
  await b.evaluate(()=>{delete visualViewport.height;visualViewport.dispatchEvent(new Event('resize'))});
  await b.locator('.mobile-sheet-header button').click();
  await b.keyboard.press('f');await b.locator('.player[data-immersive=false]').waitFor();
  for(const width of [320,375,768]){
    await b.setViewportSize({width,height:780});await wait(300);
    const bounds=await b.evaluate(()=>[innerWidth,document.body.scrollWidth,document.querySelector('.room-options').getBoundingClientRect().right]);
    log('layout',width,bounds);
    assert.ok(bounds[1]<=bounds[0]+1 && bounds[2]<=bounds[0]+1);
  }
  log('PASS keyboard');
}
const voiceCount=p=>p.evaluate(async()=>{
  let n=0;
  for(const rtc of window.rtc){
    if(rtc.connectionState!=='connected'||rtc.getReceivers().some(r=>r.track.kind==='video')||rtc.getSenders().some(s=>s.track?.kind==='video'))continue;
    for(const entry of (await rtc.getStats()).values())if(entry.type==='inbound-rtp' && entry.kind==='audio')n+=entry.packetsReceived;
  }
  return n;
});
async function extra(a,b) {
  await keyboard(a,b);
  await b.locator('.film-actions button').first().click();
  await wait(1400);await received(b);
  log('PASS reconnect');
  await a.evaluate(()=>window.tracks.find(t=>t.kind==='video'&&t.readyState==='live').dispatchEvent(new Event('ended')));
  await b.locator('.player[data-source=empty]').waitFor();
  await a.waitForFunction(()=>window.tracks.every(t=>t.readyState==='ended'));
  await a.evaluate(()=>window.cancelTest=true);
  await a.locator('.room-header-actions .display-trigger').click();await a.locator('.display-picker .primary').click();
  await a.locator('.display-picker [role=alert]').waitFor();
  await a.locator('.display-picker header button').click();
  assert.equal(await b.locator('.player').getAttribute('data-source'),'empty');
  await a.evaluate(()=>{window.cancelTest=false;window.silent=true});
  await start(a,false);
  await b.waitForFunction(()=>document.querySelector('.viewport video')?.videoWidth);
  assert.equal((await inspect(b)).tracks.length,1);
  await a.locator('.room-header-actions .display-trigger').click();
  await b.locator('.player[data-source=empty]').waitFor();
  log('PASS cancel, system stop, video only');
  await a.evaluate(()=>window.silent=false);
  for(const p of [a,b])await p.locator('.chat-column .voice-actions button').first().click();
  const deadline=Date.now()+20000;
  let counts;
  do{
    await wait(500);
    counts=await Promise.all([a,b].map(voiceCount));
  }while(counts.some(n=>n<25)&&Date.now()<deadline);
  assert.ok(counts.every(n=>n>=25),'voice needs to be flowing before sharing');
  log('voice packets before',counts);
  await start(a);await received(b);
  const during=await Promise.all([a,b].map(voiceCount));
  log('voice packets during',during);
  assert.ok(during.every((n,i)=>n>counts[i]+20));
  await a.locator('.room-header-actions .display-trigger').click();
  await b.locator('.player[data-source=empty]').waitFor();
  await wait(1000);
  const after=await Promise.all([a,b].map(voiceCount));
  log('voice packets after',after);
  assert.ok(after.every((value,i)=>value>during[i]+10));
  await start(a);await received(b);await a.close();
  await b.locator('.player[data-source=empty]').waitFor();
  assert.equal(await b.locator('video').count(),0);
  log('PASS voice, presenter exit');
}

async function movies(a,b) {
  const file=join(dir,'movie.mp4');
  execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=size=480x270:rate=25',
    '-f','lavfi','-i','sine=frequency=440:sample_rate=48000','-t','25','-c:v','libx264',
    '-pix_fmt','yuv420p','-movflags','+faststart','-c:a','aac',file]);
  const film=readFileSync(file);
  for(const p of [a,b])await p.route('https://fixture.example/**',async route=>{
    const range=route.request().headers().range;const [,start,end]=range?.match(/bytes=(\d+)-(\d*)/)||[];
    const x=Number(start||0),y=Number(end||film.length-1);
    await route.fulfill({status:range?206:200,body:film.subarray(x,y+1),contentType:'video/mp4',
      headers:{'Accept-Ranges':'bytes','Access-Control-Allow-Origin':'*',...(range?{'Content-Range':'bytes '+x+'-'+y+'/'+film.length}:{})}});
  });
  async function setFilm(page,n){
    await page.locator('.room-options summary').click();
    await page.locator('.room-options button').filter({hasText:'انتخاب فایل یا لینک'}).click();
    await page.locator('.source-dialog input[type=url]').fill('https://fixture.example/demo-'+n+'.mp4');
    await page.locator('.source-dialog button[type=submit]').click();
    await Promise.all([a,b].map(p=>p.waitForFunction(n=>{
      const v=document.querySelector('.viewport video');
      return v?.currentSrc.includes('demo-'+n) && v.readyState>=2 && v.videoWidth;
    },n)));
  }
  await setFilm(a,1);
  await a.locator('.viewport video').click();
  await a.keyboard.press('k');
  await Promise.all([a,b].map(p=>p.waitForFunction(()=>document.querySelector('.viewport video').currentTime>2)));
  await a.keyboard.press('l');
  await b.waitForFunction(()=>document.querySelector('.viewport video').currentTime>10);
  const position=p=>p.evaluate(()=>document.querySelector('.viewport video').currentTime);
  const old=await position(a);
  await start(a);await received(b);
  await a.locator('.room-header-actions .display-trigger').click();
  await Promise.all([a,b].map(p=>p.waitForFunction(()=>{
    const v=document.querySelector('.viewport video');
    return v?.currentSrc.includes('demo-1') && v.readyState>=2 && v.paused && v.currentTime>10;
  })));
  const resumed=await Promise.all([a,b].map(position));
  log('restored',old,resumed);
  assert.ok(Math.abs(resumed[0]-resumed[1])<.2 && resumed[0]>=old-.5);
  await a.keyboard.press('k');
  await Promise.all([a,b].map(p=>p.waitForFunction(t=>document.querySelector('.viewport video').currentTime>t+1,resumed[0])));
  const continued=await Promise.all([a,b].map(position));
  assert.ok(Math.abs(continued[0]-continued[1])<.6);
  log('PASS resumed playback',continued);
  await start(a);await received(b);
  await setFilm(b,2);
  await a.waitForFunction(()=>window.tracks.every(t=>t.readyState==='ended'));
  await wait(1000);
  assert.equal((await inspect(b)).size,480);
  assert.equal(await a.locator('.viewport video').count(),1);
  log('PASS film share restore, guest switch and cleanup');
}

async function main(){
  const [a,b]=await Promise.all([launch(true),launch(false)]);
  await wait(1000);
  if (mode==='movies'){await movies(a,b);assert.deepEqual(issues,[]);return;}
  await start(a,true,b);await wait(600);
  log('source meter',await a.evaluate(()=>{
    const {ac,an}=toneAnalyser, data=new Uint8Array(an.frequencyBinCount);an.getByteFrequencyData(data);
    return [ac.state,Math.max(...data),data.indexOf(Math.max(...data))*ac.sampleRate/an.fftSize];
  }));
  await received(b);
  assert.equal((await inspect(a)).muted,true);
  if (mode==='stress'){await extra(a,b);assert.deepEqual(issues,[]);return;}
  if (mode.toLowerCase().includes('relay')){await wait(4000);await received(b);}
  if(mode==='nativeRelay'){
    await b.reload({waitUntil:'domcontentloaded'});
    await b.locator('.room .player').waitFor();
    await b.waitForFunction(()=>document.querySelector('.viewport video')?.videoWidth>0||
      document.querySelector('.video-overlay .primary'),null,{timeout:23000});
    const play=b.getByRole('button',{name:'فعال کردن پخش روی این دستگاه'});
    if(await play.isVisible()){await play.click();log('default autoplay: tapped');}
    await b.locator('.viewport video').tap();
    await received(b);
    log('PASS rejoin existing share');
  }
  await a.locator('.room-header-actions .display-trigger').click();
  await b.locator('.player[data-source=empty]').waitFor();
  await a.waitForFunction(()=>window.tracks.every(t=>t.readyState==='ended'));
  assert.deepEqual(issues,[]);
  log('PASS',mode);
}
try {
  await startRoom();
  await main();
} finally {
  await Promise.allSettled(launched.map(browser=>browser.close()));
  if (app && app.exitCode===null && app.signalCode===null) {
    const closed=once(app,'exit');
    app.kill('SIGTERM');
    await closed;
  }
  await rm(dir,{recursive:true,force:true});
}
