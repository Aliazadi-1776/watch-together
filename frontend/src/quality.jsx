import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Gauge, MonitorPlay, Signal } from 'lucide-react';
import { base, localPreference } from './service.js';
import { needsConversion, slowMirror, startReserve } from './playback-route.js';
import { aheadOf, retryDelay } from './sync-policy.js';
import { PlayerDialog } from './subtitle-dialog.jsx';

const presets = [
  ['auto', 'خودکار', 'متناسب با قالب فایل و سرعت اینترنت این دستگاه', Gauge],
  ['original', 'کیفیت اصلی', 'همان فایل انتخاب‌شده در اتاق', MonitorPlay],
  ['720', '720p', 'تا ۷۲۰ · جزئیات بیشتر', Signal],
  ['480', '480p', 'تا ۴۸۰ · مصرف متوسط', Signal],
  ['360', '360p', 'تا ۳۶۰ · کم‌مصرف', Signal],
  ['240', '240p', 'تا ۲۴۰ · برای اینترنت ضعیف', Signal],
  ['144', '144p', 'کمترین مصرف اینترنت', Signal]
];

function networkHint() {
  const net = navigator.connection;
  return Boolean(net?.saveData || /(^|-)2g$/.test(net?.effectiveType) || (net?.downlink && net.downlink < 1.4));
}

export function useQuality(source, enabled, announce) {
  const [preference, setPreference] = useState(() => {
    const saved = localPreference('movie-quality');
    return presets.some(([value]) => saved === value) ? saved : 'auto';
  });
  const [decision, setDecision] = useState(null);
  const [selection, setSelection] = useState(0);
  const online = source?.mode === 'online';
  const nativeHls = online && source.format === 'm3u8';
  const available = Boolean(enabled && online && !nativeHls);
  const id = source?.id;
  const lowData = useMemo(networkHint, [id]);
  const compatible = useMemo(() => {
    if (!available) return false;
    const player = document.createElement('video');
    return needsConversion(source, type => player.canPlayType(type));
  }, [id, available]);
  const mode = decision?.id === id ? decision?.mode : undefined;
  const automatic = available && preference === 'auto';
  const light = available && mode !== 'fallback' && (preference === 'auto'
    ? mode === 'light' || lowData || compatible : preference !== 'original');
  const original = online ? source.url : null;
  const url = light ? base + 'api/quality/' + id + '/index.m3u8' : original;
  const nativeURL = light && !automatic ? base+'api/quality/'+id+'/'+preference+'/list.m3u8' : url;
  function choose(value) {
    setSelection(n=>n+1);
    setPreference(value);
    localPreference('movie-quality',value);
    setDecision({ id, mode: value === 'auto' && light ? 'light' : undefined });
  }
  function reduce() {
    if (!automatic || light || (mode==='fallback' && performance.now()<decision.retryAt)) return false;
    setDecision({ id, mode:'light', failures:decision?.id===id ? decision.failures : 0 });
    announce('در حال آماده‌سازی نسخهٔ سبک‌تر…');
  }
  function restore() {
    const failures=(decision?.id===id ? decision.failures || 0 : 0)+1;
    setDecision({id, mode:'fallback',failures,retryAt:performance.now()+retryDelay(failures)});
    announce(automatic ? 'پخش سبک موقتاً قطع شد، در صورت نیاز دوباره تلاش می‌کنیم' : 'این کیفیت آماده نشد. پخش با فایل اصلی ادامه دارد');
  }
  function retain(previous) {
    choose(previous);
    if (previous==='auto') setDecision({id,mode:'light'});
    announce('کیفیت جدید آماده نشد، پخش قبلی ادامه دارد');
  }
  return { available, nativeHls, automatic, light, url, nativeURL, reduce, restore, retain, choose, preference,selection,
    fallback: mode === 'fallback' };
}

export function QualityDialog({ ahead, quality, levels, selectedLevel, changeLevel, height, close, switching }) {
  const native = quality.nativeHls;
  const actions = native ? [
    [-1, 'خودکار', 'متناسب با سرعت اینترنت', Gauge],
    ...levels.map((level, index) => [index, level.height ? level.height+'p' : Math.round(level.bitrate/1000)+' kbps',
      'کیفیت موجود در پخش زنده یا آنلاین', Signal])
  ] : presets;
  const selected = native ? selectedLevel : quality.fallback && !quality.automatic ? 'original' : quality.preference;
  return <PlayerDialog title="کیفیت تصویر" close={close} className="bitrate-dialog">
    <div className="quality-note"><span>فقط برای این دستگاه{ahead>0 && <small className="buffer-ahead">{ahead.toLocaleString('fa-IR')} ثانیه جلوتر دانلود شده</small>}</span>
      {height > 0 && <b dir="ltr">{height}p</b>}</div>
    <div className="catalog-results">
      {switching && <p role="status">در حال آماده‌سازی کیفیت جدید…</p>}
      {quality.fallback && !switching && <p className="quality-error">{quality.automatic ?
        'فعلاً فایل اصلی پخش می‌شود. در صورت افت سرعت دوباره تلاش می‌کنیم.' :
        'این کیفیت آماده نشد. پخش با فایل اصلی ادامه دارد.'}</p>}
      {actions.map(([key,label,description,Icon]) => <button key={key} type="button" className="quality-row"
        aria-pressed={key === selected} data-value={key} onClick={() => {
          if (native) changeLevel(key);
          else quality.choose(key);
          close();
        }}>
        <Icon size={20}/><span><b dir="auto">{label}</b><small>{description}</small></span>
        {selected === key && <Check size={19}/>}
      </button>)}
    </div>
  </PlayerDialog>;
}

// Device issues must never be broadcast as a room pause. Only acknowledge
// readiness for an explicit group start/seek, tagged with the current clock.
export function usePlaybackBuffer({video, playback, source, quality, socket, online, blocked, failed,
  hlsController, diagnostics, offset, estimate, switching}) {
  const local = useRef(null);
  local.current = {quality, blocked, failed, playback, switching};
  const id=source?.id;
  const mediaURL=quality.url;
  const version=playback?.version;
  const nativeHls=quality.nativeHls;
  useEffect(()=>{
    if (!video || !mediaURL || nativeHls || !online || !socket || !playback || playback.paused) return;
    let sent = false;
    const started = performance.now();
    const cold = playback.position===0 && slowMirror(source);
    let dry = 0, draining=0;
    let previous = video.currentTime;
    let lastAhead = 0;
    let active = true;
    let retry;
    const ready = () => {
      if (sent || !socket.connected) return;
      sent = true;
      socket.timeout(2800).emit('playback:buffer',{
        sourceId:id, version, status:'ready', position:video.currentTime, ahead:Math.min(86400,aheadOf(video))
      },(error,reply)=>{
        if (active && (error || !reply?.ok)) retry=setTimeout(()=>{if(active)sent=false;},1100);
      });
    };
    function poll() {
      const current = local.current;
      if (!active || current.blocked || current.switching || (video.ended && !playback.waiting)) return;
      if (current.failed) {
        if (current.quality.fallback) current.quality.reduce();
        return;
      }
      const now = performance.now(), here=video.currentTime;
      const ahead = aheadOf(video);
      const nearEnd = Number.isFinite(video.duration) && video.duration>0 && video.duration-here-ahead < 0.35;
      if (playback.waiting) {
        const enough = video.videoWidth>0 && video.readyState>=2 && !video.seeking && (ahead>=(current.quality.light ? startReserve(cold,now-started) : 2.3) || nearEnd);
        if ((enough || video.ended) && Math.abs(here-playback.position)<0.6) ready();
        else if (!sent && !nearEnd && now-started>2600 && ahead<2.3) current.quality.reduce();
        return;
      }
      const progressing=!video.seeking && here > previous+0.025;
      if (video.paused || video.seeking || progressing || ahead>1.6) dry=0;
      else if (!dry) dry=now;
      // A sustained drop in an already thin original buffer gives the device
      // an earlier start on conversion. Ignore momentary network gaps.
      if (!progressing || ahead>6 || ahead>lastAhead+0.1) draining=0;
      else if (!draining) draining=now;
      previous=here;
      lastAhead=ahead;
      if (nearEnd) return;
      const starving = dry && now-dry>900;
      if (!current.quality.automatic) return;
      if (!current.quality.light) {
        if (starving || (draining && now-draining>1350 && ahead<4.2) ||
            (video.readyState<2 && now-started>3600 && (!here || video.seeking))) current.quality.reduce();
        return;
      }
    }
    const timer=setInterval(poll,230);
    // Let the player apply the new source or seek before sampling it.
    return ()=>{
      active=false;
      clearTimeout(retry);
      clearInterval(timer);
    };
  },[video,id,mediaURL,version,socket,online,nativeHls,hlsController,quality.automatic,switching]);

  useEffect(()=>{
    if (!diagnostics || !video || !mediaURL || !online || !socket) return;
    const timer=setInterval(()=>{
      if (Date.now()+(offset.current ?? 0)>=diagnostics) {
        clearInterval(timer);
        return;
      }
      const {playback:clock,quality:q,failed,blocked}=local.current;
      if (!socket.connected || !clock || clock.paused || clock.waiting) return;
      const state=failed?'error':blocked?'blocked':video.seeking?'seeking':
        video.paused || video.readyState<3?'buffering':'playing';
      const drift=Math.round((video.currentTime-estimate(clock,offset.current))*1000);
      socket.volatile.emit('playback:sample',{sourceId:id, version:clock.version,
        height:video.videoHeight, mode:q.nativeHls?'hls':q.fallback?'fallback':q.automatic?'auto':q.preference,
        state, ahead:Math.min(600, Math.floor(aheadOf(video)*10)/10),
        drift:Math.max(-60000,Math.min(60000,drift))});
    },15000);
    return ()=>clearInterval(timer);
  },[diagnostics,video,mediaURL,online,socket,id,offset,estimate]);
}
