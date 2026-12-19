import React, {useRef, useSyncExternalStore} from 'react';
import {createPortal} from 'react-dom';
import {Download, Share, X} from 'lucide-react';
import {base} from './service.js';

// Capture the single-use browser prompt even before a room menu mounts.
const standalone = matchMedia('(display-mode: standalone), (display-mode: window-controls-overlay)');
const listeners = new Set();
let pending = null;
let installed = false;
let busy = false;
const update = () => listeners.forEach(fn => fn());
const subscribe = fn => { listeners.add(fn); return () => listeners.delete(fn); };
const snapshot = () => installed || standalone.matches || navigator.standalone ? 'hidden'
  : busy ? 'busy' : pending ? 'ready' : 'guide';
standalone.addEventListener?.('change', update);

export function registerCinema() {
  window.addEventListener('beforeinstallprompt', event => {
    if (typeof event.prompt !== 'function') return;
    event.preventDefault();
    pending = event;
    installed = false;
    update();
  });
  window.addEventListener('appinstalled', () => {
    installed = true;
    pending = null;
    update();
  });
  if (window.isSecureContext && 'serviceWorker' in navigator) {
    navigator.serviceWorker.register(base+'sw.js', {scope:base, updateViaCache:'none'})
      .catch(() => console.warn('Cinema offline page unavailable'));
  }
}

function Instructions() {
  const ua=navigator.userAgent;
  const apple=/iPhone|iPad|iPod/.test(ua) || (navigator.platform==='MacIntel' && navigator.maxTouchPoints>1);
  if (apple) return <ol>
    <li>این صفحه رو در <bdi>Safari</bdi> باز کن و روی <b><Share size={17}/> اشتراک‌گذاری</b> بزن.</li>
    <li>گزینهٔ <bdi>Add to Home Screen</bdi> رو انتخاب کن.</li>
    <li>اگر <bdi>Open as Web App</bdi> رو می‌بینی، روشنش کن و <bdi>Add</bdi> رو بزن.</li>
  </ol>;
  if (/Android/.test(ua)) return <ol>
    <li>این صفحه رو در <bdi>Chrome</bdi> باز کن و منوی سه‌نقطه رو بزن.</li>
    <li>«افزودن به صفحهٔ اصلی» یا «نصب برنامه» رو انتخاب کن.</li>
    <li>برای تأیید روی «نصب» بزن.</li>
  </ol>;
  if (/Macintosh/.test(ua) && /Version\/.+Safari\//.test(ua)) return <p>
    از منوی <bdi>File</bdi> در <bdi>Safari</bdi> گزینهٔ <bdi>Add to Dock</bdi> رو انتخاب کن و <bdi>Add</bdi> رو بزن.
  </p>;
  return <p>در <bdi>Chrome</bdi> یا <bdi>Edge</bdi> روی نماد نصب کنار نوار آدرس بزن. گزینهٔ نصب رو می‌تونی در منوی مرورگر هم پیدا کنی.</p>;
}

export function InstallAction() {
  const state=useSyncExternalStore(subscribe,snapshot);
  const dialog=useRef(null);
  const returnTo=useRef(null);
  if (state==='hidden') return null;
  async function request(event) {
    const menu=event.currentTarget.closest('details');
    if (menu) {
      returnTo.current=menu.querySelector('summary');
      menu.open=false;
      returnTo.current?.focus();
    }
    if (busy) return;
    if (!pending) return dialog.current?.showModal();
    const prompt=pending;
    pending=null;
    busy=true;
    update();
    try {
      const result=await prompt.prompt();
      const choice=await prompt.userChoice || result;
      if (choice?.outcome==='accepted') installed=true;
      dialog.current?.close();
    } catch {
      if (!dialog.current?.open) dialog.current?.showModal();
    } finally {
      busy=false;
      update();
    }
  }
  return <>
    <button type="button" dir="rtl" className="quiet install-action" onClick={request}
      disabled={state==='busy'} aria-haspopup="dialog"><Download size={17}/> نصب برنامه</button>
    {createPortal(<dialog className="install-guide" dir="rtl" ref={dialog} aria-label="نصب سینما"
      onClose={()=>returnTo.current?.focus()} onClick={event=>{
        if (event.target===event.currentTarget) dialog.current?.close();
      }}>
      <section>
        <header>
          <img src={base+'pwa/ascii-192.png'} alt="" width="52" height="52" loading="lazy"/>
          <h2>نصب سینما</h2>
          <button type="button" className="icon" aria-label="بستن راهنمای نصب" onClick={()=>dialog.current.close()}><X/></button>
        </header>
        {state==='ready' || state==='busy'
          ? <button type="button" className="primary" disabled={busy} onClick={request}><Download size={18}/>نصب روی این دستگاه</button>
          : <Instructions/>}
        <small>برای تماشای فیلم و تماس به اینترنت نیاز داری.</small>
      </section>
    </dialog>,document.body)}
  </>;
}
