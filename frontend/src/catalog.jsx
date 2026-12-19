import React, { useEffect, useRef, useState } from 'react';
import { ArrowDownLeft, ArrowRight, Captions, Check, ChevronDown, ChevronLeft, ChevronRight, Clapperboard, MonitorUp, Film, Languages, Link2, ListVideo, Play, Plus, Search, Tv, X } from 'lucide-react';
import { createPortal } from 'react-dom';
import { rankedSources } from './playback-route.js';
import { api, message, number } from './service.js';

const kindLabel = { movie: 'فیلم', series: 'سریال', animation: 'انیمیشن', documentary: 'مستند' };
const audioLabel = { dubbed: 'دوبله', original: 'زبان اصلی', multiple: 'چند صدایی' };
const subtitleLabel = { persian: 'زیرنویس فارسی', included: 'همراه زیرنویس' };

export function Poster({ src, className = '', title }) {
  const [failure, setFailure] = useState(null);
  const [loaded, setLoaded] = useState(null);
  useEffect(() => {
    if (!src || failure?.src !== src || failure.retried) return;
    const timer = setTimeout(() => setFailure({ src, retried: true, waiting: false }), 1800);
    return () => clearTimeout(timer);
  }, [failure, src]);
  const unavailable = !src || (failure?.src === src && failure.waiting);
  return <span className={'catalog-poster ' + className} aria-hidden="true">
    {title && (unavailable || loaded !== src) && <span className="poster-lettering">
      <Film size={21}/><b dir="auto">{title}</b>
    </span>}
    {unavailable && !title && <Film size={22}/>}
    {!unavailable && <img src={src} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer"
      onLoad={() => setLoaded(src)}
      onError={() => setFailure(old => ({ src, waiting: true, retried: old?.src === src && old.retried }))}/>}
  </span>;
}

function directLink(value) {
  try {
    const url = new URL(value.trim());
    if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && location.protocol === 'http:'))
      || url.username || url.password) return null;
    return url.href;
  } catch { return null; }
}

function fileTitle(url) {
  try {
    const name = decodeURIComponent(new URL(url).pathname.split('/').pop() || '');
    return name.replace(/\.(mp4|mkv|m4v|webm|mov|m3u8)$/i, '').replace(/[._]+/g, ' ').trim().slice(0, 100) || 'فیلم اتاق';
  } catch { return 'فیلم اتاق'; }
}

const genres = {
  Drama: 'درام', Biography: 'زندگی‌نامه', Action: 'اکشن', History: 'تاریخی', Mystery: 'معمایی',
  Horror: 'ترسناک', Fantasy: 'فانتزی', 'Sci-Fi': 'علمی‌تخیلی', Romance: 'عاشقانه', Family: 'خانوادگی',
  Animation: 'انیمیشن', Documentary: 'مستند', Crime: 'جنایی', Music: 'موسیقی', Thriller: 'دلهره‌آور',
  Adventure: 'ماجراجویی', Comedy: 'کمدی', War: 'جنگی', Western: 'وسترن', Sport: 'ورزشی'
};
export const genre = value => Object.hasOwn(genres, value) ? genres[value] : value;
export const duration = value => value?.replace(/^(\d+)\s*min(?:s|utes?)?$/i, (_, n) => number.format(Number(n)) + ' دقیقه');

export function useDiscovery(active) {
  const [feed, setFeed] = useState({ items: [], loading: true });
  const [retry, setRetry] = useState(0);
  const fresh = useRef(0);
  useEffect(() => {
    if (!active || Date.now() < fresh.current) return;
    const request = new AbortController();
    setFeed(old => ({ items: old.items, loading: !old.items.length }));
    async function discover() {
      try {
        let data = await api('catalog/popular', 'GET', undefined, request.signal).catch(() => null);
        if (request.signal.aborted) return;
        if (!data?.items?.length) data = await api('catalog/ready', 'GET', undefined, request.signal);
        if (request.signal.aborted) return;
        fresh.current = Date.now() + (data.items.length ? 5 * 60_000 : 0);
        setFeed({ items: data.items, loading: false, error: !data.items.length });
      } catch {
        if (!request.signal.aborted) setFeed(old => ({ items: old.items, loading: false, error: !old.items.length }));
      }
    }
    void discover();
    return () => request.abort();
  }, [active, retry]);
  return { ...feed, refresh: () => { fresh.current = 0; setRetry(v => v + 1); } };
}

function Posters({ entries, pick, rail, compact = false }) {
  return <ul className={rail ? 'poster-rail' : 'catalog-grid'}>
    {entries.map(item => <li key={item.provider + ':' + item.id}>
      <button type="button" data-item={item.provider + ':' + item.id} className={compact ? 'shelf-pick' : 'catalog-card'} onClick={event => pick(item, event.currentTarget)}>
        <Poster src={item.poster} title={item.title}/>
        <strong dir="auto" title={item.title}>{item.title}</strong>
        {!compact && <small>{[item.year, item.genres?.length ? genre(item.genres[0]) : kindLabel[item.kind]].filter(Boolean).join(' · ')}</small>}
      </button>
    </li>)}
  </ul>;
}
function LoadingPosters() {
  return <div className="catalog-skeleton" role="status" aria-label="در حال دریافت عنوان‌ها">
    {Array.from({ length: 6 }, (_, i) => <span key={i}/>)}
  </div>;
}
function Shelves({ items, pick, seeAll, compact = false }) {
  const [tab, setTab] = useState('movie');
  const groups = [
    { id: 'movie', label: 'فیلم‌ها', items: items.filter(item => item.kind !== 'series') },
    { id: 'series', label: 'سریال‌ها', items: items.filter(item => item.kind === 'series') }
  ].filter(group => group.items.length);
  const current = groups.find(group => group.id === tab) || groups[0];
  if (!current) return null;
  return <div className="poster-shelves">
    {compact && <nav className="shelf-switch" aria-label="مرور عنوان‌ها">
      {groups.map(group => <button type="button" key={group.id} aria-pressed={current.id === group.id}
        onClick={() => setTab(group.id)}>{group.label}</button>)}
      <button type="button" onClick={() => seeAll(current.id)}>مشاهده همه <ChevronLeft size={16}/></button>
    </nav>}
    {groups.map(group => <section key={group.id} data-show={current.id === group.id} aria-label={group.label}>
      <header><h3>{group.label}</h3><button type="button" onClick={() => seeAll(group.id)}>مشاهده همه <ChevronLeft size={16}/></button></header>
      <Posters rail entries={group.items} pick={pick} compact={compact}/>
    </section>)}
  </div>;
}

export function Marquee({ discovery, browse, manual, canShare }) {
  return <div className="screen-empty" dir="rtl">
    <div className="marquee-art">
      <div className="marquee-copy">
        <h2>امشب چی ببینیم؟</h2>
        <button className="empty-catalog" type="button" onClick={() => browse()}><Search size={20}/>جست‌وجوی فیلم و سریال</button>
        <div className="empty-secondary">
          {canShare && <button type="button" onClick={() => manual('screen')}><MonitorUp size={17}/>اشتراک صفحه</button>}
          <button type="button" onClick={() => manual('online')}><Link2 size={17}/> لینک مستقیم</button>
          <button type="button" onClick={() => manual('local')}><Clapperboard size={17}/> فایل دستگاه</button>
        </div>
      </div>
    </div>
    {discovery.loading ? <LoadingPosters/> : discovery.error ? <button type="button" className="refresh-feed" onClick={discovery.refresh}>دریافت دوبارهٔ پیشنهادها</button> :
      <Shelves items={discovery.items} compact pick={item => browse(false, { item })} seeAll={kind => browse(false, { kind })}/>}
  </div>;
}

function SourceChoices({ choices, pending, select, dock, previousURL }) {
  const versions = rankedSources(choices, location.origin);
  const [url, setURL] = useState(previousURL || '');
  const current = versions.find(item => item.url === url) || versions[0];
  if (!current) return null;
  const controls = <div className="catalog-source-actions">
    <button className="primary" type="button" disabled={pending} onClick={() => select(current, false)}><Play size={17}/> پخش در اتاق</button>
    <button className="quiet" type="button" disabled={pending} onClick={() => select(current, true)}><Plus size={18}/> افزودن به صف</button>
  </div>;
  return <>
    <div className="version-title"><h4>{versions.length > 1 ? 'انتخاب نسخه' : 'نسخهٔ پخش'}</h4>
      {versions.length > 1 && <small>{number.format(versions.indexOf(current) + 1)} از {number.format(versions.length)}</small>}</div>
    <ul className="catalog-choices">
      {versions.map((source, index) => <li key={source.url}>
        <button className="catalog-source-name" type="button" disabled={pending} aria-pressed={source === current}
          onClick={() => setURL(source.url)}>
          <span className="version-check">{source === current && <Check size={14}/>}</span>
          <span className="version-copy">
            <strong dir="auto">{source.label}</strong>
            <span className="catalog-source-tags">
              {versions.length > 1 && <span>{index === 0 ? 'پیشنهادی' : 'نسخهٔ ' + number.format(index + 1)}</span>}
              {audioLabel[source.audio] && <span><Languages size={14}/>{audioLabel[source.audio]}</span>}
              {subtitleLabel[source.subtitles] && <span><Captions size={14}/>{subtitleLabel[source.subtitles]}</span>}
            </span>
          </span>
          <small>{source.url.match(/\.(mp4|mkv|webm|mov|m4v|m3u8)(?:[?#]|$)/i)?.[1]?.toUpperCase()}</small>
        </button>
      </li>)}
    </ul>
    {dock ? createPortal(controls, dock) : controls}
  </>;
}

function MatchingLink({ title, pending, select, dock }) {
  const [value, setValue] = useState('');
  const url = directLink(value);
  return <details className="catalog-direct">
    <summary><Link2 size={17}/> لینک مستقیم برای پخش جمعی<ArrowDownLeft size={17}/></summary>
    <input className="catalog-link-input" aria-label="لینک مستقیم برای پخش" type="url" dir="ltr"
      placeholder="https://…" value={value} maxLength={2048} onChange={(event) => setValue(event.currentTarget.value)}/>
    {url && <SourceChoices dock={dock} choices={[{ url, label: title }]} pending={pending} select={select}/>}
  </details>;
}

// A transient metadata timeout shouldn't lose the viewer's episode.
async function playbackOptions(path, signal) {
  const start = performance.now();
  try { return await api(path, 'GET', undefined, signal); }
  catch (error) {
    if (signal.aborted || performance.now() - start > 12500 ||
        !['catalog_unavailable','network'].includes(error.message)) throw error;
    await new Promise(resolve => setTimeout(resolve, 450));
    if (signal.aborted) throw error;
    return api(path, 'GET', undefined, signal);
  }
}

function EpisodeSources({ imdbId, episode, pending, select, dock, previousURL }) {
  const [result, setResult] = useState(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!imdbId || episode.sources !== undefined) return;
    const controller = new AbortController();
    const route = 'catalog/play/series/' + encodeURIComponent(imdbId) + '/' + episode.season + '/' + episode.episode;
    playbackOptions(route, controller.signal).then(({ sources }) => {
      if (!controller.signal.aborted) setResult({ sources });
    }).catch((issue) => {
      if (!controller.signal.aborted) setResult({ error: message(issue) });
    });
    return () => controller.abort();
  }, [imdbId, episode, retry]);

  const sources = episode.sources ?? result?.sources ?? [];
  const loading = Boolean(imdbId && episode.sources === undefined && !result);
  const choose = (source, enqueue) => select(source, enqueue, episode);
  return <div className="catalog-episode-sources" aria-busy={loading}>
    {loading && <p className="muted" role="status">در حال دریافت نسخه‌های این قسمت…</p>}
    {result?.error && <div className="catalog-episode-error" role="status"><p>{result.error}</p>
      <button type="button" className="quiet" onClick={() => { setResult(null); setRetry(retry + 1); }}>تلاش دوباره</button></div>}
    {!loading && !result?.error && !sources.length && <p className="muted" role="status">برای این قسمت، منبع پخش پیدا نشد.</p>}
    {sources.length > 0 && <SourceChoices dock={dock} previousURL={previousURL} choices={sources} pending={pending} select={choose}/>}
    {!loading && !sources.length && <MatchingLink dock={dock} title={episode.title || 'قسمت ' + number.format(episode.episode)}
      pending={pending} select={choose}/>}
  </div>;
}

function EpisodePicker({ seasons, imdbId, pending, select, dock, previous }) {
  const [seasonNumber, setSeasonNumber] = useState(previous?.episode?.season ?? seasons.find(entry => entry.number > 0)?.number ?? seasons[0].number);
  const [episodeNumber, setEpisodeNumber] = useState(previous?.episode?.episode ?? null);
  const season = seasons.find(entry => entry.number === seasonNumber) || seasons[0];
  const episode = season.episodes.find(entry => entry.episode === episodeNumber) ?? season.episodes[0];
  const strip = useRef(null);
  useEffect(() => {
    const selected = strip.current?.querySelector('[aria-pressed=true]');
    if (selected && previous?.episode) selected.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, []);
  function scroll(by) {
    strip.current?.scrollBy({ left: by * strip.current.clientWidth * .8 });
  }
  return <section className="catalog-seasons" aria-label="فصل‌ها و قسمت‌ها">
    <div className="catalog-episode-heading">
      <label><Tv size={18}/><select disabled={pending} aria-label="فصل" value={season.number} onChange={event => {
        setSeasonNumber(Number(event.currentTarget.value)); setEpisodeNumber(null);
      }}>
        {seasons.map(entry => <option key={entry.number} value={entry.number}>
          {entry.number === 0 ? 'قسمت‌های ویژه' : 'فصل ' + number.format(entry.number)}
        </option>)}
      </select><ChevronDown size={16}/></label>
      <span>{number.format(season.episodes.length)} قسمت</span>
    </div>
    {episode && <>
      <div className="episode-line">
        {season.episodes.length > 4 && <button type="button" aria-label="قسمت‌های قبل" onClick={() => scroll(1)}><ChevronRight size={17}/></button>}
        <div className="episode-numbers" ref={strip} key={season.number} role="group" aria-label="قسمت">
          {season.episodes.map(entry => <button key={entry.id} type="button" disabled={pending}
            aria-label={'قسمت ' + number.format(entry.episode)} aria-pressed={entry === episode}
            onClick={event => {
              setEpisodeNumber(entry.episode);
              event.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' });
            }}>{number.format(entry.episode)}</button>)}
        </div>
        {season.episodes.length > 4 && <button type="button" aria-label="قسمت‌های بعد" onClick={() => scroll(-1)}><ChevronLeft size={17}/></button>}
      </div>
      <div className="episode-title">
        <b>قسمت {number.format(episode.episode)}{episode.title && <> · <bdi>{episode.title}</bdi></>}</b>
        {episode.duration && <small dir="auto">{duration(episode.duration)}</small>}
      </div>
      <EpisodeSources key={episode.id} previousURL={previous?.url} dock={dock} imdbId={imdbId} episode={episode} pending={pending} select={select}/>
    </>}
  </section>;
}

export function CatalogDialog({ discovery, start, dialog, active, onClose, onSelect, manual, retryURL }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [kind, setKind] = useState('all');
  const [dock, setDock] = useState(null);
  const savedScroll = useRef(0);
  const opener = useRef(null);
  const fromShelf = useRef(false);
  const [selected, setSelected] = useState(null);
  const [fetching, setLoading] = useState(false);
  const [details, setDetails] = useState(null);
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState('');
  const inputRef = useRef(null);
  const resultArea = useRef(null);
  const current = useRef(null);
  const selection = useRef(null);
  const lastChoice = useRef(null);
  const cache = useRef(new Map());
  const versions = useRef(new Map());
  const [retry, setRetry] = useState(0);
  const roomLink = directLink(query);
  const term = query.trim().slice(0, 100);
  const feed = !term && kind !== 'ready';
  const loading = active && !selected && (feed ? discovery.loading : fetching);
  const items = feed ? discovery.items.filter(item => kind === 'all' || (kind === 'series') === (item.kind === 'series')) : results;
  const error = !selected && feed && discovery.error;
  const cacheKey = kind + ':' + term;

  useEffect(() => {
    const viewport = window.visualViewport;
    const element = dialog.current;
    if (!active || !viewport || !element) return;
    function resize() {
      element.style.setProperty('--sheet-visible-height', viewport.height + 'px');
      element.style.setProperty('--sheet-keyboard-inset', Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) + 'px');
    }
    resize();
    viewport.addEventListener('resize', resize);
    viewport.addEventListener('scroll', resize);
    return () => {
      viewport.removeEventListener('resize', resize);
      viewport.removeEventListener('scroll', resize);
      element.style.removeProperty('--sheet-visible-height');
      element.style.removeProperty('--sheet-keyboard-inset');
    };
  }, [active, dialog]);

  function cancelSelection() {
    selection.current = null;
    setPending(false);
  }
  useEffect(() => {
    current.current?.abort();
    cancelSelection();
    setResults([]);
    setSelected(null);
    setDetails(null);
    setFeedback('');
    if (resultArea.current) resultArea.current.scrollTop = 0;
    if (!active || feed || roomLink || term.length === 1) {
      setLoading(false);
      return;
    }
    const cached = cache.current.get(cacheKey);
    if (cached && Date.now() - cached.at < 60_000) {
      setLoading(false);
      setResults(cached.items);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    const timer = setTimeout(async () => {
      try {
        let result;
        if (term) {
          result = await api('catalog/search?' + new URLSearchParams({ q: term, kind }), 'GET', undefined, controller.signal);
        } else {
          result = await api('catalog/ready', 'GET', undefined, controller.signal);
        }
        if (!controller.signal.aborted) {
          if (result.items.length) {
            if (cache.current.size >= 8) cache.current.delete(cache.current.keys().next().value);
            cache.current.set(cacheKey, { at: Date.now(), items: result.items });
          }
          setResults(result.items);
          if (term && result.providers && !Object.values(result.providers).some((status) => status === 'ready')) {
            setFeedback('منابع جست‌وجو فعلاً پاسخ نمی‌دهند.');
          } else if (term && !result.items.length && /[\u0600-\u06ff]/.test(term) && result.providers?.wikidata === 'unavailable') {
            setFeedback('منبع جست‌وجوی عنوان فارسی فعلاً پاسخ نمی‌دهد.');
          }
        }
      } catch (issue) { if (!controller.signal.aborted) setFeedback(message(issue)); }
      finally { if (!controller.signal.aborted) setLoading(false); }
    }, term ? 320 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [active, term, roomLink, kind, retry]);
  useEffect(() => {
    if (!active) return;
    fromShelf.current = Boolean(start?.item);
    if (start?.item) void pick(start.item);
    else if (start?.kind) setKind(start.kind);
    else if (retryURL && lastChoice.current?.url === retryURL) {
      setSelected(lastChoice.current.item);
      setDetails(lastChoice.current.details);
    }
  }, [active, start, retryURL]);
  useEffect(() => () => current.current?.abort(), []);


  async function pick(item, button) {
    if (button) {
      savedScroll.current = resultArea.current?.scrollTop || 0;
      const rail = button.closest('.poster-rail');
      opener.current = { id: item.id, provider: item.provider, scrollLeft: rail?.scrollLeft || 0 };
    }
    inputRef.current?.blur();
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    setFeedback('');
    setSelected(item);
    requestAnimationFrame(() => dialog.current?.querySelector('.catalog-back')?.focus({ preventScroll: true }));
    setDetails(null);
    if (resultArea.current) resultArea.current.scrollTop = 0;
    const type = item.kind === 'series' ? 'series' : 'movie';
    let path;
    if (item.provider === 'archive' && !item.sources) path = 'catalog/archive/' + encodeURIComponent(item.id);
    if (item.provider === 'ccloud' && item.kind === 'series') path = 'catalog/ccloud/' + encodeURIComponent(item.id) + '/episodes';
    if (!path && !item.sources?.length && item.imdbId) path = 'catalog/play/' + type + '/' + encodeURIComponent(item.imdbId);
    try {
      const cached = path && versions.current.get(path);
      if (cached && Date.now() - cached.at < 60_000) {
        setDetails(cached.result);
        return;
      }
      const result = path ? await playbackOptions(path, controller.signal) : { sources: item.sources || [] };
      if (!controller.signal.aborted) {
        if (path && result.sources?.length) {
          if (versions.current.size >= 8) versions.current.delete(versions.current.keys().next().value);
          versions.current.set(path, { at: Date.now(), result });
        }
        setDetails(result);
      }
    } catch (issue) {
      if (!controller.signal.aborted) setDetails({ error: message(issue) });
    }
  }

  const previous = selected && selected === lastChoice.current?.item && lastChoice.current.url === retryURL
    ? lastChoice.current : null;
  const metadata = details?.item;
  const activeItem = selected && {
    ...selected, ...metadata,
    title: selected.title,
    description: selected.description || metadata?.description,
    subtitleTitle: selected.subtitleTitle || metadata?.title
  };
  const seasons = details?.seasons || metadata?.seasons;
  const playable = Boolean(details?.sources?.length);

  async function select(source, enqueue, episode, choice = activeItem) {
    if (selection.current || !dialog.current?.open) return;
    const operation = {};
    selection.current = operation;
    setPending(true);
    setFeedback('');
    try {
      const title = choice?.title || fileTitle(source.url);
      const info = choice ? {
        poster: choice.poster, year: choice.year, duration: episode?.duration || choice.duration,
        genres: choice.genres?.slice(0, 4), description: choice.description, subtitleTitle: choice.subtitleTitle || title,
        episode: episode && { season: episode.season, episode: episode.episode }
      } : undefined;
      const position = episode ? (episode.season ? 'فصل ' + number.format(episode.season) : 'ویژه') +
        ' · قسمت ' + number.format(episode.episode) : '';
      const label = episode ? [title.slice(0, 64), position, episode.title].filter(Boolean).join(' · ') : title;
      await onSelect({ mode: 'online', title: label.slice(0, 100), url: source.url, format: 'auto', details: info, autoplay: !enqueue }, enqueue);
      if (selection.current !== operation || !dialog.current?.open) return;
      if (enqueue) setFeedback('به صف تماشا اضافه شد.');
      else {
        lastChoice.current = choice && (details?.sources?.length || episode) ? { url: source.url, item: selected, details, episode } : null;
        dialog.current.close();
      }
    } catch (issue) {
      if (selection.current === operation) setFeedback(message(issue));
    } finally {
      if (selection.current === operation) cancelSelection();
    }
  }

  function goBack() {
    current.current?.abort();
    cancelSelection();
    if (fromShelf.current) {
      fromShelf.current = false;
      setKind(selected?.kind === 'series' ? 'series' : 'movie');
    }
    setSelected(null);
    setDetails(null);
    setFeedback('');
    requestAnimationFrame(() => {
      if (!dialog.current?.open) return;
      if (resultArea.current) resultArea.current.scrollTop = savedScroll.current;
      const last = opener.current;
      if (!last) return;
      const button = [...resultArea.current.querySelectorAll('[data-item]')].find(node => node.dataset.item === last.provider + ':' + last.id);
      const rail = button?.closest('.poster-rail');
      if (rail) rail.scrollLeft = last.scrollLeft;
      button?.focus({ preventScroll: true });
    });
  }
  function handleClose() {
    if (dialog.current?.open) return;
    current.current?.abort();
    cancelSelection();
    setQuery('');
    setKind('all');
    savedScroll.current = 0;
    opener.current = null;
    onClose();
  }

  const categories = term ? ['all', 'movie', 'series', 'animation', 'documentary'] : ['all', 'movie', 'series', 'ready'];
  const filters = { ...kindLabel, all: 'همه', ready: 'آمادهٔ پخش' };
  function filter(key) {
    setKind(key);
    inputRef.current?.blur();
    if (resultArea.current) resultArea.current.scrollTop = 0;
  }
  const title = activeItem ? kindLabel[activeItem.kind] || 'جزئیات' : 'فیلم و سریال';
  return <dialog className="catalog-dialog" ref={dialog} onClose={handleClose} dir="rtl"
    aria-labelledby="catalog-title" data-detail={Boolean(activeItem)}
    onCancel={event => {
      if (!selected) return;
      event.preventDefault();
      goBack();
    }}
    onClick={event => {
      const box = event.currentTarget.getBoundingClientRect();
      if (event.target === event.currentTarget && (event.clientY < box.top || event.clientY > box.bottom ||
        event.clientX < box.left || event.clientX > box.right)) event.currentTarget.close();
    }}>
    <header className="catalog-sheet-heading">
      {activeItem && <button className="icon catalog-back" type="button" onClick={goBack} aria-label="بازگشت به فهرست"><ArrowRight/></button>}
      <h2 id="catalog-title">{title}</h2>
      <button className="icon catalog-close" type="button" aria-label="بستن جست‌وجو" onClick={() => dialog.current.close()}><X/></button>
    </header>
    <form hidden={Boolean(activeItem)} className="catalog-sheet-search" role="search"
      onSubmit={event => { event.preventDefault(); inputRef.current?.blur(); }}>
      <Search size={21} aria-hidden="true"/>
      <input ref={inputRef} value={query} onChange={event => {
        const value = event.currentTarget.value;
        setQuery(value);
        if (kind === 'ready' || (!value.trim() && ['documentary','animation'].includes(kind))) setKind('all');
      }} maxLength={2048} type="search" dir={query ? 'auto' : 'rtl'} aria-label="جست‌وجوی فیلم، سریال یا لینک"
        placeholder="نام فیلم، سریال یا لینک…" autoComplete="off" enterKeyHint="search"/>
      {query && <button className="icon catalog-clear" type="button" aria-label="پاک کردن جست‌وجو" onClick={() => {
        setQuery(''); setKind('all'); inputRef.current?.focus();
      }}><X size={17}/></button>}
    </form>
    {!activeItem && !roomLink && <nav className="catalog-genres" aria-label="نوع محتوا">
      {categories.map(key => <button key={key} type="button" aria-pressed={kind === key}
        onClick={() => filter(key)}>{filters[key]}</button>)}
    </nav>}
    <div className="catalog-results" ref={resultArea} aria-busy={loading}>
      {roomLink && <SourceChoices dock={dock} choices={[{url: roomLink, label: fileTitle(roomLink)}]} pending={pending} select={select}/>}
      {loading && <LoadingPosters/>}
      {activeItem && <section className="catalog-detail">
        <div className="catalog-detail-heading">
          {activeItem.poster && <img className="poster-backdrop" src={activeItem.poster} alt="" referrerPolicy="no-referrer"/>}
          <Poster src={activeItem.poster} title={activeItem.title}/>
          <div className="detail-meta">
            <p>{[kindLabel[activeItem.kind], activeItem.year, duration(activeItem.duration)].filter(Boolean).join('  ·  ')}</p>
            <h3><bdi>{activeItem.title}</bdi></h3>
            {activeItem.genres?.length > 0 && <p dir="auto">{activeItem.genres.slice(0, 3).map(genre).join(' · ')}</p>}
          </div>
        </div>
        <div className="detail-content">
          {activeItem.description && <details className="catalog-overview">
            <summary>خلاصهٔ داستان <ChevronDown size={16}/></summary>
            <p dir="auto">{activeItem.description}</p>
          </details>}
          {!details ? <p className="version-loading" role="status">در حال دریافت {activeItem.kind === 'series' ? 'قسمت‌ها' : 'نسخه‌های پخش'}…</p>
            : details.error ? <>
              <div className="catalog-episode-error" role="status">
                <p>{details.error}</p>
                <button type="button" className="quiet" onClick={() => void pick(selected)}>تلاش دوباره</button>
              </div>
              <MatchingLink dock={dock} key={selected.id} title={activeItem.title} pending={pending} select={select}/>
            </> : seasons?.length ? <EpisodePicker key={selected.id} previous={previous} dock={dock} seasons={seasons} imdbId={activeItem.imdbId} pending={pending} select={select}/>
            : playable ? <SourceChoices dock={dock} previousURL={previous?.url} choices={details.sources} pending={pending} select={select}/> : <>
              <p className="muted">{activeItem.kind === 'series' ? 'فهرست قسمت‌ها در دسترس نیست.' : 'نسخه‌ای برای پخش پیدا نشد.'}</p>
              <MatchingLink dock={dock} key={selected.id} title={activeItem.title} pending={pending} select={select}/>
            </>}
        </div>
      </section>}
      {active && !selected && !roomLink && !loading && (items.length ? (
        feed && kind === 'all' ? <Shelves items={items} pick={pick} seeAll={filter}/> :
        <Posters entries={items} pick={pick}/>
      ) : !feedback && <div className="catalog-empty" role="status">
        <Film size={30}/>
        <p>{error ? 'فهرست فعلاً در دسترس نیست.' : term.length === 1 ? 'حداقل دو حرف بنویسید.' :
          term ? 'عنوانی پیدا نشد. نام دیگری را امتحان کنید.' : 'فعلاً عنوانی در این بخش نیست. با نام جست‌وجو کنید.'}</p>
        {error && <button type="button" className="quiet" onClick={discovery.refresh}>تلاش دوباره</button>}
      </div>)}
    </div>
    {feedback && <p role="status" className="catalog-feedback">{feedback}
      {!loading && !selected && !items.length && !roomLink &&
        <button className="quiet" type="button" onClick={() => setRetry(old => old + 1)}>تلاش دوباره</button>}
    </p>}
    <div className="catalog-dock" ref={setDock}/>
    {!selected && !roomLink && <footer className="catalog-footer">
      <button type="button" onClick={() => { dialog.current.close(); manual('online'); }}><Link2 size={18}/>لینک مستقیم</button>
      <button type="button" onClick={() => { dialog.current.close(); manual('local'); }}><Clapperboard size={18}/>فایل دستگاه</button>
    </footer>}
  </dialog>;
}

export function WatchQueue({ entries, current, open, change, online }) {
  return <section dir="rtl" className="watch-queue" aria-label="صف تماشا">
    <header className="queue-heading">
      <h2><span dir="rtl">صف تماشا ({number.format(entries.length)})</span><ListVideo size={20}/></h2>
      <button className="quiet queue-add" type="button" onClick={open}><Plus size={18}/> افزودن به صف</button>
    </header>
    {!entries.length && <p className="queue-empty">فیلم بعدی را از جست‌وجو به صف اضافه کنید.</p>}
    {entries.length > 0 && <div className="queue-line">
      <ul className="queue-list" aria-label="فیلم‌های صف">
        {entries.map((item) => {
          const active = current?.queueId === item.id || current?.url === item.url;
          return <li className="queue-item" key={item.id} data-current={active}>
            <button type="button" className="queue-play" disabled={!online} aria-current={active ? 'true' : undefined}
              onClick={() => change({ action: 'play', id: item.id })}>
              <span className="queue-image"><Poster src={item.details?.poster}/>{active && <Play size={19}/>}</span>
              <span><strong dir="auto" title={item.title}>{item.title}</strong><small>{item.details?.duration || item.details?.year || item.format.toUpperCase()}</small></span>
            </button>
            <button className="icon queue-remove" disabled={!online} type="button" aria-label={'حذف ' + item.title + ' از صف'}
              onClick={() => change({ action: 'remove', id: item.id })}><X size={15}/></button>
          </li>;
        })}
      </ul>
    </div>}
  </section>;
}
