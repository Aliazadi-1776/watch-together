import test from 'node:test';
import assert from 'node:assert/strict';
import {displayOptions,inspectCapture,cinemaInput,connectCinema} from '../src/display-media.js';

const mic={label:'Microphone',kind:'audioinput',deviceId:'physical'};
const virtual={label:'Cinema App Audio',kind:'audioinput',deviceId:'pw'};
const input=(device=virtual)=>{
  const t={label:device.label,readyState:'live',stop(){this.readyState='ended'},getSettings:()=>({deviceId:device.deviceId})};
  return {getTracks:()=>[t], getAudioTracks:()=>[t], t};
};
test('window, tab and monitor preferences retain the browser consent step and local playback',()=>{
  for (const kind of ['window','browser','monitor']) {
    const opts=displayOptions(kind);
    assert.equal(opts.video.displaySurface,kind);
    assert.equal(opts.audio.suppressLocalAudioPlayback,false);
    assert.equal(opts.systemAudio,'include');
    assert.equal(opts.windowAudio,'window');
  }
  assert.equal(displayOptions('window',true).windowAudio,'system');
});
test('read actual choice and audio status even if browser ignores preferences',()=>{
  const stream={getAudioTracks:()=>[{readyState:'ended'}],getVideoTracks:()=>[{readyState:'live',getSettings:()=>({displaySurface:'monitor'})}]};
  assert.equal(inspectCapture(stream).surface,'monitor');
  assert.equal(inspectCapture(stream).audio,undefined);
});
test('a microphone, placeholder, alias, output, or ambiguous virtual source cannot be selected',()=>{
  for (const item of [mic,{...virtual,deviceId:'default'},{...virtual,kind:'audiooutput'},{...virtual,deviceId:''},
      {...virtual,label:'Cinema App Audio microphone'}]){
    assert.equal(cinemaInput([item]),null);
  }
  assert.equal(cinemaInput([virtual,{...virtual,deviceId:'two'}]),null);
  assert.equal(cinemaInput([mic,virtual]),virtual);
});
test('permission probe stops before exact capture, no processing or device fallback',async()=>{
  let granted=false;
  const temp=input(mic), real=input();
  const linked=await connectCinema({
    enumerateDevices:async()=>granted?[mic,virtual]:[{label:'',kind:'audioinput',deviceId:''}],
    getUserMedia:async opts=>{
      if(!granted){granted=true;return temp}
      assert.equal(temp.t.readyState,'ended');
      assert.deepEqual(opts.audio.deviceId,{exact:'pw'});
      assert.equal(opts.audio.echoCancellation,false);
      return real;
    }},()=>true);
  assert.equal(linked.track,real.t);
  assert.equal(linked.kind,'app');
});
test('missing helper never selects the microphone',async()=>{
  let called=false;
  await assert.rejects(connectCinema({enumerateDevices:async()=>[mic],getUserMedia:()=>{called=true}},()=>true),/no_cinema/);
  assert.equal(called,false);
});
test('stop fallback or late audio tracks immediately',async()=>{
  const bad=input(mic);
  await assert.rejects(connectCinema({enumerateDevices:async()=>[virtual],getUserMedia:async()=>bad},()=>true),/no_cinema/);
  assert.equal(bad.t.readyState,'ended');
  let active=true;
  const pending=input();
  assert.equal(await connectCinema({
    enumerateDevices:async()=>[virtual],
    getUserMedia:async()=>{active=false; return pending}
  },()=>active),null);
  assert.equal(pending.t.readyState,'ended');
});
