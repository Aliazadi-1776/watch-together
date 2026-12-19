import test from 'node:test';
import assert from 'node:assert/strict';
import { connectionStats, createHeartbeat, heartbeatTimeout, fragmentSpeed, directSpeed, bufferMeter, readout } from '../src/metrics.js';

test('the last RTT is not replaced by the fastest clock sample',()=>{
  let now=0;
  const offset={current:null}, ping=readout();
  const monitor=createHeartbeat(offset,ping.set,()=>now,1000);
  const first=monitor.start();
  now=20;first(null,{now:1060});
  assert.equal(offset.current,50);
  const next=monitor.start();
  now=600;next(null,{now:1210});
  assert.equal(offset.current,50);
  assert.deepEqual(ping.get(),{latest:580,typical:300,jitter:560,bars:1,count:2,missed:0});
});
test('timeouts blank the latest sample and never adjust the clock',()=>{
  let now=0;
  const offset={current:35}, ping=readout();
  const monitor=createHeartbeat(offset,ping.set,()=>now,0);
  const delayed=monitor.start();
  now=heartbeatTimeout+200;
  delayed(null,{now:500});
  monitor.start()(new Error('timeout'));
  monitor.start()(null,{now:NaN});
  assert.equal(offset.current,35);
  assert.deepEqual(ping.get(),{latest:null,typical:null,jitter:null,bars:0,count:3,missed:3});
  monitor.start()(null,{now});
  assert.equal(ping.get().latest,0);
  assert.equal(ping.get().jitter,null);
  assert.equal(ping.get().bars,2);
});
test('reconnect, hidden tab and superseded replies invalidate stale measurements',()=>{
  const offset={current:100}, ping=readout();
  const monitor=createHeartbeat(offset,ping.set,()=>0,0);
  const old=monitor.start();
  monitor.reset(false);
  old(null,{now:1});
  assert.equal(offset.current,100);
  const prev=monitor.start();
  const newer=monitor.start();
  prev(null,{now:2});
  assert.equal(ping.get(),null);
  newer(null,{now:3});
  newer(null,{now:4});
  assert.equal(offset.current,3);
  const pending=monitor.start();
  monitor.reset();
  pending(null,{now:5});
  assert.equal(ping.get(),null);
  assert.equal(offset.current,null);
});
test('health reflects only recent samples and jitter never bridges a timeout',()=>{
  const slow=connectionStats([4,166,5,166,4]);
  assert.equal(slow.bars,2);
  assert.equal(slow.jitter,161.5);
  assert.equal(connectionStats([1,null,200,220]).jitter,20);
  assert.deepEqual(connectionStats([null,2000,31,32,31,32,31,32]),
    {count:6,bars:4,typical:31.5,latest:32,missed:0,jitter:1});
});
test('HLS uses bytes and end-to-end request time, excluding unrelated data',()=>{
  const stats={loading:{start:150,end:1150},loaded:250000};
  const frag={sn:0,type:'main',stats};
  assert.equal(fragmentSpeed({frag}),2);
  assert.equal(fragmentSpeed({frag,part:{stats:{...stats,loaded:100000}}}),0.8);
  for (const data of [{type:'audio'},{type:'subtitle'},{sn:'initSegment'},{stats:{...stats,aborted:true}},
    {stats:{...stats,loading:{start:44,end:44}}},{stats:null}])
    assert.equal(fragmentSpeed({frag:{...frag,...data}}),null);
});
test('native buffer speed neither charges playback nor counts gaps and seeks as data',()=>{
  const sample=bufferMeter();
  assert.equal(sample(0,{start:0,end:4}),null);
  assert.equal(sample(1000,{start:0,end:7}),3);
  assert.equal(sample(2000,{start:1,end:8}),2);
  assert.equal(sample(3000,{start:66,end:87}),null);
  assert.equal(sample(4000,{start:66,end:87}),0);
  assert.equal(sample(5000,{start:0,end:1}),null);
  assert.equal(sample(5200,null),null);
  assert.equal(sample(6100,{start:0,end:75}),null);
  assert.equal(sample(12000,{start:0,end:91}),null);
});
test('native estimates are distinguished from seconds received per second',()=>{
  assert.deepEqual(directSpeed(1.5,20000000,120),{kind:'estimate',value:2});
  for(const size of [0,null,NaN,Infinity,-2])
    assert.deepEqual(directSpeed(1.5,size,120),{kind:'buffer',value:1.5});
  assert.equal(directSpeed(0,20000000,120),null);
  assert.equal(directSpeed(null,20000000,120),null);
});
