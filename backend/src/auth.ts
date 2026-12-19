import { Injectable } from '@nestjs/common';
import { createHash, randomBytes, scrypt as derive, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { compare, hash } from 'bcryptjs';
import { Database, publicUser, User } from './database.js';
import { cookieName, sessionMilliseconds } from './config.js';

type Session = { id: string; user: User; expires: number };
const digest = (token: string) => createHash('sha256').update(token).digest('hex');
const scrypt = promisify(derive);
const dummy = await hash(randomBytes(24).toString('hex'), 12);
export const passwordHash = (password: string) => hash(password, 12);

@Injectable()
export class Auth {
  readonly sessions = new Map<string, Session>();
  readonly rates = new Map<string, { count: number; until: number }>();
  revokeSockets: (sessionId: string) => void = () => {};
  checks = 0;
  private lastPurge = 0;

  constructor(readonly db: Database) {}

  permit(key: string, maximum: number, window = 60_000) {
    const now = Date.now();
    if (now - this.lastPurge > 10_000) {
      for (const [name, entry] of this.rates) if (entry.until <= now) this.rates.delete(name);
      for (const session of this.sessions.values()) if (session.expires <= now) this.remove(session);
      this.lastPurge = now;
    }
    let entry = this.rates.get(key);
    if (!entry || entry.until <= now) {
      if (!entry && this.rates.size >= 3000) return false;
      entry = { count: 0, until: now + window };
      this.rates.set(key, entry);
    }
    return entry.count++ < maximum;
  }

  byCookie(raw?: string) {
    const cookie = raw?.split(';').map((part) => part.trim()).find((part) => part.startsWith(cookieName + '='));
    const token = cookie?.slice(cookieName.length + 1);
    if (!token || !/^[0-9a-f]{64}$/.test(token)) return null;
    return this.active(digest(token));
  }

  active(id: string) {
    const session = this.sessions.get(id);
    return session && session.expires > Date.now() ? session : null;
  }

  async check(username: string, password: string) {
    const account = await this.db.byUsername(username);
    const stored = account?.passwordHash ?? dummy;
    let valid;
    let acceptableHash = stored;
    if (stored.startsWith('scrypt:')) {
      const [, salt, expected] = stored.split(':');
      const derived = await scrypt(password, salt, 64) as Buffer;
      valid = timingSafeEqual(derived, Buffer.from(expected, 'hex'));
      if (valid && account.enabled && Buffer.byteLength(password) <= 72) {
        const upgraded = await passwordHash(password);
        if (await this.db.upgrade(account.id,stored,upgraded)) acceptableHash = upgraded;
      }
    } else {
      valid = Buffer.byteLength(password) <= 72 && await compare(password, stored);
    }
    if (!valid || !account?.enabled) return null;
    const current = await this.db.byId(account.id);
    return current?.enabled && current.username === account.username && current.passwordHash === acceptableHash ? publicUser(current) : null;
  }

  start(user: User) {
    const token = randomBytes(32).toString('hex');
    const id = digest(token);
    this.sessions.set(id, { id, user, expires: Date.now() + sessionMilliseconds });
    return token;
  }

  remove(session: Session | null) {
    if (session && this.sessions.delete(session.id)) this.revokeSockets(session.id);
  }

  revokeUser(id: number) {
    for (const session of this.sessions.values()) if (session.user.id === id) this.remove(session);
  }
}
