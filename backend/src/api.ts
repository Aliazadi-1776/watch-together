import {
  Body, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, HttpException,
  NotFoundException, Param, ParseIntPipe, Patch, Post, Put, Query, Req, Res, UnauthorizedException
} from '@nestjs/common';
import { createHmac } from 'node:crypto';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { Auth, passwordHash } from './auth.js';
import { ccloudMediaAddress, ccloudMediaSource, relayCCloud } from './ccloud-media.js';
import {
  cookieName, cookieOptions, createUserSchema, path, publicSettings, sessionMilliseconds,
  settingsSchema, tabDepartureSchema, updateUserSchema, usernameSchema, voiceRelay
} from './config.js';
import { Database, publicUser } from './database.js';
import { Room } from './room.js';
import { archiveSources, cinemetaDetails, cloudEpisodes, loadSubtitle, popularTitles, publicEpisodeSources, publicPlayableTitles, publicTitleSources,
  searchCatalog, subtitleTitles, subtitleVersions } from './catalog.js';

function validate<T>(schema: z.ZodType<T>, value: unknown, error: string): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new HttpException({ error }, 400);
  return result.data;
}

const loginSchema = z.object({ username: usernameSchema, password: z.string().min(1).max(128) }).strict();
function duplicate(error: unknown) {
  if (!error || typeof error !== 'object') return false;
  const {code,errcode} = error as {code?:string;errcode?:number};
  return code==='ER_DUP_ENTRY' || code==='23505' || (code==='ERR_SQLITE_ERROR' && errcode===2067);
}
const limited = () => new HttpException({ error: 'try_later' }, 429);
const searchQuery = z.string().trim().min(2).max(100);
const archiveId = z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,139}$/);
const subtitleSlug = z.string().regex(/^[a-z0-9-]{1,140}$/);
const numericId = z.string().regex(/^\d{1,12}$/);
const imdbId = z.string().regex(/^tt\d{7,12}$/);
const episodeSchema = z.object({
  season: z.string().regex(/^\d{1,3}$/).transform(Number),
  episode: z.string().regex(/^\d{1,4}$/).transform(Number).pipe(z.number().min(1))
});

function subtitleEpisode(season: unknown, episode: unknown) {
  if (season === undefined && episode === undefined) return undefined;
  return validate(episodeSchema, { season, episode }, 'invalid_search');
}

@Controller(path.slice(1) + '/api')
export class API {
  constructor(readonly auth: Auth, readonly db: Database, readonly room: Room) {}

  private signedIn(req: Request) {
    const session = this.auth.byCookie(req.headers.cookie);
    if (!session) throw new UnauthorizedException({ error: 'sign_in' });
    return session;
  }

  private admin(req: Request) {
    const session = this.signedIn(req);
    if (session.user.role !== 'admin') throw new ForbiddenException({ error: 'admin_only' });
    return session;
  }

  @Get('health')
  health() { return { ok: true }; }

  @Get('media/ccloud/:ticket')
  async ccloudMedia(@Req() req: Request, @Res() res: Response, @Param('ticket') ticket: string) {
    this.signedIn(req);
    const current = this.room.source;
    const source = ccloudMediaSource(ticket);
    if (!source || current?.mode !== 'online' || current.url !== ccloudMediaAddress(ticket)) {
      throw new NotFoundException({ error: 'invalid_source' });
    }
    return relayCCloud(source, req, res);
  }

  private catalogMember(req: Request) {
    const { user } = this.signedIn(req);
    if (!this.auth.permit('catalog:' + user.id, 32, 60_000)) throw limited();
  }

  @Get('catalog/search')
  search(@Req() req: Request, @Query('q') query: unknown, @Query('kind') kind: unknown) {
    this.catalogMember(req);
    return searchCatalog(validate(searchQuery, query, 'invalid_search'),
      validate(z.enum(['all', 'movie', 'series', 'animation', 'documentary']).default('all'), kind, 'invalid_search'));
  }

  @Get('catalog/popular')
  async popular(@Req() req: Request) {
    this.catalogMember(req);
    try { return { items: await popularTitles() }; }
    catch { throw new HttpException({ error: 'catalog_unavailable' }, 502); }
  }

  @Get('catalog/ready')
  async ready(@Req() req: Request) {
    this.catalogMember(req);
    try { return { items: await publicPlayableTitles() }; }
    catch { throw new HttpException({ error: 'catalog_unavailable' }, 502); }
  }

  @Get('catalog/play/:type/:id')
  async playSources(@Req() req: Request, @Param('type') rawType: string, @Param('id') rawId: string) {
    this.catalogMember(req);
    const type = validate(z.enum(['movie', 'series']), rawType, 'invalid_search');
    const id = validate(imdbId, rawId, 'invalid_search');
    try { return await publicTitleSources(type, id); }
    catch { throw new HttpException({ error: 'catalog_unavailable' }, 502); }
  }

  @Get('catalog/archive/:id')
  async archive(@Req() req: Request, @Param('id') rawId: string) {
    this.catalogMember(req);
    const id = validate(archiveId, rawId, 'invalid_search');
    try { return { sources: await archiveSources(id) }; }
    catch { throw new HttpException({ error: 'catalog_unavailable' }, 502); }
  }

  @Get('catalog/play/series/:id/:season/:episode')
  async seriesPlayback(@Req() req: Request, @Param('id') rawId: string,
    @Param('season') season: string, @Param('episode') episode: string) {
    this.catalogMember(req);
    const id = validate(imdbId, rawId, 'invalid_search');
    const position = validate(episodeSchema, { season, episode }, 'invalid_search');
    const result = await publicEpisodeSources(id, position).catch(() => {
      throw new HttpException({ error: 'catalog_unavailable' }, 502);
    });
    if (!result) throw new NotFoundException({ error: 'invalid_search' });
    return result;
  }

  @Get('catalog/ccloud/:id/episodes')
  async episodes(@Req() req: Request, @Param('id') rawId: string) {
    this.catalogMember(req);
    const id = validate(numericId, rawId, 'invalid_search');
    try { return { seasons: await cloudEpisodes(id) }; }
    catch { throw new HttpException({ error: 'catalog_unavailable' }, 502); }
  }

  @Get('catalog/cinemeta/:type/:id')
  async metadata(@Req() req: Request, @Param('type') rawType: string, @Param('id') rawId: string) {
    this.catalogMember(req);
    const type = validate(z.enum(['movie', 'series']), rawType, 'invalid_search');
    const id = validate(imdbId, rawId, 'invalid_search');
    try { return { item: await cinemetaDetails(type, id) }; }
    catch { throw new HttpException({ error: 'catalog_unavailable' }, 502); }
  }

  @Get('subtitles/search')
  async subtitles(@Req() req: Request, @Query('q') query: unknown, @Query('season') season: unknown, @Query('episode') episode: unknown) {
    this.catalogMember(req);
    const name = validate(searchQuery, query, 'invalid_search');
    const position = subtitleEpisode(season, episode);
    try { return { titles: await subtitleTitles(name, position) }; }
    catch { throw new HttpException({ error: 'subtitles_unavailable' }, 502); }
  }

  @Get('subtitles/:slug')
  async versions(@Req() req: Request, @Param('slug') rawSlug: string, @Query('season') season: unknown, @Query('episode') episode: unknown) {
    this.catalogMember(req);
    const slug = validate(subtitleSlug, rawSlug, 'invalid_search');
    const position = subtitleEpisode(season, episode);
    try { return { versions: await subtitleVersions(slug, position) }; }
    catch { throw new HttpException({ error: 'subtitles_unavailable' }, 502); }
  }

  @Get('subtitles/:slug/:id')
  async subtitle(@Req() req: Request, @Res() res: Response, @Param('slug') rawSlug: string, @Param('id') rawId: string,
    @Query('season') season: unknown, @Query('episode') episode: unknown) {
    this.catalogMember(req);
    const slug = validate(subtitleSlug, rawSlug, 'invalid_search');
    const id = validate(numericId, rawId, 'invalid_search');
    const position = subtitleEpisode(season, episode);
    try {
      const { text, extension } = await loadSubtitle(slug, id, position);
      res.type('application/octet-stream').set('X-Subtitle-Extension', extension).send(text);
    } catch { throw new HttpException({ error: 'subtitles_unavailable' }, 502); }
  }

  @Get('session')
  session(@Req() req: Request) {
    return { user: this.auth.byCookie(req.headers.cookie)?.user ?? null, settings: publicSettings(this.db.settings) };
  }

  @Post('login')
  @HttpCode(200)
  async login(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Body() value: unknown) {
    const ip = (process.env.TRUST_PROXY==='1' && req.get('x-real-ip')) || req.socket.remoteAddress;
    if (!this.auth.permit('ip:' + ip, 60) || this.auth.checks >= 3 || this.auth.sessions.size >= 300) throw limited();
    const input = validate(loginSchema, value, 'invalid_login');
    if (!this.auth.permit('login:' + ip + ':' + input.username, 8)) throw limited();
    this.auth.checks++;
    try {
      const user = await this.auth.check(input.username, input.password);
      if (!user) throw new UnauthorizedException({ error: 'invalid_login' });
      this.auth.remove(this.auth.byCookie(req.headers.cookie));
      res.cookie(cookieName, this.auth.start(user), { ...cookieOptions, maxAge: sessionMilliseconds });
      return { user };
    } finally {
      this.auth.checks--;
    }
  }

  @Post('logout')
  @HttpCode(200)
  logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    this.auth.remove(this.auth.byCookie(req.headers.cookie));
    res.clearCookie(cookieName, cookieOptions);
    return { ok: true };
  }

  @Post('room/leave')
  @HttpCode(200)
  leaveRoom(@Req() req: Request, @Body() value: unknown) {
    const session = this.signedIn(req);
    const { tab, socketId } = validate(tabDepartureSchema, value, 'invalid_client');
    this.room.confirmDeparture(session.id, tab, socketId);
    return { ok: true };
  }

  @Get('ice')
  ice(@Req() req: Request) {
    const { user } = this.signedIn(req);
    return this.iceConfiguration(user.id, this.db.settings);
  }

  @Get('voice/ice')
  voiceIce(@Req() req: Request) {
    const { user } = this.signedIn(req);
    return this.iceConfiguration(user.id, voiceRelay ?? this.db.settings);
  }

  private iceConfiguration(userId: number, { turn, turnSecret }: { turn: string[]; turnSecret: string }) {
    const { stun } = this.db.settings;
    const iceServers: { urls: string[]; username?: string; credential?: string }[] = [];
    if (stun.length) iceServers.push({ urls: stun });
    if (turn.length && turnSecret) {
      const username = Math.floor(Date.now() / 1000 + 3600) + ':' + userId;
      const credential = createHmac('sha1', turnSecret).update(username).digest('base64');
      iceServers.push({ urls: turn, username, credential });
    }
    return { iceServers };
  }

  @Get('admin/overview')
  async overview(@Req() req: Request) {
    this.admin(req);
    return { totalUsers: await this.db.count(), onlineUsers: this.room.presence().length,
      connections: this.room.members.size, mode: this.room.source?.mode ?? null, status: 'ready' };
  }

  @Get('admin/settings')
  settings(@Req() req: Request) {
    this.admin(req);
    const { turnSecret, ...settings } = this.db.settings;
    return { ...settings, turnConfigured: Boolean(turnSecret) };
  }

  @Put('admin/settings')
  async saveSettings(@Req() req: Request, @Body() value: unknown) {
    const session = this.admin(req);
    if (!this.auth.permit('settings:' + session.user.id, 12)) throw limited();
    const input = validate(z.record(z.string(), z.unknown()), value, 'invalid_settings');
    if (input.turnSecret === undefined) input.turnSecret = this.db.settings.turnSecret;
    const settings = validate(settingsSchema, input, 'invalid_settings');
    await this.db.writeSettings(settings);
    this.room.scheduleCleanup();
    this.room.broadcast('playback:state', this.room.snapshot());
    return { ok: true };
  }

  @Get('admin/users')
  list(@Req() req: Request) {
    this.admin(req);
    return this.db.list();
  }

  @Post('admin/users')
  async add(@Req() req: Request, @Body() value: unknown) {
    const session = this.admin(req);
    if (!this.auth.permit('account:' + session.user.id, 10) || this.auth.checks >= 3) throw limited();
    const input = validate(createUserSchema, value, 'invalid_account');
    this.auth.checks++;
    try {
      const id = await this.db.add(input.username, input.displayName, await passwordHash(input.password));
      return publicUser((await this.db.byId(id))!);
    } catch (error) {
      if (duplicate(error)) throw new ConflictException({ error: 'username_taken' });
      throw error;
    } finally {
      this.auth.checks--;
    }
  }

  @Patch('admin/users/:id')
  async update(@Req() req: Request, @Param('id', ParseIntPipe) id: number, @Body() value: unknown) {
    const session = this.admin(req);
    if (!this.auth.permit('account:' + session.user.id, 16) || this.auth.checks >= 3) throw limited();
    const { password, ...input } = validate(updateUserSchema, value, 'invalid_account');
    const original = await this.db.byId(id);
    if (!original) throw new NotFoundException({ error: 'user_missing' });
    if (original.role === 'admin' && (session.user.id !== id || input.enabled === false)) {
      throw new ForbiddenException({ error: 'admin_protected' });
    }
    this.auth.checks++;
    try {
      const hash = password ? await passwordHash(password) : undefined;
      if (!await this.db.update(id, { ...input, hash })) throw new NotFoundException({ error: 'user_missing' });
      const account = await this.db.byId(id);
      this.auth.revokeUser(id);
      return publicUser(account!);
    } catch (error) {
      if (duplicate(error)) throw new ConflictException({ error: 'username_taken' });
      throw error;
    } finally {
      this.auth.checks--;
    }
  }

  @Delete('admin/users/:id')
  async remove(@Req() req: Request, @Param('id', ParseIntPipe) id: number) {
    const session = this.admin(req);
    if (!this.auth.permit('account:' + session.user.id, 16)) throw limited();
    const account = await this.db.byId(id);
    if (!account) throw new NotFoundException({ error: 'user_missing' });
    if (account.role === 'admin') throw new ForbiddenException({ error: 'admin_protected' });
    if (!await this.db.remove(id)) throw new NotFoundException({ error: 'user_missing' });
    this.auth.revokeUser(id);
    return { ok: true };
  }
}
