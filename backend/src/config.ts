import { z } from 'zod';

export const path = '/watch';
export const origin = new URL(process.env.PUBLIC_ORIGIN || 'http://localhost:3407').origin;
export const secureCookie = origin.startsWith('https:');
export const cookieName = 'watch_sid';
export const cookieOptions = { httpOnly: true, secure: secureCookie, sameSite: 'strict' as const, path: path + '/' };
export const sessionMilliseconds = 24 * 60 * 60 * 1000;

const iceURL = z.string().max(250).regex(/^(?:stun|stuns|turn|turns):[a-zA-Z0-9.:[\]-]+(?:\?transport=(?:udp|tcp))?$/);
const turnURLs = z.array(iceURL.refine((value) => /^turns?:/.test(value))).max(4);
const voiceRelayURLs = (process.env.VOICE_TURN_URLS ?? '').split(',').map((url) => url.trim()).filter(Boolean);
const voiceRelaySecret = process.env.VOICE_TURN_SECRET ?? '';
if (!turnURLs.safeParse(voiceRelayURLs).success || (voiceRelayURLs.length && voiceRelaySecret.length < 16)) {
  throw new Error('Invalid voice relay configuration');
}
export const voiceRelay = voiceRelayURLs.length ? { turn: voiceRelayURLs, turnSecret: voiceRelaySecret } : null;

export const settingsSchema = z.object({
  name: z.string().trim().min(1).max(64),
  description: z.string().trim().max(180),
  maxUsers: z.number().int().min(2).max(24),
  maxFileMB: z.number().int().min(1).max(100000),
  formats: z.array(z.enum(['mp4', 'webm', 'm3u8', 'mkv', 'mov', 'm4v'])).min(1).max(6),
  chatEnabled: z.boolean(),
  chatVisible: z.boolean(),
  cleanupSeconds: z.number().int().min(0).max(300),
  messageLimit: z.number().int().min(20).max(1500),
  stun: z.array(iceURL.refine((value) => /^stuns?:/.test(value))).max(4),
  turn: turnURLs,
  turnSecret: z.string().max(200)
}).strict().refine((value) => !value.turn.length || value.turnSecret.length >= 16);

export type Settings = z.infer<typeof settingsSchema>;
export const defaults: Settings = {
  name: 'تماشای جمعی',
  description: 'اتاق خصوصی برای دیدن فیلم با دوستان',
  maxUsers: 8, maxFileMB: 16000, formats: ['mp4', 'webm', 'm3u8', 'mkv', 'mov', 'm4v'],
  chatEnabled: true, chatVisible: true, cleanupSeconds: 3, messageLimit: 500,
  stun: ['stun:stun.l.google.com:19302'], turn: [], turnSecret: ''
};

export function publicSettings(settings: Settings) {
  const { turn, turnSecret, stun, ...safe } = settings;
  return safe;
}

export const usernameSchema = z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9._-]{2,31}$/);
export const passwordSchema = z.string().min(12).refine((password) => Buffer.byteLength(password) <= 72);
const displayName = z.string().trim().min(1).max(50);
export const createUserSchema = z.object({ username: usernameSchema, displayName, password: passwordSchema }).strict();
export const updateUserSchema = createUserSchema.partial().extend({ enabled: z.boolean().optional() }).strict();
export const tabDepartureSchema = z.object({
  tab: z.uuid(),
  socketId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
}).strict();

export const transcodeEnabled = process.env.WATCH_TRANSCODE !== '0';

// A one-off observation window can expire without a second service restart.
export function playbackStatsUntil() {
  const end=Number(process.env.WATCH_PLAYBACK_STATS_UNTIL);
  if (Number.isSafeInteger(end) && end>0) return end>Date.now() ? end : 0;
  return process.env.WATCH_PLAYBACK_STATS==='1' ? Number.MAX_SAFE_INTEGER : 0;
}
