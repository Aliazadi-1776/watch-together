import { origin } from './config.js';
import { inflateRawSync } from 'node:zlib';
import { ccloudMediaLink } from './ccloud-media.js';
import { directURL } from './room.js';

const archive = 'https://archive.org';
const subzone = 'https://subzone.ir';
const ccloud = 'https://server-hi-speed-iran.info/api';
const ccloudAddonHost = 'ccloud-addon.onrender.com';
const film2media = 'https://www.film2mv.top';
const cinemetaHost = 'v3-cinemeta.strem.io';
const cinemetaDetailsHost = 'cinemeta-live.strem.io';
const cinemetaCatalogHost = 'cinemeta-catalogs.strem.io';
const wikidataHost = 'www.wikidata.org';
const ccloudKey = process.env.CCLOUD_API_KEY?.trim();
const limit = 2 * 1024 * 1024;
const archivePlaybackTimeout = 9000;
type Kind = 'movie' | 'series' | 'animation' | 'documentary';
type SearchKind = Kind | 'all';
type Entry = Record<string, unknown>;
type Media = { url: string; label: string; audio?: 'dubbed' | 'original' | 'multiple'; subtitles?: 'persian' | 'included' };
type EpisodePosition = { season: number; episode: number };
type Episode = EpisodePosition & { id: string; title: string; duration?: string; sources?: Media[] };
type Season = { number: number; episodes: Episode[] };
type Result = {
  id: string; title: string; provider: 'archive' | 'ccloud' | 'wikidata' | 'cinemeta'; kind: Kind; poster?: string; year?: number;
  imdbId?: string;
  duration?: string; genres?: string[]; description?: string; subtitleTitle?: string; sources?: Media[]; seasons?: Season[];
};

function object(value: unknown): Entry {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Entry : {};
}
function list(value: unknown): Entry[] { return Array.isArray(value) ? value.map(object) : []; }
function plain(value: unknown, length = 100): string {
  return typeof value === 'string' ? value.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, length) : '';
}
function yearOf(value: unknown): number | undefined {
  const year = Number(String(value ?? '').slice(0, 4));
  return year >= 1870 && year <= 2200 ? year : undefined;
}
function mediaURL(value: unknown) {
  const raw = typeof value === 'string' && value.length <= 2048 ? value : '';
  return raw.startsWith('https://') ? directURL(raw)?.href : undefined;
}

async function read(url: string | URL, allowedHost: string, maximum = limit, signal = AbortSignal.timeout(6000)) {
  let target = new URL(url);
  for (let hop = 0; hop <= 3; hop++) {
    if (target.protocol !== 'https:' || target.hostname !== allowedHost || target.port ||
        target.username || target.password) throw new Error('provider_redirect');
    const headers = allowedHost === wikidataHost ? { 'User-Agent': 'WatchTogether/2.4 (' + origin + ')' } : undefined;
    const response = await fetch(target, { redirect: 'manual', signal, headers });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location) throw new Error('provider_redirect');
      target = new URL(location, target);
      continue;
    }
    if (!response.ok || !response.body || Number(response.headers.get('content-length')) > maximum) {
      await response.body?.cancel();
      if (allowedHost===ccloudAddonHost && [502,503,504].includes(response.status)) throw new Error('provider_temporary');
      throw new Error('provider_unavailable');
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > maximum) throw new Error('provider_size');
      chunks.push(chunk);
    }
    return Buffer.concat(chunks, size);
  }
  throw new Error('provider_redirect');
}

export async function searchArchive(query: string, kind: SearchKind): Promise<Result[]> {
  const keywords = query.match(/[\p{L}\p{M}\p{N}]+/gu)?.slice(0, 16).join(' ');
  if (!keywords) return [];
  const category: Record<SearchKind, string> = {
    all: ' AND (collection:feature_films OR collection:moviesandfilms OR collection:animationandcartoons OR collection:documentary OR (collection:opensource_movies AND licenseurl:*) OR subject:film OR subject:documentary OR subject:animation OR subject:"television series")',
    movie: ' AND (collection:feature_films OR collection:moviesandfilms OR (collection:opensource_movies AND licenseurl:*) OR subject:film)',
    series: ' AND (subject:"television series" OR subject:"TV series")',
    animation: ' AND (collection:animationandcartoons OR subject:animation)',
    documentary: ' AND (collection:documentary OR subject:documentary)'
  };
  const request = new URL('/advancedsearch.php', archive);
  request.searchParams.set('q', 'mediatype:movies AND title:("' + keywords + '")' + category[kind]);
  for (const field of ['identifier', 'title', 'year', 'description']) request.searchParams.append('fl[]', field);
  request.searchParams.set('rows', '12');
  request.searchParams.set('output', 'json');
  const data = object(JSON.parse((await read(request, 'archive.org')).toString()));
  const result = object(data.response);
  if (!Array.isArray(result.docs)) throw new Error('provider_format');
  return list(result.docs).flatMap((row) => {
    const id = typeof row.identifier === 'string' ? row.identifier : '';
    const title = plain(row.title);
    if (!/^[\w.-]{1,140}$/.test(id) || !title) return [];
    return [{ id, title, provider: 'archive', kind: kind === 'all' ? 'movie' : kind, poster: archive + '/services/img/' + id,
      year: yearOf(row.year), description: plain(row.description, 1200) }];
  });
}

async function archiveItem(id: string, signal = AbortSignal.timeout(6000)) {
  return object(JSON.parse((await read(archive + '/metadata/' + id, 'archive.org', limit, signal)).toString()));
}

function archiveMedia(id: string, data: Entry, minSeconds = 0, maxSeconds = Infinity): Media[] {
  const meta = object(data.metadata);
  if (!Object.keys(meta).length || [true, 'true', '1'].includes(meta['access-restricted-item'] as string | boolean)) return [];
  return list(data.files).flatMap((file) => {
    const name = typeof file.name === 'string' ? file.name : '';
    const length = Number(file.length);
    if (!name || name.length > 450 || name.includes('/') || !/\.(mp4|webm|m4v)$/i.test(name)
      || [true, 'true', '1'].includes(file.private as string | boolean)
      || (minSeconds > 0 && (!Number.isFinite(length) || length < minSeconds || length > maxSeconds))) return [];
    return [{ url: archive + '/download/' + id + '/' + encodeURIComponent(name), label: plain(file.format, 45)
      ? plain(file.format, 45) + ' · ' + name.slice(0, 100) : name.slice(0, 100) }];
  }).slice(0, 12);
}

export async function archiveSources(id: string): Promise<Media[]> {
  return archiveMedia(id, await archiveItem(id));
}

const foldTitle = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[يى]/g, 'ی').replace(/ك/g, 'ک')
  .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();

function film2MediaLinks(html: string) {
  const links: URL[] = [];
  const markup = html.replace(/<(script|style|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  for (const [, , attribute] of markup.matchAll(/<a\b[^>]*\shref=(["'])([^"']+)\1[^>]*>/gi)) {
    try { links.push(new URL(attribute.replace(/&amp;|&#38;|&#x26;/gi, '&'), film2media)); }
    catch { continue; }
  }
  return links;
}

async function film2MediaSources(item: Result, position?: EpisodePosition): Promise<Media[]> {
  const title = foldTitle(item.title);
  if (!title) return [];
  const hostname = 'www.film2mv.top';
  const signal = AbortSignal.timeout(6000);
  const query = new URL(film2media);
  query.searchParams.set('s', item.title);
  if (position) query.searchParams.set('post_type', 'series');
  const search = (await read(query, hostname, limit, signal)).toString();
  if (!/<h1\b[^>]*>\s*نتایج(?:\s|<)/iu.test(search) && !/<title>\s*شما برای /u.test(search)) throw new Error('provider_format');
  const pages = new Set<string>();
  const pathPattern = position ? /^\/series\/([^/]+)\/$/ : /^\/\d+\/([^/]+)\/$/;
  for (const link of film2MediaLinks(search)) {
    if (link.origin !== film2media || link.search || link.hash) continue;
    const slug = link.pathname.match(pathPattern)?.[1];
    if (!slug) continue;
    const name = foldTitle(decodeURIComponent(slug));
    if (name === title || name.startsWith(title + ' ')) pages.add(link.pathname);
  }
  const checks = await Promise.allSettled([...pages].slice(0, 3).map(async (path) => {
    const html = (await read(film2media + path, hostname, limit, signal)).toString();
    const links = film2MediaLinks(html);
    const imdb = links.some((link) => link.hostname === 'www.imdb.com' && link.pathname.replace(/\/$/, '') === '/title/' + item.imdbId);
    const heading = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1] ?? '';
    if (!imdb && (!item.year || foldTitle(htmlText(heading)) !== title + ' ' + item.year)) return [];
    const sources = new Map<string, Media>();
    for (const link of links) {
      if (link.protocol !== 'https:' || !link.hostname.endsWith('.abrtech.top') || link.username || link.password ||
          link.port || link.hash || [...link.searchParams].some(([name, value]) => name !== 'v' || !/^\d+$/.test(value))) continue;
      const file = decodeURIComponent(link.pathname.split('/').at(-1) || '');
      if (!/\.(mkv|mp4|webm|m4v)$/i.test(file) || /\b(?:trailer|teaser|sample)\b/i.test(file)) continue;
      if (!foldTitle(file).startsWith(title + ' ')) continue;
      if (position && !matchesEpisode(file, position)) continue;
      const quality = file.match(/\b\d{3,4}p\b/i)?.[0];
      const codec = /\b(?:x265|hevc|h265)\b/i.test(file) ? 'HEVC' : undefined;
      const audio = /\b(?:farsi|persian)[ ._-]+dubbed\b/i.test(file) ? 'dubbed' : undefined;
      const subtitles = /\b(?:farsi|persian)[ ._-]+sub\b/i.test(file) ? 'persian' : undefined;
      const url = mediaURL(link.href);
      if (url) sources.set(url, { url, label: ['Film2Media', quality, codec].filter(Boolean).join(' · '), audio, subtitles });
    }
    return [...sources.values()];
  }));
  const found = checks.flatMap((check) => check.status === 'fulfilled' ? check.value : []);
  if (!found.length && checks.some((check) => check.status === 'rejected')) throw new Error('provider_unavailable');
  return [...new Map(found.map((source) => [source.url, source])).values()].slice(0, 24);
}

async function ccloudAddonSources(item: Result, position?: EpisodePosition): Promise<Media[]> {
  if (!item.imdbId) return [];
  const kind = position ? 'series' : 'movie';
  const id = position ? [item.imdbId, position.season, position.episode].join(':') : item.imdbId;
  const endpoint = 'https://' + ccloudAddonHost + '/stream/' + kind + '/' + id + '.json';
  // If the relay times out, returning only the other provider can silently
  // change the default source. Retry a transient failure once within the
  // catalog/play deadline. A successful empty list needs no second lookup.
  const body = await read(endpoint,ccloudAddonHost,limit,AbortSignal.timeout(7000)).catch(error=>{
    if (error?.name!=='TimeoutError' && !(error instanceof TypeError) && error?.message!=='provider_temporary') throw error;
    return read(endpoint,ccloudAddonHost,limit,AbortSignal.timeout(6000));
  });
  const result = object(JSON.parse(body.toString()));
  if (!Array.isArray(result.streams)) throw new Error('provider_format');
  const sources = new Map<string, Media>();
  for (const stream of list(result.streams)) {
    const hints = object(stream.behaviorHints);
    if (typeof stream.url !== 'string' || hints.proxyHeaders || hints.notWebReady ||
        !/\.(mkv|mp4|m4v|webm|mov)(?:\?[^#]*)?$/i.test(stream.url)) continue;
    const direct = mediaURL(stream.url);
    const url = direct || ccloudMediaLink(stream.url);
    if (!url) continue;
    const title = plain(stream.title || stream.description, 120);
    const quality = title.match(/\b(2160|1080|720|480|360)(?:p|\b)/i)?.[1];
    const audio = /دوبله|\bdubb?ed\b/i.test(title) ? 'dubbed' : undefined;
    const subtitles = /زیر\s*نویس|\bsubtitled\b/i.test(title) ? 'included' : undefined;
    sources.set(url, {
      url, label: ['cCloud', quality && quality + 'p', !direct && 'از سرور سینما'].filter(Boolean).join(' · '),
      audio, subtitles
    });
  }
  return [...sources.values()].slice(0, 12);
}

async function catalogMedia(item: Result, fromArchive: () => Promise<Media[]>, position?: EpisodePosition) {
  const results = await Promise.allSettled([film2MediaSources(item, position), ccloudAddonSources(item, position)]);
  const catalogSources = results.flatMap((result) => result.status === 'fulfilled' ? result.value : []);
  if (catalogSources.length) return catalogSources;
  const sources = await fromArchive();
  if (!sources.length && results.some((result) => result.status === 'rejected')) throw new Error('provider_unavailable');
  return sources;
}

function openLicense(metadata: Entry) {
  if (typeof metadata.licenseurl !== 'string') return false;
  try {
    const license = new URL(metadata.licenseurl);
    return license.hostname === 'creativecommons.org' && /^\/(?:publicdomain|licenses)\//.test(license.pathname);
  } catch { return false; }
}

async function archiveLookup(query: string, rows: number, signal: AbortSignal, sort?: string) {
  const url = new URL('/advancedsearch.php', archive);
  url.searchParams.set('q', query);
  for (const field of ['identifier', 'title', 'year']) url.searchParams.append('fl[]', field);
  url.searchParams.set('rows', String(rows));
  url.searchParams.set('output', 'json');
  if (sort) url.searchParams.set('sort[]', sort);
  const data = object(JSON.parse((await read(url, 'archive.org', limit, signal)).toString()));
  const { docs } = object(data.response);
  if (!Array.isArray(docs)) throw new Error('provider_format');
  return list(docs).flatMap((record) => {
    const id = typeof record.identifier === 'string' ? record.identifier : '';
    const title = plain(record.title);
    return /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,139}$/.test(id) && title ? [{ id, title }] : [];
  });
}

async function verifiedArchiveSources(
  matches: { id: string }[], signal: AbortSignal, matchesTitle: (metadata: Entry) => boolean,
  minSeconds: number, maxSeconds: number
) {
  const checks = await Promise.allSettled(matches.slice(0, 4).map(async ({ id }) => {
    const data = await archiveItem(id, signal);
    const metadata = object(data.metadata);
    if (!openLicense(metadata) || !matchesTitle(metadata)) return [];
    return archiveMedia(id, data, minSeconds, maxSeconds);
  }));
  const sources = checks.flatMap((check) => check.status === 'fulfilled' ? check.value : []).slice(0, 8);
  if (!sources.length && checks.some((check) => check.status === 'rejected')) throw new Error('provider_unavailable');
  return sources;
}

// The series screen and its first episode need the same metadata. Reuse
// successful results only, never cache a failed lookup or expiring media URLs.
const recentSeries = new Map<string,{ at: number; item: Result }>();
const loadingSeries = new Map<string,Promise<Result>>();
async function seriesDetails(id: string) {
  const cached=recentSeries.get(id);
  if (cached && Date.now()-cached.at < 600_000) return cached.item;
  const pending=loadingSeries.get(id);
  if (pending) return pending;
  const job=cinemetaDetails('series',id,AbortSignal.timeout(8500)).then(item=>{
    if (item.seasons?.length && Buffer.byteLength(JSON.stringify(item))<=512*1024) {
      recentSeries.delete(id);
      if (recentSeries.size>=16) recentSeries.delete(recentSeries.keys().next().value!);
      recentSeries.set(id,{item,at:Date.now()});
    }
    return item;
  }).finally(()=>loadingSeries.delete(id));
  loadingSeries.set(id,job);
  return job;
}

export async function publicTitleSources(type: 'movie' | 'series', id: string) {
  const item = type === 'series' ? await seriesDetails(id) : await cinemetaDetails(type, id);
  const title = foldTitle(item.title);
  const minutes = Number(item.duration?.match(/^\d+/)?.[0]);
  if (type !== 'movie' || !title) return { item, sources: [] };
  const sources = await catalogMedia(item, async () => {
    if (!item.year || !(minutes > 0)) return [];
    const signal = AbortSignal.timeout(archivePlaybackTimeout);
    const matches = await archiveLookup(
      'mediatype:movies AND collection:feature_films AND licenseurl:* AND title:("' + title + '") AND year:' + item.year, 8, signal
    );
    return verifiedArchiveSources(matches.filter((match) => foldTitle(match.title) === title), signal,
      (metadata) => foldTitle(plain(metadata.title)) === title && yearOf(metadata.year) === item.year, minutes * 60 * .72, minutes * 60 * 1.28);
  });
  return { item, sources };
}

// Archive titles for a single episode must identify both the show and the episode.
export async function publicEpisodeSources(id: string, position: EpisodePosition) {
  const item = await seriesDetails(id);
  const episode = item.seasons?.find((season) => season.number === position.season)
    ?.episodes.find((entry) => entry.episode === position.episode);
  if (!episode) return null;
  const title = foldTitle(item.title);
  if (!title) return { sources: [] };
  const standaloneSeason = item.seasons?.filter((season) => season.number > 0).length === 1 && position.season === 1;
  function isEpisodeTitle(name: string) {
    const folded = foldTitle(name);
    if (!folded.startsWith(title + ' ')) return false;
    const suffix = folded.slice(title.length);
    return matchesEpisode(suffix, position, standaloneSeason ? 1 : undefined);
  }
  const sources = await catalogMedia(item, async () => {
    const signal = AbortSignal.timeout(archivePlaybackTimeout);
    const matches = await archiveLookup('mediatype:movies AND licenseurl:* AND title:("' + title + '")', 40, signal, 'downloads desc');
    const minutes = Number((episode.duration || item.duration)?.match(/^\d+/)?.[0]);
    return verifiedArchiveSources(matches.filter((match) => isEpisodeTitle(match.title)), signal,
      (metadata) => isEpisodeTitle(plain(metadata.title)), minutes > 0 ? minutes * 60 * .65 : 9 * 60,
      minutes > 0 ? minutes * 60 * 1.4 : Infinity);
  }, position);
  return { sources };
}

export async function publicPlayableTitles() {
  const signal = AbortSignal.timeout(6000);
  const titles = await archiveLookup(
    'mediatype:movies AND collection:feature_films AND licenseurl:* AND year:[1920 TO 1980]', 16, signal, 'downloads desc'
  );
  const items = await Promise.all(titles.slice(0, 12).map(async (title) => {
    const data = await archiveItem(title.id, signal).catch(() => ({}));
    const metadata = object(object(data).metadata);
    if (!openLicense(metadata)) return [];
    const sources = archiveMedia(title.id, object(data), 45 * 60);
    return sources.length ? [{
      ...title, provider: 'archive', kind: 'movie', poster: archive + '/services/img/' + title.id,
      year: yearOf(metadata.year), description: plain(metadata.description, 1200), sources
    } satisfies Result] : [];
  }));
  return items.flat().slice(0, 8);
}

export function cloudSources(values: unknown): Media[] {
  const unique = new Map<string, Media>();
  for (const source of list(values)) {
    const url = mediaURL(source.url);
    if (!url || !/\.(mp4|mkv|m4v|webm|mov|m3u8)$/i.test(new URL(url).pathname)) continue;
    const type = plain(source.type, 60);
    const quality = plain(source.quality, 55);
    const tags = type + ' ' + quality;
    const audio = /دو\s*صدا|دو\s*زبانه|dual[ ._-]*audio|multi[ ._-]*audio/i.test(tags) ? 'multiple'
      : /دوبله|\bdubb?ed\b|\bdub\b/i.test(tags) ? 'dubbed'
        : /زبان\s*اصلی|\boriginal\b/i.test(tags) ? 'original' : undefined;
    const subtitles = /(?:زیر\s*نویس|چسبیده).{0,14}فارسی|persian[ ._-]*sub/i.test(tags) ? 'persian'
      : /زیر\s*نویس|\b(?:sub|subbed|subtitled)\b/i.test(tags) ? 'included' : undefined;
    const label = quality || (audio || subtitles ? 'نسخهٔ قابل‌پخش' : type) || 'لینک مستقیم';
    const previous = unique.get(url);
    unique.set(url, { url, label: previous ? [...new Set([previous.label, label])].join(' · ').slice(0, 180) : label,
      audio: audio || previous?.audio, subtitles: subtitles || previous?.subtitles });
  }
  return [...unique.values()];
}

async function cloudRequest(path: string) {
  if (!ccloudKey) throw new Error('provider_key');
  const address = ccloud + path + '/' + encodeURIComponent(ccloudKey) + '/';
  return JSON.parse((await read(address, 'server-hi-speed-iran.info', path.startsWith('/season/') ? 8 * 1024 * 1024 : limit)).toString());
}

export async function searchCCloud(query: string, kind: SearchKind): Promise<Result[]> {
  const result = object(await cloudRequest('/search/' + encodeURIComponent(query)));
  if (!Array.isArray(result.posters)) throw new Error('provider_format');
  return list(result.posters).flatMap((item) => {
    const id = item.id;
    const title = plain(item.title);
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1 || !title) return [];
    const genres = list(item.genres).map(({ title }) => plain(title, 40)).filter(Boolean);
    const type = plain(item.type).toLowerCase();
    const tags = genres.join(' ');
    const actual = type.includes('seri') ? 'series'
      : /animation|انیمیشن/i.test(tags) ? 'animation' : /documentary|مستند/i.test(tags) ? 'documentary' : 'movie';
    if (kind !== 'all' && kind !== actual && !(kind === 'movie' && actual !== 'series')) return [];
    return [{ id: String(id), title, provider: 'ccloud', kind: actual, poster: mediaURL(item.image),
      year: yearOf(item.year), duration: plain(item.duration, 40) || undefined, genres: genres.slice(0, 4),
      description: plain(item.description, 1200), sources: cloudSources(item.sources) } satisfies Result];
  }).slice(0, 14);
}

function ordinal(value: unknown, maximum: number) {
  const text = digits(String(value ?? '')).trim();
  if (!/^\d{1,4}$/.test(text)) return undefined;
  const number = Number(text);
  return number <= maximum ? number : undefined;
}

function providerNumber(value: unknown, title: unknown, prefix: RegExp, maximum: number) {
  const normalizedTitle = digits(plain(title));
  return ordinal(value, maximum) ?? ordinal(normalizedTitle, maximum) ?? ordinal(normalizedTitle.match(prefix)?.[1], maximum);
}

export function cloudSeasons(data: unknown): Season[] {
  if (!Array.isArray(data)) throw new Error('provider_format');
  const rawSeasons = list(data);
  const seasons: Season[] = [];
  for (const [seasonIndex, raw] of rawSeasons.entries()) {
    const season = providerNumber(raw.season ?? raw.number, raw.title, /(?:فصل|\bseason)\s*[-:]?\s*(\d{1,3})/i, 999)
      ?? seasonIndex + 1;
    for (const [episodeIndex, row] of list(raw.episodes).entries()) {
      const title = plain(row.title);
      const episode = providerNumber(row.episode ?? row.number, title, /(?:قسمت|\bep(?:isode)?\.?)[ ._-]*(\d{1,4})/i, 9999)
        ?? episodeIndex + 1;
      if (!episode) continue;
      const onlyNumber = /^(?:(?:قسمت|ep(?:isode)?\.?)[ ._-]*)?\d{1,4}$/i.test(digits(title));
      insertEpisode(seasons, { id: season + ':' + episode, season, episode, title: onlyNumber ? '' : title,
        sources: cloudSources(row.sources), duration: plain(row.duration, 40) || undefined });
    }
  }
  return sortSeasons(seasons);
}

export async function cloudEpisodes(id: string) {
  return cloudSeasons(await cloudRequest('/season/by/serie/' + id));
}

async function wikiRequest(parameters: Record<string, string>, signal: AbortSignal) {
  const url = new URL('https://' + wikidataHost + '/w/api.php');
  url.search = new URLSearchParams({ ...parameters, format: 'json' }).toString();
  return object(JSON.parse((await read(url, wikidataHost, limit, signal)).toString()));
}

function statement(claims: Entry, key: string) {
  return list(claims[key]).map((claim) => object(object(claim.mainsnak).datavalue).value);
}

async function searchWikidata(query: string, kind: SearchKind): Promise<Result[]> {
  const signal = AbortSignal.timeout(7500);
  const search = await wikiRequest({ action: 'wbsearchentities', search: query,
    language: /[\u0600-\u06ff]/.test(query) ? 'fa' : 'en', limit: '7' }, signal);
  if (!Array.isArray(search.search)) throw new Error('provider_format');
  const ids = list(search.search).map(({ id }) => plain(id)).filter((id) => /^Q\d+$/.test(id));
  if (!ids.length) return [];
  const data = await wikiRequest({ action: 'wbgetentities', ids: ids.join('|'), languages: 'fa|en', props: 'labels|descriptions|claims' }, signal);
  const entities = object(data.entities);
  if (!Object.keys(entities).length) throw new Error('provider_format');
  return ids.flatMap((id) => {
    const entity = object(entities[id]);
    const claims = object(entity.claims);
    const types = statement(claims, 'P31').map((type) => object(type).id);
    const genres = statement(claims, 'P136').map((type) => object(type).id);
    const classify = [...types, ...genres];
    const actual = classify.some((type) => ['Q5398426', 'Q1259759'].includes(String(type))) ? 'series'
      : classify.includes('Q202866') ? 'animation' : classify.includes('Q93204') ? 'documentary'
        : types.some((type) => ['Q11424', 'Q24869', 'Q506240', 'Q20443047'].includes(String(type))) ? 'movie' : null;
    if (!actual || (kind !== 'all' && kind !== actual && !(kind === 'movie' && actual !== 'series'))) return [];
    const titles = object(entity.labels);
    const descriptions = object(entity.descriptions);
    const english = plain(object(titles.en).value);
    const title = plain(object(titles.fa).value) || english;
    if (!title) return [];
    const date = plain(object(statement(claims, 'P577')[0]).time);
    const duration = object(statement(claims, 'P2047')[0]);
    const minutes = typeof duration.unit === 'string' && duration.unit.endsWith('/Q7727') ? Number(duration.amount) : 0;
    const imdbId = statement(claims, 'P345').find((value): value is string => typeof value === 'string' && /^tt\d{7,12}$/.test(value));
    return [{ id, provider: 'wikidata', title, subtitleTitle: english || undefined, kind: actual,
      imdbId,
      year: yearOf(date.replace(/^\+/, '')), duration: minutes > 0 ? minutes + ' دقیقه' : undefined,
      description: plain(object(descriptions.fa).value || object(descriptions.en).value, 1200) }];
  });
}

function cinemetaItem(value: Entry, kind: Kind): Result | undefined {
  const id = typeof value.id === 'string' ? value.id : '';
  const title = plain(value.name);
  if (!/^tt\d{7,12}$/.test(id) || !title) return;
  const genres = Array.isArray(value.genres) ? value.genres.map((genre) => plain(genre, 40)).filter(Boolean) : undefined;
  return { id, title, provider: 'cinemeta', kind, imdbId: id, poster: mediaURL(value.poster), year: yearOf(value.releaseInfo || value.year),
    description: plain(value.description, 1200) || undefined, duration: plain(value.runtime, 40) || undefined, genres };
}

export async function cinemetaDetails(type: 'movie' | 'series', id: string, signal = AbortSignal.timeout(5000)) {
  const url = 'https://' + cinemetaDetailsHost + '/meta/' + type + '/' + id + '.json';
  const payload = object(JSON.parse((await read(url, cinemetaDetailsHost, type === 'series' ? 8 * 1024 * 1024 : limit, signal)).toString()));
  const meta = object(payload.meta);
  const item = cinemetaItem(meta, type);
  if (!item || item.id !== id) throw new Error('provider_format');
  if (type === 'series') {
    const seasons: Season[] = [];
    for (const video of list(meta.videos)) {
      const videoID = typeof video.id === 'string' ? video.id.split(':') : [];
      if (videoID.length !== 3 || videoID[0] !== id) continue;
      const season = ordinal(videoID[1], 999);
      const episode = ordinal(videoID[2], 9999);
      if (season === undefined || !episode) continue;
      insertEpisode(seasons, { id: id + ':' + season + ':' + episode, season, episode,
        title: plain(video.title), duration: plain(video.runtime, 40) || undefined });
    }
    return { ...item, seasons: sortSeasons(seasons) };
  }
  return item;
}

function insertEpisode(seasons: Season[], item: Episode) {
  let season = seasons.find(({ number }) => number === item.season);
  if (!season) {
    season = { number: item.season, episodes: [] };
    seasons.push(season);
  }
  const previous = season.episodes.find(({ episode }) => episode === item.episode);
  if (!previous) season.episodes.push(item);
  else if (item.sources?.length) {
    previous.sources = [...new Map([...(previous.sources ?? []), ...item.sources].map((source) => [source.url, source])).values()];
  }
}

function sortSeasons(seasons: Season[]) {
  for (const season of seasons) season.episodes.sort((a, b) => a.episode - b.episode);
  return seasons.sort((a, b) => a.number - b.number);
}

async function cinemetaFeed(path: string, kind: Kind, signal: AbortSignal, host = cinemetaHost) {
  const data = object(JSON.parse((await read('https://' + host + path, host, limit, signal)).toString()));
  if (!Array.isArray(data.metas)) throw new Error('provider_format');
  return list(data.metas).map((value) => cinemetaItem(value, kind)).filter((item) => item !== undefined);
}

export async function popularTitles() {
  const signal = AbortSignal.timeout(5000);
  const [movies, series] = await Promise.allSettled([
    cinemetaFeed('/top/catalog/movie/top.json', 'movie', signal, cinemetaCatalogHost),
    cinemetaFeed('/top/catalog/series/top.json', 'series', signal, cinemetaCatalogHost)
  ]);
  if (movies.status === 'rejected' && series.status === 'rejected') throw new Error('provider_unavailable');
  return [
    ...(movies.status === 'fulfilled' ? movies.value.slice(0, 6) : []),
    ...(series.status === 'fulfilled' ? series.value.slice(0, 6) : [])
  ];
}

async function searchCinemeta(query: string, kind: Kind): Promise<Result[]> {
  const type = kind === 'series' ? 'series' : 'movie';
  const category = kind === 'animation' ? 'Animation' : kind === 'documentary' ? 'Documentary' : '';
  const path = '/catalog/' + type + '/top/search=' + encodeURIComponent(query) + '.json';
  const signal = AbortSignal.timeout(6500);
  const results = await cinemetaFeed(path, kind, signal);
  if (!category || !results.length) return results.slice(0, 12);
  const verified = await Promise.allSettled(results.slice(0, 8).map((item) => cinemetaDetails(type, item.id, signal)));
  if (verified.every((item) => item.status === 'rejected')) throw new Error('provider_format');
  return verified.flatMap((item) => item.status === 'fulfilled' && item.value.genres?.includes(category)
    ? [{ ...item.value, kind }] : []);
}

async function searchCinemetaCatalog(query: string, kind: SearchKind): Promise<Result[]> {
  if (kind !== 'all') return searchCinemeta(query, kind);
  const [movies, series] = await Promise.allSettled([searchCinemeta(query, 'movie'), searchCinemeta(query, 'series')]);
  if (movies.status === 'rejected' && series.status === 'rejected') throw new Error('provider_unavailable');
  const films = movies.status === 'fulfilled' ? movies.value : [];
  const shows = series.status === 'fulfilled' ? series.value : [];
  const mixed: Result[] = [];
  for (let index = 0; index < Math.max(films.length, shows.length); index++) {
    if (films[index]) mixed.push(films[index]);
    if (shows[index]) mixed.push(shows[index]);
  }
  return mixed;
}

function mergeSearchResults(items: Result[], query: string) {
  const persian = /[\u0600-\u06ff]/.test(query);
  const wikidataIds = new Set(items.filter((item) => item.provider === 'wikidata').map((item) => item.imdbId));
  const titles = new Map<string, Result>();
  for (const item of items) {
    const id = item.imdbId || item.provider + ':' + item.id;
    const previous = titles.get(id);
    if (!previous) { titles.set(id, item); continue; }
    const cinema = previous.provider === 'cinemeta' ? previous : item;
    const localized = previous.provider === 'wikidata' ? previous : item;
    titles.set(id, {
      ...localized, ...cinema,
      title: persian && /[\u0600-\u06ff]/.test(localized.title) ? localized.title : cinema.title,
      kind: localized.kind,
      subtitleTitle: localized.subtitleTitle || cinema.title,
      poster: cinema.poster || localized.poster,
      description: persian ? localized.description || cinema.description : cinema.description || localized.description,
      duration: cinema.duration || localized.duration
    });
  }
  const requested = foldTitle(query);
  const all = [...titles.values()];
  const canonicalYears = new Map<string, Set<number | undefined>>();
  for (const item of all) {
    if (!item.imdbId) continue;
    const title = foldTitle(item.title);
    const years = canonicalYears.get(title) ?? new Set<number | undefined>();
    years.add(item.year);
    canonicalYears.set(title, years);
  }
  function relevance(item: Result) {
    const title = foldTitle(item.title);
    return (title === requested ? 8 : title.startsWith(requested) ? 4 : 0)
      + (item.imdbId ? 2 : 0) + (item.poster ? 1 : 0);
  }
  return all.filter((item) => {
    const title = foldTitle(item.title);
    if (item.provider === 'cinemeta' && persian && !title.includes(requested) && !wikidataIds.has(item.imdbId)) return false;
    if (item.provider !== 'archive' || item.sources?.length) return true;
    const years = canonicalYears.get(title);
    return !years || (item.year !== undefined && !years.has(item.year));
  }).sort((first, second) => relevance(second) - relevance(first));
}

export async function searchCatalog(query: string, kind: SearchKind) {
  const [publicMovies, cloud, metadata, cinemeta] = await Promise.allSettled([
    searchArchive(query, kind), ccloudKey ? searchCCloud(query, kind) : Promise.resolve([]), searchWikidata(query, kind),
    searchCinemetaCatalog(query, kind)
  ]);
  const archiveStatus = publicMovies.status === 'fulfilled' ? 'ready' : 'unavailable';
  const cloudStatus = !ccloudKey ? 'needs_key' : cloud.status === 'fulfilled' ? 'ready' : 'unavailable';
  return {
    items: mergeSearchResults([
      ...(cloud.status === 'fulfilled' ? cloud.value : []), ...(cinemeta.status === 'fulfilled' ? cinemeta.value : []),
      ...(metadata.status === 'fulfilled' ? metadata.value : []), ...(publicMovies.status === 'fulfilled' ? publicMovies.value : [])
    ], query),
    providers: { archive: archiveStatus, ccloud: cloudStatus, wikidata: metadata.status === 'fulfilled' ? 'ready' : 'unavailable',
      cinemeta: cinemeta.status === 'fulfilled' ? 'ready' : 'unavailable', zivarnet: 'requires_access' }
  };
}

function digits(value: string) {
  return value.replace(/[۰-۹٠-٩]/g, (digit) => String(digit.charCodeAt(0) & 15));
}

function matchesEpisode(value: string, position: EpisodePosition, defaultSeason?: number) {
  const text = digits(value);
  const pair = text.match(/\bs(?:eason)?[ ._-]*(\d{1,3})[ ._-]*e(?:p(?:isode)?)?[ ._-]*(\d{1,4})(?!\d)|\b(\d{1,3})x(\d{1,4})(?!\d)|فصل\s*(\d{1,3}).{0,8}قسمت\s*(\d{1,4})(?!\d)/i);
  if (pair) {
    const remainder = text.slice((pair.index || 0) + pair[0].length);
    if (/^(?:[ ._]*(?:e|x)\d|\s*[-–]\s*(?:e(?:p)?[ ._-]*)?\d{1,3}(?!\d)(?=\D|$))/i.test(remainder)) return false;
    return Number(pair[1] ?? pair[3] ?? pair[5]) === position.season
      && Number(pair[2] ?? pair[4] ?? pair[6]) === position.episode;
  }
  const episode = text.match(/(?:\b(?:episode|ep|e)|قسمت)[ ._:#-]*(\d{1,4})(?!\d)/i);
  return defaultSeason === position.season && Number(episode?.[1]) === position.episode;
}

const seasonOrdinals = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth',
  'eleventh', 'twelfth', 'thirteenth', 'fourteenth', 'fifteenth', 'sixteenth', 'seventeenth', 'eighteenth', 'nineteenth', 'twentieth'];

function seasonFromTitle(value: string) {
  const text = digits(value.toLowerCase());
  const numeric = text.match(/(?:\b(?:season|s)|فصل)[ ._-]*(\d{1,3})(?!\d)/);
  if (numeric) return Number(numeric[1]);
  const word = text.match(/\b([a-z]+)[ ._-]+season\b/)?.[1];
  const position = word ? seasonOrdinals.indexOf(word) : -1;
  return position >= 0 ? position + 1 : undefined;
}

function htmlText(value: string) {
  return plain(value.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'"), 100);
}

export async function subtitleTitles(query: string, position?: EpisodePosition) {
  const url = new URL('/subtitles/searchbytitle', subzone);
  url.searchParams.set('query', query);
  const html = (await read(url, 'subzone.ir')).toString();
  const matches = html.matchAll(/class=['"]title['"]>\s*<a\b[^>]*href=['"]\/subtitles\/([a-z0-9-]{1,140})['"][^>]*>([^<]+)/gi);
  const titles = [...matches].map((match) => ({ slug: match[1], title: htmlText(match[2]) }));
  if (!position) return titles.slice(0, 12);
  // Subzone commonly indexes a separate title for each season.
  const exact = titles.filter(({ slug, title }) => {
    const season = seasonFromTitle(slug) ?? seasonFromTitle(title);
    const special = /minisodes|specials/i.test(slug);
    return position.season === 0 ? special : !special && season === position.season;
  });
  const generic = titles.filter(({ title }) => foldTitle(title.replace(/\s*\(\d{4}(?:\s*[-–]\s*\d{0,4})?\)\s*$/, '')) === foldTitle(query));
  return [...new Map([...exact, ...generic].map((title) => [title.slug, title])).values()].slice(0, 12);
}

export async function subtitleVersions(slug: string, position?: EpisodePosition) {
  const html = (await read(subzone + '/subtitles/' + slug + '/farsi_persian', 'subzone.ir')).toString();
  const versions = new Map<string, { id: string; label: string; match?: 'episode' | 'season' }>();
  const slugSeason = seasonFromTitle(slug);
  for (const segment of html.split(/<li\s+class=['"]item\b/gi).slice(1)) {
    const match = segment.match(/href=['"]\/subtitles\/([a-z0-9-]+)\/farsi_persian\/(\d{1,12})['"]/i);
    if (match?.[1] !== slug || versions.has(match[2])) continue;
    const releases = segment.match(/class=['"]scrolllist['"]>([\s\S]*?)<\/ul>/i)?.[1] ?? '';
    const labels = [...releases.matchAll(/<li>\s*([^<]+)/gi)].map(([, label]) => htmlText(label));
    const exact = position && labels.find((label) => matchesEpisode(label, position, slugSeason));
    const pack = position && labels.find((label) => seasonFromTitle(label) === position.season &&
      !/(?:\b(?:episode|ep|e)[ ._-]*\d|قسمت\s*\d)/i.test(label) && !/s\d+[ ._-]*e\d/i.test(label));
    if (position && !exact && !pack) continue;
    versions.set(match[2], { id: match[2], label: exact || pack || labels[0] || 'زیرنویس فارسی · ' + match[2],
      match: exact ? 'episode' : pack ? 'season' : undefined });
    if (!position && versions.size === 15) break;
  }
  return [...versions.values()].sort((a, b) => Number(b.match === 'episode') - Number(a.match === 'episode')).slice(0, 15);
}

export function textFromZip(zip: Buffer, position?: EpisodePosition, defaultSeason?: number, exactRelease = false) {
  if (zip.length < 22) throw new Error('subtitle_archive');
  let end = zip.length - 22;
  const min = Math.max(0, end - 65535);
  while (end >= min && zip.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < min || zip.readUInt32LE(end + 4) !== 0) throw new Error('subtitle_archive');
  const count = zip.readUInt16LE(end + 10);
  let offset = zip.readUInt32LE(end + 16);
  if (!count || count > 250) throw new Error('subtitle_archive');
  const candidates: { name: string; text: Buffer; extension: string }[] = [];
  for (let index = 0; index < count; index++) {
    if (offset + 46 > end || zip.readUInt32LE(offset) !== 0x02014b50) throw new Error('subtitle_archive');
    const method = zip.readUInt16LE(offset + 10);
    const flags = zip.readUInt16LE(offset + 8);
    const compressed = zip.readUInt32LE(offset + 20);
    const size = zip.readUInt32LE(offset + 24);
    const nameLength = zip.readUInt16LE(offset + 28);
    const recordLength = 46 + nameLength + zip.readUInt16LE(offset + 30) + zip.readUInt16LE(offset + 32);
    const local = zip.readUInt32LE(offset + 42);
    const name = zip.toString('utf8', offset + 46, offset + 46 + nameLength);
    offset += recordLength;
    if (!/\.(srt|vtt)$/i.test(name) || /(?:^|\/)__MACOSX\//.test(name) || !size || size > limit || flags & 1) continue;
    if (position && !matchesEpisode(name, position, defaultSeason) && (!exactRelease || /s\d|\de\d|episode|\bep[ ._-]*\d|قسمت|\d+x\d/i.test(name))) continue;
    if (local + 30 > end || zip.readUInt32LE(local) !== 0x04034b50) throw new Error('subtitle_archive');
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    if (!compressed || start + compressed > end) throw new Error('subtitle_archive');
    const body = zip.subarray(start, start + compressed);
    const text = method === 0 ? body : method === 8 ? inflateRawSync(body, { maxOutputLength: size }) : null;
    if (text?.length !== size) continue;
    const extension = name.toLowerCase().endsWith('.vtt') ? 'vtt' : 'srt';
    if (!position || matchesEpisode(name, position, defaultSeason)) return { text, extension };
    if (candidates.length < 2) candidates.push({ name, text, extension });
  }
  if (candidates.length === 1) return { text: candidates[0].text, extension: candidates[0].extension };
  throw new Error('subtitle_archive');
}

export async function loadSubtitle(slug: string, id: string, position?: EpisodePosition) {
  const response = await fetch(subzone + '/subtitles/' + slug + '/farsi_persian/' + id + '/download',
    { redirect: 'manual', signal: AbortSignal.timeout(6000) });
  const location = response.headers.get('location');
  await response.body?.cancel();
  if (![301, 302, 303, 307, 308].includes(response.status) || !location) throw new Error('subtitle_unavailable');
  const zip = await read(location, 'media.sub-api.ir');
  const season = seasonFromTitle(slug);
  try { return textFromZip(zip, position, season); }
  catch (error) {
    if (!position) throw error;
    const versions = await subtitleVersions(slug, position);
    if (!versions.some((version) => version.id === id && version.match === 'episode')) throw error;
    return textFromZip(zip, position, season, true);
  }
}
