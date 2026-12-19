// Offline two-browser regression. Only localhost fixtures are served. See docs/TESTING.md for setup.
import http from 'node:http';
import fs from 'node:fs';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
import express from 'express';
import {Server} from 'socket.io';
import 'reflect-metadata';
import {setTimeout as wait} from 'node:timers/promises';
const voice=process.argv.includes('--voice');
const direct=process.argv.includes('--direct');
const stress=process.argv.includes('--intermittent');
process.env.WATCH_PLAYBACK_STATS='1';
const root='..';
const src=fs.readFileSync(process.env.QA_MOVIE || 'qa-fullhd.mp4');
const app=express(), server=http.createServer(app);
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const base = process.env.PUBLIC_ORIGIN='http://127.0.0.1:'+server.address().port;
const dir=root+'/backend/dist/';
const {Room}=await import(dir+'room.js'),{WatchGateway}=await import(dir+'gateway.js'),{Auth}=await import(dir+'auth.js'),{defaults,publicSettings}=await import(dir+'config.js');
const database={settings:{...defaults,stun:[]}}, auth=new Auth(database),room=new Room(database);
const io=new Server(server,{path:'/watch/socket.io'}), gateway=new WatchGateway(room,auth);
gateway.afterInit(io);
const cmds=[],errors=[];
let lag=100;
const meters=process.argv.includes('--connection');
let heartbeatDelay=160;
const heads=[0,0];
io.on('connection',async socket=>{
  for(const [event,name] of Object.entries({'history:action':'historyRequest','history:progress':'progress','playback:sample':'sample','playback:buffer':'buffer','playback:command':'command','playback:source':'source','chat:send':'chat','voice:join':'joinVoice','voice:leave':'leaveVoice','voice:signal':'signalVoice','voice:mute':'muteVoice','room:heartbeat':'heartbeat','queue:change':'queue'})){
    socket.on(event,async (data,reply)=>{
      if(event==='playback:command') {cmds.push([data.action,data.position,data.version]);await wait(lag);}
      if(event==='playback:buffer') console.log('buffer',data.version,data.status,Math.round(data.ahead*100)/100,data.position);
      const delay=meters && event==='room:heartbeat' && socket.handshake.headers['user-agent'].includes('SlowTest') ? heartbeatDelay : 0;
      if(delay>0) await wait(delay/2);
      const answer=await gateway[name](socket,data);
      if(delay<0) return;
      if(delay>0) await wait(delay/2);
      if(answer?.error) errors.push([event,answer.error]);
      reply?.(answer);
    });
  }
  socket.on('disconnect',()=>gateway.handleDisconnect(socket));
  await gateway.handleConnection(socket);
});


const sharedLink=process.argv.includes('--shared-link');
let fast=false, rate=sharedLink?3900:5600;
let transfers=0;
const available=()=>Math.floor(rate/(sharedLink ? Math.max(1,transfers) : 1));
const bytes=[0,0],requests=[0,0];
// Simulate a browser that can only demux the audio. The conversion
// endpoint still reads the complete A/V fixture from its original source.
const audioOnly=process.argv.includes('--no-picture');
const audio=audioOnly ? fs.readFileSync(process.env.QA_AUDIO) : null;
const origin=http.createServer((req,res)=>{
 if(audioOnly && req.url==='/clip.mp4' && req.headers['user-agent'].includes('SlowTest')) {
   res.writeHead(200,{'Access-Control-Allow-Origin':'*','Content-Type':'video/mp4','Content-Length':audio.length});
   res.end(audio);
   return;
 }
 if(req.url!='/clip.mp4'){res.writeHead(404);res.end();return}
 const j=Number(req.headers['user-agent'].includes('SlowTest'));requests[j]++;
 if(req.method==='HEAD'){
   heads[j]++;
   const headers={'Access-Control-Allow-Origin':'*','Content-Type':'video/mp4'};
   if(!j)headers['Content-Length']=String(src.length);
   res.writeHead(200,headers);res.end();return;
 }
 const match=(req.headers.range||'').match(/^bytes=(\d+)-(\d*)$/);
 let cursor=match?Number(match[1]):0, end=match?.[2]?+match[2]:src.length-1;
 const headers={'Accept-Ranges':'bytes','Content-Type':'video/mp4','Content-Length':end-cursor+1};
 if(match)headers['Content-Range']='bytes '+cursor+'-'+end+'/'+src.length;
 res.writeHead(match?206:200,headers);
 if(j) transfers++;
 const timer=setInterval(()=>{
  const to=Math.min(cursor+((!j||fast)?190000:available()),end+1);
  res.write(src.subarray(cursor,to));bytes[j]+=to-cursor;cursor=to;
  if(cursor>end){clearInterval(timer);res.end()}
 },100);
 res.on('close',()=>{if(j)transfers--;clearInterval(timer)});
});
await new Promise(r=>origin.listen(0,'127.0.0.1',r));
const host='http://127.0.0.1:'+origin.address().port;
const {AdaptiveMedia,QualityController}=await import(dir+'adaptive.js');
class TestMedia extends AdaptiveMedia {input(){return async(start,end,signal)=>({data:src.subarray(start,end+1),size:src.length})}}
const media=new TestMedia(room);
const qc=new QualityController(auth,media), chunks=[[],[]];
let broken=false,delayMaster=0,failChunk=0,masterAttempts=0;
const retryTest=process.argv.includes('--retry');
app.get(['/watch/api/quality/:source/:level/:part','/watch/api/quality/:source/index.m3u8'],(req,res)=>{
 const {source,level,part}=req.params;
 const j=Number(req.headers['user-agent'].includes('SlowTest'));
 const send=res.send.bind(res);
 if(broken&&!j) return res.status(404).end();
 if(j && !level) {
   masterAttempts++;
   if(retryTest && masterAttempts===1) return res.status(404).end();
 }
 if(j && failChunk && part?.endsWith('.ts')) { failChunk--; return res.status(503).end(); }
 res.send=function(data){
   if(!Buffer.isBuffer(data))return send(data);
   chunks[j].push([level,part,data.length]);
   if(process.argv.includes('--recover'))console.log('chunk',j,level,part,data.length,room.currentPosition().toFixed(1));
   if(!j||fast)return send(data);
   res.set('Content-Length',String(data.length));
   transfers++;
   let cursor=0;
   const t=setInterval(()=>{
    let end=Math.min(cursor+available(),data.length);
    res.write(data.subarray(cursor,end));cursor=end;
    if(end===data.length){clearInterval(t);res.end()}
   },100);
   res.on('close',()=>{transfers--;clearInterval(t)});
   return res;
 };
 if (j && delayMaster && !level) return setTimeout(()=>{
   if (!res.destroyed) void qc.master(req,res,source).catch(()=>res.status(500).end());
 },delayMaster);
 (level?qc.fragment(req,res,source,level,part):qc.master(req,res,source)).catch(e=>{
  console.log('response',e.status,e.response?.error);
  res.status(e.status||500).end();
 });
});
app.get('/watch/api/session',(req,res)=>res.json({user:auth.byCookie(req.headers.cookie)?.user,settings:publicSettings(database.settings)}));
app.get('/watch/api/subtitles/search',(_,res)=>res.json({items:[]}));
app.get('/watch/api/voice/ice',(_,res)=>res.json({iceServers:[]}));

const movie={title:'Local sample',kind:'movie',provider:'cinemeta',id:'tt1234567',imdbId:'tt1234567',year:2020};
app.get(['/watch/api/catalog/ready','/watch/api/catalog/popular','/watch/api/catalog/search'],(req,res)=>res.json({items:[movie]}));
app.get('/watch/api/catalog/play/movie/:id',(req,res)=>res.json({item:movie,sources:[{url:host+'/clip.mp4',label:'Local 1080p'}]}));
app.post('/watch/api/room/leave',(_,res)=>res.end());
app.use('/watch',express.static('frontend/dist'));
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH || '/opt/google/chrome/chrome',headless:true,args:[...(voice?['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']:[]),'--disable-background-networking','--autoplay-policy=no-user-gesture-required','--disable-dev-shm-usage','--disable-extensions']});
const pages=[];
async function run(){
 for(let i=1;i<=2;i++){
  const ctx=await browser.newContext({permissions:voice?['microphone']:[],hasTouch:i===2,viewport:i===1?{width:1024,height:700}:{width:390,height:844},userAgent:i===1?'FastTest':'SlowTest'});
  await ctx.addCookies([{url:base,name:'watch_sid',value:auth.start({id:i,username:'test'+i,displayName:'Test '+i,role:'member'})}]);
  const p=await ctx.newPage();pages.push(p);p.setDefaultTimeout(7500);
  p.on('pageerror',e=>errors.push(e.message));
  // Keep the OS network hint independent of other traffic on the test host.
  // The actual media responses still go through the throttled HTTP handlers.
  await p.addInitScript((slow)=>{
    Object.defineProperty(navigator,'connection',{configurable:true,
      value:{effectiveType:slow?'2g':'4g',downlink:slow?0.35:10,saveData:false}});
  },i===2 && process.argv.includes('--low-hint'));
  if(i===1 && process.argv.includes('--trace-switch')) {
    await p.addInitScript(()=>{
      const create=document.createElement.bind(document);
      document.createElement=(tag,...args)=>{
        const el=create(tag,...args);
        if(tag==='video') {
          const sample=event=>{
            if(el.isConnected || !el.src) return;
            const ranges=Array.from({length:el.buffered.length},(_,i)=>[el.buffered.start(i),el.buffered.end(i)]);
            console.log('pending',event.type,el.readyState,el.seeking,el.currentTime.toFixed(3),
              document.querySelector('video')?.currentTime.toFixed(3),JSON.stringify(ranges));
          };
          for(const name of ['loadedmetadata','seeked','seeking','canplay','waiting','playing']) el.addEventListener(name,sample);
        }
        return el;
      };
    });
    p.on('console',m=>{if(m.text().startsWith('pending '))console.log(m.text())});
  }
  if(voice) await p.addInitScript(()=>{
    window.calls=[];
    window.RTCPeerConnection=class extends RTCPeerConnection {
      constructor(...args){super(...args);window.calls.push(this)}
    };
  });
  await p.addInitScript(()=>{window.lab={waits:0,seek:0,pauses:0};document.addEventListener('pause',()=>window.lab.pauses++,true);document.addEventListener('waiting',()=>window.lab.waits++,true);document.addEventListener('seeking',()=>window.lab.seek++,true)});
  await p.route('**/*',route=>route.request().url().startsWith('http://127.0.0.1:') ? route.continue() : route.abort());
  p.on('console',m=>{if(['warning','error'].includes(m.type()))console.log('chrome',i,m.text().slice(0,160))});
  await p.goto(base+'/watch/');await p.waitForSelector('.connection.online',{state:'attached'});
 }
 const [a,b]=pages;
 if(process.argv.includes('--install-in-room')){
   for(const p of pages) {
     const menu=p.locator('.room-options');
     await menu.locator('summary').click();
     await menu.locator('.install-action').click();
     await p.locator('.install-guide[open]').waitFor();
     await p.getByRole('button',{name:'بستن راهنمای نصب'}).click();
     assert(await p.locator('.connection.online').first().isVisible());
   }
   assert.equal(room.members.size,2);
   console.log('PASS room installation guide');
 }
 const voicePackets=()=>Promise.all(pages.map(p=>p.evaluate(async()=>{
    const pc=window.calls.at(-1),audio=document.querySelector('audio');
    if (window.calls.length!==1 || pc?.connectionState!=='connected' || !audio || audio.paused) return 0;
    return Array.from((await pc.getStats()).values()).find(x=>x.type==='inbound-rtp')?.packetsReceived || 0;
 })));
 let packetCounts;
 if (voice) {
   await Promise.all(pages.map(p=>p.locator('.chat-column .voice-actions button').first().click()));
   await until(async()=>(await voicePackets()).every(x=>x>20));
   packetCounts=await voicePackets();
   console.log('voice before',packetCounts);
 }


 if(direct){
 fast=true;
 await a.getByRole('button',{name:'لینک مستقیم',exact:true}).first().click();
 await a.locator('.source-dialog input[name=url]').fill(host+'/clip.mp4');
 await a.locator('.source-dialog .source-actions .primary').click();
 }else{
 await a.locator('.empty-catalog, .toolbar-add:not(.invite)').first().click();
 await a.locator('.catalog-card').first().click();
 await a.locator('.catalog-source-actions .primary').click();
 }
 const check=async()=>Promise.all(pages.map(p=>p.evaluate(()=>{
  const v=document.querySelector('video');if(!v)return {h:0,ready:0,paused:true};return {s:+v.currentTime.toFixed(2),r:v.playbackRate,h:v.videoHeight,paused:v.paused,ready:v.readyState,buff:+(Array.from({length:v.buffered.length},(_,i)=>v.buffered.start(i)<=v.currentTime+0.08 && v.buffered.end(i)>=v.currentTime?v.buffered.end(i)-v.currentTime:0).find(a=>a>0)||0).toFixed(2),...window.lab}
 })));
 const sample=async(label='')=>{let players=await check();console.log(label,JSON.stringify({clock:+room.currentPosition().toFixed(2),waiting:room.playback.waiting,players}));return players}
 async function until(fn,seconds=13) {for(let j=0;j<seconds*5;j++){if(await fn())return;await wait(200)}throw Error("timeout: "+fn)}
 const running=()=>!room.playback.waiting&&!room.playback.paused;
 const synced=async()=>{let [x,y]=await sample('sync');assert.ok(x.h===1080&&[144,240].includes(y.h)&&!x.paused&&!y.paused&&Math.abs(x.s-y.s)<0.6);return Math.abs(x.s-y.s)};
 const press=async(p,key)=>{await p.locator('.player').focus();await p.keyboard.press(key);await wait(420)};
 const menu=async p=>{
   const trigger=p.locator('.bitrate-trigger');
   if(p===b){
     const hidden=async()=>await p.locator('.player').getAttribute('data-controls')==='hidden';
     if(await hidden())await p.locator('video').tap();
     try { await trigger.tap({timeout:1700}); }
     catch(error) {
       // The 3.2s inactivity timer can fire between checking and tapping.
       if(!await hidden() || await p.locator('.bitrate-dialog').isVisible()) throw error;
       await p.locator('video').tap();
       await trigger.tap();
     }
   }else{
     await p.locator('.player').hover();
     await trigger.click();
   }
 };
 const choose=async(p,v)=>{await menu(p);await p.locator('.quality-row[data-value="'+v+'"]').click()};
 await until(()=>room.source);
 console.log('source',room.source.format,Boolean(room.source.details));
 if(audioOnly) {
   if(room.playback.paused) { await press(a,'k'); await until(running,18); }
   await until(async()=>{const [x,y]=await check();return x.h===1080 && y.h>0 && y.h<=720 && !y.paused && y.s>1;},22);
   const [x,y]=await sample('recovered missing picture');
   assert.ok(chunks[1].length && Math.abs(x.s-y.s)<0.6 && !errors.length);
   await press(a,'k');
   await until(async()=>room.playback.paused && (await check()).every(p=>p.paused));
   await press(b,'s');
   await b.locator('.caption-tabs button').last().click();
   await b.locator('.caption-upload input').setInputFiles({name:'offset.srt',mimeType:'text/plain',
     buffer:Buffer.from('1\n  ۰۰:۰۰:۰۰,۰۰۰ --> ۰۰:۰۰:۵۰,۰۰۰ \n<font color="red">سلام ۱۲۳</font>\n')});
   const line=b.locator('.subtitle-layer').getByText('سلام ۱۲۳');
   await line.waitFor();
   const v=room.playback.version;
   const paused=(await check())[1].s;
   for(let i=0;i<Math.floor(paused*2)+1;i++)await press(b,'h');
   assert(!await line.isVisible());
   await press(b,'g');
   await line.waitFor();
   await press(b,'s');
   await b.locator('.caption-reset').click();
   await b.keyboard.press('Escape');
   await line.waitFor();
   assert.equal(room.playback.version,v);
   assert.ok(!errors.length);
   console.log('PASS audio-only fallback, Persian timing and local adjustment');
   return;
 }
 if(direct){
 await until(async()=>(await check()).every(x=>x.h===1080));
 if(process.argv.includes('--history')) {
   await press(a,'k');
   await until(running);
   await until(async()=>(await check()).every(x=>x.s>2));
   await press(a,'ArrowRight');
   await until(async()=>running() && (await check()).every(x=>x.s>13 && !x.paused));
   await wait(5500);
   await press(a,'k');
   const oldId=room.source.id;
   const open=async p=>{await p.locator('.open-history').click();await p.locator('.watch-history').waitFor()};
   await open(b);
   const item=b.locator('.history-resume').first();
   await item.waitFor();
   const pos=await b.locator('.history-copy progress').evaluate(el=>el.value);
   assert.ok(pos>10&&pos<=room.currentPosition()+0.5);
   for(const width of [320,390,844]){
     await b.setViewportSize({width,height:width===844?390:844});
     assert(await b.evaluate(()=>['.watch-history','.history-item','.cinema-toolbar'].every(s=>{
       const el=document.querySelector(s);return el.scrollWidth-el.clientWidth<2})));
     if(process.env.QA_SHOTS)await b.screenshot({path:process.env.QA_SHOTS+'/history-'+width+'.png'});
   }
   await b.setViewportSize({width:390,height:844});
   await item.click();
   await until(async()=>running() && room.source.id!==oldId && (await check()).every(x=>x.s>=pos-0.25 && x.h>0));
   await sample('history resumed');
   await open(a);
   await a.locator('.history-tools [title="پخش از ابتدا"]').click();
   await until(async()=>running()&&(await check()).every(x=>x.s<5&&!x.paused));
   await open(b);
   await b.locator('.history-tools [title="حذف از تاریخچه"]').click();
   await b.locator('.history-confirm button').last().click();
   await b.locator('.history-empty').waitFor();
   await wait(5200);
   await open(a);
   await a.locator('.history-empty').waitFor();
   assert.deepEqual(errors,[]);
   console.log('PASS history resume, restart and removal across members');
   return;
 }
 if(process.argv.includes('--timeline')) {
   const dir=process.env.QA_SHOTS;
   const shot=async(p,name)=>{if(dir)await p.locator('.player').screenshot({path:dir+'/'+name+'.png',animations:'disabled'})};
   const inspect=async p=>p.evaluate(()=>{
     const seek=document.querySelector('.seek'), video=document.querySelector('video');
     const rail=document.querySelector('.timeline-rail'), badge=document.querySelector('.timeline-ahead');
     const pos=+seek.value, spans=Array.from({length:video.buffered.length},(_,i)=>[video.buffered.start(i),video.buffered.end(i)]);
     // The AAC fixture may begin one 1024-sample frame after video zero.
     // Check against its known lead-in separately from later actual gaps.
     const startTime=pos===0 && spans[0]?.[0]<=1024/48000+1e-5 ? spans[0][0] : pos;
     const end=spans.find(([s,e])=>s<=startTime&&startTime<e)?.[1]??pos;
     const ahead=Math.floor(Math.min(end,video.duration)-pos);
     const control=document.querySelector('.controls-line');
     const box=rail.getBoundingClientRect(),input=seek.getBoundingClientRect();
     const diff=badge.getBoundingClientRect().left-document.querySelector('.timecode').getBoundingClientRect().right;
     return {pos,current:video.currentTime,ahead,shown:Number(seek.dataset.ahead),badge:badge.textContent,spans,paint:getComputedStyle(rail).backgroundImage,
       text:seek.getAttribute('aria-valuetext'),over:control.scrollWidth-control.clientWidth,gap:diff,
       centered:Math.abs(box.left+box.right-input.left-input.right)<1};
   });
   const validate=stats=>{
     assert(Math.abs(stats.ahead-stats.shown)<=1,JSON.stringify(stats));
     assert(stats.paint.includes('101, 239, 207'),stats.paint);
     assert(stats.badge.length>0 && Math.abs(stats.shown-stats.ahead)<=1);
     assert.ok(stats.text.includes('آمادهٔ پخش'));
     assert.ok(stats.centered&&stats.over<=1&&stats.gap>0,JSON.stringify(stats));
   };
   await until(async()=> (await check()).every(v=>v.buff>7));
   for(const p of pages) {
     await p.locator('.player').hover();
     const r=await inspect(p);validate(r);
     console.log('direct buffer',r.shown,r.badge);
     await shot(p,p===a?'desktop':'mobile');
   }
   await choose(b,240);
   await until(async()=>{ const v=(await check())[1];return v.h===240 && v.buff>16; },25);
   await b.locator('.player').hover();
   await b.locator('.seek').focus();
   validate(await inspect(b));
   await shot(b,'light');
   const version=room.playback.version;
   // A 2h VOD with discontinuous buffered islands and a gap after a seek.
   // Only the media getters are emulated. The actual React controls render.
   await b.evaluate(()=>{
     const video=document.querySelector('video');
     const spans=[[0,95],[1800,1830],[3590,3630],[5200,5520]];
     Object.defineProperties(video,{
       buffered:{configurable:true,value:{length:spans.length,start:i=>spans[i][0],end:i=>spans[i][1]}},
       duration:{configurable:true,value:7200},
       currentTime:{configurable:true,value:3600}
     });
     video.dispatchEvent(new Event('progress'));
   });
   await until(async()=>await b.locator('.timeline-ahead').innerText()==='00:30');
   // A native read can advance between progress events. Once notified the
   // control should show the new range and badge even on a paused frame.
   const updates=await b.evaluate(async()=>{
     const video=document.querySelector('video');
     const results=[];
     for(const duration of [6,8,30]){
       const spans=[[0,95],[1800,1830],[3590,3600+duration],[5200,5520]];
       Object.defineProperty(video,'buffered',{configurable:true,value:{length:spans.length,start:i=>spans[i][0],end:i=>spans[i][1]}});
       const at=performance.now();
       video.dispatchEvent(new Event('progress'));
       while(+document.querySelector('.seek').dataset.ahead!==duration && performance.now()-at<500){
         await new Promise(resolve=>requestAnimationFrame(resolve));
       }
       results.push([duration,+document.querySelector('.seek').dataset.ahead,Math.round(performance.now()-at)]);
     }
     return results;
   });
   console.log('buffer progress [actual, shown, delay ms]',updates);
   assert(updates.every(([expected,shown,ms])=>expected===shown && ms<500));
   for(const width of [320,375,390,540,840]) {
      await b.setViewportSize({width,height:820});await b.locator('.player').hover();
      const r=await inspect(b); validate(r);
      assert.equal(r.shown,30);assert(r.paint.includes('50.4167%'));
      if(width===320||width===390)await shot(b,'long-'+width);
   }
   await b.setViewportSize({width:390,height:844});
   for(const [pos,seconds] of [[4000,0],[1810,20],[5200,320]]) {
      await b.locator('.seek').evaluate((el,pos)=>{
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,String(pos));
        el.dispatchEvent(new Event('input',{bubbles:true}));
      },pos);
      await until(async()=>+(await b.locator('.seek').getAttribute('data-ahead'))===seconds,4);
      validate(await inspect(b));
   }
   await b.locator('.seek').dispatchEvent('pointercancel',{pointerType:'touch'});
   await until(async()=>+(await b.locator('.seek').inputValue())===3600,4);
   assert.equal((await inspect(b)).badge,'00:30');
   await b.evaluate(()=>{
     const video=document.querySelector('video');delete video.buffered;delete video.duration;delete video.currentTime;
     document.querySelector('.seek').blur(); video.dispatchEvent(new Event('progress'));
   });
   assert.equal(room.playback.version,version);assert.equal(cmds.length,0);
   await press(a,'k');await until(running);
   await until(async()=>(await check()).every(v=>!v.paused&&v.s>2&&v.ready>=3));
   await press(a,'ArrowRight');
   await until(async()=>(await check()).every(v=>!v.paused&&v.s>11&&v.ready>=3));
   await until(async()=>{const [x,y]=await check();return Math.abs(x.s-y.s)<.6});
   await wait(500);
   for(const p of pages) {
     await p.locator('.player').hover();
     const r=await inspect(p);validate(r);
     assert(Math.abs(r.pos-r.current)<.5 && r.shown>0,JSON.stringify(r));
   }
   await shot(b,'playing');
   await press(b,'f');await b.locator('.player[data-immersive=true]').waitFor();
   await b.setViewportSize({width:844,height:390});await b.locator('.player').hover();
   validate(await inspect(b));await shot(b,'fullscreen');
   await sample('after seek');
   assert.equal(errors.length,0);
   assert.deepEqual(cmds.map(row=>row[0]),['play','seek']);
   await a.locator('.player').hover();
   const box=await a.locator('.seek').boundingBox();
   const y=box.y+box.height/2;
   await a.mouse.move(box.x+box.width*.15,y);await a.mouse.down();
   await a.mouse.move(box.x+box.width*.46,y,{steps:10});
   assert.equal(cmds.length,2);
   await a.mouse.up();
   await until(async()=>(await check()).every(v=>v.s>55&&v.ready>=3&&!v.paused),20);
   assert.deepEqual(cmds.map(row=>row[0]),['play','seek','seek']);
   await until(async()=>{const [x,y]=await check();return Math.abs(x.s-y.s)<.6});
   await sample('after drag');assert.equal(errors.length,0);
   console.log('PASS timeline');return;
 }
 if(meters) {
   const ping=p=>p.locator('.net-meter .room-ping');
   const speed=p=>p.locator('.net-meter .movie-speed');
   const kind=async p=>speed(p).getAttribute('data-kind');
   const shot=async(p,name)=>{if(process.env.QA_SHOTS)await p.screenshot({path:process.env.QA_SHOTS+'/'+name+'.png'})};
   const meter=async p=>[await ping(p).innerText(), await ping(p).getAttribute('data-bars'), await speed(p).innerText(),await kind(p)];
   await press(a,'k'); await until(running);
   await until(async()=> (await check()).every(x=>x.s>0.3&&x.ready>=3));
   const version=room.playback.version, before=await check();
   await until(async()=>await kind(a)==='estimate' && await kind(b)==='buffer');
   console.log('direct',await meter(a),await meter(b),heads);
   assert.deepEqual(heads,[1,1]);
   assert.ok(parseInt(await ping(b).innerText())>=150);
   await shot(b,'mobile');await shot(a,'desktop');
   const open=async p=>{
     await p.locator('.net-meter').click();
     await p.locator('.net-dialog[open]').waitFor();
   };
   await open(b);
   const read=async()=>b.locator('.net-dialog').innerText();
   assert((await read()).includes('1080p'));
   console.log('details',await read());
   await shot(b,'details');
   await b.keyboard.press('Escape');
   for(const width of [320,360,375,376,390,423,424,480,481,540,541,768,940]){
     await b.setViewportSize({width,height:760});
     const layout=await b.locator('.cinema-toolbar').evaluate(el=>{
       const nodes=['.cinema-brand','.net-meter','.room-header-actions'].map(s=>el.querySelector(s).getBoundingClientRect());
       return [nodes[0].right<=nodes[1].left,nodes[1].right<=nodes[2].left,nodes[2].right<=innerWidth,el.scrollWidth<=innerWidth];
     });
     assert.ok(layout.every(Boolean),'width '+width+' '+layout);
     if(width===320)await shot(b,'narrow');
   }
   await b.setViewportSize({width:390,height:844});
   heartbeatDelay=530;
   await until(async()=>parseInt(await ping(b).innerText())>=530,8);
   console.log('high ping',await meter(b));
   assert.equal(await ping(b).getAttribute('data-bars'),'1');
   heartbeatDelay=-1;
   await press(a,'f');
   await a.locator('.player .net-meter').waitFor({state:'attached'});
   await a.locator('.player').hover();
   await open(a); await wait(3500);
   assert(await a.locator('.net-dialog').isVisible());
   await a.locator('.net-dialog .catalog-close').click();
   await press(a,'f');
   await until(async()=>await ping(b).getAttribute('data-bars')==='0',12);
   console.log('timeout',await meter(b));
   assert.equal(await ping(b).innerText(),'—');
   heartbeatDelay=60;
   await until(async()=>parseInt(await ping(b).innerText())>=60,12);
   console.log('recovered',await meter(b));
   const after=await check();
   assert(after.every((v,i)=>v.s>before[i].s+5&&v.pauses===before[i].pauses&&!v.paused));
   assert.equal(room.playback.version,version);
   fast=false;rate=48000;
   await choose(b,240);
   await until(async()=>await kind(b)==='fragment'&&(await check())[1].h===240,22);
   console.log('HLS',await meter(b),await sample('switched'));
   assert((await speed(b).innerText()).endsWith(' Mbps'));
   await open(b);await shot(b,'hls');await b.keyboard.press('Escape');
   // Link is still slower than the original. Keep displaying the active
   // stream until the new route has caught up to the moving clock.
   await choose(b,'original');
   await wait(2200);
   const interim=await sample('limited restore');
   assert(interim.every(x=>!x.paused));
   if(interim[1].h===240) assert.notEqual(await kind(b),'estimate');
   fast=true;
   await until(async()=>(await check())[1].h===1080&&await kind(b)!=='fragment',20);
   await until(async()=>{const [x,y]=await check();return !x.paused&&!y.paused&&Math.abs(x.s-y.s)<.6},10);
   await sample('restored');
   await press(b,'f');
   await b.locator('.player .net-overlay').waitFor({state:'attached'});
   for (const [width,height] of [[320,690],[390,844],[568,320],[640,360],[844,390]]) {
     await b.setViewportSize({width,height});
     await b.locator('.player').hover();
     const fits=await b.locator('.player-tools').evaluate(el=>{
       const [meter,tools]=['.net-overlay','.player-tool-buttons'].map(q=>el.querySelector(q).getBoundingClientRect());
       return meter.left>=0 && tools.right<=innerWidth && tools.left>=0 && meter.right<=innerWidth &&
         (meter.right<=tools.left || meter.top>=tools.bottom);
     });
     assert(fits,'immersive '+width);
     if(width===390 || width===844) await shot(b,'full'+width);
   }
   await press(b,'f');
   await b.setViewportSize({width:390,height:844});
   heartbeatDelay=240;
   const client=Array.from(io.sockets.sockets.values()).find(s=>s.handshake.headers['user-agent'].includes('SlowTest'));
   client.conn.close();
   await b.locator('.net-meter:not(.online)').waitFor({state:'attached'});
   assert.equal(await ping(b).innerText(),'قطع');
   await until(async()=>room.members.size===2 && parseInt(await ping(b).innerText())>=240,10);
   console.log('reconnected',await meter(b));
   await open(b);
   assert((await read()).includes('۰ از ۱'));
   await b.keyboard.press('Escape');
   assert.equal(room.playback.version,version);
   assert.equal(errors.length,0);
   console.log('PASS connection and media meters',cmds);
   return;
 }
 if(process.argv.includes('--switch-race')){
   await press(a,'k');await until(running);
   await until(async()=>(await check()).every(x=>x.s>1 && x.ready>=3));
   const generation=room.playback.version;
   const a0=(await check())[0];
   await press(b,'s');
   await b.locator('.caption-tabs button').last().click();
   await b.locator('.caption-upload input').setInputFiles({name:'stay.srt',mimeType:'text/plain',
     buffer:Buffer.from('1\n00:00:00,000 --> 00:01:00,000\nCaption stays\n')});
   const caption=()=>b.locator('.subtitle-layer').getByText('Caption stays').waitFor();
   await caption();
   await b.evaluate(()=>{window.original=document.querySelector('video')});
   // Keep serving the original movie while the replacement manifest is delayed.
   delayMaster=1500;
   await choose(b,'240');
   await wait(550);
   assert(await b.evaluate(()=>window.original===document.querySelector('video')&&!window.original.paused));
   await choose(b,'original');
   await wait(1700);
   assert(await b.evaluate(()=>window.original===document.querySelector('video')&&!window.original.paused));
   delayMaster=0;
   await choose(b,240);
   await until(async()=>{const v=(await check())[1];return v.h===240 && !v.paused && v.ready>=3},18);
   await caption();
   assert(await b.evaluate(()=>window.original.paused && !window.original.hasAttribute('src')));
   const media=await b.locator('video').evaluate(v=>v.currentSrc);
   for(const level of [480,144,720,360,240,480,240]) await choose(b,level);
   await wait(3700);
   await until(async()=>{const [x,y]=await check();return y.h===240 && !y.paused && y.ready>=3 && Math.abs(x.s-y.s)<.5},15);
   await menu(b);
   assert.equal(await b.locator('.quality-row[aria-pressed=true]').getAttribute('data-value'),'240');
   await b.keyboard.press('Escape');
   assert.equal(await b.locator('video').evaluate(v=>v.currentSrc),media);
   await choose(b,'original');
   await until(async()=>{const [x,y]=await check();return y.h===1080 && !y.paused && y.ready>=3 && Math.abs(x.s-y.s)<.5},15);
   await caption();
   const p=await sample('after rapid switches');
   assert.equal(p[0].pauses,a0.pauses);
   assert.equal(room.playback.version,generation);
   assert(!errors.length);
   console.log('PASS rapid');
   return;
 }
 if(process.argv.includes('--outage')){
   await choose(b,'original');
   await press(a,'k');await until(running);
   await until(async()=>(await check()).every(x=>x.s>1));
   await a.locator('.seek').evaluate(slider=>{slider.value='34';slider.dispatchEvent(new Event('change'))});
   await until(()=>running()&&room.currentPosition()>=34,20);
   await until(async()=>(await check()).every(x=>x.s>35 && x.ready>=3));
   const version=room.playback.version;
   const before=await sample('before simulated suspended tab');
   // Force the slow viewer behind the clock. Mask only the JS buffer report to
   // model a short forward window; the actual media fetch and seek are real.
   await b.locator('video').evaluate(v=>{
     const native=Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype,'buffered').get;
     Object.defineProperty(v,'buffered',{configurable:true,get(){
       const ranges=native.call(v);
       return {length:ranges.length,start:i=>ranges.start(i),end:i=>Math.min(v.currentTime+3,ranges.end(i))};
     }});
     v.currentTime=1;
   });
   await wait(2000);
   assert((await sample('outside buffer'))[1].s<10);
   await until(async()=>{const [x,y]=await check();return Math.abs(x.s-y.s)<0.6&&!y.paused&&y.ready>=3},14);
   await wait(2200);
   const p=await sample('after outage');
   assert.equal(room.playback.version,version);
   assert.equal(p[0].pauses,before[0].pauses);
   assert.equal(p[1].seek-before[1].seek,2);
   assert(Math.abs(p[0].s-p[1].s)<0.6);
   assert(!errors.length);
   console.log('PASS rebase');
   return;
 }
 if(process.argv.includes('--manual-error')){
   failChunk=1;
   await choose(b,'240');
   await until(async()=>{const v=(await check())[1];return v.h===240 && v.buff>5},18);
   await choose(b,'240');
   await press(a,'k');await until(running);await wait(5500);
   await menu(b);
   assert.equal(await b.locator('.quality-row[aria-pressed=true]').getAttribute('data-value'),'240');
   await b.keyboard.press('Escape');
   const p=await sample('manual after segment error');
   assert(failChunk===0 && chunks[1].length>=2 && chunks[1].every(c=>c[0]==='240'));
   assert(p[1].h===240 && !p[1].paused && Math.abs(p[0].s-p[1].s)<.5);
   assert(!errors.length);
   console.log('PASS manual error recovery');
   return;
 }
 if (process.argv.includes('--prefetch')) {
   const version=room.playback.version;
   assert(room.playback.paused);
   await choose(b,'240');
   await until(async()=> {
     const y=(await check())[1];
     if(y.buff>=44 && process.argv.includes('--buffer-debug')) {
       const values=await b.locator('video').evaluate(v=>({height:v.videoHeight,time:v.currentTime,ranges:Array.from({length:v.buffered.length},(_,i)=>[v.buffered.start(i),v.buffered.end(i)]),shown:document.querySelector('.seek')?.dataset.ahead}));
       console.log('buffer-debug',JSON.stringify(values));
     }
     return y.h===240 && y.buff>=45 && +(await b.locator('.seek').getAttribute('data-ahead'))>=44;
   },40);
   const [x,y]=await sample('prefetched');
   assert.equal(version,room.playback.version);
   assert(x.paused && y.paused && x.h===1080);
   const painted=await b.locator('.timeline-rail').evaluate(rail=>
     getComputedStyle(rail).backgroundImage.includes('101, 239, 207') &&
     rail.getBoundingClientRect().width>100);
   assert(painted,'download track must be visible and valid CSS');
   await menu(b);
   assert((await b.locator('.buffer-ahead').innerText()).includes('دانلود شده'));
   await b.keyboard.press('Escape');
   assert(chunks[1].length>=12 && chunks[1].length<=16);
   const count=chunks[1].length;
   await press(a,'k'); await until(running);
   await until(async()=>chunks[1].length>count && (await check())[1].s>4,14);
   const last=await sample('prefetch refill');
   assert(Math.abs(last[0].s-last[1].s)<0.6 && last[1].buff>=40);
   assert(!errors.length);
   console.log('PASS prefetch');
   return;
 }
 await press(a,'k');await until(running);fast=false;
 await until(async()=>(await check()).every(x=>!x.paused&&x.s>0));
 const baseline=await sample('initial');
 const generation=room.playback.version;
 let previousTime=baseline[0].s;
 let low=false, caught=false;
 const seconds=stress?43:sharedLink?40:32;
 for(let k=0;k<seconds;k++){
   if(stress) rate= k<5?4200 : k<12?2900 : k<20?7600 : k<28?2700 : 8100;
   await wait(1000);
   const p=await sample('mid');
   assert(running()&&room.playback.version===generation,'a client stalled the group');
   assert(!p[0].paused && p[0].s>previousTime && p[0].pauses===baseline[0].pauses,'healthy viewer was interrupted');
   previousTime=p[0].s;
   if([144,240].includes(p[1].h))low=true;
   if(low && !p[1].paused && p[1].ready>=3 && Math.abs(p[0].s-p[1].s)<0.6){
     caught=true;
     if(!stress && !sharedLink)break;
   }
 }
 assert(low&&caught,'second viewer should drop quality then catch up');
 if(retryTest){
   assert(masterAttempts>=2);
   assert.equal(errors.length,0);
   await synced();
   console.log('PASS retry',masterAttempts);
   return;
 }
 if(stress||sharedLink){
   const last=await sample('recovered');
   assert(Math.abs(last[0].s-last[1].s)<0.6 && last[1].ready>=3);
   assert.equal(errors.length,0);
   console.log(sharedLink?'PASS shared capacity':'PASS intermittent');
   return;
 }
 await synced();
 await menu(b);if(process.env.QA_SCREEN) await b.screenshot({path:process.env.QA_SCREEN});await b.keyboard.press('Escape');
 fast=true;
 if(process.argv.includes('--recover')){
   const start=performance.now();
   // Upgrade only future fragments. A full forward buffer can exceed 32s.
   // Check both the requested rendition and its eventual on-screen playback.
   const stable=async()=>{
     const [x,y]=await check();
     assert(running() && generation===room.playback.version,'group stalled during recovery');
     assert(x.h===1080 && !x.paused && x.pauses===baseline[0].pauses,'healthy viewer interrupted during recovery');
     return [x,y];
   };
   await until(async()=>{
     await stable();
     return chunks[1].some(([level])=>Number(level)>240);
   },32);
   const [,upgrading]=await sample('upgrade requested');
   await until(async()=>{
     const [x,y]=await stable();
     return y.h>240 && y.h<=720 && !y.paused && y.ready>=3 && Math.abs(x.s-y.s)<0.5;
   },Math.ceil(upgrading.buff)+9);
   const [x,y]=await sample('automatic recovery');
   console.log('recovery seconds',(performance.now()-start)/1000);
   assert.equal(x.h,1080);
   assert(y.h>=360);
 }
 // Pin the second viewer to the original so the next six switches test
 // saved per-device choices regardless of the browser's NetworkInformation hint.
 await choose(b,'original');
 await until(async()=>running()&&(await check()).every(v=>v.h===1080&&v.ready>=3&&!v.paused),15);
 await sample('both originals');
 broken=true;
 await choose(a,360);await until(async()=>(await a.locator('.bitrate-trigger').getAttribute('data-mode'))==='direct'&&(await check())[0].h===1080,18);
 await menu(a);assert.ok(await a.locator('.quality-error').isVisible());await a.keyboard.press('Escape');broken=false;
 console.log('fallback passed');
 await choose(a,720);
 const sr={mode:'online',format:'auto',autoplay:true,title:'Fast switch',url:host+'/clip.mp4'};
 for(let i=0;i<6;i++) {await wait(260);assert.equal(room.sourceChange([...room.members.keys()][0],sr),null)}
 await wait(1400);await until(running,18);await wait(2400);
 const last=await sample('6 source changes');
 assert(last[0].h===720&&last[1].h===1080&&Math.abs(last[0].s-last[1].s)<0.6);
 if(voice) {
   const packets=await voicePackets();
   assert.equal(room.voiceState().length,2);
   assert(packets.every((count,i)=>count>packetCounts[i]+100));
   console.log('voice after',packets);
 }
 assert(!errors.length);console.log('PASS');
 }else{
 await until(()=>running()&&room.currentPosition()>=10,28);
 const drifts=[await synced()];
 await menu(b);if(process.env.QA_SCREEN) await b.screenshot({path:process.env.QA_SCREEN});await b.keyboard.press('Escape');
 await press(b,'k');let paused=await sample('paused');assert.ok(room.playback.paused&&Math.abs(paused[0].s-paused[1].s)<0.45);
 await press(b,'k');await until(running);await wait(1600);drifts.push(await synced());
 await a.locator('.seek').evaluate(slider=>{slider.value='39';slider.dispatchEvent(new Event('change'))});
 await wait(800);await sample('seek');await until(()=>running()&&room.currentPosition()>=39,24);await wait(1800);drifts.push(await synced());
 const versionBeforeSwitch=room.playback.version;
 const pausesBeforeSwitch=(await check())[1].pauses;
 for(const level of [480,720,360,'original']){
   const previousURL=await a.locator('video').evaluate(v=>v.currentSrc);
   await choose(a,level);await until(async()=>(await check())[0].h===(level==='original'?1080:level),12);await until(async()=>{let [x,y]=await sample('align '+level);return x.ready===4&&y.ready>=3&&!x.paused&&!y.paused&&Math.abs(x.s-y.s)<0.45},9);
   await wait(750);const [x,y]=await sample('manual '+level);
   if (level===720 || level===360) assert.equal(await a.locator('video').evaluate(v=>v.currentSrc),previousURL);
   assert([144,240].includes(y.h));
   assert.ok(Math.abs(x.s-y.s)<0.5);
   assert.equal(room.playback.version,versionBeforeSwitch);
   assert.equal(y.pauses,pausesBeforeSwitch);
 }
 console.log('test summary',requests,bytes,cmds,drifts,errors,chunks);
 assert.equal(errors.length,0);
 console.log('PASS');
 }
}
try{await run()}finally{media.clear();await browser.close();gateway.onApplicationShutdown();io.close();server.close();server.closeAllConnections();origin.close();origin.closeAllConnections()}
