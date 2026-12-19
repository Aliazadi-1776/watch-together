import React, { useEffect, useRef, useState } from 'react';


const isSubtitle = (track) => track.kind === 'captions' || track.kind === 'subtitles';
const activeTracks = (video) => Array.from(video.textTracks).filter(isSubtitle);
const maxBytes = 2 * 1024 * 1024;
const invalidFile = 'این فایل زیرنویس خوانده نشد. یک فایل SRT یا VTT معتبر انتخاب کنید.';
export const mkvMessages = {
  loading: 'در حال خواندن زیرنویس داخل MKV…',
  range: 'دسترسی به بخش‌های فایل MKV از میزبان ممکن نیست.',
  image: 'نوع زیرنویس داخلی این فایل برای نمایش متنی پشتیبانی نمی‌شود.',
  index: 'نمایهٔ زمانی ترک زیرنویس در این MKV در دسترس نیست.',
  failed: 'خواندن زیرنویس داخلی این MKV ناموفق بود.'
};

function firstPoint(points, time) {
  let start = 0;
  let end = points.length;
  while (start < end) {
    const middle = Math.floor((start + end) / 2);
    if (points[middle].start < time) start = middle + 1;
    else end = middle;
  }
  return start;
}

async function readFile(file) {
  const extension = file.name.split('.').at(-1)?.toLowerCase();
  if (!file.size || file.size > maxBytes || !['srt', 'vtt'].includes(extension)) throw new Error(invalidFile);
  const data = new Uint8Array(await file.arrayBuffer());
  let text;
  if (data[0] === 255 && data[1] === 254) text = new TextDecoder('utf-16le').decode(data);
  else if (data[0] === 254 && data[1] === 255) text = new TextDecoder('utf-16be').decode(data);
  else {
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(data); }
    catch { text = new TextDecoder('windows-1256').decode(data); }
  }
  text = text.replace(/\r\n?/g, '\n').trim().replace(/^\uFEFF/, '');
  if (extension === 'vtt') return text;
  // Persian subtitle archives often include font tags, ASS alignment and
  // extra spaces. Normalize timing digits only, never the displayed text.
  text = text.replace(/^.*-->.*$/gm, line => line.trim().replace(/[۰-۹٠-٩]/g, digit => String(digit.charCodeAt(0) & 15)))
    .replace(/<\/?font\b[^>]*>/gi, '').replace(/\{\\an\d\}/g, '');
  const timing = /^(\d{1,2}:\d{2}:\d{2})[,.](\d{1,3})[ \t]*-->[ \t]*(\d{1,2}:\d{2}:\d{2})[,.](\d{1,3}).*$/gm;
  return 'WEBVTT\n\n' + text.replace(timing, (_, start, startMs, end, endMs) =>
    start.padStart(8, '0') + '.' + startMs.padEnd(3, '0') + ' --> ' + end.padStart(8, '0') + '.' + endMs.padEnd(3, '0'));
}

export function useCaptions(video, mkvURL, sourceId) {
  const [tracks, setTracks] = useState([]);
  const [selected, setSelected] = useState(null);
  const [timing, setTiming] = useState(null);
  const key = selected && [selected.label, selected.language].join(':');
  const delay = timing?.id === sourceId && timing?.key === key ? timing.value : 0;
  function adjust(step) {
    const value = step ? Math.max(-180, Math.min(180, delay + step)) : 0;
    setTiming({ id: sourceId, key, value });
    return value;
  }
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [embedded, setEmbedded] = useState(null);
  const [mkvStatus, setMkvStatus] = useState('');
  const fileTrack = useRef(null);
  // A prepared rendition can replace the media element, but the subtitle
  // choice belongs to the movie. Keep only the last validated local file.
  const remembered = useRef(null);
  const pending = useRef(null);
  const manualSelection = useRef(null);
  const last = useRef(null);
  const refresh = useRef(null);
  const preferred = useRef(null);
  const retired = useRef(new WeakSet());
  const videoRef = useRef(video);
  videoRef.current = video;

  useEffect(() => {
    setSelected(null);
    if (remembered.current?.sourceId!==sourceId) remembered.current=null;
    const saved=remembered.current;
    manualSelection.current = saved?.off ? {track:null} : null;
    last.current = null;
    setError('');
    setLoading(false);
    if (!video) { setTracks([]); return; }
    let nativeSelection;
    function update() {
      const current = activeTracks(video).filter((track) => track !== pending.current?.track && !retired.current.has(track));
      const showing = current.find((track) => track.mode === 'showing');
      if (showing || !current.includes(nativeSelection)) nativeSelection = showing;
      const defaultTrack = Array.from(video.querySelectorAll('track[default]'), (node) => node.track).find((track) => current.includes(track));
      const automatic = nativeSelection ?? defaultTrack ?? current.find((track) => track === preferred.current) ?? current[0];
      const requested = manualSelection.current ? manualSelection.current.track : automatic;
      const selected = current.includes(requested) ? requested : null;
      for (const track of current) {
        const mode = track === selected ? 'hidden' : 'disabled';
        if (track.mode !== mode) track.mode = mode;
      }
      setTracks(current);
      if (selected) last.current = selected;
      setSelected(selected);
    }
    const events = ['addtrack', 'removetrack', 'change'];
    for (const event of events) video.textTracks.addEventListener(event, update);
    video.addEventListener('loadedmetadata', update);
    refresh.current = update;
    update();
    if (saved?.file) void importFile(saved.file,undefined,true);
    return () => {
      refresh.current = null;
      for (const event of events) video.textTracks.removeEventListener(event, update);
      video.removeEventListener('loadedmetadata', update);
      pending.current?.dispose?.();
      fileTrack.current?.dispose();
      pending.current = null;
      fileTrack.current = null;
    };
  }, [video, sourceId, mkvURL]);

  function choose(track) {
    manualSelection.current = { track };
    remembered.current={sourceId,file:remembered.current?.file,off:!track,
      useFile:!!track && track===fileTrack.current?.track};
    refresh.current?.();
  }

  useEffect(() => {
    setEmbedded(null);
    setMkvStatus('');
    if (!video || !mkvURL) return;
    const hasNative = () => activeTracks(video).some((track) => track !== fileTrack.current?.track &&
      track !== pending.current?.track && !retired.current.has(track));
    if (hasNative()) return;
    const controller = new AbortController();
    const created = [];
    setMkvStatus('loading');
    void import('./matroska.js').then(({ openMatroska }) => openMatroska(mkvURL, controller.signal)).then((file) => {
      if (controller.signal.aborted || videoRef.current !== video) return;
      if (hasNative()) {
        setMkvStatus('');
        return;
      }
      const entries = file.tracks.map((track, index) => {
        const language = track.persian ? 'fa' : track.language;
        const label = track.name || (track.persian ? 'فارسی · داخل MKV' : language || 'زیرنویس داخلی ' + (index + 1));
        const display = video.addTextTrack('subtitles', label, language);
        created.push(display);
        return { track, display, loaded: new Set(), pending: new Set() };
      });
      preferred.current = (entries.find(({ track }) => track.default && track.persian) ??
        entries.find(({ track }) => track.persian) ?? entries.find(({ track }) => track.default) ?? entries[0])?.display;
      setEmbedded({ video, entries, readPoint: file.readPoint });
      setMkvStatus(file.issue || '');
      refresh.current?.();
    }).catch((error) => {
      if (controller.signal.aborted) return;
      setMkvStatus(error instanceof TypeError || error.message === 'mkv_range' ? 'range' : 'failed');
    });
    return () => {
      controller.abort();
      preferred.current = null;
      for (const track of created) {
        retired.current.add(track);
        track.mode = 'disabled';
      }
    };
  }, [video, mkvURL, sourceId]);

  useEffect(() => {
    const entry = embedded && embedded.video === video && embedded.entries.find(({ display }) => display === selected);
    if (!entry) return;
    let active = true;
    let lastWindow = -1;
    let generation = 0;
    let loadingWindow = false;
    const { display, track, loaded, pending } = entry;
    function loadWindow(force = false) {
      if (!active || loadingWindow && !force) return;
      const now = Math.max(0,video.currentTime - delay);
      const window = Math.floor(now / 12);
      if (!force && window === lastWindow) return;
      lastWindow = window;
      const start = firstPoint(track.points, Math.max(0, now - 30));
      const end = firstPoint(track.points, now + 40);
      const next = track.points.slice(start, end)
        .filter((point) => !loaded.has(point) && !pending.has(point) && (point.duration === undefined || point.start + point.duration >= now - 1))
        .slice(0, 80);
      const request = ++generation;
      loadingWindow = Boolean(next.length);
      if (!next.length) return;
      let cursor = 0;
      async function load() {
        while (active && request === generation && cursor < next.length) {
          const point = next[cursor++];
          pending.add(point);
          try {
            const cue = await embedded.readPoint(track, point);
            if (!active) continue;
            if (cue) display.addCue(new VTTCue(cue.start, cue.end, cue.text));
            loaded.add(point);
          } catch {
            if (active) setMkvStatus('failed');
          } finally { pending.delete(point); }
        }
      }
      void Promise.all([load(), load()]).finally(() => {
        if (request !== generation) return;
        loadingWindow = false;
        if (Math.floor(Math.max(0,video.currentTime - delay) / 12) !== window) loadWindow();
      });
    }
    const onTime = () => loadWindow();
    const onSeek = () => { lastWindow = -1; loadWindow(true); };
    video.addEventListener('timeupdate', onTime);
    video.addEventListener('seeking', onSeek);
    onSeek();
    return () => {
      active = false;
      video.removeEventListener('timeupdate', onTime);
      video.removeEventListener('seeking', onSeek);
    };
  }, [embedded, selected, video, delay]);

  function toggle() {
    choose(selected ? null : tracks.includes(last.current) ? last.current : tracks[0]);
  }

  // Keep the previous track playing until the browser has parsed actual cues.
  function importFile(file, signal, restoring=false) {
    if (!video || !file || pending.current || signal?.aborted) return Promise.resolve(false);
    const request = {};
    pending.current = request;
    setLoading(true);
    setError('');
    return new Promise(resolve => {
      let src, node;
      const timer = setTimeout(() => finish(false), 10000);
      function remove() {
        node?.remove();
        if (src) URL.revokeObjectURL(src);
      }
      function cancel() { finish(false, true); }
      function finish(ok, cancelled = false) {
        if (pending.current !== request) return;
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        pending.current = null;
        const current = videoRef.current === video && !cancelled && !signal?.aborted;
        if (videoRef.current === video) setLoading(false);
        if (ok && current) {
          fileTrack.current?.dispose();
          request.dispose = remove;
          fileTrack.current = request;
          if (!restoring) {
            setTiming(null);
            remembered.current={sourceId,file,off:false,useFile:true};
          }
          if (remembered.current?.useFile) manualSelection.current={track:node.track};
        } else {
          remove();
          if (current) setError(invalidFile);
        }
        refresh.current?.();
        resolve(ok && current);
      }
      request.dispose = cancel;
      signal?.addEventListener('abort', cancel, { once: true });
      readFile(file).then(text => {
        if (pending.current !== request) return;
        if (videoRef.current !== video) return cancel();
        src = URL.createObjectURL(new Blob([text], { type: 'text/vtt;charset=utf-8' }));
        node = document.createElement('track');
        node.kind = 'subtitles';
        node.label = file.name;
        node.src = src;
        request.track = node.track;
        node.addEventListener('error', () => finish(false), { once: true });
        node.addEventListener('load', () => finish(Boolean(node.track.cues?.length)), { once: true });
        video.appendChild(node);
        node.track.mode = 'hidden';
      }).catch(() => finish(false));
    });
  }

  return { tracks, selected, error, loading, choose, toggle, importFile, mkvStatus, delay, adjust, media:video };
}

export function SubtitleLayer({ track, video, roomClock, delay = 0 }) {
  const clock = useRef(roomClock);
  clock.current = roomClock;
  const shared = Boolean(roomClock);
  const [lines, setLines] = useState([]);
  const [matte, setMatte] = useState(0);
  useEffect(() => {
    // A WebRTC media stream counts from connection time, not the host's film position.
    let cues = [], ends = [], previous = null;
    function update() {
      const current = track.cues;
      let active;
      if (current?.length) {
        // Embedded cues arrive in batches. Index the cumulative end times to
        // include overlapping lines and handle backwards seeks while paused.
        if (cues.length !== current.length || cues[0] !== current[0] ||
            cues.at(-1) !== current[current.length - 1]) {
          cues = Array.from(current);
          ends = [];
          for (const cue of cues) ends.push(Math.max(ends.at(-1) ?? 0, cue.endTime));
        }
        const time = (shared ? clock.current?.() ?? 0 : video.currentTime) - delay;
        let from = 0, to = cues.length;
        while (from < to) {
          const mid = (from + to) >> 1;
          if (ends[mid] <= time) from = mid + 1;
          else to = mid;
        }
        active = [];
        for (let i = from; i < cues.length && cues[i].startTime <= time; i++) {
          if (cues[i].endTime > time) active.push(cues[i]);
        }
      } else active = Array.from(track.activeCues ?? []);
      if (previous?.length === active.length && active.every((cue, index) => cue === previous[index])) return;
      previous = active;
      setLines(active.map((cue) => {
        return (cue.getCueAsHTML?.().textContent ?? cue.text ?? '').trim();
      }).filter(Boolean));
    }
    function measure() {
      if (!video.videoWidth || !video.videoHeight) return;
      const { width, height } = video.getBoundingClientRect();
      setMatte(Math.max(0, (height - width * video.videoHeight / video.videoWidth) / 2));
    }
    const timer = setInterval(update, 100);
    track.addEventListener('cuechange', update);
    video.addEventListener('seeking', update);
    video.addEventListener('seeked', update);
    video.addEventListener('resize', measure);
    const observer = new ResizeObserver(measure);
    observer.observe(video);
    update();
    measure();
    return () => {
      clearInterval(timer);
      observer.disconnect();
      video.removeEventListener('resize', measure);
      video.removeEventListener('seeking', update);
      video.removeEventListener('seeked', update);
      track.removeEventListener('cuechange', update);
    };
  }, [track, video, shared, delay]);
  return <div className="subtitle-layer" style={{ '--subtitle-matte': matte + 'px' }}>
    {lines.map((text, i) => <div key={i}><span dir="auto">{text}</span></div>)}
  </div>;
}
