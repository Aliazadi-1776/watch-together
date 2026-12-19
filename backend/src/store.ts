import { readFile } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import mysql from 'mysql2/promise';
import { Pool } from 'pg';
import { defaults } from './config.js';

type Value = number | string | null;
export interface Store {
  engine: 'mysql' | 'postgres' | 'sqlite';
  rows<T>(sql: string, values?: Value[]): Promise<T[]>;
  change(sql: string, values?: Value[]): Promise<number>;
  close(): Promise<void>;
}

const env = process.env;
export const engine = env.WATCH_DB || (env.MYSQL_HOST || env.MYSQL_SOCKET || env.MYSQL_DATABASE ? 'mysql' : 'sqlite');
const password = () => env.DB_PASSWORD_B64
  ? Buffer.from(env.DB_PASSWORD_B64,'base64').toString('utf8')
  : env.DB_PASSWORD ?? env.MYSQL_PASSWORD;
const ssl = () => env.DB_TLS === '1' ? {rejectUnauthorized:true} : undefined;

export function createPool() {
  return mysql.createPool({
    host:env.DB_HOST || env.MYSQL_HOST || '127.0.0.1',
    port:Number(env.DB_PORT || env.MYSQL_PORT || 3306),
    user:env.DB_USER || env.MYSQL_USER || 'watch_together',
    password:password(),
    database:env.DB_NAME || env.MYSQL_DATABASE || 'watch_together',
    socketPath:env.MYSQL_SOCKET || undefined,
    serverPublicKey:env.MYSQL_RSA_PUBLIC_KEY_BASE64
      ? Buffer.from(env.MYSQL_RSA_PUBLIC_KEY_BASE64,'base64') : undefined,
    connectionLimit:5, connectTimeout:5000, queueLimit:30, timezone:'Z', charset:'utf8mb4', ssl:ssl()
  });
}

export async function connectStore(): Promise<Store> {
  if(engine==='sqlite') {
    const { DatabaseSync } = await import('node:sqlite');
    const file=resolve(env.WATCH_SQLITE_FILE || 'data/watch.sqlite');
    mkdirSync(dirname(file),{recursive:true, mode:0o700});
    const db=new DatabaseSync(file);
    db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
    return {
      engine:'sqlite',
      async rows<T>(sql:string, values:Value[]=[]) {return db.prepare(sql).all(...values) as T[];},
      async change(sql,values=[]) {return Number(db.prepare(sql).run(...values).changes);},
      async close() {db.close();}
    };
  }
  if(engine==='postgres') {
    const db=new Pool({
      host:env.DB_HOST || '127.0.0.1', port:Number(env.DB_PORT || 5432),
      database:env.DB_NAME || 'watch_together',user:env.DB_USER || 'watch_together',
      password:password(), max:5, connectionTimeoutMillis:5000, ssl:ssl() ?? false
    });
    db.on('error',()=>console.warn('Idle PostgreSQL connection lost'));
    // Only the application's fixed queries pass through here. Values are bound separately.
    function bind(sql:string) {
      let n=0;
      return sql.replace(/\?/g,()=>'$'+(++n));
    }
    return {
      engine:'postgres',
      async rows<T>(sql:string,values:Value[]=[]) {return (await db.query(bind(sql),values)).rows as T[];},
      async change(sql,values=[]) {return (await db.query(bind(sql),values)).rowCount ?? 0;},
      async close(){await db.end();}
    };
  }
  if(engine!=='mysql' && engine!=='mariadb') throw Error('Unsupported WATCH_DB');
  const db=createPool();
  return {
    engine:'mysql',
    async rows<T>(sql:string,values:Value[]=[]) {return (await db.execute(sql,values))[0] as T[];},
    async change(sql,values=[]) {return (await db.execute<mysql.ResultSetHeader>(sql,values))[0].affectedRows;},
    async close(){await db.end();}
  };
}

export async function migrate(store:Store) {
  const file=store.engine==='mysql'?'001_initial.sql':store.engine+'.sql';
  const sql=await readFile(new URL('../migrations/'+file,import.meta.url),'utf8');
  for(const statement of sql.split(/;\s*(?:\n|$)/).filter(s=>s.trim())) await store.change(statement);
  await store.change(store.engine==='mysql'
    ? 'INSERT IGNORE INTO watch_settings (id, value) VALUES (1, ?)'
    : 'INSERT INTO watch_settings (id, value) VALUES (1, ?) ON CONFLICT(id) DO NOTHING',
    [JSON.stringify(defaults)]);
}
