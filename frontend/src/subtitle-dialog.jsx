import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight, Captions, Check, ChevronLeft, FileUp, Film, FolderOpen, Keyboard, LoaderCircle, Search, Tv, X } from 'lucide-react';
import { api, base, message, number } from './service.js';
import { shortcuts } from './player-keys.js';
import { Poster } from './catalog.jsx';
import { mkvMessages } from './captions.jsx';
import { digits, rankReleases, rankTitles, releaseTags, subtitleSeed, titleSearch } from './subtitle-match.js';

export function PlayerDialog({ title, close, back, children, className = '' }) {
  const ref = useRef(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} dir="rtl" aria-label={title} className={'catalog-dialog caption-dialog ' + className}
    data-detail="true" onCancel={event => { event.preventDefault(); close(); }}
    onClick={event => {
      if (event.target !== ref.current) return;
      const box = event.target.getBoundingClientRect();
      if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) close();
    }}>
    <header className="catalog-sheet-heading">
      {back && <button type="button" className="icon" aria-label="بازگشت به عنوان‌ها" onClick={back}><ArrowRight/></button>}
      <h2>{title}</h2>
      <button type="button" className="icon catalog-close" aria-label="بستن" onClick={() => close()}><X/></button>
    </header>
    {children}
  </dialog>;
}

export function KeyDialog({ close }) {
  return <PlayerDialog title="میانبرهای پخش" close={close} className="key-dialog">
    <div className="catalog-results">
      {shortcuts.map(([label, ...keys]) => <div className="key-row" key={label}>
        <span>{label}</span><span dir="ltr">{keys.map(key => <kbd key={key}>{key}</kbd>)}</span>
      </div>)}
      <p className="caption-hint"><Keyboard size={18}/>هنگام نوشتن پیام، میانبرها غیرفعال‌اند.</p>
    </div>
  </PlayerDialog>;
}

async function lookup(endpoint, signal, cache) {
  const saved = cache.get(endpoint);
  if (saved && Date.now() - saved.at < 180000) return saved.rows;
  for (let attempt = 0; ; attempt++) {
    try {
      const data = await api(endpoint, 'GET', undefined, signal);
      const rows = data.titles || data.versions || data.items || [];
      if (rows.length && !signal.aborted) {
        if (cache.size >= 24) cache.delete(cache.keys().next().value);
        cache.set(endpoint, { at: Date.now(), rows });
      }
      return rows;
    } catch (error) {
      if (attempt || signal.aborted || !['network','subtitles_unavailable'].includes(error.message)) throw error;
    }
  }
}

function useResults(endpoint, cache, delay, fallback = '') {
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState(null);
  useEffect(() => {
    if (!endpoint) return;
    const request = new AbortController();
    const timer = setTimeout(async () => {
      try {
        let rows = await lookup(endpoint, request.signal, cache);
        if (!request.signal.aborted && !rows.length && fallback) rows = await lookup(fallback, request.signal, cache);
        if (!request.signal.aborted) setResult({ endpoint, rows });
      } catch (error) {
        if (!request.signal.aborted) setResult({ endpoint, error: message(error) });
      }
    }, cache.has(endpoint) ? 0 : delay);
    return () => { clearTimeout(timer); request.abort(); };
  }, [endpoint, cache, attempt, delay, fallback]);
  const current = endpoint && endpoint === result?.endpoint ? result : null;
  return { ...current, busy: Boolean(endpoint && !current), retry: () => {
    cache.delete(endpoint);
    setResult(null);
    retry(count => count + 1);
  }};
}

function SearchField({ value, change, label, submit }) {
  return <form className="catalog-sheet-search" onSubmit={event => {
    event.preventDefault();
    event.currentTarget.querySelector('input').blur();
    submit?.();
  }}>
    <Search size={20}/>
    <input type="search" dir="auto" maxLength={100} aria-label={label} placeholder={label} value={value}
      onChange={event => change(event.currentTarget.value)}/>
    {value && <button type="button" className="icon" aria-label="پاک کردن" onClick={event => {
      event.currentTarget.form.querySelector('input').focus();
      change('');
    }}><X/></button>}
  </form>;
}

function SeriesField({ label, value, change, length }) {
  return <label>{label}<input dir="ltr" type="text" aria-label={label} inputMode="numeric" maxLength={length}
    value={value} onChange={event => change(digits(event.currentTarget.value).replace(/\D/g, ''))}/></label>;
}

function State({ busy, error, retry, children }) {
  return <div className="caption-state" role="status">
    {busy ? <><LoaderCircle className="caption-spinner"/>در حال جست‌وجو…</> : <>
      {error ? <p className="error">{error}</p> : children}
      {retry && <button className="quiet" type="button" onClick={retry}>تلاش دوباره</button>}
    </>}
  </div>;
}

function PersianSuggestions({ query, series, cache, change }) {
  const result = useResults('catalog/search?' + new URLSearchParams({ q: query, kind: series ? 'series' : 'movie' }), cache, 150);
  const options = new Set(result.rows?.map(item => item.subtitleTitle || item.title).filter(name => name && /[a-z]/i.test(name)));
  if (result.busy) return <State busy/>;
  if (!options.size) return null;
  return <div className="caption-alternates"><p>با نام اصلی جست‌وجو کنید</p>
    {[...options].slice(0, 5).map(name => <button className="quiet" type="button" key={name} onClick={() => change(name)}>
      <Search size={16}/><bdi>{name}</bdi></button>)}
  </div>;
}

async function getFile(title, version, suffix, signal) {
  const path = 'subtitles/' + encodeURIComponent(title.slug) + '/' + encodeURIComponent(version.id) + suffix;
  const response = await fetch(base + 'api/' + path, { signal, cache: 'no-store' });
  const ext = response.headers.get('x-subtitle-extension');
  if (response.status === 429) throw new Error('try_later');
  if (!response.ok || !['srt', 'vtt'].includes(ext)) throw new Error('subtitles_unavailable');
  return new File([await response.blob()], version.label + ' · ' + version.id + '.' + ext);
}

export function SubtitleDialog({ source, subtitles, close, available, cache }) {
  const [seed] = useState(() => subtitleSeed(source));
  const [query, setQuery] = useState(seed.query);
  const [includeYear, setIncludeYear] = useState(true);
  const [series, setSeries] = useState(seed.series);
  const [season, setSeason] = useState(seed.season);
  const [episode, setEpisode] = useState(seed.episode);
  const [local, setLocal] = useState(false);
  const [title, setTitle] = useState(null);
  const [release, setRelease] = useState(null);
  const [keyword, setKeyword] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const request = useRef(null);
  const list = useRef(null);
  const { tracks, selected, choose, mkvStatus, delay, adjust } = subtitles;
  const latest = useRef(subtitles);
  latest.current = subtitles;
  const term = query.trim();
  const valid = term.length >= 2 && (!series || season !== '' && Number(episode) > 0);
  const position = series ? { season: String(Number(season)), episode: String(Number(episode)) } : {};
  const suffix = series ? '?' + new URLSearchParams(position) : '';
  const original = term.toLowerCase() === seed.query.toLowerCase();
  const year = original && !series && includeYear ? seed.year : '';
  const search = q => 'subtitles/search?' + new URLSearchParams({q, ...position});
  const endpoint = local || !valid ? '' : title ? 'subtitles/' + encodeURIComponent(title.slug) + suffix :
    search(titleSearch(term, year));
  const result = useResults(endpoint, cache, title ? 0 :
    original && season === seed.season && episode === seed.episode ? 160 : 550,
    !title && year && titleSearch(term, year) !== term ? search(term) : '');
  const titles = title ? [] : rankTitles(result.rows || [], term, year, series);
  const poster = item => original && source.details?.poster && item.title.toLowerCase().includes(term.toLowerCase()) &&
    (series || !seed.year || item.title.includes(seed.year)) && source.details.poster;
  const versions = title ? rankReleases(result.rows || [], source.title + ' ' + (source.url || ''))
    .filter(row => row.label.toLowerCase().includes(keyword.trim().toLowerCase())) : [];
  const episodeText = series ? (Number(season) ? 'فصل ' + number.format(season) : 'ویژه') + ' · قسمت ' + number.format(episode) : '';
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => { if (list.current) list.current.scrollTop = 0; }, [endpoint, keyword]);

  function cancel() {
    request.current?.abort();
    request.current = null;
    setSaving(false);
    setError('');
  }
  function back() {
    cancel();
    setTitle(null);
    setRelease(null);
    setKeyword('');
  }
  function select(track) {
    choose(track);
    close(track ? 'زیرنویس روشن شد' : 'زیرنویس خاموش شد');
  }
  async function apply(file) {
    if (request.current || !available || (!file && !release)) return;
    const controller = new AbortController();
    const { signal } = controller;
    request.current = controller;
    setSaving(true);
    setError('');
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, 23000);
    try {
      const chosen = file || await getFile(title, release, suffix, signal);
      clearTimeout(timer);
      if (signal.aborted) throw new Error('network');
      // A quality change can replace the video while the file is in flight.
      const owner = latest.current;
      let ready = await owner.importFile(chosen, signal);
      if (!ready && !signal.aborted && owner.media !== latest.current.media) {
        ready = await latest.current.importFile(chosen, signal);
      }
      if (signal.aborted) return;
      if (ready) close('زیرنویس فعال شد');
      else setError('متن زیرنویس خوانده نشد. نسخهٔ دیگری را انتخاب کنید.');
    } catch (issue) {
      if (timedOut || !signal.aborted) setError(message(timedOut || issue instanceof TypeError ? 'network' : issue));
    } finally {
      clearTimeout(timer);
      if (request.current === controller) {
        request.current = null;
        setSaving(false);
      }
    }
  }

  return <PlayerDialog title={title ? 'نسخه‌های فارسی' : 'انتخاب زیرنویس'} close={() => { cancel(); close(); }} back={title && back}>
    {!title && <nav aria-label="منبع زیرنویس" className="caption-tabs">
      <button type="button" aria-pressed={!local} onClick={() => { cancel(); setLocal(false); }}><Search/>جست‌وجوی فارسی</button>
      <button type="button" aria-pressed={local} onClick={() => { cancel(); setLocal(true); }}><FolderOpen/>فایل و زیرنویس داخلی</button>
    </nav>}
    <div className="catalog-results caption-body" ref={list}>
      {local ? <>
        <label className="caption-upload">
          <FileUp/><strong>{saving ? 'در حال خواندن فایل…' : 'انتخاب فایل از این دستگاه'}</strong><small>فرمت SRT یا VTT تا ۲ مگابایت</small>
          <input type="file" aria-label="افزودن فایل زیرنویس" accept=".srt,.vtt" disabled={saving || !available} onChange={event => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (file) void apply(file);
          }}/>
        </label>
        {mkvMessages[mkvStatus] && <p className="caption-hint" role="status">{mkvMessages[mkvStatus]}</p>}
        <div className="caption-list">
          {[null, ...tracks].map((track, i) => <button type="button" key={i} disabled={saving} className="caption-row"
            aria-pressed={selected === track} onClick={() => select(track)}>
            <Captions/><strong dir="auto">{track ? track.label || track.language || 'زیرنویس ' + number.format(i) : 'بدون زیرنویس'}</strong>
            {selected === track && <Check/>}
          </button>)}
        </div>
      </> : <>
        {title ? <>
          <div className="caption-film">
            {title.poster ? <Poster src={title.poster}/> : <Captions/>}
            <div><h3 dir="auto">{title.title}</h3><small>{episodeText || 'فیلم'} · زیرنویس فارسی</small></div>
          </div>
          <SearchField value={keyword} label="فیلتر نسخه‌ها، مثلاً WEB-DL یا 1080p" change={value => {
            if (saving) return;
            setKeyword(value);
            setError('');
            setRelease(null);
          }}/>
        </> : <>
          <SearchField label="نام فیلم یا سریال" value={query} change={setQuery} submit={() => {
            if (result.error) result.retry();
          }}/>
          <div className="caption-type">
            <div>
              <button type="button" aria-pressed={!series} onClick={() => setSeries(false)}><Film/>فیلم</button>
              <button type="button" aria-pressed={series} onClick={() => setSeries(true)}><Tv/>سریال</button>
            </div>
            {!series && original && seed.year && <button type="button" className="caption-year"
              aria-pressed={includeYear} aria-label={'جست‌وجو با سال ' + seed.year} onClick={() => setIncludeYear(!includeYear)}>
              {includeYear && <Check/>}{seed.year}
            </button>}
            {series && <div className="caption-episode">
              <SeriesField label="فصل" value={season} length={3} change={setSeason}/>
              <SeriesField label="قسمت" value={episode} length={4} change={setEpisode}/>
            </div>}
          </div>
        </>}
        {!valid ? <State>{term.length < 2 ? 'حداقل دو حرف از نام فیلم یا سریال را بنویسید.' : 'فصل و شمارهٔ قسمت را وارد کنید.'}</State>
          : result.busy || result.error ? <State busy={result.busy} error={result.error} retry={result.retry}/>
          : !result.rows?.length ? <>
            <State retry={result.retry}>
              <p>{series ? 'برای این قسمت زیرنویس فارسی پیدا نشد.' : 'برای این عنوان زیرنویس فارسی پیدا نشد.'}</p>
              {!title && <small>نام اصلی را بدون سال و کیفیت فیلم امتحان کنید.</small>}
            </State>
            {!title && /[\u0600-\u06ff]/.test(term) && <PersianSuggestions query={term} series={series} cache={cache} change={setQuery}/>}
          </> : <>
            <div className="caption-list-heading">
              <h3>{!title ? 'نتایج جست‌وجو' : 'نسخه را انتخاب کنید'}</h3>
              <span>{number.format(title ? versions.length : titles.length)} {title ? 'نسخه' : 'عنوان'}</span>
            </div>
            <div className="caption-list">
              {titles.map((item, i) => <button type="button" className="caption-row caption-title" key={item.slug} onClick={() => setTitle({ ...item, poster: !i && poster(item) })}>
                {!i && poster(item) ? <Poster src={poster(item)}/> :
                    <span className="caption-glyph">{series ? <Tv/> : <Film/>}</span>}
                <span className="caption-text"><strong dir="auto">{item.title}</strong>
                  <small>{episodeText || (!i && poster(item) ? 'عنوان در حال پخش' : /season/i.test(item.title) ? 'سریال' : 'فیلم')}</small></span>
                <ChevronLeft/>
              </button>)}
              {versions.map(item => {
                const tags = releaseTags(item.label);
                const sameName = versions.filter(other => other.label === item.label);
                const variant = sameName.length > 1 ? ' · ' + number.format(sameName.indexOf(item) + 1) + ' از ' + number.format(sameName.length) : '';
                return <button type="button" className="caption-row caption-version" key={item.id} disabled={saving}
                  aria-pressed={item.id === release?.id} onClick={() => { setError(''); setRelease(item); }}>
                  <span className="caption-radio">{item.id === release?.id && <Check size={14}/>}</span>
                  <span className="caption-text">
                    <strong dir="auto">{item.label}</strong>
                    <small>{item.match === 'season' ? 'بستهٔ فصل' : item.match === 'episode' ? 'همین قسمت' : 'فارسی'}{variant}
                      {tags.slice(0, 3).map(tag => <bdi key={tag}>{tag}</bdi>)}</small>
                  </span>
                </button>;
              })}
            </div>
            {title && !versions.length && <State><p>نسخه‌ای با این مشخصات پیدا نشد.</p>
              <button className="quiet" type="button" onClick={() => setKeyword('')}>حذف فیلتر</button></State>}
          </>}
      </>}
    </div>
    {(error || !available) && <p className="catalog-feedback error" role="alert">{error || 'فعلاً ویدئو آماده نیست.'}</p>}
    {!title && selected && <div className="caption-delay" role="group" aria-label="زمان‌بندی زیرنویس این دستگاه">
      <button type="button" onClick={()=>adjust(-0.5)}>نیم ثانیه زودتر</button>
      <button type="button" className="caption-reset" aria-label="بازنشانی زمان زیرنویس" onClick={()=>adjust(0)}>
        <bdi dir="ltr" aria-live="polite">{delay>0?'+':''}{number.format(delay)} s</bdi><small>بازنشانی</small>
      </button>
      <button type="button" onClick={()=>adjust(0.5)}>نیم ثانیه دیرتر</button>
    </div>}
    {title ? <footer className="catalog-source-actions">
      <button type="button" className="quiet" onClick={back}>{saving ? 'لغو دریافت' : 'بازگشت'}</button>
      <button type="button" className="primary" disabled={!release || saving || !available} onClick={() => void apply()}>
        {saving ? 'در حال دریافت…' : error ? 'تلاش دوباره' : 'فعال کردن زیرنویس'}</button>
    </footer> : <footer className="caption-footer">
      <Captions size={20}/><span>{selected ? <bdi>{selected.label || selected.language || 'زیرنویس فعال'}</bdi> : 'زیرنویس خاموش است'}</span>
      {selected ? <button type="button" className="quiet" disabled={saving} onClick={() => select(null)}>خاموش کردن</button>
        : !local && <small lang="en">Subzone</small>}
    </footer>}
  </PlayerDialog>;
}
