import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {defaults} from '../dist/config.js';
import {Room} from '../dist/room.js';

function setup() {
  const room=new Room({settings:{...defaults,cleanupSeconds:0}});
  for(const [index,name] of ['host','guest'].entries()) {
    room.connect(name,{user:{id:index+1,username:name,displayName:name},tab:randomUUID(),
      session:'private-'+name,seen:Date.now(),disconnect(){}});
  }
  return room;
}
const share=(room, current=null)=>room.sourceChange('host',{mode:'screen',audio:true,current});
const film={mode:'online',format:'auto',url:'https://movies.example/media.mp4',title:'Film'};
test('screen share has one owner, does not expose a credential and ignores playback commands',()=>{
  const room=setup();
  assert.equal(share(room),null);
  const {source,playback,hostAvailable}=room.snapshot();
  assert.equal(hostAvailable,false);
  assert.equal(source.audio,true);
  assert.equal(JSON.stringify(source).includes('private-'),false);
  assert.equal(room.resumeHost('guest',source.id),false);
  assert.equal(room.resumeHost('host',source.id),true);
  assert.equal(room.snapshot().hostAvailable,true);
  assert.equal(room.sourceChange('guest',{mode:'screen',current:source.id,audio:false}),'screen_busy');
  assert.equal(room.command({sourceId:source.id,version:playback.version,action:'seek',position:12}),'invalid_playback');
  assert.equal(room.sourceChange('guest',{mode:'clear'}),'screen_busy');
  assert.equal(room.stopStream('guest',source.id),false);
  assert.equal(room.stopStream('host',source.id),true);
  assert.equal(room.source,null);
});
test('sharing preserves the prior online film position, queue, voice and chat on presenter exit',()=>{
  const room=setup();
  room.sourceChange('guest',film);
  const id=room.source.id;
  room.command({sourceId:id,version:room.playback.version,action:'seek',position:82});
  room.changeQueue({action:'bookmark'});
  room.joinVoice('guest');
  room.chat.push({body:'hello'});
  assert.equal(share(room), 'stale_playback');
  assert.equal(share(room,id),null);
  const live=room.source.id;
  room.resumeHost('host',live);
  room.peers.set('guest',{guest:'guest',host:'host'});
  room.leave('host');
  assert.equal(room.source.url,film.url);
  assert.notEqual(room.source.id,id);
  assert.equal(room.playback.paused,true);
  assert.equal(room.playback.position,82);
  assert.equal(room.queue.length,1);
  assert.equal(room.peers.size,0);
  assert.equal(room.voiceState().length,1);
  assert.equal(room.chat.length,1);
  assert.equal(room.stopStream('host',live),false);
});
test('changing movie while presenting invalidates the broadcast and all late signals',()=>{
  const room=setup();
  assert.equal(share(room),null);
  const id=room.source.id;
  room.resumeHost('host',id);
  room.sourceChange('guest',film);
  assert.equal(room.stopStream('host',id),false);
  assert.equal(room.resumeHost('host',id),false);
  assert.equal(room.hostSocket,null);
  assert.equal(room.source.url,film.url);
});
test('leaving during the share handshake and audio-free sharing both clean up',()=>{
  const room=setup();
  assert.equal(room.sourceChange('host',{mode:'screen',audio:false,current:null}),null);
  assert.equal(room.snapshot().source.audio,false);
  room.leave('host');
  assert.equal(room.source,null);
  assert.equal(room.hostSocket,null);
});
