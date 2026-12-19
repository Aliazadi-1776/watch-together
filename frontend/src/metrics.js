// Only the two readouts subscribe. Sampling must not rerender the room/player.
export function readout(initial = null) {
  let current = initial;
  const listeners = new Set();
  return {
    get: () => current,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    set(value) {
      if (current === value) return;
      current = value;
      for (const fn of listeners) fn();
    }
  };
}

function median(array) {
  if (!array.length) return null;
  const values = [...array].sort((a,b)=>a-b);
  return (values[Math.floor((values.length-1)/2)] + values[Math.floor(values.length/2)]) / 2;
}

// null means a missed application reply, not a packet-loss measurement.
export function connectionStats(history) {
  const samples = history.slice(-6);
  const replies = samples.filter(Number.isFinite);
  const latest = samples.at(-1) ?? null;
  const changes = [];
  for (let i=1; i<samples.length; i++) {
    if (samples[i] != null && samples[i-1] != null) changes.push(Math.abs(samples[i]-samples[i-1]));
  }
  const jitter = median(changes);
  const typical = median(replies);
  const delay = Math.max(latest, typical);
  const missed = samples.length - replies.length;
  let bars = delay < 90 ? 4 : delay < 180 ? 3 : delay < 350 ? 2 : 1;
  if (jitter > 40 || missed) bars = Math.min(bars, 3);
  if (jitter > 90 || missed > 1) bars = Math.min(bars, 2);
  if (latest == null) bars = 0;
  return { latest, typical, jitter, missed, count:samples.length, bars };
}

// A reconnect or tab suspension invalidates all outstanding measurements.
// Use the lowest latency sample for clock alignment only. Never display it as ping.
export function createHeartbeat(offset, report, now = () => performance.now(), origin = performance.timeOrigin) {
  const clocks = [], history = [];
  let generation = 0;
  function reset(clearClock = true) {
    generation++;
    clocks.length = history.length = 0;
    if (clearClock) offset.current = null;
    report(null);
  }
  function start() {
    const id = ++generation;
    const before = now();
    return (error, reply) => {
      if (id !== generation) return;
      generation++;
      const after = now();
      const rtt = after - before;
      const success = !error && Number.isFinite(reply?.now) && rtt >= 0 && rtt < heartbeatTimeout;
      if (success) {
        clocks.push({ rtt, value:reply.now - (origin + (before + after)/2) });
        if (clocks.length > 5) clocks.shift();
        offset.current = clocks.reduce((best, s) => s.rtt < best.rtt ? s : best).value;
      }
      history.push(success ? Math.round(rtt) : null);
      if (history.length > 6) history.shift();
      report(connectionStats(history));
    };
  }
  return {start,reset};
}
export const heartbeatTimeout = 4500;

export function fragmentSpeed({frag,part}) {
  const stats = part?.stats ?? frag?.stats;
  // Exclude manifests, init fragments, subtitles and alternate audio requests.
  if (frag?.type !== 'main' || !Number.isFinite(frag.sn) || !stats || stats.aborted) return null;
  const duration = stats.loading?.end - stats.loading?.start;
  if (!Number.isFinite(duration) || duration < 1 || !Number.isFinite(stats.loaded) || stats.loaded <= 0) return null;
  return stats.loaded * 8 / (duration * 1000);
}

// Each replacement has its own element. Warmup traffic from a detached player
// must never be charged to the visible one.
const segments = new WeakMap();
export function registerHls(video) { segments.set(video, null); }
export function segmentLoaded(video, data) {
  const mbps = fragmentSpeed(data);
  if (mbps != null) segments.set(video, { at: performance.now(), mbps });
}

// Compare contiguous buffer ENDS, not seconds remaining. Playback consumes
// buffer while a download runs. Reset at gaps, seeks or eviction of the end.
export function bufferMeter() {
  let points = [];
  return (now, range) => {
    const last = points.at(-1);
    if (!range || !last || range.start > last.end + 0.08 || range.end < last.end ||
        now <= last.at || now-last.at > 3000) points = [];
    if (!range) return null;
    points.push({at:now, end:range.end});
    while (points.length > 1 && now-points[0].at > 3300) points.shift();
    const elapsed = now-points[0].at;
    if (elapsed < 750) return null;
    return 1000 * (range.end-points[0].end) / elapsed;
  };
}

export function directSpeed(multiple, bytes, duration) {
  if (!Number.isFinite(multiple) || multiple <= 0) return null;
  // Native video does not report live byte counts. VBR makes this an estimate.
  if (!Number.isSafeInteger(bytes) || bytes <= 0 || !Number.isFinite(duration) || duration <= 0)
    return {kind:'buffer', value:multiple};
  return {kind:'estimate', value:multiple * bytes * 8 / (duration * 1e6)};
}

function currentRange(video) {
  const ranges = video.buffered;
  for (let i=0; i<ranges.length; i++) {
    const start = ranges.start(i), end = ranges.end(i);
    if (start <= video.currentTime+0.08 && end >= video.currentTime) return {start,end};
  }
  return null;
}

// Never issue a second media GET. A single optional HEAD after metadata
// allows a labelled estimate where the host exposes the full file length.
async function fileLength(url, signal) {
  const res = await fetch(url, {method:'HEAD', signal, credentials:'same-origin',
    referrerPolicy:'no-referrer', redirect:'error'});
  const type = res.headers.get('Content-Type') || '';
  if (res.status !== 200 || !/^(video\/|application\/octet-stream)/i.test(type) ||
      /mpegurl/i.test(type) || res.headers.get('Content-Range')) return null;
  return Number(res.headers.get('Content-Length'));
}

export function monitorDownload(video, source, output) {
  output.set(null);
  if (!video || source?.mode !== 'online') return;
  const controller = new AbortController();
  const {signal} = controller;
  const sample = bufferMeter();
  let bytes, requested = false, deadline;
  function clear() {
    sample(0,null);
    if (segments.has(video)) segments.set(video,null);
    output.set(null);
  }
  function update() {
    if (document.hidden || video.seeking || video.error || !video.readyState) return clear();
    const now = performance.now();
    const range = currentRange(video);
    const complete = range && Number.isFinite(video.duration) && video.duration - range.end < 0.25;
    if (segments.has(video)) {
      const part = segments.get(video);
      if (part && now - part.at < 8000) {
        output.set({kind:'fragment', value:part.mbps, at:part.at});
        return;
      }
    } else {
      if (!requested && source.format !== 'm3u8' && Number.isFinite(video.duration) &&
          /^https?:/.test(video.currentSrc)) {
        requested = true;
        const timeout = new AbortController();
        deadline = setTimeout(()=>timeout.abort(),4000);
        signal.addEventListener('abort',()=>timeout.abort(),{once:true});
        fileLength(video.currentSrc,timeout.signal).then(size=>{bytes=size;})
          .catch(()=>{}).finally(()=>clearTimeout(deadline));
      }
      const speed = directSpeed(sample(now,range),bytes,video.duration);
      if (speed) { output.set(speed); return; }
    }
    output.set({kind:complete ? 'complete' : 'idle'});
  }
  video.addEventListener('seeking',clear,{signal});
  video.addEventListener('emptied',clear,{signal});
  document.addEventListener('visibilitychange',clear,{signal});
  const timer = setInterval(update,1000);
  update();
  return ()=>{ controller.abort(); clearTimeout(deadline); clearInterval(timer); output.set(null); };
}
