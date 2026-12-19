import React, { lazy, Suspense, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowLeft, ChevronLeft, Clapperboard, Eye, EyeOff, LockKeyhole, LogOut, Moon, Play, UserRound, Settings2, Sun } from 'lucide-react';
import { api, base, localPreference, message } from './service.js';
import { InstallAction, registerCinema } from './install.jsx';
const Admin = lazy(() => import('./admin.jsx').then((module) => ({ default: module.Admin })));
const Room = lazy(() => import('./room.jsx').then((module) => ({ default: module.Room })));
import './style.css';
import './entry.css';
import './screen.css';
import './room.css';
import './catalog.css';
import './captions.css';
import './install.css';
import './connection.css';

const adminRoute = location.pathname.replace(/\/$/, '') === base + 'admin';
const presenceKey = 'watch:room-presence';

function App() {
  const [session, setSession] = useState(null);
  const [problem, setProblem] = useState('');
  const [theme, setTheme] = useState(() => localPreference('theme') || 'dark');
  const [busy, setBusy] = useState(false);
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [present, setPresent] = useState(() => {
    try { return sessionStorage.getItem(presenceKey) !== 'away'; }
    catch { return true; }
  });
  const user = session?.user;
  const name = session?.settings?.name || 'تماشای جمعی';
  const roomOpen = user && !adminRoute && present;
  const lobbyOpen = user && !adminRoute && !present;

  function changePresence(active) {
    setPresent(active);
    try { sessionStorage.setItem(presenceKey, active ? 'present' : 'away'); }
    catch { /* The room can still be left when browser storage is unavailable. */ }
  }

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]').content = theme === 'dark' ? (roomOpen ? '#101114' : '#09161d') : '#f2f6f5';
    localPreference('theme', theme);
  }, [theme, roomOpen]);
  useEffect(() => {
    document.title = name;
  }, [name]);
  async function load() {
    setProblem('');
    try { setSession(await api('session')); }
    catch (error) { setProblem(message(error)); }
  }
  useEffect(() => { void load(); }, []);

  async function login(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setProblem('');
    try {
      const result = await api('login', 'POST', Object.fromEntries(form));
      changePresence(true);
      setSession((current) => ({ ...current, user: result.user }));
      setPasswordVisible(false);
    } catch (error) {
      setProblem(message(error));
    } finally { setBusy(false); }
  }
  async function logout() {
    setBusy(true);
    setProblem('');
    try {
      await api('logout', 'POST');
      setSession((current) => ({ ...current, user: null }));
    } catch (error) {
      setProblem(message(error));
    } finally { setBusy(false); }
  }
  const onSettings = (settings) => setSession((current) => ({ ...current, settings }));

  const themeLabel = theme === 'dark' ? 'حالت روشن' : 'حالت تاریک';
  const themeButton = <button className="icon" type="button" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
    aria-label={themeLabel} title={themeLabel}>{theme === 'dark' ? <Sun /> : <Moon />}</button>;
  const accountTools = <div className="nav-actions">
    {user?.role === 'admin' && <a className="icon nav-link" href={adminRoute ? base : base + 'admin'}
      title={adminRoute ? 'اتاق تماشا' : 'پنل مدیریت'} aria-label={adminRoute ? 'اتاق تماشا' : 'پنل مدیریت'}>{adminRoute ? <ChevronLeft /> : <Settings2 />}</a>}
    {themeButton}
    {user && <button className="icon logout" type="button" disabled={busy} onClick={logout}
      title="خروج" aria-label="خروج"><LogOut size={17} /></button>}
  </div>;

  return <>
    {user && adminRoute && <header className="top">
      <div className="site-width flex items-center justify-between gap-3">
        <a className="brand" href={base}><span><Clapperboard size={20}/></span>{name}</a>
        {accountTools}
      </div>
    </header>}
    <main className={roomOpen ? 'site-width watch-page' : user && adminRoute ? 'site-width' : 'site-width entry-page'}>
      {user && problem && <p className="error global-error" role="status">{problem}</p>}
      {!roomOpen && !(user && adminRoute) && <>
        <div className="entry-scene" aria-hidden="true"/>
        <header className="entry-header" dir="ltr">
          <a className="cinema-brand" href="/" aria-label="بازگشت به سایت"><Play/><strong>Cinema</strong></a>
          {user ? accountTools : <div className="nav-actions">
            {!adminRoute && <InstallAction/>}
            {themeButton}
          </div>}
        </header>
      </>}
      {!session && <section className="login-wrap"><div className="login-box">
        <p role="status">{problem || 'در حال اتصال به اتاق…'}</p>
        {problem && <button className="quiet" type="button" onClick={load}>تلاش دوباره</button>}
      </div></section>}
      {session && !user && <section className="login-wrap"><div className="login-box">
        <div className="login-top"><Clapperboard size={20}/><bdi>{name}</bdi></div>
        <h1>{adminRoute ? 'ورود به مدیریت' : 'ورود به اتاق'}</h1>
        {!adminRoute && <p className="login-hint">با هم فیلم ببینید و حین تماشا گپ بزنید.</p>}
        <form className="form-grid" onSubmit={login}>
          <div>
            <label htmlFor="room-username">نام کاربری</label>
            <div className="login-field">
              <UserRound aria-hidden="true"/>
              <input id="room-username" name="username" dir="ltr" autoCapitalize="none" spellCheck="false"
                enterKeyHint="next" autoComplete="username" maxLength={32} required/>
            </div>
          </div>
          <div className="password-field">
            <label htmlFor="room-password">رمز عبور</label>
            <div className="login-field password-input">
              <LockKeyhole aria-hidden="true"/>
              <input id="room-password" name="password" dir="ltr" type={passwordVisible ? 'text' : 'password'} autoComplete="current-password" maxLength={128} required/>
              <button type="button" className="icon" onClick={() => setPasswordVisible(!passwordVisible)}
                aria-label={passwordVisible ? 'پنهان کردن رمز' : 'نمایش رمز'}>{passwordVisible ? <EyeOff/> : <Eye/>}</button>
            </div>
          </div>
          <button className="primary" type="submit" disabled={busy}>{busy ? 'در حال ورود…' : 'ورود'} <ArrowLeft size={20}/></button>
          {problem && <p className="error" role="status">{problem}</p>}
        </form>
      </div></section>}
      {lobbyOpen && <section className="login-wrap"><div className="login-box room-lobby">
        <div className="login-top"><Clapperboard size={20}/><bdi>{name}</bdi></div>
        <h1>از اتاق خارج شدید</h1>
        <p>با خروج آخرین نفر، چت، فیلم و وضعیت پخش اتاق پاک می‌شوند.</p>
        <button className="primary" type="button" onClick={() => changePresence(true)}>بازگشت به اتاق <ArrowLeft size={17}/></button>
        <InstallAction/>
      </div></section>}
      <Suspense fallback={<p className="status-text" role="status">در حال بارگذاری…</p>}>
      {user && adminRoute && (user.role === 'admin'
        ? <Admin user={user} onSessionLost={load}/>
        : <section className="login-wrap"><div className="login-box"><h1>پنل مدیریت</h1><p>{message('admin_only')}</p><a className="quiet" href={base}>بازگشت به اتاق</a></div></section>)}
      {roomOpen && <Room user={user} settings={session.settings} onSettings={onSettings} onSessionLost={load}
        accountTools={accountTools} leaveRoom={() => changePresence(false)}/>}
      </Suspense>
    </main>
  </>;
}

createRoot(document.getElementById('root')).render(<App/>);
if (!adminRoute && import.meta.env.PROD) registerCinema();
