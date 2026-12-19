import React, { useEffect, useRef, useState } from 'react';
import { History, Play, RotateCcw, Trash2 } from 'lucide-react';
import { message } from './service.js';
import { send } from './socket.js';
import { PlayerDialog } from './subtitle-dialog.jsx';
import { Poster } from './catalog.jsx';

export function useProgress(socket, video, source, playback, online) {
  const clock=useRef(playback);
  clock.current=playback;
  const id=source?.mode==='online' ? source.id : null;
  useEffect(()=>{
    if (!id || !video || !online) return;
    let last, frame, sent=-Infinity;
    function save(ended=false) {
      if (!socket.connected || !last || last.version!==clock.current?.version) return;
      if (ended) last.position=last.duration;
      socket.emit('history:progress',{...last, ended});
      sent=performance.now();
    }
    function sample(position) {
      const current=clock.current;
      if (!current || current.waiting || video.paused || video.seeking || video.readyState<2 ||
          !video.videoWidth || !Number.isFinite(video.duration) || !video.duration || position<1) return;
      last={position,sourceId:id,duration:video.duration,version:current.version};
      if (performance.now()-sent>=5000) save();
    }
    function frameShown(_,metadata) {
      sample(metadata.mediaTime);
      frame=video.requestVideoFrameCallback(frameShown);
    }
    const tick=()=>sample(video.currentTime);
    const flush=()=>{if (performance.now()-sent>350) save();};
    const ended=()=>save(true);
    if (video.requestVideoFrameCallback) frame=video.requestVideoFrameCallback(frameShown);
    else video.addEventListener('timeupdate',tick);
    video.addEventListener('ended',ended);
    video.addEventListener('pause',flush);
    window.addEventListener('pagehide',flush);
    document.addEventListener('visibilitychange',flush);
    return ()=>{
      if (frame!=null) video.cancelVideoFrameCallback(frame);
      video.removeEventListener('timeupdate',tick);
      video.removeEventListener('ended',ended);
      video.removeEventListener('pause',flush);
      window.removeEventListener('pagehide',flush);
      document.removeEventListener('visibilitychange',flush);
      flush();
    };
  },[socket,online,id,video]);
}

function time(seconds) {
  const n=Math.floor(seconds);
  return [Math.floor(n/3600),Math.floor(n/60)%60,n%60].slice(n<3600?1:0)
    .map(v=>String(v).padStart(2,'0')).join(':');
}

export function HistoryDialog({socket,current,close}) {
  const [items,setItems]=useState(null);
  const [busy,setBusy]=useState(false);
  const [warning,setWarning]=useState('');
  const [remove,setRemove]=useState('');
  const opened=useRef(current?.id??null);
  const request=useRef(0);
  async function act(action,entry,restart=false) {
    if (busy) return;
    const seq=++request.current;
    setBusy(true);
    setWarning('');
    try {
      const result=await send(socket,'history:action',action==='list'?{action}:action==='remove'?
        {action,id:entry.id}:{action,id:entry.id,restart,current:opened.current});
      if (seq!==request.current) return;
      if (action==='resume') { close(); return; }
      setItems(result.items);
      setRemove('');
      if (result.saved===false) setWarning(message('history_error'));
    } catch (issue) {
      if (seq===request.current) setWarning(message(issue));
    } finally { if (seq===request.current) setBusy(false); }
  }
  useEffect(()=>{void act('list'); return ()=>{++request.current;};},[]);
  return <PlayerDialog title="تاریخچهٔ تماشا" close={close} className="watch-history">
    <p className="history-note">تاریخچه بین اعضای اتاق مشترک است. با انتخاب هر عنوان، پخش برای همه شروع می‌شود.</p>
    {warning && <p className="history-note error" role="alert">{warning}
      <button className="quiet" type="button" onClick={()=>act('list')}>دریافت دوباره</button></p>}
    <div className="catalog-results" aria-busy={busy}>
      {items===null && busy && <p role="status" className="history-empty">در حال دریافت تاریخچه…</p>}
      {items?.length===0 && <div className="history-empty"><History size={36}/>
        <strong>هنوز چیزی تماشا نکردید</strong><p>فیلم‌ها و قسمت‌های آنلاین بعد از شروع پخش اینجا می‌آیند.</p></div>}
      {items?.map(entry=><article className="history-item" key={entry.id}>
        <button className="history-resume" type="button" disabled={busy} onClick={()=>act('resume',entry)}>
          <Poster src={entry.poster} title={entry.title}/>
          <span className="history-copy"><b dir="auto">{entry.title}</b>
            <span className="history-time"><Play size={14} fill="currentColor"/>{entry.position?'ادامه از':'پخش دوباره'}
              {entry.position>0 && <bdi dir="ltr">{time(entry.position)}</bdi>}
              <small dir="ltr">{time(entry.duration)}</small></span>
            <progress value={entry.position || entry.duration} max={entry.duration} aria-label="میزان تماشا"/>
          </span>
        </button>
        <div className="history-tools">
          {entry.position>0 && <button className="icon" title="پخش از ابتدا" aria-label="پخش از ابتدا" disabled={busy}
            onClick={()=>act('resume',entry,true)}><RotateCcw size={17}/></button>}
          <button className="icon" title="حذف از تاریخچه" aria-label="حذف از تاریخچه" disabled={busy}
            onClick={()=>setRemove(remove===entry.id?'':entry.id)}><Trash2 size={17}/></button>
        </div>
        {remove===entry.id && <div className="history-confirm">برای همه حذف شود؟
          <button className="quiet" onClick={()=>setRemove('')}>انصراف</button>
          <button className="quiet" disabled={busy} onClick={()=>act('remove',entry)}>حذف</button>
        </div>}
      </article>)}
    </div>
  </PlayerDialog>;
}
