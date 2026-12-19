import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { defaults } from '../dist/config.js';
import { Room, directURL } from '../dist/room.js';

const person = (id, tab = randomUUID()) => ({
  user: { id, username: 'test-' + id, displayName: 'Test ' + id, role: 'member' },
  session: 'session' + id, tab, seen: Date.now(), disconnect() {}
});

test('one room, new participants, authoritative commands and transient history', async () => {
  const settings = { ...defaults, cleanupSeconds: 0, maxUsers: 2 };
  const room = new Room({ settings });
  const emitted = [];
  const guest = person(2);
  room.broadcast = (...event) => emitted.push(event);
  assert(room.connect('host', person(1)));
  assert(room.connect('guest', guest));
  assert(!room.connect('other', person(3)));
  assert.equal(room.sourceChange('guest', { mode: 'online', title: 'Test', format: 'auto', url: 'https://media.example/movie.m3u8' }), null);
  const { playback, source } = room.snapshot();
  assert.equal(source.format, 'm3u8');
  assert.equal(room.command({ sourceId: source.id, version: playback.version, action: 'seek', position: 15 }), null);
  assert.equal(room.command({ sourceId: source.id, version: playback.version, action: 'pause' }), 'stale_playback');
  assert.equal(room.command({ sourceId: source.id, version: room.playback.version, action: 'rate', rate: 1.5 }), null);
  assert.equal(room.command({ sourceId: source.id, version: room.playback.version, action: 'play' }), null);
  assert.equal(room.playback.rate, 1.5);
  assert.equal(room.playback.paused, false);
  assert.equal(room.message('guest', 'Hi\nthere'), null);
  assert.equal(room.message('guest', 'x'.repeat(501)), 'invalid_message');
  room.leave('host');
  assert.equal(room.chat.length, 1);
  room.leave('guest');
  assert(room.connect('new-guest', guest));
  assert.equal(room.chat.length, 1);
  const reset = new Promise((resolve) => {
    room.broadcast = (event) => { if (event === 'room:reset') resolve(); };
  });
  room.leave('new-guest');
  const keepAlive = setTimeout(() => {}, 400);
  await reset;
  clearTimeout(keepAlive);
  assert.equal(room.chat.length, 0);
  assert.equal(room.source, null);
  assert.equal(room.playback.position, 0);
  assert.equal(room.peers.size, 0);
  assert.equal(settings.maxUsers, 2);
  assert(emitted.some(([name]) => name === 'chat:message'));
});

test('new tab starts clean after last disconnect, and a confirmed close is scoped to its session', () => {
  const room = new Room({ settings: { ...defaults } });
  const owner = person(1);
  const other = person(2);
  room.connect('first', owner);
  room.sourceChange('first', { mode: 'online', title: 'Clip', url: 'https://media.example/movie.mp4', format: 'auto' });
  room.command({ sourceId: room.source.id, version: room.playback.version, action: 'seek', position: 15 });
  room.message('first', 'Transient');
  room.confirmDeparture(other.session, owner.tab, 'first');
  assert.equal(room.members.size, 1);
  room.leave('first');
  assert(room.source);
  room.connect('new-tab', person(1));
  assert.equal(room.source, null);
  assert.equal(room.playback.position, 0);
  assert.deepEqual(room.chat, []);

  room.connect('second', other);
  room.message('second', 'Still here');
  room.leave('second');
  room.confirmDeparture(other.session, other.tab, 'second');
  assert.equal(room.chat.length, 1);
  room.confirmDeparture(owner.session, room.members.get('new-tab').tab, 'new-tab');
  assert.deepEqual(room.chat, []);
  assert.equal(room.members.size, 0);
});

test('voice starts muted, is scoped to both active call generations, and leaves playback alone', () => {
  const room = new Room({ settings: { ...defaults } });
  room.connect('first', person(1));
  room.connect('same-user', person(1));
  room.connect('second', person(2));
  room.sourceChange('first', { mode: 'online', title: 'Clip', url: 'https://media.example/movie.mp4', format: 'auto' });
  const source = room.source;
  assert.equal(room.joinVoice('missing'), 'sign_in');
  assert.equal(room.joinVoice('first'), null);
  assert.equal(room.joinVoice('same-user'), 'voice_other_tab');
  assert.equal(room.joinVoice('second'), null);
  const [first, second] = room.voiceState();
  assert(first.muted && second.muted);
  assert(room.muteVoice('first', false));
  assert.equal(room.voiceState()[0].muted, false);
  assert(room.canSignalVoice('first', 'second', first.callId, second.callId));
  assert(!room.canSignalVoice('same-user', 'second', first.callId, second.callId));
  room.leaveVoice('second');
  room.joinVoice('second');
  assert(!room.canSignalVoice('first', 'second', first.callId, second.callId));
  room.leave('first');
  assert.deepEqual(room.voiceState().map(({ peer }) => peer), ['second']);
  assert.equal(room.source, source);
});

test('local source is owned by the originating tab and pauses when it disconnects', () => {
  const room = new Room({ settings: { ...defaults } });
  const host = person(1);
  room.connect('host', host);
  room.connect('guest', person(2));
  assert.equal(room.sourceChange('host', {mode: 'local', title: 'Clip', format: 'mkv', size: 2e8}), null);
  const source = room.snapshot().source;
  assert.equal(source.sender, undefined);
  assert.equal(room.snapshot().hostAvailable, false);
  assert(room.resumeHost('host', source.id));
  assert(room.snapshot().hostAvailable);
  room.leave('host');
  assert.equal(room.snapshot().hostAvailable, false);
  assert.equal(room.playback.paused, true);
  assert(!room.resumeHost('guest', source.id));
  room.connect('host-reconnect', host);
  assert(room.resumeHost('host-reconnect', source.id));
  assert.equal(room.hostSocket, 'host-reconnect');
  assert.equal(directURL('file:///etc/hosts'), null);
  assert.equal(directURL('https://user:pass@media.example/m.mp4'), null);
});

test('the in-memory queue is shared, advances once and clears with chat', () => {
  const room = new Room({ settings: { ...defaults } });
  const owner = person(1);
  room.connect('host', owner);
  const online = (file) => ({ mode: 'online', title: file, url: 'https://media.example/' + file + '.mp4', format: 'auto' });
  assert.equal(room.sourceChange('host', online('First')), null);
  const currentId = room.source.id;
  assert.equal(room.changeQueue({ action: 'bookmark' }), null);
  assert.equal(room.source.id, currentId);
  assert.equal(room.changeQueue({ action: 'add', source: online('First') }), 'queue_duplicate');
  assert.equal(room.changeQueue({ action: 'add', source: online('Second') }), null);
  const version = room.playback.version;
  assert.equal(room.command({ sourceId: currentId, version, action: 'ended' }), null);
  assert.equal(room.source.title, 'Second');
  assert.equal(room.playback.paused, false);
  assert.equal(room.command({ sourceId: currentId, version, action: 'ended' }), 'stale_playback');
  assert.equal(room.message('host', 'سلام سینما'), null);
  assert.equal(room.chat[0].displayName, owner.user.displayName);
  room.confirmDeparture(owner.session, owner.tab, 'host');
  assert.deepEqual(room.snapshot().queue, []);
  assert.deepEqual(room.chat, []);
  assert.equal(room.source, null);
});

test('picking a playable catalog source starts the shared playback immediately', () => {
  const room = new Room({ settings: { ...defaults } });
  room.connect('host', person(1));
  assert.equal(room.sourceChange('host', {
    mode: 'online', title: 'Public title', url: 'https://archive.org/download/example/movie.mp4',
    format: 'auto', autoplay: true
  }), null);
  assert.equal(room.snapshot().playback.paused, false);
  assert.equal(room.snapshot().playback.position, 0);
});

const videoFile = {mode:'online',format:'auto',autoplay:true,url:'https://media.example/movie.mp4'};
function pair() {
  const room = new Room({settings:{...defaults}});
  for (const id of [1,2]) room.connect(String(id), {...person(id), scheduledPlayback:true, bufferSync:true});
  assert.equal(room.sourceChange('1', videoFile),null);
  return room;
}
function clock(room) { return {sourceId:room.source.id,version:room.playback.version}; }
function ready(room, id, pos=room.playback.position) {
  return room.buffer(id,{...clock(room),status:'ready',position:pos,ahead:4});
}

test('online start, seek, pause at actual position, slow viewer stall and scheduled recovery', () => {
  const room=pair();
  assert.equal(room.playback.waiting,'start');
  assert.equal(room.currentPosition(),0);
  assert(ready(room,'1'));
  assert(!ready(room,'1'));
  assert(!ready(room,'2',9));
  assert.equal(room.playback.waiting,'start');
  assert(ready(room,'2'));
  assert(!room.playback.waiting);
  assert(room.playback.at>Date.now());
  const first=clock(room);
  assert.equal(room.command({...first,action:'seek',position:50}),null);
  assert.equal(room.currentPosition(),50);
  assert(!room.buffer('2',{...first,status:'ready',position:50,ahead:6}));
  assert(ready(room,'2'));
  assert(ready(room,'1'));
  room.playback.at=Date.now()-4000;
  const before=clock(room);
  const stall={...before,status:'stall',position:52.25,ahead:0};
  assert(room.buffer('2',stall));
  assert(!room.playback.waiting);
  assert.deepEqual(clock(room),before);
  assert(room.currentPosition()>=54);
  assert.equal(room.command({...clock(room),action:'pause',position:53.4}),null);
  assert.equal(room.currentPosition(),53.4);
  assert.equal(room.command({...clock(room),action:'play'}),null);
  assert(!room.playback.waiting);
  assert.equal(room.command({...clock(room),action:'seek',position:100}),null);
  assert.equal(room.playback.waiting,'start');
  room.leave('2');
  assert(!room.playback.waiting);
});

test('waiting is bounded, can be bypassed and does not outlive the movie', (t) => {
  t.mock.timers.enable({apis:['setTimeout','Date'],now:500000});
  const room=pair();
  const old=clock(room);
  assert.equal(room.command({...old,action:'continue'}),null);
  assert(!room.playback.waiting);
  assert(room.buffer('2',{...clock(room),status:'stall',ahead:0,position:0}));
  assert(!room.playback.waiting);
  room.sourceChange('1',videoFile);
  assert(!room.buffer('2',{...old,status:'ready',ahead:4,position:0}));
  t.mock.timers.tick(11000);
  assert(room.buffer('1',{...clock(room),status:'switch',position:0,ahead:0}));
  assert.equal(room.currentPosition(),0);
  t.mock.timers.tick(1000);
  assert(!room.playback.waiting);
  assert.equal(room.playback.at, Date.now()+500);
  t.mock.timers.tick(900);
  assert(room.currentPosition()>0);
  room.sourceChange('1',videoFile);
  room.sourceChange('1',{mode:'clear'});
  const stopped=room.playback.version;
  t.mock.timers.tick(24000);
  assert.equal(room.playback.version,stopped);
  assert(room.playback.paused);
});

test('live HLS, personal files and older players retain their existing clock behavior', () => {
  const room=pair();
  room.sourceChange('1',{...videoFile,url:'https://media.example/live.m3u8'});
  assert(!room.playback.waiting);
  room.sourceChange('1',{mode:'local',format:'mp4',size:5000,title:'Device'});
  room.command({...clock(room),action:'play'});
  assert(!room.playback.waiting);
  room.connect('old',person(3));
  room.sourceChange('1',videoFile);
  assert(!room.playback.waiting);
});

test('60 local stalls and quality changes never stop, rewind or rebroadcast the room clock',t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:500000});
  const room=pair();
  assert(ready(room,'1'));
  const old=clock(room);
  assert(room.buffer('1',{...old,status:'switch',position:0,ahead:0}));
  assert(ready(room,'2'));
  assert(!room.playback.waiting);
  const playing=clock(room);
  const signals=[];
  room.broadcast=(...args)=>signals.push(args);
  assert(!room.buffer('1',{...old,status:'stall',position:0,ahead:0}));
  assert(!room.buffer('stranger',{...playing,status:'switch',position:0,ahead:0}));
  for(let i=0;i<60;i++){
    t.mock.timers.tick(5000);
    for(const status of ['stall','switch']){
      assert(room.buffer('2',{...playing,status,position:room.currentPosition()-1.1,ahead:0}));
      assert(!room.playback.waiting);
    }
    t.mock.timers.tick(1800);
  }
  assert.deepEqual(signals,[]);
  assert.deepEqual(clock(room),playing);
  assert.equal(room.currentPosition(),407.5);
  assert.equal(room.command({...playing,action:'pause',position:380}),null);
  assert.equal(room.currentPosition(),407.5);
});

test('quality samples expire, reject extras and stale sources, and log no user or movie identifiers',async t=>{
  const {WatchGateway}=await import('../dist/gateway.js');
  const originals={...process.env};
  t.after(()=>{
    for(const key of ['WATCH_PLAYBACK_STATS','WATCH_PLAYBACK_STATS_UNTIL']){
      if (originals[key]===undefined) delete process.env[key];
      else process.env[key]=originals[key];
    }
  });
  t.mock.timers.enable({apis:['Date','setTimeout'],now:500000});
  process.env.WATCH_PLAYBACK_STATS='0';
  process.env.WATCH_PLAYBACK_STATS_UNTIL='0';
  const room=pair();
  assert(ready(room,'1') && ready(room,'2'));
  const api=new WatchGateway(room,{active:()=>true});
  const socket={id:'2',data:{}};
  const data={...clock(room),height:144,mode:'auto',state:'playing',ahead:12,drift:-24};
  const logged=[];
  t.mock.method(console,'log',(...args)=>logged.push(args));
  api.sample(socket,data);
  process.env.WATCH_PLAYBACK_STATS_UNTIL='530000';
  assert.equal(room.snapshot().playbackStats,530000);
  api.sample(socket,{...data,extra:'private'});
  api.sample(socket,{...data,sourceId:randomUUID()});
  assert.equal(logged.length,0);
  api.sample(socket,data);
  api.sample(socket,data);
  assert.equal(logged.length,1);
  assert.deepEqual(JSON.parse(logged[0][1]),{viewer:2,height:144,mode:'auto',state:'playing',ahead:12,driftMs:-24});
  t.mock.timers.tick(31000);
  assert.equal(room.snapshot().playbackStats,0);
  api.sample(socket,data);
  assert.equal(logged.length,1);
});
