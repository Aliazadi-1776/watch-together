import { Injectable, OnApplicationShutdown } from '@nestjs/common';
import { defaults, Settings, settingsSchema } from './config.js';
import { connectStore, migrate, type Store } from './store.js';

export interface Account {
  id: number;
  username: string;
  displayName: string;
  passwordHash: string;
  role: 'member' | 'admin';
  enabled: number;
  createdAt: Date | string;
}

const accountFields = 'id, username, display_name AS "displayName", password_hash AS "passwordHash", role, enabled, created_at AS "createdAt"';
export type User = ReturnType<typeof publicUser>;
export function publicUser(row: Account) {
  return {
    id: row.id, username: row.username, displayName: row.displayName, role: row.role,
    enabled: Boolean(row.enabled), createdAt: row.createdAt
  };
}

@Injectable()
export class Database implements OnApplicationShutdown {
  private store!: Store;
  settings: Settings = defaults;

  async initialize(createSchema=process.env.WATCH_MIGRATE!=='0') {
    this.store=await connectStore();
    if(createSchema) await migrate(this.store);
    const [row]=await this.store.rows<{value:unknown}>('SELECT value FROM watch_settings WHERE id = 1');
    if(row) this.settings=settingsSchema.parse(typeof row.value==='string'?JSON.parse(row.value):row.value);
  }

  async writeSettings(settings:Settings) {
    await this.store.change(this.store.engine==='mysql'
      ? 'INSERT INTO watch_settings (id,value) VALUES(1,?) ON DUPLICATE KEY UPDATE value=?'
      : 'INSERT INTO watch_settings (id,value) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET value=?',
      [JSON.stringify(settings),JSON.stringify(settings)]);
    this.settings=settings;
  }

  async byUsername(username: string) {
    return (await this.store.rows<Account>('SELECT '+accountFields+' FROM watch_users WHERE username=?',[username]))[0];
  }

  async byId(id: number) {
    return (await this.store.rows<Account>('SELECT '+accountFields+' FROM watch_users WHERE id=?',[id]))[0];
  }

  async list() {
    return (await this.store.rows<Account>('SELECT '+accountFields+' FROM watch_users ORDER BY id LIMIT 250')).map(publicUser);
  }

  async count() {
    return Number((await this.store.rows<{n:number|string}>('SELECT COUNT(*) AS n FROM watch_users'))[0].n);
  }

  async hasAdmin() {
    return (await this.store.rows("SELECT id FROM watch_users WHERE role='admin' LIMIT 1")).length>0;
  }

  async add(username:string,name:string,hash:string,role='member') {
    await this.store.change('INSERT INTO watch_users (username,display_name,password_hash,role) VALUES (?,?,?,?)',
      [username,name,hash,role]);
    return (await this.byUsername(username)).id;
  }

  async update(id:number,patch:{username?:string;displayName?:string;enabled?:boolean;hash?:string}) {
    return this.store.change(
      'UPDATE watch_users SET username=COALESCE(?,username),display_name=COALESCE(?,display_name),'+
      'enabled=COALESCE(?,enabled),password_hash=COALESCE(?,password_hash) WHERE id=?',
      [patch.username??null,patch.displayName??null,patch.enabled===undefined?null:Number(patch.enabled),patch.hash??null,id]);
  }

  async upgrade(id:number,stored:string,hash:string) {
    return this.store.change('UPDATE watch_users SET password_hash=? WHERE id=? AND password_hash=?',[hash,id,stored]);
  }

  async remove(id:number) {
    return this.store.change("DELETE FROM watch_users WHERE id=? AND role='member'",[id]);
  }

  async onApplicationShutdown() {await this.store?.close();}
}
