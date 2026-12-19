import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ccloudMediaLink, ccloudMediaSource } from '../dist/ccloud-media.js';
import { cloudSeasons, popularTitles, publicEpisodeSources, publicTitleSources, searchCatalog, subtitleVersions,
  textFromZip } from '../dist/catalog.js';

const response = (record) => Response.json(record);

test('automatic playback sources match the title, release and open license', async (t) => {
  t.mock.method(globalThis, 'fetch', async (address) => {
    const url = new URL(address);
    if (url.hostname === 'ccloud-addon.onrender.com') return response({ streams: [] });
    if (url.hostname === 'www.film2mv.top') return new Response('<h1>نتایج</h1>');
    if (url.hostname === 'cinemeta-live.strem.io') {
      return response({ meta: { id: 'tt0063350', name: 'Night of the Living Dead', releaseInfo: '1968', runtime: '96 min' } });
    }
    assert.equal(url.hostname, 'archive.org');
    if (url.pathname === '/advancedsearch.php') return response({ response: { docs: [
      { identifier: 'verified-film', title: 'Night of the Living Dead' },
      { identifier: 'different-release', title: 'Night of the Living Dead' },
      { identifier: 'restricted-release', title: 'Night of the Living Dead' },
      { identifier: 'different-title', title: 'Night of the Living Dead II' }
    ] } });
    const id = url.pathname.split('/').at(-1);
    return response({
      metadata: { title: 'Night of the Living Dead', year: id === 'different-release' ? '1990' : '1968',
        licenseurl: 'https://creativecommons.org/publicdomain/mark/1.0/',
        'access-restricted-item': id === 'restricted-release' },
      files: [{ name: 'movie.mp4', length: 5740 }, { name: 'trailer.mp4', length: 121 }]
    });
  });
  const result = await publicTitleSources('movie', 'tt0063350');
  assert.equal(result.item.year, 1968);
  assert.deepEqual(result.sources, [{ url: 'https://archive.org/download/verified-film/movie.mp4', label: 'movie.mp4' }]);
});

test('playback lookup distinguishes an empty catalog from an upstream failure', async (t) => {
  const id = 'tt1285016';
  let state = 'empty';
  t.mock.method(globalThis, 'fetch', async (address) => {
    const url = new URL(address);
    if (url.hostname === 'ccloud-addon.onrender.com') return response({ streams: [] });
    if (url.hostname === 'www.film2mv.top') return new Response('<h1>نتایج</h1>');
    if (url.hostname === 'cinemeta-live.strem.io') {
      return response({ meta: { id, name: 'The Social Network', releaseInfo: '2010', runtime: '121 min' } });
    }
    if (url.pathname === '/advancedsearch.php') {
      if (state === 'malformed') return response({ error: 'invalid response' });
      if (state === 'unavailable') return new Response(null, { status: 503 });
      return response({ response: { docs: state === 'empty' ? [] : [
        { identifier: 'unavailable', title: 'The Social Network' },
        { identifier: 'other-release', title: 'The Social Network' }
      ] } });
    }
    if (url.pathname.endsWith('/unavailable')) return new Response(null, { status: 503 });
    return response({
      metadata: { title: 'The Social Network', year: state === 'partial' ? '2010' : '2009',
        licenseurl: 'https://creativecommons.org/licenses/by/4.0/' },
      files: [{ name: 'full.mp4', length: 7260 }]
    });
  });
  assert.deepEqual((await publicTitleSources('movie', id)).sources, []);
  state = 'malformed';
  await assert.rejects(publicTitleSources('movie', id), /provider_format/);
  state = 'unavailable';
  await assert.rejects(publicTitleSources('movie', id), /provider_unavailable/);
  state = 'unknown';
  await assert.rejects(publicTitleSources('movie', id), /provider_unavailable/);
  state = 'partial';
  assert.equal((await publicTitleSources('movie', id)).sources[0].url, 'https://archive.org/download/other-release/full.mp4');
});

test('search combines one title’s Persian label and poster by its IMDb identity', async (t) => {
  const item = { id: 'tt1832382', name: 'A Separation', poster: 'https://images.metahub.space/poster/sample/img', releaseInfo: '2011' };
  const snak = (value) => ({ mainsnak: { datavalue: { value } } });
  t.mock.method(globalThis, 'fetch', async (address) => {
    const url = new URL(address);
    if (url.hostname === 'archive.org') return response({ response: { docs: [] } });
    if (['v3-cinemeta.strem.io', 'cinemeta-catalogs.strem.io'].includes(url.hostname)) {
      return response({ metas: url.pathname.includes('/movie/') ? [item] : [] });
    }
    if (url.searchParams.get('action') === 'wbsearchentities') return response({ search: [{ id: 'Q640561' }] });
    return response({ entities: { Q640561: {
      claims: { P31: [snak({ id: 'Q11424' })], P345: [snak(item.id)] },
      labels: { fa: { value: 'جدایی نادر از سیمین' }, en: { value: item.name } },
      descriptions: { fa: { value: 'فیلمی از اصغر فرهادی' } }
    } } });
  });
  const result = await searchCatalog('جدایی نادر از سیمین', 'all');
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].title, 'جدایی نادر از سیمین');
  assert.equal(result.items[0].imdbId, item.id);
  assert.equal(result.items[0].poster, item.poster);
  assert.equal(result.items[0].description, 'فیلمی از اصغر فرهادی');
  assert.equal((await popularTitles())[0].id, item.id);
});

test('combined search retains different releases and removes duplicate Archive listings', async (t) => {
  const item = { id: 'tt1285016', name: 'The Social Network', releaseInfo: '2010' };
  t.mock.method(globalThis, 'fetch', async (address) => {
    const url = new URL(address);
    if (url.hostname === 'archive.org') return response({ response: { docs: [
      { identifier: 'same-name', title: item.name, year: '2010' },
      { identifier: 'unknown-release', title: item.name },
      { identifier: 'different-release', title: item.name, year: '2021' },
      { identifier: 'alternative', title: 'The Social Network of the Revolution' }
    ] } });
    if (url.hostname === 'v3-cinemeta.strem.io') {
      return response({ metas: url.pathname.includes('/movie/') ? [item] : [] });
    }
    return response({ search: [] });
  });
  const result = await searchCatalog(item.name, 'all');
  assert.deepEqual(result.items.map(({ id }) => id), [item.id, 'different-release', 'alternative']);
});

test('Persian search does not show unrelated Cinemeta hits when the localized provider is down', async (t) => {
  t.mock.method(globalThis, 'fetch', async (address, options) => {
    const url = new URL(address);
    if (url.hostname === 'archive.org') return response({ response: { docs: [] } });
    if (url.hostname === 'v3-cinemeta.strem.io') {
      return response({ metas: url.pathname.includes('/movie/') ? [{ id: 'tt0086190', name: 'Return of the Jedi' }] : [] });
    }
    assert.match(options.headers['User-Agent'], /^WatchTogether\//);
    return new Response(null, { status: 503 });
  });
  const result = await searchCatalog('جدایی', 'all');
  assert.deepEqual(result.items, []);
  assert.equal(result.providers.wikidata, 'unavailable');
});

test('series details keep season numbers, specials and episodes with no source', async (t) => {
  const id = 'tt1234567';
  const path = (season, episode) => id + ':' + season + ':' + episode;
  t.mock.method(globalThis, 'fetch', async (address) => {
    const url = new URL(address);
    if (url.hostname === 'ccloud-addon.onrender.com') return response({ streams: [] });
    if (url.hostname === 'www.film2mv.top') return new Response('<h1>نتایج</h1>');
    if (url.hostname === 'cinemeta-live.strem.io') {
      return response({ meta: { id, name: 'Open Series', runtime: '30 min', videos: [
        { id: path(2, 1), title: 'The Return' }, { id: path(1, 3), title: 'Conclusion' },
        { id: path(1, 1), title: 'Pilot' }, { id: path(0, 1), title: 'Special' },
        { id: 'tt0000000:1:2', title: 'A different series' }, { id: path(1, 1), title: 'Duplicate' }
      ] } });
    }
    if (url.pathname === '/advancedsearch.php') return response({ response: { docs: [
      { identifier: 'exact', title: 'Open Series S01E03' },
      { identifier: 'wrong', title: 'Open Series S02E03' },
      { identifier: 'unlicensed', title: 'Open Series S01E03' }
    ] } });
    assert(!url.pathname.endsWith('/wrong'));
    return response({ metadata: { title: 'Open Series S01E03',
      licenseurl: url.pathname.endsWith('/exact') ? 'https://creativecommons.org/licenses/by/4.0/' : '' },
      files: [{ name: 'episode.mp4', length: 1790 }, { name: 'clip.mp4', length: 95 }] });
  });
  const { item } = await publicTitleSources('series', id);
  assert.deepEqual(item.seasons.map(({ number, episodes }) => [number, episodes.map(e => e.episode)]),
    [[0, [1]], [1, [1, 3]], [2, [1]]]);
  assert.equal(await publicEpisodeSources(id, { season: 1, episode: 2 }), null);
  assert.deepEqual((await publicEpisodeSources(id, { season: 1, episode: 3 })).sources.map(({ url }) => url),
    ['https://archive.org/download/exact/episode.mp4']);
});

test('Film2Media playback uses public download anchors and matches the exact episode or film', async (t) => {
  const series = 'tt2575988';
  const movie = 'tt1285016';
  const cdn = 'https://videos.abrtech.top/';
  t.mock.method(globalThis, 'fetch', async (address) => {
    const url = new URL(address);
    if (url.hostname === 'ccloud-addon.onrender.com') return response({ streams: [] });
    if (url.hostname === 'cinemeta-live.strem.io') {
      return response({ meta: url.pathname.includes('/series/') ?
        { id: series, name: 'Silicon Valley', releaseInfo: '2014', runtime: '28 min', videos: [{ id: series + ':1:1' }] } :
        { id: movie, name: 'The Social Network', releaseInfo: '2010', runtime: '121 min' } });
    }
    assert.equal(url.origin, 'https://www.film2mv.top');
    if (url.pathname === '/') {
      return new Response('<h1>نتایج جستجو</h1>' + (url.searchParams.get('post_type') === 'series' ?
        '<a href="/series/silicon-valley/">Silicon Valley</a>' :
        '<a href="/1476/the-social-network-2010-farsi-dubbed/">The Social Network</a>'));
    }
    if (url.pathname.includes('/series/')) return new Response(
      '<h1>Silicon Valley 2014</h1>' +
      '<a href="' + cdn + 'Silicon.Valley.S01E02.720p.Farsi.Sub.mkv">قسمت ۲</a>' +
      '<a href="' + cdn + 'Silicon.Valley.S01E01.720p.Farsi.Sub.mkv?v=123">قسمت ۱</a>' +
      '<a href="' + cdn + 'Silicon.Valley.S01E01.1080p.mkv?token=private">پخش در وب‌سایت</a>' +
      '<a href="https://another.example/Silicon.Valley.S01E01.480p.mkv">نامرتبط</a>'
    );
    return new Response('<h1>The Social Network 2010</h1>' +
      '<a href="' + cdn + 'The.Social.Network.2010.1080p.Farsi.Dubbed.mkv">دوبله</a>' +
      '<a href="' + cdn + 'The.Social.Network.2010.720p.Farsi.Sub.mkv">زیرنویس</a>' +
      '<a href="' + cdn + 'The.Social.Network.2010.720p.Trailer.mp4">تریلر</a>');
  });
  const { sources: episodeSources } = await publicEpisodeSources(series, { season: 1, episode: 1 });
  assert.deepEqual(episodeSources.map(({ url, subtitles }) => [url, subtitles]),
    [[cdn + 'Silicon.Valley.S01E01.720p.Farsi.Sub.mkv?v=123', 'persian']]);
  const { sources: movieSources } = await publicTitleSources('movie', movie);
  assert.deepEqual(movieSources.map(({ audio, subtitles }) => [audio, subtitles]), [['dubbed', undefined], [undefined, 'persian']]);
});

test('cCloud publishes signed same-origin sources only for the public playback options the room can use', async (t) => {
  const series = 'tt0903747';
  const url = 'http://example.dlserver1010.info/Breaking.Bad.S01E03.480p.mkv';
  t.mock.method(globalThis, 'fetch', async (input) => {
    const request = new URL(input);
    if (request.hostname === 'www.film2mv.top') return new Response('<h1>نتایج</h1>');
    if (request.hostname === 'cinemeta-live.strem.io') {
      return response({ meta: { id: series, name: 'Breaking Bad', releaseInfo: '2008',
        videos: [{ id: series + ':1:3' }] } });
    }
    assert.equal(request.href, 'https://ccloud-addon.onrender.com/stream/series/' + series + ':1:3.json');
    return response({ streams: [
      { url, title: '480 دوبله پارسی' },
      { url: 'http://other.example/file.mkv', title: '720p' },
      { url: url.replace('480p', '1080p'), behaviorHints: { proxyHeaders: { request: { Cookie: 'sample' } } } }
    ] });
  });
  const { sources } = await publicEpisodeSources(series, { season: 1, episode: 3 });
  assert.equal(sources.length, 1);
  assert.equal(sources[0].audio, 'dubbed');
  assert.match(new URL(sources[0].url).pathname, /^\/watch\/api\/media\/ccloud\/.+\.mkv$/);
  const ticket = new URL(sources[0].url).pathname.split('/').at(-1);
  assert.equal(ccloudMediaSource(ticket)?.url.href, url);
  assert.equal(ccloudMediaSource(ticket.replace(/\.mkv$/, '.mp4')), null);
  assert.equal(ccloudMediaSource((ticket.startsWith('A') ? 'B' : 'A') + ticket.slice(1)), null);
  assert.equal(ccloudMediaLink('http://127.0.0.1/file.mkv'), null);
  assert.equal(ccloudMediaLink(url + '?token=sample'), null);
});

test('provider seasons keep missing links and label separate audio and subtitle versions', () => {
  const sources = [
    { type: 'دوبله فارسی', quality: '1080p', url: 'https://media.example.org/dub.mp4' },
    { type: 'زبان اصلی - زیرنویس فارسی', quality: '1080p', url: 'https://media.example.org/original.mkv' },
    { type: 'Dual Audio', quality: '720p', url: 'https://media.example.org/hls.m3u8' }
  ];
  const seasons = cloudSeasons([
    { title: 'فصل ۲', episodes: [{ title: 'قسمت ۱۰', sources: [] }, { title: 'قسمت ۳', sources }] },
    { title: 'Season 1', episodes: [{ title: 'Episode 1', sources: [{ url: 'http://media.example.org/link.mp4' }] }] }
  ]);
  assert.deepEqual(seasons.map(({ number }) => number), [1, 2]);
  assert.deepEqual(seasons[1].episodes.map(({ episode }) => episode), [3, 10]);
  assert.deepEqual(seasons[1].episodes[0].sources.map(({ audio, subtitles }) => [audio, subtitles]),
    [['dubbed', undefined], ['original', 'persian'], ['multiple', undefined]]);
  assert.deepEqual(seasons[0].episodes[0].sources, []);
  assert.deepEqual(seasons[1].episodes[1].sources, []);
});

test('subtitle versions use all release names and put matching episodes before season packs', async (t) => {
  const slug = 'open-series-first-season';
  const releases = (id, names) => '<li class="item"><a href="/subtitles/' + slug + '/farsi_persian/' + id +
    '"><ul class="scrolllist">' + names.map((name) => '<li>' + name + '</li>').join('') + '</ul></li>';
  t.mock.method(globalThis, 'fetch', async () => new Response(
    releases('1', ['Open.Series.S01.Pack']) + releases('2', ['Open.Series.S02E03']) +
    releases('3', ['Open.Series.S01E02', 'Open.Series.S01E03']) + releases('4', ['Open.Series.Episode.3']) +
    releases('5', ['Open.Series.S01E03-E04'])
  ));
  assert.deepEqual((await subtitleVersions(slug, { season: 1, episode: 3 })).map(({ id, match }) => [id, match]),
    [['3', 'episode'], ['4', 'episode'], ['1', 'season']]);
});

test('season ZIP uses only the requested episode even if the first file is another episode', () => {
  const localRecords = [];
  const centralRecords = [];
  let offset = 0;
  for (const [filename, body] of [['Show.S01E01.srt', 'wrong'], ['Show.S01E03.srt', 'right']]) {
    const name = Buffer.from(filename);
    const content = Buffer.from(body);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(name.length, 26);
    const record = Buffer.concat([local, name, content]);
    localRecords.push(record);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt32LE(content.length, 20);
    entry.writeUInt32LE(content.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    centralRecords.push(entry, name);
    offset += record.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(2, 10);
  end.writeUInt32LE(offset, 16);
  const zip = Buffer.concat([...localRecords, ...centralRecords, end]);
  assert.equal(textFromZip(zip, { season: 1, episode: 3 }).text.toString(), 'right');
  assert.throws(() => textFromZip(zip, { season: 1, episode: 2 }), /subtitle_archive/);
});

test('share a series lookup across viewers and episodes, recover from an earlier timeout',async t=>{
  const id='tt10009001';
  let calls=0;
  t.mock.method(globalThis,'fetch',async input=>{
    assert.equal(new URL(input).hostname,'cinemeta-live.strem.io');
    if (++calls===1) throw Error('timeout');
    return response({meta:{id,name:'Sample',videos:[{id:id+':1:1',title:'Pilot'}]}});
  });
  await assert.rejects(publicTitleSources('series',id),/timeout/);
  const items=await Promise.all([publicTitleSources('series',id),publicTitleSources('series',id)]);
  assert.equal(items[0].item.title,'Sample');
  assert.equal(await publicEpisodeSources(id,{season:1,episode:2}),null);
  assert.equal(calls,2);
});

test('a transient provider outage gets one retry, valid empty lists do not',async t=>{
  const id='tt9134500';
  let calls=0;
  t.mock.method(globalThis,'fetch',async input=>{
    const url=new URL(input);
    if(url.hostname==='www.film2mv.top')return new Response('<h1>نتایج</h1>');
    if(url.hostname==='cinemeta-live.strem.io')return response({meta:{id,name:'Sample',releaseInfo:'2014',videos:[{id:id+':1:1'}]}});
    if(url.hostname==='ccloud-addon.onrender.com'){
      calls++;
      if(calls===1)return new Response(null,{status:504});
      if(calls===2)return response({streams:[{url:'https://example.org/movie.mkv'}]});
      return response({streams:[]});
    }
    return response({response:{docs:[]}});
  });
  const result=await publicEpisodeSources(id,{season:1,episode:1});
  assert.equal(result.sources.length,1);
  assert.equal(calls,2);
  await publicEpisodeSources(id,{season:1,episode:1});
  assert.equal(calls,3);
});
