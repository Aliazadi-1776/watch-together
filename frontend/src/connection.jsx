import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { ArrowDownToLine, CircleCheck, WifiOff } from 'lucide-react';
import { PlayerDialog } from './subtitle-dialog.jsx';
import { aheadOf } from './sync-policy.js';

const labels = ['بدون پاسخ','ضعیف','متوسط','خوب','عالی'];
const fa = new Intl.NumberFormat('fa-IR',{maximumFractionDigits:1});
const ms = n => n == null ? '—' : Math.round(n) + ' ms';
function rate(n) {
  return n < 0.01 ? '<0.01' : n.toFixed(n<1 ? 2 : n<100 ? 1 : 0);
}
function speedText(speed, source) {
  if (!source) return '—';
  if (source.mode === 'screen') return 'زنده';
  if (source.mode === 'local') return 'محلی';
  switch (speed?.kind) {
    case 'fragment': return rate(speed.value)+' Mbps';
    case 'estimate': return '≈'+rate(speed.value)+' Mbps';
    case 'buffer': return rate(speed.value)+'×';
    case 'complete': return 'کامل';
    case 'idle': return '—';
    default: return '…';
  }
}
function speedHint(speed,source) {
  if (!source) return 'هنوز فیلمی انتخاب نشده.';
  if (source.mode === 'screen') return 'اشتراک زندهٔ صفحه، بدون دانلود فایل فیلم.';
  if (source.mode === 'local') return 'فیلم از دستگاه فرستنده پخش می‌شود. دانلود اینترنتی فیلم اندازه‌گیری نمی‌شود.';
  switch(speed?.kind) {
    case 'fragment': return 'سرعت مؤثر آخرین قطعهٔ تصویر، از شروع درخواست تا پایان دریافت.';
    case 'estimate': return 'سرعت تقریبی بر اساس حجم کل فایل و رشد بافر در چند ثانیهٔ اخیر.';
    case 'buffer': return 'حجم فایل در دسترس نیست. ضریب نشان می‌دهد در هر ثانیه چند ثانیه فیلم آماده شده.';
    case 'complete': return 'از اینجا تا پایان فیلم آمادهٔ پخش است.';
    case 'idle': return 'دادهٔ تازه‌ای برای محاسبهٔ سرعت نرسیده. ممکن است بافر پر باشد.';
    default: return 'در انتظار دادهٔ فیلم…';
  }
}

function Signal({bars}) {
  return <svg width="16" height="15" aria-hidden="true" viewBox="0 0 16 15" fill="currentColor">
    {[0,1,2,3].map(i=><rect key={i} x={i*4} width="3" y={11-i*3.5} height={4+i*3.5}
      rx="1" opacity={bars>i?1:0.24}/>)}
  </svg>;
}

function PlaybackRows({video, playback, offset, estimate, synced}) {
  const [,redraw] = useState(0);
  useEffect(()=>{
    const timer=setInterval(()=>redraw(n=>n+1),500);
    return ()=>clearInterval(timer);
  },[]);
  const ready = video && video.readyState>0 && !video.error;
  const ahead = ready && !video.seeking ? aheadOf(video) : null;
  const goal = ready && playback && synced && offset.current != null && !video.seeking ?
    Math.min(video.duration || Infinity, estimate(playback,offset.current)) : null;
  const delta = goal != null ? Math.round(1000*(video.currentTime-goal)) : null;
  return <>
    <div><dt>کیفیت فعلی</dt><dd dir="ltr">{ready && video.videoHeight ? video.videoHeight+'p':'—'}</dd></div>
    <div><dt>بافر جلوتر</dt><dd>{ahead == null ? '—' : fa.format(ahead)+' ثانیه'}</dd></div>
    <div><dt>اختلاف با زمان اتاق</dt><dd>{delta == null ? '—' : delta === 0 ? 'هم‌زمان' :
      <><bdi dir="ltr">{ms(Math.abs(delta))}</bdi> {delta>0?'جلوتر':'عقب‌تر'}</>}</dd></div>
  </>;
}

export function Connection({ping, download, online, connection, video, source, playback, estimate, offset, immersive}) {
  const [open,setOpen]=useState(false);
  const health=useSyncExternalStore(ping.subscribe,ping.get);
  const speed=useSyncExternalStore(download.subscribe,download.get);
  const bars=online ? health?.bars ?? 0 : 0;
  const status=!online ? connection : !health ? 'در حال سنجش' : labels[bars];
  const latency=!online ? 'قطع' : health ? ms(health.latest) : '…';
  const value=speedText(speed,source);
  const hint=speedHint(speed,source);
  const tone=!online || health && bars<=1 ? 'poor' : bars===2 ? 'fair' : bars ? 'good' : 'pending';
  return <>
    <button type="button" className={'net-meter connection '+(online?'online ':'')+(immersive?'net-overlay':'room-connection')}
      dir="ltr" aria-haspopup="dialog" aria-expanded={open}
      aria-label={'وضعیت اتصال و پخش، پینگ '+latency+'، '+status+'، دریافت فیلم '+value}
      title={'پینگ اتاق · '+status+' | دریافت فیلم · '+hint} onClick={()=>setOpen(true)}>
      <span className="room-ping" data-tone={tone} data-bars={bars}>
        {online ? <Signal bars={bars}/> : <WifiOff size={16}/>}<bdi>{latency}</bdi>
      </span>
      <span className="movie-speed" data-kind={speed?.kind || 'pending'}>
        {speed?.kind==='complete'?<CircleCheck size={15}/>:<ArrowDownToLine size={16}/>}<bdi>{value}</bdi>
      </span>
    </button>
    {open && <PlayerDialog title="وضعیت اتصال و پخش" className="net-dialog" close={()=>setOpen(false)}>
      <div className="net-body">
        <section>
          <h3><span data-tone={tone}><Signal bars={bars}/>اتصال به اتاق</span><strong data-tone={tone}>{status}</strong></h3>
          <dl>
            <div><dt>پینگ فعلی</dt><dd dir="ltr">{latency}</dd></div>
            <div><dt>میانهٔ پینگ</dt><dd dir="ltr">{ms(health?.typical)}</dd></div>
            <div><dt>نوسان پینگ</dt><dd dir="ltr">{ms(health?.jitter)}</dd></div>
            <div><dt>پاسخ نگرفته</dt><dd>{health ? fa.format(health.missed)+' از '+fa.format(health.count) : '—'}</dd></div>
          </dl>
          <p>رفت‌وبرگشت پیام بین این دستگاه و سرور اتاق، هر ۵ ثانیه. خط‌ها کیفیت همین ارتباط را نشان می‌دهند.</p>
        </section>
        <section>
          <h3><span><ArrowDownToLine size={18}/>دریافت فیلم</span><strong dir="ltr">{value}</strong></h3>
          <p>{hint}</p>
          {source?.mode==='online' && <dl><PlaybackRows {...{video, playback, offset, estimate}}
            synced={online && health?.latest != null}/></dl>}
        </section>
      </div>
    </PlayerDialog>}
  </>;
}
