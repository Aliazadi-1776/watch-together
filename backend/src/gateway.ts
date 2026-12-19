import { OnApplicationShutdown } from '@nestjs/common';
import {
  ConnectedSocket, MessageBody, OnGatewayConnection, OnGatewayDisconnect,
  OnGatewayInit, SubscribeMessage, WebSocketGateway
} from '@nestjs/websockets';
import { z } from 'zod';
import type { Server, Socket } from 'socket.io';
import { RoomHistory, historyAction } from './history.js';
import { Auth } from './auth.js';
import { origin, path, tabDepartureSchema, playbackStatsUntil } from './config.js';
import { Room } from './room.js';

// Explicitly opt-in, bounded diagnostics. Never log URLs, titles, addresses,
// user IDs, socket IDs, cookies or the film timestamp.
const sampleSchema = z.object({
  sourceId:z.uuid(), version:z.number().int().nonnegative(),
  height:z.number().int().min(0).max(8192),
  mode:z.enum(['auto','original','fallback','hls','720','480','360','240','144']),
  state:z.enum(['playing','seeking','error','buffering','blocked']),
  ahead:z.number().min(0).max(600), drift:z.number().int().min(-60000).max(60000)
}).strict();

const signalSchema = z.object({
  sourceId: z.uuid(),
  peer: z.string().regex(/^[a-zA-Z0-9_-]{10,40}$/),
  type: z.enum(['offer', 'answer', 'ice']),
  payload: z.unknown()
}).strict();
const voicePeer = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const voiceRoute = { peer: voicePeer, callId: z.uuid(), targetId: z.uuid() };
const audioSdp = z.string().min(1).max(12_000).refine((sdp) => {
  const media = sdp.match(/^m=\S+/gm);
  return media?.length === 1 && media[0] === 'm=audio';
});
const voiceSignalSchema = z.discriminatedUnion('type', [
  z.object({ ...voiceRoute, type: z.literal('offer'), payload: z.object({ type: z.literal('offer'), sdp: audioSdp }).strict() }).strict(),
  z.object({ ...voiceRoute, type: z.literal('answer'), payload: z.object({ type: z.literal('answer'), sdp: audioSdp }).strict() }).strict(),
  z.object({
    ...voiceRoute, type: z.literal('ice'),
    payload: z.object({
      candidate: z.string().max(2048), sdpMid: z.string().max(64).nullable().optional(),
      sdpMLineIndex: z.number().int().min(0).max(1).nullable().optional(),
      usernameFragment: z.string().max(256).nullable().optional()
    }).strict()
  }).strict()
]);

@WebSocketGateway({
  path: path + '/socket.io',
  maxHttpBufferSize: 40 * 1024,
  pingInterval: 12_000,
  pingTimeout: 10_000,
  allowRequest: (req: { headers: Record<string, unknown> }, callback: (error: string | null, valid: boolean) => void) => {
    const header = req.headers.origin;
    callback(null, !header || header === origin);
  }
})
export class WatchGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect, OnApplicationShutdown {
  private server!: Server;
  private readonly history = new RoomHistory();
  private timer!: ReturnType<typeof setInterval>;
  private readonly channel = 'watch-room';

  constructor(readonly room: Room, readonly auth: Auth) {}

  afterInit(server: Server) {
    this.server = server;
    this.room.broadcast = (event, data) => server.to(this.channel).emit(event, data);
    this.room.notify = (id, event, data) => server.to(id).emit(event, data);
    this.auth.revokeSockets = (sessionId) => server.in('session:' + sessionId).disconnectSockets(true);
    server.use((socket, next) => {
      const session = this.auth.byCookie(socket.handshake.headers.cookie);
      if (!session) return next(new Error('sign_in'));
      const tab = z.uuid().safeParse(socket.handshake.auth?.tab);
      if (!tab.success) return next(new Error('invalid_client'));
      const departure = tabDepartureSchema.safeParse(socket.handshake.auth?.departure);
      if (departure.success) {
        this.room.confirmDeparture(session.id, departure.data.tab, departure.data.socketId);
      }
      if (!this.room.canJoin(session.user)) return next(new Error('room_full'));
      socket.data.session = session.id;
      socket.data.tab = tab.data;
      next();
    });
    this.timer = setInterval(() => {
      for (const [id, member] of this.room.members) {
        if (Date.now() - member.seen > 35_000 || !this.auth.active(member.session)) {
          this.room.leave(id);
          member.disconnect();
        }
      }
    }, 5000);
    this.timer.unref();
  }

  async handleConnection(socket: Socket) {
    const session = this.auth.active(socket.data.session);
    if (!session || !this.room.connect(socket.id, {
      user: session.user, session: session.id, tab: socket.data.tab, seen: Date.now(),
      bufferSync: socket.handshake.auth?.bufferSync === true,
      scheduledPlayback: socket.handshake.auth?.scheduledPlayback === true,
      disconnect: () => socket.disconnect(true)
    })) return socket.disconnect(true);
    await socket.join([this.channel, 'session:' + session.id]);
    if (this.auth.active(session.id) && this.room.members.has(socket.id)) {
      socket.emit('playback:state', this.room.snapshot());
      socket.emit('room:presence', this.room.presence());
      socket.emit('chat:history', this.room.settings.chatEnabled ? this.room.chat : []);
      socket.emit('voice:state', this.room.voiceState());
    } else socket.disconnect(true);
  }

  handleDisconnect(socket: Socket) { this.room.leave(socket.id); }
  onApplicationShutdown() {
    clearInterval(this.timer);
    this.server?.disconnectSockets(true);
    return this.history.flush().then(()=>undefined);
  }

  private permitted(socket: Socket, type: string, maximum = 36) {
    const session = this.auth.active(socket.data.session);
    if (!session || !this.room.members.has(socket.id)) return { error: 'sign_in' };
    if (!this.auth.permit(type + ':' + session.user.id, maximum, 10_000)) return { error: 'try_later' };
    return null;
  }

  @SubscribeMessage('room:heartbeat')
  heartbeat(@ConnectedSocket() socket: Socket, @MessageBody() _data: unknown) {
    const member = this.room.members.get(socket.id);
    if (!member || !this.auth.active(member.session)) {
      socket.disconnect(true);
      return { error: 'sign_in' };
    }
    member.seen = Date.now();
    return { now: member.seen };
  }

  @SubscribeMessage('playback:source')
  source(@ConnectedSocket() socket: Socket, @MessageBody() data: unknown) {
    const denied = this.permitted(socket, 'source', 12);
    if (denied) return denied;
    const error = this.room.sourceChange(socket.id, data);
    return error ? { error } : { ok: true, sourceId: this.room.source?.id };
  }

  @SubscribeMessage('history:progress')
  progress(@ConnectedSocket() socket:Socket,@MessageBody() data:unknown) {
    if (this.permitted(socket,'progress',12)) return;
    const {source,playback}=this.room;
    if (source?.mode==='online' && !playback.waiting)
      this.history.mark(source,playback.version,this.room.currentPosition(),data);
  }

  @SubscribeMessage('history:action')
  async historyRequest(@ConnectedSocket() socket:Socket,@MessageBody() data:unknown) {
    const denied=this.permitted(socket,'history',20);
    if (denied) return denied;
    const parsed=historyAction.safeParse(data);
    if (!parsed.success) return {error:'invalid_source'};
    const request=parsed.data;
    const current=this.room.source;
    if (request.action==='list') return {items:this.history.list(),saved:await this.history.flush()};
    if (request.action==='remove') {
      this.history.remove(request.id,current?.mode==='online'?current:undefined);
      return await this.history.flush() ? {items:this.history.list()} : {error:'history_error'};
    }
    if ((current?.id??null)!==request.current) return {error:'stale_playback'};
    const entry=this.history.get(request.id);
    if (!entry) return {error:'history_missing'};
    const error=this.room.sourceChange(socket.id,entry.video,request.restart?0:entry.position);
    return error ? {error} : {ok:true};
  }

  @SubscribeMessage('playback:sample')
  sample(@ConnectedSocket() socket:Socket, @MessageBody() data:unknown) {
    if (!playbackStatsUntil() || this.room.source?.mode!=='online' ||
        this.room.playback.paused || this.room.playback.waiting) return;
    const member=this.room.members.get(socket.id);
    if (!member || !this.auth.active(member.session)) return;
    const now=Date.now();
    if (now-(socket.data.lastPlaybackSample ?? 0)<12000) return;
    const parsed=sampleSchema.safeParse(data);
    if (!parsed.success || parsed.data.sourceId!==this.room.source.id ||
        parsed.data.version!==this.room.playback.version) return;
    socket.data.lastPlaybackSample=now;
    const {height,mode,state,ahead,drift}=parsed.data;
    const viewer=[...this.room.members.keys()].indexOf(socket.id)+1;
    console.log('watch_quality', JSON.stringify({viewer,height,mode,state,ahead,driftMs:drift}));
  }

  @SubscribeMessage('playback:buffer')
  buffer(@ConnectedSocket() socket: Socket, @MessageBody() data: unknown) {
    const denied = this.permitted(socket, 'buffer', 40);
    if (denied) return denied;
    return { ok: this.room.buffer(socket.id, data) };
  }

  @SubscribeMessage('playback:command')
  command(@ConnectedSocket() socket: Socket, @MessageBody() data: unknown) {
    const denied = this.permitted(socket, 'playback');
    if (denied) return denied;
    const error = this.room.command(data);
    if (error) return { error, state: this.room.snapshot() };
    return { ok: true, sourceId: this.room.source?.id, playback: this.room.playback };
  }

  @SubscribeMessage('queue:change')
  queue(@ConnectedSocket() socket: Socket, @MessageBody() data: unknown) {
    const denied = this.permitted(socket, 'queue', 24);
    if (denied) return denied;
    const error = this.room.changeQueue(data);
    return error ? { error } : { ok: true };
  }

  @SubscribeMessage('chat:send')
  chat(@ConnectedSocket() socket: Socket, @MessageBody() message: unknown) {
    const denied = this.permitted(socket, 'chat', 20);
    if (denied) return denied;
    const error = this.room.message(socket.id, message);
    return error ? { error } : { ok: true };
  }

  @SubscribeMessage('voice:join')
  joinVoice(@ConnectedSocket() socket: Socket) {
    const denied = this.permitted(socket, 'voice:join', 10);
    if (denied) return denied;
    const error = this.room.joinVoice(socket.id);
    return error ? { error } : { ok: true, people: this.room.voiceState() };
  }

  @SubscribeMessage('voice:leave')
  leaveVoice(@ConnectedSocket() socket: Socket) {
    this.room.leaveVoice(socket.id);
    return { ok: true };
  }

  @SubscribeMessage('voice:mute')
  muteVoice(@ConnectedSocket() socket: Socket, @MessageBody() muted: unknown) {
    const denied = this.permitted(socket, 'voice:mute', 30);
    if (denied) return denied;
    if (typeof muted !== 'boolean') return { error: 'invalid_signal' };
    return this.room.muteVoice(socket.id, muted) ? { ok: true } : { error: 'voice_not_joined' };
  }

  @SubscribeMessage('voice:signal')
  signalVoice(@ConnectedSocket() socket: Socket, @MessageBody() value: unknown) {
    const denied = this.permitted(socket, 'voice:signal', 240);
    if (denied) return denied;
    const parsed = voiceSignalSchema.safeParse(value);
    if (!parsed.success) return { error: 'invalid_signal' };
    const { peer, callId, targetId, type, payload } = parsed.data;
    if (!this.room.canSignalVoice(socket.id, peer, callId, targetId)) return { error: 'voice_not_joined' };
    if (type !== 'ice' && (type === 'offer') !== (socket.id < peer)) return { error: 'invalid_signal' };
    this.server.to(peer).emit('voice:signal', { peer: socket.id, callId, targetId, type, payload });
    return { ok: true };
  }

  @SubscribeMessage('stream:resume')
  resume(@ConnectedSocket() socket: Socket, @MessageBody() id: unknown) {
    const denied = this.permitted(socket, 'resume', 12);
    if (denied) return denied;
    return this.room.resumeHost(socket.id, id) ? { ok: true } : { error: 'host_unavailable' };
  }

  @SubscribeMessage('stream:metadata')
  metadata(@ConnectedSocket() socket: Socket, @MessageBody() value: unknown) {
    const denied = this.permitted(socket, 'metadata', 12);
    if (denied) return denied;
    const parsed = z.object({ sourceId: z.uuid(), duration: z.number().positive().max(86400) }).strict().safeParse(value);
    if (!parsed.success || !this.room.setDuration(socket.id, parsed.data.sourceId, parsed.data.duration)) {
      return { error: 'invalid_signal' };
    }
    return { ok: true };
  }

  @SubscribeMessage('stream:stop')
  stop(@ConnectedSocket() socket: Socket, @MessageBody() id: unknown) {
    // Stopping one's own share must remain possible even after a burst of retries.
    if (this.room.members.has(socket.id)) this.room.stopStream(socket.id, id);
    return { ok: true };
  }

  @SubscribeMessage('stream:request')
  request(@ConnectedSocket() socket: Socket, @MessageBody() sourceId: unknown) {
    const denied = this.permitted(socket, 'request', 12);
    if (denied) return denied;
    const host = this.room.hostSocket;
    if ((this.room.source?.mode !== 'local' && this.room.source?.mode !== 'screen') || this.room.source.id !== sourceId || !host || host === socket.id) {
      return { error: 'host_unavailable' };
    }
    this.room.peers.set(socket.id, { host, guest: socket.id });
    this.server.to(host).emit('stream:request', { peer: socket.id, sourceId });
    return { ok: true };
  }

  @SubscribeMessage('stream:signal')
  signal(@ConnectedSocket() socket: Socket, @MessageBody() value: unknown) {
    const denied = this.permitted(socket, 'signal', 240);
    if (denied) return denied;
    const parsed = signalSchema.safeParse(value);
    if (!parsed.success || parsed.data.sourceId !== this.room.source?.id) return { error: 'invalid_signal' };
    const { peer, sourceId, type, payload } = parsed.data;
    const senderIsHost = this.room.hostSocket === socket.id;
    const pair = this.room.peers.get(senderIsHost ? peer : socket.id);
    if (!pair || (senderIsHost ? pair.host !== socket.id : pair.host !== peer)) return { error: 'invalid_signal' };
    const permittedType = type === 'ice' ||
      (type === 'offer' && senderIsHost) || (type === 'answer' && !senderIsHost);
    if (!permittedType || !payload || typeof payload !== 'object') return { error: 'invalid_signal' };
    this.server.to(peer).emit('stream:' + type, { peer: socket.id, sourceId, payload });
    return { ok: true };
  }
}
