import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Request, Response, NextFunction } from 'express';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { API } from './api.js';
import { AdaptiveMedia, QualityController } from './adaptive.js';
import { Auth } from './auth.js';
import { origin, path, secureCookie } from './config.js';
import { Database } from './database.js';
import { WatchGateway } from './gateway.js';
import { Room } from './room.js';

@Module({ controllers: [API, QualityController], providers: [Database, Room, Auth, WatchGateway, AdaptiveMedia] })
class WatchModule {}

const app = await NestFactory.create<NestExpressApplication>(WatchModule, {
  bodyParser: false, logger: ['error', 'warn']
});
const database = app.get(Database);
try {
  await database.initialize();
} catch (error) {
  const code=(error as {code?:string}).code;
  console.error('Database initialization failed', code ?? 'check database settings and permissions');
  await database.onApplicationShutdown();
  process.exit(1);
}

const media = 'https:' + (secureCookie ? '' : ' http:');
app.disable('x-powered-by');
app.use((req: Request, res: Response, next: NextFunction) => {
  res.set({
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'X-Robots-Tag': 'noindex, nofollow',
    'X-Frame-Options': 'DENY',
    'Permissions-Policy': 'microphone=(self), display-capture=(self), camera=()',
    'Content-Security-Policy': "default-src 'none'; manifest-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: https://archive.org https://*.archive.org https://image.tmdb.org https://server-hi-speed-iran.info https://images.metahub.space https://live.metahub.space; connect-src 'self' " + media + "; media-src 'self' blob: " + media + "; worker-src 'self' blob:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"
  });
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    if (req.get('origin') !== origin) return res.status(403).json({ error: 'bad_origin' });
    if (!req.is('application/json')) return res.status(415).json({ error: 'invalid_body' });
  }
  next();
});
app.useBodyParser('json', { limit: '40kb' });

const assets = resolve(process.env.FRONTEND_DIR || fileURLToPath(new URL('../../frontend/dist/', import.meta.url)));
app.useStaticAssets(assets, {
  prefix: path + '/', index: false, redirect: false, maxAge: 300_000,
  setHeaders: (res) => res.setHeader('Cache-Control', 'public, max-age=300')
});
const express = app.getHttpAdapter().getInstance();
express.get('/', (_req: Request, res: Response) => res.redirect(302,path+'/'));
express.get([path + '/', path + '/admin', path + '/admin/'], (_req: Request, res: Response) => {
  res.sendFile('index.html', { root: assets, cacheControl: false });
});
app.enableShutdownHooks();
await app.listen(Number(process.env.PORT || 3407), process.env.HOST || '127.0.0.1');
console.log('watch_ready', process.env.PORT || 3407);
