import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { createPlaybackCommands } from '../src/playback.js';

function setup() {
  const edits = [], updates = [], errors = [];
  const api = createPlaybackCommands((payload) => {
    const { resolve, reject, promise } = Promise.withResolvers();
    edits.push({ payload, resolve, reject });
    return promise;
  }, response => updates.push(response), () => {}, error => { if (error) errors.push(error); });
  api.observe('a', { version: 1, position: 0, paused: false });
  return { api, edits, updates, errors };
}
test('rapid relative steps combine into a single bounded seek', async () => {
  const { api, edits } = setup();
  for (let i = 0; i < 3; i++) api.command('a', 'step', 4, 10, 60);
  await wait(140);
  assert.deepEqual(edits.map(e=>e.payload), [{sourceId:'a',version:1,action:'seek',position:34}]);
  api.command('a', 'step', 4, 10, 60);
  api.command('a', 'step', 4, 10, 60);
  api.command('a', 'step', 4, 10, 60);
  edits[0].resolve({ sourceId:'a', playback:{version:2,position:34,paused:false} });
  await wait(140);
  assert.equal(edits[1].payload.position,60);
  assert.equal(edits[1].payload.version,2);
});
test('two rapid toggles preserve intent across acknowledgements', async () => {
  const { api, edits } = setup();
  api.command('a','toggle');
  api.command('a','toggle');
  assert.equal(edits[0].payload.action,'pause');
  assert.equal(edits.length,1);
  edits[0].resolve({sourceId:'a', playback:{paused:true,version:2}});
  await wait(0);
  assert.deepEqual(edits[1].payload,{sourceId:'a',version:2,action:'play'});
});
test('a replacement does not wait for the old film and ignores its delayed response',async()=>{
  const { api, edits, errors, updates }=setup();
  api.command('a','pause');
  api.command('a','seek',49);
  api.observe('b',{version:4,position:0,paused:false});
  api.command('a','seek',99);
  api.command('b','toggle');
  edits[0].reject(Object.assign(new Error('network'),{state:{source:{id:'a'},playback:{version:9}}}));
  await wait(140);
  assert.deepEqual(edits.map(e=>e.payload.sourceId),['a','b']);
  assert.deepEqual(errors,[]);
  assert.deepEqual(updates,[]);
});
test('an outdated reply must never rewind the current version',async()=>{
  const { api, edits, updates }=setup();
  api.command('a','pause');
  api.update('a',{version:7,paused:false});
  api.update('b',{version:12,paused:true});
  edits[0].resolve({sourceId:'a',playback:{version:2,paused:true}});
  await wait(0);
  api.command('a','toggle');
  assert.deepEqual(updates,[]);
  assert.deepEqual(edits[1].payload,{sourceId:'a',version:7,action:'pause'});
});
test('disconnect cancels pending edits, even if the same movie returns',async()=>{
  const { api, edits }=setup();
  api.command('a','seek',24);
  api.reset();
  api.observe('a',{version:2,position:10,paused:false});
  await wait(140);
  assert.equal(edits.length,0);
});

test('pause conveys the actual position and an override references the new version',async()=>{
  const {api,edits}=setup();
  api.command('a','toggle',25.45,undefined,90);
  assert.deepEqual(edits[0].payload,{sourceId:'a',version:1,action:'pause',position:25.45});
  edits[0].resolve({sourceId:'a',playback:{paused:true,version:2,position:25.45}});
  await wait(0);
  api.observe('a',{paused:false,waiting:'start',version:5,position:40});
  api.command('a','continue');
  assert.deepEqual(edits[1].payload,{sourceId:'a',version:5,action:'continue'});
});
