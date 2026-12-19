import test from 'node:test';
import assert from 'node:assert/strict';
import {aheadOf, localCorrection, downloadTrack, timelineAhead, manualBoundary} from '../src/sync-policy.js';

const spans=[[0,10],[30,40],[90,103]];
const video={currentTime:3,buffered:{length:spans.length,start:i=>spans[i][0],end:i=>spans[i][1]}};
test('a manual switch uses a future complete segment only while the original can cover the wait',()=>{
  const v={...video,readyState:4,duration:103,seeking:false,paused:false};
  assert.equal(manualBoundary(v,30.5,1),36);
  assert.equal(manualBoundary(v,30.5,0.5),32);
  assert.equal(manualBoundary(v,35,2),null);
  assert.equal(manualBoundary(v,20,1),null);
  assert.equal(manualBoundary(v,97,1),null);
  for(const edit of [{paused:true},{seeking:true},{readyState:2}])
    assert.equal(manualBoundary({...v,...edit},30.5,1),null);
});
test('only contiguous downloaded seconds count as playable and the timeline preserves holes',()=>{
  assert.equal(aheadOf(video),7);
  assert.equal(aheadOf(video,20),0);
  assert.equal(aheadOf(video,36),4);
  assert.equal(downloadTrack(video,Infinity),undefined);
  assert.equal(downloadTrack({buffered:{length:0}},20),undefined);
  assert.equal(downloadTrack(video,100),'linear-gradient(to right, #65efcf 0% 10%, transparent 10% 30%, #65efcf 30% 40%, transparent 40% 90%, #65efcf 90% 100%)');
});
test('the timeline readout follows the thumb without bridging gaps or counting beyond the end',()=>{
  assert.equal(timelineAhead(video,4,100),6);
  assert.equal(timelineAhead(video,10,100),0);
  assert.equal(timelineAhead(video,29.96,100),0);
  assert.equal(timelineAhead(video,30,100),10);
  assert.equal(timelineAhead(video,95,100),5);
  assert.equal(timelineAhead(video,100,100),0);
  assert.equal(timelineAhead(video,0,Infinity),null);
  assert.equal(timelineAhead(null,0,55),null);
  assert.equal(timelineAhead(video,9.75,100),0.25);
});
test('the first AAC frame can start just after zero, but later holes are real',()=>{
  const clip={buffered:{length:2,start:i=>[.021333,30][i],end:i=>[24,44][i]}};
  assert.equal(timelineAhead(clip,0,7200),24);
  assert.equal(timelineAhead(clip,29.99,7200),0);
  assert.equal(timelineAhead({buffered:{length:1,start:()=>.35,end:()=>20}},0,7200),0);
});
test('short buffers on a long movie keep their real size',()=>{
  const clip={buffered:{length:1,start:()=>3600,end:()=>3630}};
  assert.equal(timelineAhead(clip,3600,7200),30);
  assert.equal(downloadTrack(clip,7200),'linear-gradient(to right, transparent 0% 50%, #65efcf 50% 50.4167%, transparent 50.4167% 100%)');
});
test('local catch-up avoids empty targets, abrupt repeated seeks and accelerating a starving player',()=>{
  const correct=edits=>localCorrection({drift:4,buffer:8,targetBuffer:4,rate:1,sinceJump:7000,...edits});
  assert.deepEqual(correct({}),{seek:true,rate:1});
  assert.equal(correct({sinceJump:5500}).seek,false);
  assert.equal(correct({targetBuffer:1.2}).seek,false);
  assert.deepEqual(correct({buffer:1,targetBuffer:0}),{seek:false,rate:1});
  assert.deepEqual(correct({drift:0.1}),{seek:false,rate:1});
  assert.equal(correct({drift:0.9}).rate,1.07);
  assert.equal(correct({drift:-0.8}).rate,0.93);
  assert.equal(correct({targetBuffer:0.4,nearEnd:true}).seek,true);
});

import {handoffReady, retryDelay} from '../src/sync-policy.js';
test('large uncovered drift can rebase once after a persistent outage',()=>{
  const base={rate:1,drift:75,buffer:4,targetBuffer:0,sinceJump:20000,lagFor:3500};
  assert(localCorrection(base).rebase);
  for (const edit of [{rescued:true},{lagFor:1200},{sinceJump:9000},{drift:5},{nearEnd:true}])
    assert(!localCorrection({...base,...edit}).seek);
  assert(localCorrection({...base,drift:-20}).rebase);
});
test('route handoff requires a ready frame on the new clock with enough runway',()=>{
  const v={...video,readyState:4,duration:103,seeking:false};
  assert(handoffReady(v,3,true,1));
  assert(!handoffReady(v,6,true,1));
  assert(!handoffReady({...v,seeking:true},3,true,1));
  assert(!handoffReady({...v,currentTime:9.6},9.6,true,1));
  assert(handoffReady({...v,currentTime:9.6},9.6,false,1));
  assert(!handoffReady({...v,currentTime:20},20,false,1));
  assert(handoffReady({...v,currentTime:102.6},102.6,true,1));
  assert.deepEqual([1,2,3,7,30].map(retryDelay),[5000,10000,20000,90000,90000]);
});
