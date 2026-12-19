import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { Database, User } from './database.js';
import { publicSettings, secureCookie, transcodeEnabled, playbackStatsUntil } from './config.js';

const formats = ['mp4', 'webm', 'm3u8', 'mkv', 'mov', 'm4v'] as const;
type Format = typeof formats[number];
const title = z.string().trim().min(1).max(100);
const filmDetails = z.object({
  poster: z.string().trim().min(1).max(2048).optional(),
  year: z.number().int().min(1870).max(2200).optional(),
  duration: z.string().trim().max(40).optional(),
  genres: z.array(z.string().trim().min(1).max(40)).max(4).optional(),
  description: z.string().trim().max(1200).optional(),
  subtitleTitle: title.optional(),
  episode: z.object({ season: z.number().int().min(0).max(999), episode: z.number().int().min(1).max(9999) }).strict().optional()
}).strict();
const onlineInput = z.object({
  mode: z.literal('online'), url: z.string().trim().min(1).max(2048), title: title.optional(),
  format: z.enum(['auto', ...formats]), details: filmDetails.optional(), autoplay: z.boolean().optional()
}).strict();
const sourceInput = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('clear') }).strict(),
  onlineInput,
  z.object({mode:z.literal('screen'), current:z.uuid().nullable(), audio:z.boolean()}).strict(),
  z.object({ mode: z.literal('local'), title, format: z.enum(formats), size: z.number().int().positive() }).strict()
]);
const queueInput = z.discriminatedUnion('action', [
  z.object({ action: z.literal('add'), source: onlineInput }).strict(),
  z.object({ action: z.literal('play'), id: z.uuid() }).strict(),
  z.object({ action: z.literal('remove'), id: z.uuid() }).strict(),
  z.object({ action: z.literal('bookmark') }).strict()
]);

export const rates = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2] as const;
export const commandInput = z.object({
  sourceId: z.uuid(), version: z.number().int().min(0),
  action: z.enum(['play', 'pause', 'seek', 'rate', 'ended', 'continue']),
  position: z.number().min(0).max(86400).optional(),
  rate: z.number().optional()
}).strict();

const bufferInput = z.object({
  sourceId: z.uuid(), version: z.number().int().min(0), status: z.enum(['ready','stall','switch']),
  position: z.number().min(0).max(86400), ahead: z.number().min(0).max(86400),
}).strict();

export type OnlineSource = { id: string; mode: 'online'; title: string; format: Format | 'auto'; url: string;
  details?: z.infer<typeof filmDetails>; queueId?: string };
type Source =
  | OnlineSource
  | { id:string; mode:'screen'; title:string; format:'live'; senderName:string; audio:boolean }
  | { id: string; mode: 'local'; title: string; format: Format; sender: string; senderName: string; duration?: number };
type Playback = { waiting?: 'start'; version: number; position: number; paused: boolean; rate: number; at: number };
type ChatMessage = { id: number; username: string; displayName: string; body: string; at: number };
type Member = { bufferSync?: boolean; scheduledPlayback?: boolean; user: User; session: string; tab: string; seen: number; disconnect: () => void };
type Departure = Pick<Member, 'session' | 'tab'> & { socketId: string };
type Peer = { host: string; guest: string };

export const initialPlayback = (): Playback => ({ version: 0, position: 0, paused: true, rate: 1, at: Date.now() });

export function directURL(raw: string) {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' && (secureCookie || url.protocol !== 'http:')) return null;
    if (url.username || url.password) return null;
    const host = url.hostname.replace(/\.$/, '').toLowerCase();
    if (secureCookie && (
      host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') ||
      !host.includes('.') || isIP(host.replace(/^\[|\]$/g, ''))
    )) return null;
    return url;
  } catch {
    return null;
  }
}

@Injectable()
export class Room {
  readonly members = new Map<string, Member>();
  readonly peers = new Map<string, Peer>();
  private readonly call = new Map<string, { userId: number; muted: boolean; callId: string }>();
  hostSocket: string | null = null;
  private display: {owner:string; movie:OnlineSource|null; position:number; deadline:ReturnType<typeof setTimeout>} | null = null;
  source: Source | null = null;
  queue: OnlineSource[] = [];
  playback = initialPlayback();
  chat: ChatMessage[] = [];
  timer: ReturnType<typeof setTimeout> | null = null;
  broadcast: (event: string, value: unknown) => void = () => {};
  notify: (socket: string, event: string, value: unknown) => void = () => {};
  onMediaReset: () => void = () => {};
  private waitingFor = new Set<string>();
  private waitTimer?:NodeJS.Timeout;
  private messageID = 0;
  private lastDeparture: Departure | null = null;

  constructor(readonly db: Database) {}

  get settings() { return this.db.settings; }

  presence() {
    return [...new Map([...this.members.values()].map(({ user }) =>
      [user.id, { id: user.id, username: user.username, displayName: user.displayName, role: user.role }])).values()];
  }

  snapshot() {
    const local = this.source?.mode === 'local';
    const source = local ? {
      id: this.source!.id, mode: 'local', title: this.source!.title,
      format: this.source!.format, senderName: (this.source as Extract<Source, { mode: 'local' }>).senderName,
      duration: (this.source as Extract<Source, { mode: 'local' }>).duration
    } : this.source;
    return { source, adaptiveMedia: transcodeEnabled, playbackStats: playbackStatsUntil(), queue: this.queue, playback: this.playback, hostAvailable: (!local && this.source?.mode!=='screen') || Boolean(this.hostSocket), settings: publicSettings(this.settings) };
  }

  canJoin(user: User) {
    return this.members.size < 64 &&
      (this.presence().some(({ id }) => id === user.id) || this.presence().length < this.settings.maxUsers) &&
      [...this.members.values()].filter((member) => member.user.id === user.id).length < 5;
  }

  connect(socket: string, member: Member) {
    if (!this.canJoin(member.user)) return false;
    const last = this.lastDeparture;
    if (!this.members.size && last && (last.session !== member.session || last.tab !== member.tab)) {
      this.reset();
    }
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.lastDeparture = null;
    this.members.set(socket, member);
    this.broadcast('room:presence', this.presence());
    return true;
  }

  leave(socket: string) {
    const member = this.members.get(socket);
    if (!member) return;
    this.members.delete(socket);
    this.waitingFor.delete(socket);
    if (!this.members.size) {
      this.onMediaReset();
      if (this.playback.waiting) this.finishWait();
    } else if (this.playback.waiting && (!this.waitingFor.size || this.members.size===1)) this.finishWait();
    this.leaveVoice(socket);
    if (this.display?.owner === socket) this.stopStream(socket, this.source?.id);
    else if (this.hostSocket === socket) this.changeHost(null);
    for (const [guest, pair] of this.peers) {
      if (pair.guest === socket) {
        this.peers.delete(guest);
        this.notify(pair.host, 'stream:peer-left', guest);
      }
    }
    if (!this.members.size) this.lastDeparture = { socketId: socket, session: member.session, tab: member.tab };
    this.broadcast('room:presence', this.presence());
    this.scheduleCleanup();
  }

  confirmDeparture(session: string, tab: string, socketId: string) {
    const member = this.members.get(socketId);
    if (member?.session === session && member.tab === tab) {
      this.leave(socketId);
      member.disconnect();
    }
    const last = this.lastDeparture;
    if (!this.members.size && last?.socketId === socketId && last.session === session && last.tab === tab) {
      this.reset();
    }
  }

  scheduleCleanup() {
    if (this.members.size) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { if (!this.members.size) this.reset(); }, this.settings.cleanupSeconds * 1000);
    this.timer.unref();
  }

  private reset() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.lastDeparture = null;
    this.chat = [];
    this.clearWait();
    this.onMediaReset();
    this.forgetDisplay();
    this.source = null;
    this.queue = [];
    this.playback = initialPlayback();
    this.peers.clear();
    this.call.clear();
    this.hostSocket = null;
    this.messageID = 0;
    this.broadcast('room:reset', this.snapshot());
  }

  voiceState() {
    return [...this.call].map(([peer, participant]) => ({ peer, ...participant }));
  }

  joinVoice(socket: string) {
    const member = this.members.get(socket);
    if (!member) return 'sign_in';
    if (this.call.has(socket)) return null;
    if ([...this.call.values()].some(({ userId }) => userId === member.user.id)) return 'voice_other_tab';
    if (this.call.size >= 8) return 'voice_full';
    this.call.set(socket, { userId: member.user.id, muted: true, callId: randomUUID() });
    this.broadcast('voice:state', this.voiceState());
    return null;
  }

  leaveVoice(socket: string) {
    if (this.call.delete(socket)) this.broadcast('voice:state', this.voiceState());
  }

  muteVoice(socket: string, muted: boolean) {
    const participant = this.call.get(socket);
    if (!participant) return false;
    if (participant.muted !== muted) {
      participant.muted = muted;
      this.broadcast('voice:state', this.voiceState());
    }
    return true;
  }

  canSignalVoice(from: string, to: string, callId: string, targetId: string) {
    return from !== to && this.call.get(from)?.callId === callId && this.call.get(to)?.callId === targetId;
  }

  sourceChange(socket: string, data: unknown, start = 0) {
    const member = this.members.get(socket);
    const parsed = sourceInput.safeParse(data);
    if (!member || !parsed.success) return 'invalid_source';
    const input = parsed.data;
    if (input.mode === 'screen') {
      if (this.display) return 'screen_busy';
      if ((this.source?.id ?? null) !== input.current) return 'stale_playback';
      const id=randomUUID();
      const movie=this.source?.mode==='online' ? this.source : null;
      const position=this.currentPosition();
      // Wait until the presenter has installed its signaling listeners before inviting viewers.
      const deadline=setTimeout(()=>this.stopStream(socket,id),15000);
      this.display={ owner:socket, movie, position, deadline };
      this.activate({id,mode:'screen',format:'live',title:'اشتراک صفحه',senderName:member.user.displayName,audio:input.audio});
      return null;
    }
    if (input.mode==='clear' && this.display) {
      return this.stopStream(socket,this.source?.id) ? null : 'screen_busy';
    }
    let source: Source | null = null;
    if (input.mode === 'online') {
      const online = this.onlineSource(input);
      if (typeof online === 'string') return online;
      source = online;
    }
    if (input.mode === 'local') {
      if (!this.settings.formats.includes(input.format) || input.format === 'm3u8') return 'invalid_format';
      if (input.size > this.settings.maxFileMB * 1024 * 1024) return 'file_too_large';
      source = { id: randomUUID(), mode: 'local', title: input.title, format: input.format,
        sender: member.session + ':' + member.tab, senderName: member.user.displayName };
    }
    this.activate(source, input.mode !== 'online' || !input.autoplay, input.mode==='online' ? start : 0);
    return null;
  }

  private onlineSource(input: z.infer<typeof onlineInput>): OnlineSource | 'invalid_url' | 'invalid_format' {
    const url = directURL(input.url);
    if (!url) return 'invalid_url';
    const extension = url.pathname.split('.').at(-1)?.toLowerCase();
    const recognized = formats.find((value) => value === extension);
    const format = input.format === 'auto' ? recognized ?? 'auto' : input.format;
    if (format !== 'auto' && !this.settings.formats.includes(format)) return 'invalid_format';
    const details = input.details && {
      ...input.details, poster: input.details.poster ? directURL(input.details.poster)?.href : undefined
    };
    return { id: randomUUID(), mode: 'online', title: input.title || 'فیلم اتاق', format, url: url.href, details };
  }

  private startTime() {
    // Older players start immediately even if the room clock is set in the future.
    const schedule = this.source?.mode === 'online' && this.members.size > 1 &&
      [...this.members.values()].every((member) => member.scheduledPlayback);
    return Date.now() + (schedule ? 500 : 0);
  }

  private clearWait() {
    clearTimeout(this.waitTimer);
    this.waitTimer = undefined;
    this.waitingFor.clear();
  }

  private prepare() {
    this.clearWait();
    if (this.playback.paused || this.source?.mode !== 'online' || this.source.format === 'm3u8' || this.members.size < 2 ||
      [...this.members.values()].some(member => !member.bufferSync)) return false;
    this.waitingFor = new Set(this.members.keys());
    this.playback = { ...this.playback, waiting: 'start', at: Date.now() };
    // A background tab, blocked autoplay or failed source cannot hold a room forever.
    // The redirected catalog mirror has large first-range latency spikes.
    // Only allow extra priming for its initial MKV load, never later stalls.
    const cold=this.playback.position===0 && this.source.format==='mkv' &&
      new URL(this.source.url).hostname.endsWith('.abrtech.top');
    this.waitTimer = setTimeout(() => this.finishWait(), cold ? 22000 : 12000);
    this.waitTimer.unref();
    return true;
  }

  private notifyTime() {
    if (this.source) this.broadcast('playback:updated', { sourceId: this.source.id, playback: this.playback });
  }

  private finishWait() {
    if (!this.playback.waiting) return;
    this.clearWait();
    const at = this.startTime();
    const { waiting, ...current } = this.playback;
    this.playback = { ...current, at, version: current.version + 1 };
    this.notifyTime();
  }

  buffer(socket: string, value: unknown) {
    const member = this.members.get(socket);
    const parsed = bufferInput.safeParse(value);
    if (!member?.bufferSync || !parsed.success || this.source?.mode !== 'online') return false;
    const event = parsed.data;
    const current = this.playback;
    if (event.sourceId !== this.source.id || event.version !== current.version || current.paused) return false;
    // Older tabs send stall/switch while playing. Acknowledge local events
    // without pausing, moving, or starting a new generation of the room clock.
    if (event.status !== 'ready') return true;
    if (!current.waiting || Math.abs(event.position-current.position)>0.7 || !this.waitingFor.delete(socket)) return false;
    if (!this.waitingFor.size) this.finishWait();
    return true;
  }

  private forgetDisplay() {
    if (this.display) clearTimeout(this.display.deadline);
    this.display=null;
  }

  stopStream(socket:string, sourceId:unknown) {
    if (!this.source || this.source.id!==sourceId) return false;
    if (this.display?.owner===socket && this.source.mode==='screen') {
      const {movie,position}=this.display;
      // A late stop event must not clear a subsequently selected film.
      this.activate(movie ? {...movie,id:randomUUID()} : null,true,movie ? position : 0);
      return true;
    }
    if (this.source.mode!=='local' || socket!==this.hostSocket) return false;
    this.changeHost(null);
    return true;
  }

  private activate(source: Source | null, paused = true, position = 0) {
    if (source?.mode!=='screen') this.forgetDisplay();
    this.clearWait();
    this.onMediaReset();
    this.source = source;
    this.playback = { ...initialPlayback(), paused, position, version: this.playback.version + 1 };
    if (!paused && !this.prepare()) this.playback.at = this.startTime();
    this.hostSocket = null;
    this.peers.clear();
    this.broadcast('playback:state', this.snapshot());
  }

  changeQueue(input: unknown) {
    const result = queueInput.safeParse(input);
    if (!result.success) return 'invalid_source';
    const item = result.data;
    if (item.action === 'play' || item.action === 'remove') {
      const selected = this.queue.find(({ id }) => id === item.id);
      if (!selected) return 'queue_missing';
      if (item.action === 'play') {
        this.activate({ ...selected, id: randomUUID(), queueId: selected.id }, false);
      } else {
        this.queue = this.queue.filter(({ id }) => id !== item.id);
        this.broadcast('playback:state', this.snapshot());
      }
      return null;
    }
    const source = item.action === 'add' ? this.onlineSource(item.source) : this.source;
    if (typeof source === 'string') return source;
    if (source?.mode !== 'online') return 'invalid_source';
    if (this.queue.some(({ url }) => url === source.url)) return 'queue_duplicate';
    if (this.queue.length >= 24) return 'queue_full';
    const entry = { ...source, id: randomUUID(), queueId: undefined };
    this.queue = [...this.queue, entry];
    if (item.action === 'bookmark') this.source = { ...source, queueId: entry.id };
    this.broadcast('playback:state', this.snapshot());
    return null;
  }

  changeHost(socket: string | null) {
    if (socket === this.hostSocket) return;
    this.hostSocket = socket;
    this.peers.clear();
    if (!socket) {
      this.playback = { ...this.playback, version: this.playback.version + 1, position: this.currentPosition(), paused: true, at: Date.now() };
    }
    this.broadcast('playback:state', this.snapshot());
  }

  resumeHost(socket: string, sourceId: unknown) {
    const member = this.members.get(socket);
    const source = this.source;
    if (source?.mode==='screen') {
      if (!member || this.display?.owner!==socket || source.id!==sourceId) return false;
      clearTimeout(this.display.deadline);
      this.changeHost(socket);
      return true;
    }
    if (source?.mode !== 'local' || source.id !== sourceId || !member || source.sender !== member.session + ':' + member.tab) return false;
    this.changeHost(socket);
    return true;
  }

  setDuration(socket: string, id: string, duration: number) {
    if (socket !== this.hostSocket || this.source?.mode !== 'local' || this.source.id !== id) return false;
    if (this.source.duration !== duration) {
      this.source.duration = duration;
      this.broadcast('playback:state', this.snapshot());
    }
    return true;
  }

  currentPosition() {
    const { position, paused, rate, at } = this.playback;
    return Math.min(86400, position + (paused || this.playback.waiting ? 0 : Math.max(0, Date.now() - at) * rate / 1000));
  }

  command(data: unknown) {
    const parsed = commandInput.safeParse(data);
    if (!parsed.success) return 'invalid_playback';
    const command = parsed.data;
    if (!this.source || this.source.id !== command.sourceId || command.version !== this.playback.version) return 'stale_playback';
    if (this.source.mode === 'screen') return 'invalid_playback';
    if (this.source.mode === 'local' && !this.hostSocket) return 'host_unavailable';
    if (command.action === 'seek' && command.position === undefined) return 'invalid_playback';
    if (command.action === 'rate' && !rates.some((value) => value === command.rate)) return 'invalid_playback';
    if (command.action === 'continue') {
      if (!this.playback.waiting) return 'stale_playback';
      this.finishWait();
      return null;
    }
    if (this.playback.waiting && command.action === 'ended') return 'stale_playback';
    const queueId = this.source.mode === 'online' ? this.source.queueId : undefined;
    if (command.action === 'ended' && queueId) {
      const index = this.queue.findIndex(({ id }) => id === queueId);
      const next = index >= 0 ? this.queue[index + 1] : undefined;
      if (next) {
        this.activate({ ...next, id: randomUUID(), queueId: next.id }, false);
        return null;
      }
    }
    let position = this.currentPosition();
    let paused = this.playback.paused;
    let rate = this.playback.rate;
    if (command.action === 'play') {
      paused = false;
      if (this.playback.paused && command.position !== undefined) position = command.position;
    }
    if (command.action === 'pause' || command.action === 'ended') {
      // Honour the requesting frame without rewinding the group after a prolonged outage.
      if (command.action === 'pause' && this.source.mode === 'online' && !this.playback.waiting &&
          !this.playback.paused && command.position !== undefined && command.position < position && position - command.position <= 2) {
        position = command.position;
      }
      paused = true;
      if (command.action === 'ended' && command.position !== undefined) position = command.position;
    }
    if (command.action === 'seek') position = command.position!;
    if (command.action === 'rate') rate = command.rate!;
    if (this.source.mode === 'local' && this.source.duration) position = Math.min(position, this.source.duration);
    // Only a new start, a user seek or a rate edit during initial buffering
    // may wait for peers. Ordinary resume uses the scheduled start time.
    const prepare = command.action === 'seek' || (this.playback.paused && position === 0) ||
      (this.playback.waiting && command.action === 'rate');
    this.clearWait();
    let at = Date.now();
    if (!paused) at = this.playback.paused ? this.startTime() : Math.max(at, this.playback.at);
    this.playback = { position, paused, rate, version: this.playback.version + 1, at };
    if (prepare && !paused) this.prepare();
    this.notifyTime();
    return null;
  }

  message(socket: string, data: unknown) {
    const { chatEnabled, messageLimit } = this.settings;
    const member = this.members.get(socket);
    if (!chatEnabled || !member) return 'chat_disabled';
    const parsed = z.string().trim().min(1).max(messageLimit).safeParse(data);
    if (!parsed.success) return 'invalid_message';
    const row = { id: ++this.messageID, username: member.user.username, displayName: member.user.displayName,
      body: parsed.data, at: Date.now() };
    this.chat.push(row);
    if (this.chat.length > 150) this.chat.shift();
    this.broadcast('chat:message', row);
    return null;
  }
}
