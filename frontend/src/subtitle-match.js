export const digits = value => value.replace(/[۰-۹٠-٩]/g, digit => String(digit.charCodeAt(0) & 15));

const yearPattern = /(?:^|[\s.([_-])((?:19|20)\d{2})(?=$|[\s.)\]_-])/;
const episodePattern = /(?:^|[\s._(\[-])(?=(?:s(?:eason)?|فصل)|\d{1,2}x\d)(?:s(?:eason)?|فصل)?[ ._-]*(\d{1,3})[ ._-]*(?:e(?:p(?:isode)?)?|x|قسمت)[ ._-]*(\d{1,4})(?!\d)/i;
const releasePattern = /(?:^|[\s._(\[-])(?:\d{3,4}x\d{3,4}|\d{3,4}p|4k|web[ ._-]?(?:dl|rip)|blu[ ._-]?ray|br[ ._-]?rip|hdrip|x26[45]|hevc|hdtv|dvdrip)(?=$|[\s.)\]_-])/i;

export function subtitleSeed(source) {
  const details = source.details || {};
  let name = source.title || '';
  if ((!name || /^(فیلم اتاق|ویدئو|لینک مستقیم)$/.test(name)) && source.url) {
    try { name = decodeURIComponent(new URL(source.url).pathname.split('/').pop()); }
    catch { name = ''; }
  }
  if (/^https?:\/\//i.test(name)) name = '';
  const file = digits(name.split(/[?#]/)[0]).replace(/\.(mp4|mkv|webm|mov|m3u8|m4v)$/i, '');
  const ep = file.match(episodePattern);
  let filenameEpisode;
  if (!ep && !details.episode && source.url) {
    try { filenameEpisode = digits(decodeURIComponent(new URL(source.url).pathname.split('/').pop())).match(episodePattern); }
    catch { /* A custom title can be used without a URL. */ }
  }
  const match = ep || filenameEpisode;
  const position = details.episode || (match && { season: Number(match[1]), episode: Number(match[2]) });
  const year = file.match(yearPattern);
  const end = Math.min(ep?.index ?? Infinity, file.match(releasePattern)?.index ?? Infinity,
    year?.index > 0 ? year.index : Infinity);
  const clean = file.slice(0, end).replace(/[._]+/g, ' ').replace(/[- ([·]+$/, '').trim();
  const opaque = /^(فیلم اتاق|ویدئو|لینک مستقیم|index|master|playlist|video|\d{7,}|[a-z0-9-]{26,})$/i.test(clean);
  const query = (details.subtitleTitle || (opaque ? '' : clean)).trim().slice(0, 100);
  return { query, year: String(details.year || (year?.index > 0 ? year[1] : '')),
    series: Boolean(position), season: String(position?.season ?? 1), episode: String(position?.episode ?? 1) };
}

const fold = value => digits(value).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
export function titleSearch(query, year) {
  const suffix = year && !digits(query).endsWith(year) && query.length <= 95 ? ' ' + year : '';
  return digits(query) + suffix;
}

export function rankTitles(titles, query, year, series) {
  const wanted = fold(query);
  const score = ({title, slug}) => {
    const titleKey = fold(title.replace(/\s*\(\d{4}[^)]*\)\s*$/, ''));
    const exactYear = year && digits(title).match(yearPattern)?.[1] === year;
    const exactName = titleKey === wanted || (year && fold(slug) === wanted + year);
    const isSeason = /\bseason\b|فصل/i.test(title);
    return (exactName ? 9 : titleKey.startsWith(wanted) ? 3 : 0) + (exactYear ? 4 : 0) - (isSeason ? 8 : 0);
  };
  // The provider filters by season, but can include completely different shows.
  const unique = [...new Map(titles.map(title => [title.slug, title])).values()];
  if (!series) return unique.sort((a, b) => score(b) - score(a));
  const matches = unique.filter(({title}) => {
    const clean = digits(title).replace(/\s*\(\d{4}[^)]*\)\s*$/, '').trim();
    const base = clean.replace(/\s*(?:[-–—:·]\s*)?(?:(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|\w+teenth|\w+tieth|\d+(?:st|nd|rd|th)?)\s+season|season\s+\d+|s\d+|فصل\s+\S+|specials|minisodes)$/i, '');
    return fold(clean) === wanted || fold(base) === wanted;
  });
  return matches.length ? matches : unique;
}

export function releaseTags(label) {
  const tags = [];
  if (/web[ ._-]?dl/i.test(label)) tags.push('WEB-DL');
  if (/web[ ._-]?rip/i.test(label)) tags.push('WEBRip');
  if (/blu[ ._-]?ray/i.test(label)) tags.push('BluRay');
  if (/br[ ._-]?rip/i.test(label)) tags.push('BRRip');
  if (/hdtv/i.test(label)) tags.push('HDTV');
  for (const resolution of ['2160p','1080p','720p','480p']) {
    if (label.toLowerCase().includes(resolution)) tags.push(resolution);
  }
  return tags;
}

export function rankReleases(versions, file) {
  const tags = releaseTags(file);
  const score = version => {
    const release = releaseTags(version.label);
    const formats = tags.filter(tag => !/^\d+p$/.test(tag));
    const format = release.some(tag => formats.includes(tag)) ? 5 :
      formats.length && release.some(tag => !/^\d+p$/.test(tag)) ? -3 : 0;
    return (version.match === 'episode' ? 10 : 0) + format +
      Number(release.some(tag => /^\d+p$/.test(tag) && tags.includes(tag)));
  };
  return versions.slice().sort((a, b) => score(b) - score(a));
}
