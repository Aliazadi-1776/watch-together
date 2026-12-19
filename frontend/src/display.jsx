import React, {useCallback, useEffect, useRef, useState} from 'react';
import {AppWindow, AudioLines, Monitor, MonitorUp, PanelsTopLeft, RotateCw, ShieldCheck, VolumeX, X} from 'lucide-react';
import {send} from './socket.js';
import {message} from './service.js';
import helperURL from './cinema-audio.py?url';
import {displayOptions,inspectCapture,connectCinema,cinemaInput} from './display-media.js';
import './display.css';

function release(stream) {
  for (const track of stream?.getTracks() || []) track.stop();
}

export function DisplayVideo({stream, label, onReady}) {
  const ref = useRef(null);
  useEffect(() => {
    const element = ref.current;
    element.muted = true;
    element.srcObject = stream;
    void element.play().catch(() => {});
    return () => { element.srcObject = null; };
  }, [stream]);
  return <video ref={ref} onLoadedData={onReady} muted autoPlay playsInline disablePictureInPicture aria-label={label}/>;
}

export function useDisplay(socket, source, online) {
  const [dialog, setDialog] = useState(false);
  const [share, setShare] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const selection = useRef(null);
  const version = useRef(0);
  const current = source?.id ?? null;
  const supported = Boolean(window.isSecureContext && navigator.mediaDevices?.getDisplayMedia && window.RTCPeerConnection);
  const stop = useCallback(() => {
    version.current++;
    const active = selection.current;
    selection.current = null;
    release(active?.stream);
    if (active?.id && socket.connected) socket.emit('stream:stop', active.id, () => {});
    setShare(null);
    setBusy('');
    setDialog(false);
    setError('');
  }, [socket]);
  useEffect(() => {
    socket.on('disconnect', stop);
    window.addEventListener('pagehide', stop);
    return () => {
      socket.off('disconnect', stop);
      window.removeEventListener('pagehide', stop);
      stop();
    };
  }, [socket, stop]);
  useEffect(() => {
    if (share?.id && (current !== share.id || !online)) stop();
  }, [share?.id, current, online, stop]);

  function watchAudio(item,track) {
    track?.addEventListener('ended', () => {
      if (selection.current !== item || !item.stream.getAudioTracks().includes(track)) return;
      if (item.id || item.sending || item.bridge) stop();
      else {
        item.stream.removeTrack(track);
        item.audio=false;
        setShare({...item});
      }
    }, {once:true});
  }

  useEffect(()=>{
    const input=share?.bridge;
    if (!input) return;
    const devices=navigator.mediaDevices;
    let disposed=false, checking=false;
    const check=async()=>{
      if (disposed || checking) return;
      checking=true;
      try {
        const found=cinemaInput(await devices.enumerateDevices());
        if (found?.deviceId===input.deviceId && input.track.readyState==='live' &&
          input.track.getSettings().deviceId===input.deviceId) return;
      } catch { /* fail closed */ }
      finally { checking=false; }
      if (!disposed && selection.current?.bridge===input) stop();
    };
    devices.addEventListener('devicechange',check);
    // Chromium can leave a virtual track live when PipeWire removes the node.
    // Re-check the exact device in case no devicechange event was delivered.
    const timer=setInterval(check,2000);
    document.addEventListener('visibilitychange',check);
    void check();
    return ()=>{
      disposed=true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange',check);
      devices.removeEventListener('devicechange',check);
    };
  },[share?.bridge,stop]);

  async function connectLinux() {
    const item=selection.current;
    if (!item || busy || item.id || item.sending || item.bridge) return;
    const token=++version.current;
    const active=()=>version.current===token && selection.current===item && socket.connected;
    setError('');
    setBusy('sound');
    try {
      const bridge=await connectCinema(navigator.mediaDevices,active);
      if (!bridge) return;
      if (!active()) {bridge.track.stop();return;}
      for (const old of item.stream.getAudioTracks()) {
        item.stream.removeTrack(old);
        old.stop();
      }
      item.stream.addTrack(bridge.track);
      item.audio=true;
      item.bridge=bridge;
      watchAudio(item,bridge.track);
      setShare({...item});
    } catch (issue) {
      if (active()) setError(issue.name==='NotAllowedError' ?
        'مرورگر اجازهٔ دسترسی به ورودی صدا را نداد. مجوز میکروفون این سایت را بررسی کنید.' :
        'ورودی Cinema پیدا نشد. ابزار را اجرا کنید، منبع صدا را انتخاب کنید و دوباره بزنید.');
    } finally { if (active()) setBusy(''); }
  }

  async function pick(preferred,systemForWindow=false) {
    const token = ++version.current;
    release(selection.current?.stream);
    selection.current = null;
    setShare(null);
    setBusy('pick');
    setError('');
    try {
      // This call must be inside a user gesture. Never substitute microphone audio.
      const stream = await navigator.mediaDevices.getDisplayMedia(displayOptions(preferred,systemForWindow));
      if (token !== version.current || !socket.connected) return release(stream);
      const {video:screen,audio,surface} = inspectCapture(stream);
      if (!screen) {
        release(stream);
        throw Error('ended');
      }
      const item = {stream, audio:Boolean(audio), previous:current, surface, systemForWindow};
      selection.current = item;
      screen.addEventListener('ended', () => {
        if (selection.current === item) stop();
      }, {once:true});
      watchAudio(item,audio);
      setShare(item);
    } catch (issue) {
      if (token !== version.current) return;
      setError(issue.name === 'NotAllowedError' || issue.name === 'AbortError'
        ? 'چیزی به اشتراک گذاشته نشد. برای تلاش دوباره یک تب یا پنجره انتخاب کنید.'
        : 'تصویر در دسترس نیست. اجازهٔ ضبط صفحه را در مرورگر و تنظیمات دستگاه بررسی کنید.');
    } finally {
      if (token === version.current) setBusy('');
    }
  }

  function resetPreview() {
    if (busy || selection.current?.id || selection.current?.sending) return;
    version.current++;
    release(selection.current?.stream);
    selection.current=null;
    setShare(null);
    setError('');
  }

  async function publish() {
    const item = selection.current;
    if (!item || busy || item.sending || item.id || !socket.connected) return;
    const tracks=inspectCapture(item.stream);
    if (!tracks.video || item.audio!==Boolean(tracks.audio)) {
      resetPreview();
      setError('ورودی پخش تغییر کرد. لطفاً دوباره انتخاب کنید.');
      return;
    }
    if (item.bridge && (tracks.audio !== item.bridge.track || tracks.audio.getSettings().deviceId !== item.bridge.deviceId)) {
      resetPreview();
      setError('ورودی صدای لینوکس قطع شد. دوباره انتخاب کنید.');
      return;
    }
    if (item.previous !== current) {
      setError('فیلم اتاق عوض شد. صفحه را دوباره انتخاب کنید.');
      return;
    }
    item.sending = true;
    setBusy('send');
    try {
      const result = await send(socket,'playback:source',{mode:'screen',audio:item.audio,current:item.previous});
      if (item !== selection.current) {
        if (socket.connected) socket.emit('stream:stop', result.sourceId, () => {});
        return;
      }
      item.id = result.sourceId;
      setShare({...item});
      setDialog(false);
    } catch (issue) {
      if (item === selection.current) {
        release(item.stream);
        selection.current = null;
        setShare(null);
        setError(issue.message==='stale_playback' ? 'فیلم اتاق عوض شد. دوباره انتخاب کنید.' : message(issue));
      }
    } finally {
      if (item === selection.current || !selection.current) setBusy('');
    }
  }

  return {supported, open:()=>setDialog(true), stop,
    stream:share?.id && current === share.id ? share.stream : null,
    modal:dialog && <DisplayPicker {...{supported,share,busy,error,pick,resetPreview,connectLinux,publish,stop,online,source}}/>};
}

function SoundCheck({stream}) {
  const meter = useRef(null);
  const [detected, setDetected] = useState(null);
  useEffect(() => {
    const Context = window.AudioContext || window.webkitAudioContext;
    if (!Context) return;
    let context, timer;
    try {
      context = new Context();
      const analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      // Analyze the selected tab without playing it back or mixing the microphone.
      const source = context.createMediaStreamSource(stream);
      source.connect(analyser);
      void context.resume().catch(()=>{});
      const data = new Float32Array(analyser.fftSize);
      let lastSound = performance.now();
      timer = setInterval(() => {
        if (!meter.current || context.state!=='running') return;
        analyser.getFloatTimeDomainData(data);
        let energy=0;
        for (const n of data) energy+=n*n;
        const rms = Math.sqrt(energy/data.length);
        meter.current.style.transform = 'scaleX('+ Math.min(1,Math.sqrt(rms*5)) +')';
        if (rms>0.001) {
          lastSound = performance.now();
          setDetected(true);
        } else if (performance.now()-lastSound > 2300) setDetected(false);
      },90);
    } catch { /* The audio track still works without a meter. */ }
    return () => {clearInterval(timer);void context?.close().catch(()=>{});};
  }, [stream]);
  return <div className="display-meter" dir="rtl">
    <span aria-hidden="true"><i ref={meter}/></span>
    <small role="status">{detected===false ? 'فعلاً صدایی دریافت نمی‌شود. پخش تب را بررسی کنید.' :
      detected ? 'صدا دریافت می‌شود' : 'برای بررسی صدا، ویدئو را پخش کنید.'}</small>
  </div>;
}

const surfaces = [
  ['browser','تب مرورگر',PanelsTopLeft],
  ['window','پنجرهٔ برنامه',AppWindow],
  ['monitor','کل صفحه',Monitor]
];
const names=Object.fromEntries(surfaces.map(([id,text])=>[id,text]));

function DisplayPicker({supported,share,busy,error,pick,resetPreview,connectLinux,publish,stop,online,source}) {
  const ref = useRef(null);
  const [ready,setReady] = useState(null);
  const [preferred,setPreferred] = useState('browser');
  const [systemForWindow,setSystem] = useState(false);
  const surface=share?.surface ?? preferred;
  const windowMode=preferred==='window';
  const allAudio=windowMode && systemForWindow;
  const tab=surface==='browser';
  const linux=/Linux/i.test(navigator.userAgent) && !/Android/i.test(navigator.userAgent);
  useEffect(() => {
    const element = ref.current;
    element.showModal();
    return () => element.close();
  }, []);
  return <dialog className="display-picker" ref={ref} dir="rtl" aria-labelledby="share-title" onCancel={stop}>
    <header>
      <MonitorUp aria-hidden="true" size={22}/>
      <h2 id="share-title">اشتراک صفحه</h2>
      <button type="button" className="icon" aria-label="بستن اشتراک صفحه" onClick={stop}><X/></button>
    </header>
    {!supported ? <p>برای فرستادن تصویر، اتاق را در Chrome یا Edge روی لپ‌تاپ و با اتصال امن باز کنید. از این دستگاه می‌توانید پخش دیگران را ببینید.</p> :
      <>
        {share ? <>
          <div className="display-preview">
            <DisplayVideo stream={share.stream} label="پیش‌نمایش خصوصی" onReady={()=>setReady(share.stream)}/>
            <span>{ready===share.stream ? 'پیش‌نمایش خصوصی' : 'در حال دریافت تصویر…'}</span>
          </div>
          <div className="display-audio" data-sound={share.audio} role="status">
            {share.audio ? <AudioLines/> : <VolumeX/>}
            <strong>{names[surface] && names[surface]+' · '}{share.audio ? 'تصویر و صدا' : 'فقط تصویر'}</strong>
            <button type="button" disabled={!!busy} onClick={resetPreview}><RotateCw size={15}/>انتخاب دوباره</button>
          </div>
        </> : <>
          <div className="capture-sources" role="group" aria-label="انتخاب منبع تصویر">
            {surfaces.map(([id,text,Icon])=>
              <button type="button" key={id} disabled={!!busy} aria-pressed={preferred===id}
                onClick={()=>{setPreferred(id);setSystem(false)}}><Icon size={20}/>{text}</button>)}
          </div>
          {windowMode && <div className="capture-window-audio">
            <label htmlFor="window-sound">منبع صدای پنجره</label>
            <select id="window-sound" value={systemForWindow?'system':'window'} disabled={!!busy}
              onChange={event=>setSystem(event.target.value==='system')}>
              <option value="window">صدای همان برنامه</option>
              <option value="system">صدای کل سیستم</option>
            </select>
          </div>}
          <p className="display-help">
            {tab ? <>تب فیلم را انتخاب و <bdi dir="ltr">Share tab audio</bdi> را روشن کنید.</>
              : windowMode && !systemForWindow ? <>پنجرهٔ پخش‌کننده مثل VLC را انتخاب و اشتراک صدای برنامه را روشن کنید. گزینه‌های صدا به مرورگر و سیستم‌عامل بستگی دارند.</>
              : <>در پنجرهٔ انتخاب مرورگر، <bdi dir="ltr">Share system audio</bdi> را روشن کنید. ممکن است اعلان‌ها و صدای تماس هم شنیده شوند.</>}
          </p>
          <p className="display-help"><ShieldCheck size={16}/>پیش از ارسال به اتاق، تصویر و صدا را بررسی می‌کنید.</p>
        </>}
        {share?.audio && <>
          <SoundCheck key={share.bridge?.deviceId ?? 'native'} stream={share.stream}/>
          {share.bridge && <p className="display-help linked-audio">{share.bridge.kind==='app' ? 'صدای برنامه از ابزار لینوکس وصل است.' : 'صدای کل خروجی از ابزار لینوکس وصل است.'}</p>}
          {(share.bridge?.kind==='system' || (!share.bridge && !tab)) && <p className="display-help capture-warning">در حالت صدای سیستم، اعلان‌ها و صدای تماس هم ممکن است به اتاق برگردند.</p>}
        </>}
        {share && !share.audio && <div className="display-help capture-warning">
          <p>مرورگر برای این انتخاب صدایی نفرستاد. {tab
            ? <>برای پخش با صدا دوباره انتخاب کنید و <bdi dir="ltr">Share tab audio</bdi> را روشن کنید.</>
            : linux ? 'در بخش زیر صدای برنامه یا سیستم را جدا وصل کنید.' : <>اگر گزینهٔ صدا را نمی‌بینید، مرورگر یا سیستم‌عامل ممکن است از آن پشتیبانی نکند.</>}</p>
          {!linux && surface==='window' && !share.systemForWindow &&
            <button type="button" disabled={!!busy} onClick={()=>{setPreferred('window');setSystem(true);resetPreview()}}>
              امتحان با صدای کل سیستم</button>}
        </div>}
        {linux && !share?.bridge && (!tab || (share && !share.audio)) &&
          <details className="linux-audio" key={share?'preview':'setup'} open={Boolean(share && !share.audio)}>
            <summary><AudioLines size={17}/> {share?.audio?'جایگزینی صدا با ابزار لینوکس':'صدای برنامه و سیستم در لینوکس'}</summary>
            <p>اگر مرورگر صدا نمی‌دهد، <a download="cinema-audio.py" href={helperURL}>ابزار PipeWire</a> را بگیرید. فیلم را پخش و در پوشهٔ دانلود اجرا کنید.</p>
            <code dir="ltr">python3 cinema-audio.py</code>
            <p>شمارهٔ برنامه یا خروجی را در ترمینال بزنید. برای انتخاب همهٔ صداها، خروجی را با <bdi dir="ltr">y</bdi> تأیید کنید. ترمینال را باز بگذارید. برای پایان <bdi dir="ltr">Ctrl+C</bdi> بزنید.</p>
            {share && <>
              <p>اگر نام ورودی‌ها پنهان باشد، برای شناسایی آن‌ها میکروفون لحظه‌ای باز و بسته می‌شود. فقط ورودی Cinema به اشتراک وصل می‌شود.</p>
              <button type="button" className="linux-connect" onClick={connectLinux} disabled={!!busy}>اتصال صدای لینوکس</button>
            </>}
          </details>}
        {share && <p className="display-help"><ShieldCheck size={16}/> تصویر انتخابی برای همهٔ اعضای اتاق، از جمله کسانی که بعداً وارد می‌شوند، پخش می‌شود.
          {source?.mode==='online' ? ' فیلم فعلی در همین نقطه متوقف می‌شود.' : source?.mode==='local' ? ' پخش فایل دستگاه پایان می‌یابد.' : ''}</p>}
        {error && <p className="error" role="alert">{error}</p>}
        <button type="button" className="primary" disabled={!online || !!busy || source?.mode==='screen' || (share && ready!==share.stream)}
          onClick={share ? publish : ()=>pick(preferred,allAudio)}>
          <MonitorUp size={19}/>{source?.mode==='screen' ? 'اشتراک دیگری فعال است' : busy ? 'در حال اتصال…' :
            !share ? 'انتخاب '+names[preferred] : share.audio ? 'پخش تصویر و صدا در اتاق' : 'پخش بدون صدا'}
        </button>
      </>}
  </dialog>;
}
