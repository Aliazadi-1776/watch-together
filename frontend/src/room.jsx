import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, DoorOpen, FileVideo, Headphones, History, Info, Link, ListVideo, LockKeyhole, MessageSquare, MonitorUp, Play, RefreshCw, ScreenShareOff, Search, Send, Smile, UserPlus, Users, X } from 'lucide-react';
import { useDisplay } from './display.jsx';
import { HistoryDialog, useProgress } from './history.jsx';
import { Connection } from './connection.jsx';
import { readout, monitorDownload } from './metrics.js';
import { Player, estimate } from './player.jsx';
import { base, localPreference, message, number } from './service.js';
import { send, useRoomSocket } from './socket.js';
import { useStream } from './stream.js';
import { useVoice } from './voice.js';
import { VoiceOutput, VoicePanel } from './voice-panel.jsx';
import { InstallAction } from './install.jsx';
import { CatalogDialog, Poster, WatchQueue, Marquee, useDiscovery, genre, duration } from './catalog.jsx';

const compactQuery = '(max-width: 940px), (orientation: landscape) and (pointer: coarse) and (max-height: 540px)';

function useCompactRoom() {
  const [compact, setCompact] = useState(() => matchMedia(compactQuery).matches);
  useEffect(() => {
    const query = matchMedia(compactQuery);
    const update = () => setCompact(query.matches);
    query.addEventListener('change', update);
    update();
    return () => query.removeEventListener('change', update);
  }, []);
  return compact;
}

// Keep the composer inside the visible area when the keyboard overlays the layout viewport.
function useRoomViewport() {
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const root = document.documentElement;
    function resize() {
      if (viewport.scale !== 1) return;
      root.style.setProperty('--room-height', viewport.height + 'px');
      root.style.setProperty('--room-top', viewport.offsetTop + 'px');
      root.toggleAttribute('data-short-room', viewport.height < 535);
      root.toggleAttribute('data-low-chat', viewport.height < 305);
      root.toggleAttribute('data-keyboard-room', window.innerHeight - viewport.height > 100);
    }
    resize();
    viewport.addEventListener('resize', resize);
    viewport.addEventListener('scroll', resize);
    return () => {
      viewport.removeEventListener('resize', resize);
      viewport.removeEventListener('scroll', resize);
      root.style.removeProperty('--room-height');
      root.style.removeProperty('--room-top');
      root.removeAttribute('data-short-room');
      root.removeAttribute('data-low-chat');
      root.removeAttribute('data-keyboard-room');
    };
  }, []);
}

const timestamp = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' });
const emojis = ['🙂', '😂', '❤️', '👏', '🍿', '👀', '🔥', '✨'];

function Chat({ rows, settings, close, sendMessage, online, username, people, embedded = false, active = true }) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [waiting, setWaiting] = useState(false);
  const history = useRef(null);
  const textarea = useRef(null);
  const pinned = useRef(true);
  const displayNames = new Map(people.map(({ username, displayName }) => [username, displayName]));
  useEffect(() => {
    const list = history.current;
    if (!active || !list) return;
    const scroll = () => { if (pinned.current) list.scrollTop = list.scrollHeight; };
    scroll();
    const observer = new ResizeObserver(scroll);
    observer.observe(list);
    return () => observer.disconnect();
  }, [active, rows]);
  useEffect(() => {
    if (embedded || !active) return;
    function key(event) {
      if (event.key === 'Escape' && !event.target.closest?.('dialog')) close();
    }
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [active, close, embedded]);
  async function submit(event) {
    event?.preventDefault();
    if (!text.trim() || waiting || !online) return;
    const original = text;
    setWaiting(true);
    setError('');
    try {
      await sendMessage(original);
      pinned.current = true;
      if (history.current) history.current.scrollTop = history.current.scrollHeight;
      setText((current) => current === original ? '' : current);
    } catch (issue) { setError(message(issue)); }
    finally { setWaiting(false); }
  }
  function insertEmoji(emoji, menu) {
    const field = textarea.current;
    if (!field) return;
    const start = field.selectionStart;
    const end = field.selectionEnd;
    const next = text.slice(0, start) + emoji + text.slice(end);
    if (next.length <= settings.messageLimit) {
      setText(next);
      requestAnimationFrame(() => field.setSelectionRange(start + emoji.length, start + emoji.length));
    }
    menu.open = false;
    field.focus();
  }
  return <aside className="chat-pane" aria-label="گفت‌وگو">
    {!embedded && <header className="chat-heading">
      <h2>گفت‌وگوی اتاق</h2>
      <button className="icon" type="button" onClick={close} aria-label="بستن چت"><ChevronDown size={19}/></button>
    </header>}
    <div className="chat-history" dir="ltr" role="log" ref={history} tabIndex={0} onScroll={(event) => {
      const area = event.currentTarget;
      pinned.current = area.scrollHeight - area.scrollTop - area.clientHeight < 70;
    }}>
      {!rows.length && <div className="chat-empty"><MessageSquare size={24}/><p>اولین پیام را شما بفرستید.</p></div>}
      {rows.map((row) => {
        const name = row.displayName || displayNames.get(row.username) || row.username;
        return <article key={row.id} className={row.username === username ? 'own' : ''}>
          <span className="member-avatar" aria-hidden="true">{initial(name)}</span>
          <div className="chat-message">
            <header><b dir="auto">{name}</b><time dateTime={new Date(row.at).toISOString()}>{timestamp.format(row.at)}</time></header>
            <p dir="auto">{row.body}</p>
          </div>
        </article>;
      })}
    </div>
    <form className="chat-form" onSubmit={submit}>
      <details className="emoji-menu">
        <summary className="icon" aria-label="ایموجی"><Smile size={22}/></summary>
        <div className="emoji-list">{emojis.map((emoji) => <button type="button" key={emoji}
          onClick={(event) => insertEmoji(emoji, event.currentTarget.closest('details'))}>{emoji}</button>)}</div>
      </details>
      <textarea ref={textarea} aria-label="متن پیام" dir={text ? 'auto' : 'rtl'}
        placeholder="پیام بنویسید…" maxLength={settings.messageLimit} rows={1} value={text}
        onChange={(event) => setText(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) void submit(event);
        }}/>
      <button type="submit" className="icon send-message" disabled={!online || waiting || !text.trim()} aria-label="ارسال پیام"><Send size={20}/></button>
      {error && <p className="error" role="status">{error}</p>}
    </form>
  </aside>;
}

function SourcePicker({ settings, dialog, tab, setTab, setSource, selectLocal, online, current }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const form = useRef(null);

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const values = new FormData(event.currentTarget);
    try {
      if (tab === 'local') {
        const file = values.get('file');
        if (!file?.size) throw new Error('invalid_source');
        if (file.size > settings.maxFileMB * 1024 * 1024) throw new Error('file_too_large');
        const format = file.name.split('.').at(-1)?.toLowerCase();
        if (!settings.formats.includes(format) || format === 'm3u8') throw new Error('invalid_format');
        const video = document.createElement('video');
        if (!(video.captureStream || video.mozCaptureStream) || typeof RTCPeerConnection !== 'function') throw new Error('capture_unsupported');
        await selectLocal(file, format);
      } else {
        const title = values.get('title').trim();
        await setSource({ mode: 'online', url: values.get('url'), format: values.get('format'), ...(title ? { title } : {}) });
      }
      dialog.current.close();
    } catch (issue) {
      setError(issue.message === 'capture_unsupported' ? 'با این مرورگر می‌توانید فیلم دریافت کنید. برای فرستادن فایل، Chrome یا Edge به‌روز را امتحان کنید.' : message(issue));
    } finally { setBusy(false); }
  }

  return <dialog className="source-dialog" dir="rtl" ref={dialog} onClose={() => { setError(''); form.current?.reset(); }}>
    <header className="dialog-heading"><h2>انتخاب فیلم</h2><button type="button" className="icon" onClick={() => dialog.current.close()} aria-label="بستن"><X /></button></header>
    <div className="segments">
      <button type="button" className="quiet" aria-pressed={tab === 'online'} onClick={() => { setTab('online'); setError(''); }}><Link size={16}/> لینک مستقیم</button>
      <button type="button" className="quiet" aria-pressed={tab === 'local'} onClick={() => { setTab('local'); setError(''); }}><FileVideo size={16}/> فایل دستگاه</button>
    </div>
    <form onSubmit={submit} ref={form} className="form-grid">
      {tab === 'local' ? <>
        <label>فایل ویدئو<input name="file" type="file" required accept={settings.formats.filter((format) => format !== 'm3u8').map((format) => '.' + format).join(',')}/></label>
        <p className="muted">مرورگر شما تصویر و صدا را برای اعضا می‌فرستد. تا پایان تماشا در اتاق بمانید.</p>
      </> : <>
        <label>لینک مستقیم ویدئو<input name="url" type="url" dir="ltr" maxLength={2048} required placeholder="https://example.com/movie.mp4"/></label>
        <details className="source-options">
          <summary>عنوان و قالب <ChevronDown size={15}/></summary>
          <div className="form-split">
            <label>عنوان فیلم <span className="muted">(اختیاری)</span><input name="title" maxLength={100}/></label>
            <label>قالب<select name="format" defaultValue="auto"><option value="auto">خودکار</option>{settings.formats.map((format) => <option key={format} value={format}>{format.toUpperCase()}</option>)}</select></label>
          </div>
        </details>
      </>}
      <div className="source-actions"><button type="submit" className="primary" disabled={!online || busy}>نمایش در اتاق</button>
        {current && <button className="quiet" type="button" disabled={!online || busy} onClick={async () => {
          try { await setSource({ mode: 'clear' }); dialog.current.close(); }
          catch (issue) { setError(message(issue)); }
        }}>پاک‌کردن پرده</button>}
      </div>
      {error && <p className="error" role="status">{error}</p>}
    </form>
  </dialog>;
}

function initial(name) { return Array.from(name?.trim() || '؟')[0].toUpperCase(); }

const mobileViews = [['movie', 'فیلم', Play], ['chat', 'چت', MessageSquare], ['voice', 'تماس', Headphones], ['queue', 'صف', ListVideo], ['details', 'جزئیات', Info]];
function MobileNavigation({ view, change, chatEnabled }) {
  return <nav className="mobile-navigation" aria-label="بخش‌های اتاق">
    {mobileViews.filter(([key]) => key !== 'chat' || chatEnabled).map(([key, label, Icon]) =>
      <button key={key} type="button" aria-pressed={view === key} onClick={() => change(key)}><Icon size={18}/>{label}</button>
    )}
  </nav>;
}

export function Room({ user, settings, onSettings, onSessionLost, accountTools, leaveRoom }) {
  const channel = useRoomSocket(onSettings, onSessionLost);
  const { socket, state, online, connection, people, chat, offset } = channel;
  const voiceCall = useVoice(socket);
  const audioOutput = useRef(null);
  const [voiceMuted, setVoiceMuted] = useState(false);
  const [voiceBlocked, setVoiceBlocked] = useState(false);
  const playbackAttempt = useRef(0);
  const playVoiceAudio = useCallback(async (unmute = false) => {
    const attempt = ++playbackAttempt.current;
    const outputs = [...(audioOutput.current?.querySelectorAll('audio') || [])];
    const results = await Promise.allSettled(outputs.map((audio) => {
      if (unmute === true) audio.muted = false;
      return audio.play();
    }));
    if (attempt === playbackAttempt.current) {
      setVoiceBlocked(results.some(({ status }, i) => status === 'rejected' && outputs[i].isConnected && outputs[i].paused));
    }
  }, []);
  useEffect(() => {
    if (!voiceCall.joined || voiceMuted || !voiceCall.audio.length) {
      ++playbackAttempt.current;
      setVoiceBlocked(false);
      return;
    }
    // A user gesture can unlock remote audio after the browser suspended media.
    function recover() {
      const outputs = audioOutput.current?.querySelectorAll('audio') ?? [];
      if (voiceBlocked || Array.from(outputs).some((audio) => audio.paused)) void playVoiceAudio();
    }
    document.addEventListener('click', recover, true);
    document.addEventListener('keydown', recover, true);
    return () => {
      document.removeEventListener('click', recover, true);
      document.removeEventListener('keydown', recover, true);
    };
  }, [voiceCall.joined, voiceCall.audio, voiceMuted, voiceBlocked, playVoiceAudio]);
  const voice = {
    ...voiceCall, muted: voiceMuted, blocked: voiceBlocked, playAudio: playVoiceAudio,
    toggleOutput: () => {
      if (!voiceCall.joined && !voiceCall.resuming) {
        voiceCall.join();
        return;
      }
      setVoiceMuted(!voiceMuted);
      if (voiceMuted) void playVoiceAudio(true);
    }
  };
  useEffect(() => {
    if (voiceCall.joined || voiceCall.resuming) return;
    setVoiceMuted(false);
    setVoiceBlocked(false);
  }, [voiceCall.joined, voiceCall.resuming]);
  const [local, setLocal] = useState(null);
  const [provider, setProvider] = useState(null);
  const sourceID = useRef(null);
  const setVideo = useCallback((id, element) => {
    if (sourceID.current !== id) return;
    setProvider((old) => old?.id === id && old.element === element ? old : { id, element });
  }, []);
  const [warn, setWarn] = useState('');
  const compact = useCompactRoom();
  useRoomViewport();
  useEffect(() => {
    function dismiss(event) {
      if (event.type === 'keydown' && event.key !== 'Escape') return;
      for (const menu of document.querySelectorAll('.room-options[open], .film-info[open], .emoji-menu[open]')) {
        if (event.type === 'pointerdown' && menu.contains(event.target)) continue;
        menu.open = false;
        if (event.type === 'keydown') menu.querySelector('summary')?.focus();
      }
    }
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', dismiss);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', dismiss);
    };
  }, []);
  const [chatPreference, setChatPreference] = useState(() => {
    const saved = localPreference('chat');
    return saved === null ? null : saved === 'true';
  });
  const [mobileView, setMobileView] = useState('movie');
  const [immersive, setImmersive] = useState(false);
  const [sideView, setSideView] = useState('chat');
  const [readThrough, setReadThrough] = useState(0);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [retryURL, setRetryURL] = useState(null);
  const [catalogStart, setCatalogStart] = useState(null);
  const discovery = useDiscovery(catalogOpen || (online && Boolean(state) && !state.source));
  const [syncRequest, setSyncRequest] = useState(0);
  const catalogDialog = useRef(null);
  const [copyState, setCopyState] = useState('');
  const [sourceTab, setSourceTab] = useState('online');
  const sheet = useRef(null);
  const showSheet = immersive && mobileView !== 'movie' && (mobileView !== 'chat' || settings.chatEnabled);
  useEffect(() => {
    const element = sheet.current;
    if (!element) return;
    if (showSheet && !element.open) element.showModal();
    else if (!showSheet && element.open) element.close();
  }, [showSheet]);
  useEffect(() => { if (!immersive) setMobileView('movie'); }, [immersive]);
  const dialog = useRef(null);
  const chatToggle = useRef(null);
  const source = state?.source;
  sourceID.current = source?.id;
  useEffect(() => { setWarn(''); }, [source?.id]);
  const video = provider?.id === source?.id ? provider?.element : null;
  const [historyOpen, setHistoryOpen] = useState(false);
  useProgress(socket, video, source, state?.playback, online);
  const [download] = useState(()=>readout());
  useEffect(()=>monitorDownload(video,source,download),[video,source?.id,download]);
  const indicators = <Connection ping={channel.ping} download={download} online={online} connection={connection}
    video={video} source={source} playback={state?.playback} offset={offset} estimate={estimate} immersive={immersive}/>;
  const display = useDisplay(socket,source,online);
  const isHost = Boolean(display.stream || (local && source?.id === local.id));
  const sharing = source?.mode === 'screen';
  const { remote, streamStatus, retryStream } = useStream(socket, source, state?.hostAvailable, isHost, video, online, display.stream);
  const showQueue = sideView === 'queue';
  const showChat = sideView === 'chat' && settings.chatEnabled && (chatPreference ?? settings.chatVisible);
  const lastMessage = chat.at(-1)?.id || 0;
  useEffect(() => {
    if ((!immersive && showChat && !catalogOpen) || mobileView === 'chat' || !lastMessage || readThrough > lastMessage) {
      setReadThrough(lastMessage);
    }
  }, [immersive, mobileView, showChat, lastMessage, readThrough, catalogOpen]);
  const unread = chat.some(({ id, username }) => id > readThrough && username !== user.username);
  const queue = state?.queue || [];
  useEffect(() => {
    if (!copyState) return;
    const timer = setTimeout(() => setCopyState(''), 2600);
    return () => clearTimeout(timer);
  }, [copyState]);
  const roomTitle = settings.name || 'Cinema';
  useEffect(() => {
    if (!local) return;
    return () => URL.revokeObjectURL(local.url);
  }, [local]);
  useEffect(() => {
    if (local && state && source?.id !== local.id) setLocal(null);
  }, [source?.id]);
  function toggleChat(value) {
    setChatPreference(value);
    localPreference('chat', String(value));
    if (value) setSideView('chat');
    if (!value) chatToggle.current?.focus();
  }
  function openSource(mode) {
    setSourceTab(mode === 'local' ? 'local' : 'online');
    if (sheet.current?.open) {
      sheet.current.close();
      setMobileView('movie');
    }
    if (mode === 'screen') return display.open();
    dialog.current.showModal();
  }
  function openCatalog(retry = false, start = null) {
    setCatalogStart(start);
    setRetryURL(retry === true ? source?.url : null);
    if (sheet.current?.open) {
      sheet.current.close();
      setMobileView('movie');
    }
    setCatalogOpen(true);
    catalogDialog.current.showModal();
    if (!compact && !start?.item && retry !== true) catalogDialog.current.querySelector('input[type="search"]')?.focus({ preventScroll: true });
  }
  async function chooseCatalog(source, enqueue) {
    if (enqueue) await send(socket, 'queue:change', { action: 'add', source });
    else if (source.url === state?.source?.url) {
      if (state.playback.paused) command('toggle', undefined, undefined, video?.duration);
      else resync();
    } else await changeSource(source);
  }
  async function changeQueue(payload) {
    setWarn('');
    if (payload.action === 'play' && payload.id === source?.queueId) {
      if (state.playback.paused) command('toggle', undefined, undefined, video?.duration);
      else resync();
      return;
    }
    try { await send(socket, 'queue:change', payload); }
    catch (issue) { setWarn(message(issue)); }
  }
  function resync() {
    if (!isHost && (sharing || source?.mode === 'local')) retryStream();
    else setSyncRequest((previous) => previous + 1);
  }
  async function copyRoomLink() {
    try {
      await navigator.clipboard.writeText(new URL(base, location.origin).href);
      setCopyState('لینک اتاق کپی شد.');
    } catch {
      setCopyState('لینک اتاق را از نوار آدرس کپی کنید.');
    }
  }
  function changeSource(payload) { return send(socket, 'playback:source', payload); }
  async function selectLocal(file, format) {
    const url = URL.createObjectURL(file);
    try {
      const { sourceId } = await changeSource({
        mode: 'local', title: file.name.slice(0, 100), format, size: file.size
      });
      setLocal({ id: sourceId, url });
    } catch (issue) {
      URL.revokeObjectURL(url);
      throw issue;
    }
  }
  function command(...args) {
    if (source && online && !sharing) channel.commands.command(source.id, ...args);
  }

  const chatProps = {
    rows: chat, settings, online, username: user.username, people,
    sendMessage: (text) => send(socket, 'chat:send', text)
  };
  const mobileNav = immersive && <MobileNavigation view="movie" change={setMobileView} chatEnabled={settings.chatEnabled}/>;
  const mobileSheet = immersive && <dialog className="mobile-room-sheet" data-view={mobileView} ref={sheet} aria-labelledby="mobile-panel-title"
    onCancel={() => setMobileView('movie')}>
    <header className="mobile-sheet-header">
      <h2 id="mobile-panel-title">{{ chat: 'گفت‌وگوی اتاق', voice: 'اعضا و تماس', queue: 'صف تماشا', details: 'جزئیات اتاق' }[mobileView] || 'اتاق'}</h2>
      <button className="icon" type="button" onClick={() => setMobileView('movie')} aria-label="بازگشت به فیلم"><X size={21}/></button>
    </header>
    {settings.chatEnabled && <div className="mobile-chat-content" hidden={mobileView !== 'chat'}>
      <Chat {...chatProps} embedded active={showSheet && mobileView === 'chat'}/>
    </div>}
    <div className="mobile-voice-content" hidden={mobileView !== 'voice'}>
      <VoicePanel voice={voice} people={people} user={user} online={online} compact displayAll/>
    </div>
    <div className="mobile-details" hidden={mobileView !== 'queue'}>
      <WatchQueue entries={queue} current={source} open={openCatalog} change={changeQueue} online={online}/>
    </div>
    <div className="mobile-details" hidden={mobileView !== 'details'}>
      <div className="room-privacy"><LockKeyhole size={15}/> اتاق خصوصی <span className={'connection' + (online ? ' online' : '')} role="status"><i/>{connection}</span></div>
      <h3 dir="auto">{source?.title || 'فیلمی انتخاب نشده'}</h3>
      {source && <p className="muted">{sharing ? 'اشتراک زندهٔ ' + source.senderName : source.mode === 'local' ? 'فایل از دستگاه ' + source.senderName : 'لینک مستقیم'}</p>}
      <div className="mobile-details-actions">
        <button type="button" className="primary" onClick={openSource}><FileVideo size={17}/>{source ? 'تغییر فیلم' : 'انتخاب فیلم'}</button>
        <button type="button" className="quiet" onClick={copyRoomLink}><Link size={17}/> کپی لینک</button>
        <InstallAction/>
        {voice.joined && <button type="button" className="quiet" onClick={voice.leave}>خروج از تماس صوتی</button>}
      </div>
      <p className="copy-feedback" role="status">{copyState}</p>
      <button className="quiet mobile-leave" type="button" onClick={leaveRoom}><DoorOpen size={17}/> خروج از اتاق</button>
      {accountTools}
    </div>
    <MobileNavigation view={mobileView} change={setMobileView} chatEnabled={settings.chatEnabled}/>
  </dialog>;

  return <section className="room cinema-layout" dir="ltr" data-compact={compact ? 'true' : 'false'}>
    <header className="room-heading cinema-toolbar" dir="ltr">
      <a className="cinema-brand" aria-label="Cinema" href="/" title="بازگشت به سایت"><Play aria-hidden="true"/><strong>Cinema</strong></a>
      <bdi className="room-name">{roomTitle}</bdi>
      {!immersive && indicators}
      <div className="room-header-actions">
        {display.stream ? <button className="display-trigger is-sharing" type="button" onClick={display.stop}
          aria-label="پایان اشتراک صفحه" title="پایان اشتراک صفحه"><ScreenShareOff size={19}/><span>پایان اشتراک</span></button>
          : !sharing && (display.supported || !compact) && <button className="display-trigger" type="button" onClick={display.open}
            disabled={!online} aria-label="اشتراک صفحه" aria-haspopup="dialog" title="اشتراک صفحه"><MonitorUp size={19}/><span>اشتراک صفحه</span></button>}
        <button className="open-history" type="button" onClick={()=>setHistoryOpen(true)}
          title="تاریخچهٔ تماشا" aria-label="تاریخچهٔ تماشا" aria-haspopup="dialog">
          <History size={20}/><span>تاریخچه</span>
        </button>
        {source ? <button className="toolbar-add" type="button" onClick={openCatalog} title="تغییر فیلم" aria-label="تغییر فیلم">
          <Search size={19}/><span>تغییر فیلم</span>
        </button> : <button className="toolbar-add invite" type="button" onClick={copyRoomLink} title="کپی لینک دعوت" aria-label="کپی لینک دعوت">
          <UserPlus size={19}/><span>دعوت به اتاق</span>
        </button>}
        <details className="room-options">
          <summary className="icon toolbar-profile" title="حساب و گزینه‌های اتاق" aria-label="حساب و گزینه‌های اتاق">
            <span className="member-avatar" aria-hidden="true">{initial(user.displayName || user.username)}</span><ChevronDown size={16}/>
          </summary>
          <div className="room-menu-panel" dir="rtl">
            <strong><bdi>{roomTitle}</bdi></strong>
            <button className="quiet" type="button" onClick={(event) => {
              event.currentTarget.closest('details').open = false;
              openSource();
            }}><FileVideo size={17}/> انتخاب فایل یا لینک</button>
            <button className="quiet" type="button" onClick={(event) => {
              event.currentTarget.closest('details').open = false;
              void copyRoomLink();
            }}><Link size={17}/> کپی لینک دعوت</button>
            <InstallAction/>
            {voice.joined && <button className="quiet" type="button" onClick={(event) => {
              event.currentTarget.closest('details').open = false;
              voice.leave();
            }}>خروج از تماس صوتی</button>}
            <button className="quiet" type="button" onClick={leaveRoom}><DoorOpen size={17}/> خروج از اتاق</button>
            {accountTools}
          </div>
        </details>
      </div>
      {copyState && <p className="copy-feedback room-copy-feedback" role="status">{copyState}</p>}
    </header>
    {historyOpen && <HistoryDialog socket={socket} current={source} close={()=>setHistoryOpen(false)}/>}
    <div className="cinema-main">
      <Player display={display} socket={socket} state={state} online={online} offset={offset} isHost={isHost} localURL={local?.url}
        remote={remote} streamStatus={streamStatus} retryStream={retryStream} command={command} preview={channel.preview}
        video={video} setVideo={setVideo}
        openCatalog={openCatalog} immersive={immersive} onImmersive={setImmersive} syncRequest={syncRequest}
        marquee={<Marquee canShare={display.supported} discovery={discovery} browse={openCatalog} manual={openSource}/>}
        catalog={<CatalogDialog discovery={discovery} start={catalogStart} dialog={catalogDialog} retryURL={retryURL} active={catalogOpen} onClose={() => setCatalogOpen(false)}
          onSelect={chooseCatalog} manual={openSource}/>}
        compact={compact} indicators={immersive && indicators} mobileNav={mobileNav} mobileSheet={mobileSheet} voice={voice}
        voiceOutput={<VoiceOutput channels={voiceCall.audio} muted={voiceMuted} output={audioOutput} blocked={setVoiceBlocked}/>}
        sourcePicker={<SourcePicker current={source} settings={settings} dialog={dialog} tab={sourceTab} setTab={setSourceTab}
          online={online} setSource={changeSource} selectLocal={selectLocal}/>}/>
      {(warn || channel.playbackError) && <p className="error command-error" role="status">{warn || channel.playbackError}</p>}
      {source && <footer className="film-summary" dir="rtl">
        <Poster src={source.details?.poster} className="film-mark"/>
        <div className="film-caption"><h2>
          {sharing ? <strong>اشتراک صفحه</strong> : <button type="button" onClick={() => openCatalog(true)} title="قسمت‌ها و نسخه‌های پخش" aria-label={'انتخاب قسمت یا نسخه، ' + source.title}>
            <bdi>{source.title}</bdi><ChevronDown size={16}/>
          </button>}</h2>
          <p dir="auto">{[source.details?.year, ...(source.details?.genres || []).map(genre), duration(source.details?.duration),
            sharing ? source.senderName + (source.audio ? ' · همراه صدا' : ' · بدون صدا') : source.mode === 'local' ? source.senderName : !source.details?.year ? source.format.toUpperCase() : ''].filter(Boolean).join(' · ')}</p>
        </div>
        {sharing ? <div className="film-actions" dir="rtl">
          {!isHost && <button type="button" className="quiet" onClick={resync} aria-label="اتصال دوباره" title="اتصال دوباره" disabled={!online}><RefreshCw size={17}/><span>اتصال دوباره</span></button>}
        </div> : <div className="film-actions" dir="rtl">
          <button className="quiet" type="button" disabled={!online || source.mode !== 'online' || queue.some(item => item.url === source.url)}
            aria-label="افزودن به صف" title="افزودن به صف" onClick={() => changeQueue({ action: 'bookmark' })}><ListVideo size={20}/><span>افزودن به صف</span></button>
          <button className="quiet" type="button" disabled={!online} onClick={resync} aria-label="همگام‌سازی" title="همگام‌سازی"><RefreshCw size={18}/><span>همگام‌سازی</span></button>
          <details className="film-info">
            <summary className="quiet" aria-label="اطلاعات فیلم" title="اطلاعات فیلم"><Info size={19}/><span>اطلاعات فیلم</span></summary>
            <div className="room-menu-panel" dir="rtl"><bdi>{source.title}</bdi>
              {source.details?.description && <p dir="auto">{source.details.description}</p>}
              <button className="quiet" type="button" onClick={(event) => {
                event.currentTarget.closest('details').open = false;
                openCatalog();
              }}>تغییر فیلم</button>
            </div>
          </details>
        </div>}
      </footer>}
    </div>
    <aside className="chat-column" aria-label="گفت‌وگو و تماشا" dir="rtl">
      <VoicePanel voice={voice} people={people} user={user} online={online} compact dock
        displayAll={!showChat && !showQueue}/>
      <nav className="room-side-tabs" aria-label="بخش‌های اتاق">
        {settings.chatEnabled && <button ref={chatToggle} type="button" aria-pressed={showChat} aria-controls="desktop-chat"
          onClick={() => toggleChat(true)}><MessageSquare size={18}/>گفت‌وگو{unread && <i aria-label="پیام خوانده‌نشده"/>}</button>}
        <button type="button" aria-pressed={!showChat && !showQueue} onClick={() => setSideView('members')}>
          <Users size={18}/> اعضا <span>{number.format(people.length)}</span></button>
        <button type="button" aria-pressed={showQueue} onClick={() => setSideView('queue')}>
          <ListVideo size={19}/> صف{queue.length > 0 && <span>{number.format(queue.length)}</span>}</button>
      </nav>
      {settings.chatEnabled && <div className="chat-panel" id="desktop-chat" hidden={!showChat}>
        <Chat {...chatProps} close={() => toggleChat(false)} active={showChat} embedded/>
      </div>}
      {showQueue && <WatchQueue entries={queue} current={source} open={openCatalog} change={changeQueue} online={online}/>}
    </aside>
  </section>;
}
