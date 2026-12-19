import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { AdaptiveMedia, Renditions, QualityController } from '../dist/adaptive.js';
import { publicAddress, videoOrigin, MediaReader } from '../dist/media-reader.js';
import { ccloudMediaLink } from '../dist/ccloud-media.js';
import { origin } from '../dist/config.js';

const reader = (data) => async (start,end) => ({data:data.subarray(start,end+1),size:data.length});
const status = code => e=>e.getStatus?.()===code;

test('only signed relay media or eligible HTTPS files can be used as transcode inputs', () => {
  for (const url of ['http://video.example/x.mp4','file:///movie','https://user@media.example/m.mp4',
    'https://127.0.0.1/m.mp4','https://server.local/movie.mkv','https://movie.example:444/x.mp4',origin+'/watch/a.mp4']) {
    assert.throws(()=>videoOrigin(url));
  }
  for(const addr of ['::1','fc00::1','127.0.0.1','10.1.1.1','100.65.1.9','192.168.5.1','169.254.169.254','224.0.0.2'])
    assert.equal(publicAddress(addr),false);
  assert(publicAddress('8.8.8.8'));
  const url='https://media.example/file.mp4?exp=2';
  assert.equal(videoOrigin(url).href,url);
  const ccloud='http://abc.dlserver1010.info/film.mkv';
  const signed=ccloudMediaLink(ccloud);
  assert.equal(videoOrigin(signed).href,ccloud);
  assert.throws(()=>videoOrigin(signed.replace('.mkv','.mp4')));
});

test('reject anonymous, rate limited, obsolete and unsupported stream requests before encoding',async()=>{
  const room={source:{mode:'online',format:'mp4',id:'active',url:'https://movie.example/title.mp4'}};
  const media=new AdaptiveMedia(room);
  const req={headers:{}}, res=new EventEmitter();
  let permitted=true, user;
  const endpoint=new QualityController({byCookie:()=>user, permit:()=>permitted},media);
  await assert.rejects(endpoint.master(req,res,'active'),status(401));
  user={user:{id:5}};
  permitted=false;
  await assert.rejects(endpoint.master(req,res,'active'),status(429));
  permitted=true;
  await assert.rejects(endpoint.master(req,res,'previous'),status(404));
  await assert.rejects(endpoint.fragment(req,res,'active','111','1.ts'),status(404));
  await assert.rejects(endpoint.fragment(req,res,'active','240','-1.ts'),status(404));
  room.source.format='m3u8';
  await assert.rejects(endpoint.master(req,res,'active'),status(404));
  room.source.mode='local';
  await assert.rejects(endpoint.master(req,res,'active'),status(404));
  assert.equal(res.listenerCount('close'),0);
  media.clear();
});

test('loopback input bridge reads exact ranges across blocks, reuses cached data, and expires',async t=>{
  const data=Buffer.alloc(600000,28);
  data[524288]=13;
  let calls=0;
  const bridge=new MediaReader((...args)=>{calls++;return reader(data)(...args)});
  t.after(()=>bridge.close());
  const url=await bridge.open();
  assert.equal((await fetch(new URL('/no-token',url))).status,404);
  assert.equal((await fetch(url,{headers:{Range:'bytes=610000-'}})).status,416);
  for(let i=0;i<2;i++){
    const response=await fetch(url,{headers:{Range:'bytes=524286-524289'}});
    assert.equal(response.status,206);
    assert.equal(response.headers.get('content-range'),'bytes 524286-524289/600000');
    assert.deepEqual([...new Uint8Array(await response.arrayBuffer())],[28,28,13,28]);
  }
  assert.equal(calls,2);
  bridge.close();
  assert.throws(()=>bridge.open());
});

function run(command,args,input) {
  const result=spawnSync(command,['-hide_banner','-loglevel','error',...args],{input,timeout:15000});
  assert.equal(result.status,0,result.error?.message || result.stderr?.toString());
  return result.stdout;
}
function probe(file,data) {
  // MPEG-TS duration requires a seekable input for ffprobe.
  writeFileSync(file,data);
  const out=run('ffprobe',['-show_entries','stream=codec_name,width,height:format=start_time,duration','-of','json',file]);
  return JSON.parse(out.toString());
}

for (const [format,compact] of [['mp4',false],['mkv',false],['mkv',true]]) test('FFmpeg '+format+(compact?' compact':'')+' seek, shared encoding, AAC and final short segment',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'watch-media-test-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'short.'+format);
  run('ffmpeg',['-f','lavfi','-i','testsrc2=size=640x360:rate=24','-f','lavfi','-i','sine=frequency=600',
    '-t','9.5','-threads','1','-c:v','libx264','-preset','ultrafast','-g','48','-c:a','aac',file]);
  const enc=new Renditions(reader(readFileSync(file)),compact);
  t.after(()=>enc.close());
  const master=await enc.master();
  assert.match(master,/RESOLUTION=426x240/);
  assert.match(master,/360\/list\.m3u8/);
  assert.doesNotMatch(master,/720\/|127\.0\.0\.1/);
  const list=await enc.playlist('240');
  assert.match(list,/1\.5\d{5},\n2\.ts\n#EXT-X-ENDLIST/);
  await assert.rejects(enc.segment('240',3),status(404));
  await assert.rejects(enc.segment('600',1),status(404));
  const [a,b]=await Promise.all([enc.segment('240',1),enc.segment('240',1)]);
  assert.strictEqual(a,b);
  assert.strictEqual(a,await enc.segment('240',1));
  const {streams,format:timing}=probe(join(dir,'chunk.ts'),a);
  assert.equal(streams[0].codec_name,'h264');
  assert.equal(streams[0].height,240);
  assert.equal(streams[1].codec_name,'aac');
  assert(Math.abs(Number(timing.start_time)-4)<0.1);
  assert(Math.abs(Number(timing.duration)-4)<0.15);
  const last=await enc.segment('720',2);
  const ending=probe(join(dir,'last.ts'),last);
  assert.equal(ending.streams[0].height,360);
  assert.strictEqual(await enc.segment('360',2),last);
  assert(Math.abs(Number(ending.format.duration)-1.5)<0.15);
  const lowest=probe(join(dir,'low.ts'),await enc.segment('144',0));
  assert.equal(lowest.streams[0].height,144);
  assert.equal(lowest.streams[1].codec_name,'aac');
  assert.ok(Math.abs(Number(lowest.format.start_time))<0.1);
  assert.ok(Math.abs(Number(lowest.format.duration)-4)<0.15);
  const abandoned=enc.segment('240',0);
  enc.close();
  await assert.rejects(abandoned);
  await assert.rejects(enc.master());
});

test('Nest authenticated HLS routes use the room source, send private data and expire after a switch',async t=>{
  const {Module}=await import('@nestjs/common');
  const {NestFactory}=await import('@nestjs/core');
  const {Auth}=await import('../dist/auth.js');
  const {defaults}=await import('../dist/config.js');
  const {Room}=await import('../dist/room.js');
  const db={settings:{...defaults,stun:[]}}, room=new Room(db),auth=new Auth(db);
  const dir=mkdtempSync(join(tmpdir(),'watch-api-test-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'short.mp4');
  run('ffmpeg',['-f','lavfi','-i','testsrc2=size=480x270:rate=24','-t','8.04',
    '-threads','1','-c:v','libx264','-preset','ultrafast','-g','48',file]);
  const user={id:1,username:'sample',role:'member',displayName:'Sample'};
  const headers={cookie:'watch_sid='+auth.start(user)};
  room.connect('first',{user,session:'local',tab:'tab',seen:Date.now(),disconnect(){}});
  const source={mode:'online',format:'auto',url:'https://media.example/intro.mp4'};
  room.sourceChange('first',source);
  class Offline extends AdaptiveMedia {input(){return reader(readFileSync(file))}}
  class App {}
  Module({controllers:[QualityController],providers:[
    {provide:Auth,useValue:auth},{provide:AdaptiveMedia,useValue:new Offline(room)}
  ]})(App);
  const app=await NestFactory.create(App,{logger:false,abortOnError:false});
  t.after(()=>app.close());
  await app.listen(0,'127.0.0.1');
  const url=await app.getUrl()+'/watch/api/quality/'+room.source.id+'/';
  assert.equal((await fetch(url+'index.m3u8')).status,401);
  const manifest=await fetch(url+'index.m3u8',{headers});
  assert.equal(manifest.status,200);
  assert.match(manifest.headers.get('content-type'),/mpegurl/);
  assert.match(await manifest.text(),/240\/list.m3u8/);
  const list=await (await fetch(url+'240/list.m3u8',{headers})).text();
  assert.match(list,/1\.ts/);
  assert.doesNotMatch(list,/2\.ts/);
  const chunk=await fetch(url+'240/1.ts',{headers});
  assert.equal(chunk.status,200);
  assert.equal(chunk.headers.get('cache-control'),'private, no-store');
  assert.equal(chunk.headers.get('content-type'),'video/mp2t');
  const data=Buffer.from(await chunk.arrayBuffer());
  assert.equal(data[0],0x47);
  assert.equal(probe(join(dir,'segment.ts'),data).streams[0].height,240);
  room.sourceChange('first',source);
  assert.equal((await fetch(url+'240/1.ts',{headers})).status,404);
});

test('one speculative chunk only, real requests can take over or preempt it',async t=>{
  const enc=new Renditions(reader(Buffer.alloc(10)));
  t.after(()=>enc.close());
  const turn=()=>new Promise(resolve=>setImmediate(resolve));
  const jobs=[];
  enc.select=async()=>({profile:{height:240},count:30,duration:120});
  enc.encode=(_,index,length,signal)=>new Promise((resolve,reject)=>{
    jobs.push({index,signal,finish:()=>resolve(Buffer.from([index]))});
    signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
  });
  enc.warmNext('720',0);
  await turn();
  assert.equal(jobs.length,0);
  enc.warmNext('240',0);
  await turn();
  const same=enc.segment('240',1);
  await turn();
  assert.equal(jobs.length,1);
  jobs[0].finish();
  assert.equal((await same)[0],1);
  await turn();
  assert.equal(jobs.length,1);
  enc.warmNext('240',1);
  await turn();
  assert.equal(jobs[1].index,2);
  const seek=enc.segment('240',11);
  await turn();
  assert(jobs[1].signal.aborted);
  assert.equal(jobs[2].index,11);
  jobs[2].finish();
  assert.equal((await seek)[0],11);
  enc.warmNext('240',11);
  await turn();
  enc.close();
  assert(jobs[3].signal.aborted);
});

test('cancel abandoned running/queued segments, including adopted warm jobs, but keep a shared consumer',async t=>{
  const enc=new Renditions(reader(Buffer.alloc(10)));
  t.after(()=>enc.close());
  const turn=()=>new Promise(resolve=>setImmediate(resolve));
  const jobs=[];
  enc.select=async()=>({profile:{height:240},count:30,duration:120});
  enc.encode=(_,index,length,signal)=>new Promise((resolve,reject)=>{
    jobs.push({index,signal,finish:()=>resolve(Buffer.from([index]))});
    signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
  });
  const a=new AbortController(),b=new AbortController();
  const first=enc.segment('240',1,a.signal);
  const shared=enc.segment('240',1,b.signal);
  await turn();
  a.abort();
  await assert.rejects(first,/abandoned_segment/);
  assert(!jobs[0].signal.aborted);
  for(let n=2;n<17;n++){
    const c=new AbortController();
    const pending=enc.segment('240',n,c.signal);
    await turn();
    c.abort();
    await assert.rejects(pending,/abandoned_segment/);
  }
  jobs[0].finish();
  assert.equal((await shared)[0],1);
  assert.equal(jobs.length,1);
  const c=new AbortController();
  const old=enc.segment('240',2,c.signal);
  await turn();
  c.abort();
  await assert.rejects(old,/abandoned_segment/);
  assert(jobs[1].signal.aborted);
  await turn();
  enc.warmNext('240',2);
  await turn();
  const d=new AbortController();
  const adopted=enc.segment('240',3,d.signal);
  await turn();
  d.abort();
  await assert.rejects(adopted,/abandoned_segment/);
  assert(jobs[2].signal.aborted);
  const fresh=enc.segment('240',3);
  await turn();
  jobs[3].finish();
  assert.equal((await fresh)[0],3);
});

test('ranges ahead of the decoder are shared, bounded and cancelled with the movie',async t=>{
  const n=524288, calls=[];
  let retry=true, cancelled=false;
  const begun=Promise.withResolvers();
  const bridge=new MediaReader(async(start,end,signal)=>{
    const i=start/n;
    calls.push(i);
    if(i===2 && retry){retry=false;throw Error('flaky');}
    if(i===3) {
      begun.resolve();
      return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>{cancelled=true;reject(Error('closed'));}));
    }
    return {size:n*12,data:Buffer.alloc(n,i)};
  });
  t.after(()=>bridge.close());
  const url=await bridge.open();
  const response=await fetch(url,{headers:{Range:'bytes=0-'+(n*3-1)}});
  assert.equal(response.status,206);
  const bytes=new Uint8Array(await response.arrayBuffer());
  assert.equal(bytes.length,n*3);
  assert.deepEqual([bytes[0],bytes[n],bytes[n*2]],[0,1,2]);
  assert.deepEqual(calls,[0,1,2,2]);
  const narrow=await fetch(url,{headers:{Range:'bytes=1-4'}});
  await narrow.arrayBuffer();
  assert.equal(calls.length,4);
  // Start exactly at a blocked range. Socket buffers would otherwise allow
  // the reader to demand another block before a client cancel is observed.
  const open=fetch(url,{headers:{Range:'bytes='+3*n+'-'},signal:AbortSignal.timeout(3000)}).catch(()=>null);
  await begun.promise;
  await new Promise(resolve=>setTimeout(resolve,30));
  assert.deepEqual(calls.slice(4),[3,4,5]);
  bridge.close();
  assert.ok(cancelled);
  await open;
});

test('repeated encoder probes do not evict the MKV header and tail under pressure',async t=>{
  const hits=[], n=524288, size=58*n;
  const bridge=new MediaReader(async start=>{
    hits.push(start/n);
    return {size,data:Buffer.alloc(1,start/n)};
  });
  t.after(()=>bridge.close());
  const url=await bridge.open();
  const read=async i=>{
    const response=await fetch(url,{headers:{Range:'bytes='+i*n+'-'+i*n}});
    const data=new Uint8Array(await response.arrayBuffer());
    assert.equal(data[0],i);
  };
  await read(57);
  for(let i=1;i<57;i++)await read(i);
  for(const i of [0,1,7,57,9])await read(i);
  assert.deepEqual(hits.slice(58),[9]);
});
