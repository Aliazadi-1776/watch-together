import React, { useEffect, useRef, useState } from 'react';
import { Activity, CirclePlus, Pencil, Settings2, Trash2, Users, X } from 'lucide-react';
import { api, message, number } from './service.js';

const date = new Intl.DateTimeFormat('fa-IR', { dateStyle: 'medium' });
const formats = ['mp4', 'webm', 'm3u8', 'mkv', 'mov', 'm4v'];

function Overview({ value }) {
  const values = [
    ['حساب‌ها', number.format(value.totalUsers)],
    ['افراد آنلاین', number.format(value.onlineUsers)],
    ['اتصال‌های اتاق', number.format(value.connections)],
    ['منبع فعلی', value.mode === 'local' ? 'فایل دستگاه' : value.mode === 'online' ? 'لینک مستقیم' : 'پرده خالی'],
    ['وضعیت سرویس', value.status === 'ready' ? 'فعال' : 'نامشخص']
  ];
  return <dl className="overview">{values.map(([label, count]) => <div key={label}><dt>{label}</dt><dd>{count}</dd></div>)}</dl>;
}

function UserManager({ items, user, reload, onSessionLost }) {
  const dialog = useRef(null);
  const [selected, setSelected] = useState(null);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  function open(account) {
    setError('');
    setSelected(account);
    dialog.current.showModal();
  }
  async function save(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const form = Object.fromEntries(new FormData(event.currentTarget));
    const { username, displayName, password } = form;
    const payload = { username, displayName };
    if (password || !selected) payload.password = password;
    if (selected?.role === 'member') payload.enabled = form.enabled === 'on';
    try {
      await api(selected ? 'admin/users/' + selected.id : 'admin/users', selected ? 'PATCH' : 'POST', payload);
      dialog.current.close();
      setStatus(selected ? 'حساب به‌روز شد.' : 'حساب ساخته شد.');
      if (selected?.id === user.id) void onSessionLost();
      else await reload();
    } catch (issue) { setError(message(issue)); }
    finally { setBusy(false); }
  }
  async function remove(account) {
    if (!window.confirm('حساب ' + account.username + ' حذف شود؟')) return;
    try {
      await api('admin/users/' + account.id, 'DELETE');
      setStatus('حساب حذف شد.');
      await reload();
    } catch (issue) { setStatus(message(issue)); }
  }
  return <>
    <div className="admin-section-heading"><h2>حساب‌های کاربری</h2><button className="primary" type="button" onClick={() => open(null)}><CirclePlus size={17}/>ساخت حساب</button></div>
    {status && <p className="status-text" role="status">{status}</p>}
    <ul className="account-list">
      {items.map((account) => <li key={account.id}>
        <div className="account-who"><b dir="auto">{account.displayName}</b><span dir="ltr">{account.username}</span></div>
        <span className="account-date">{date.format(new Date(account.createdAt))}</span>
        <span className="account-badge">{account.role === 'admin' ? 'مدیر' : account.enabled ? 'فعال' : 'غیرفعال'}</span>
        <div className="account-buttons">
          {(account.role !== 'admin' || account.id === user.id) && <button className="icon" type="button" aria-label={'ویرایش ' + account.username} onClick={() => open(account)}><Pencil size={17}/></button>}
          {account.role !== 'admin' && <button className="icon danger" type="button" aria-label={'حذف ' + account.username} onClick={() => void remove(account)}><Trash2 size={17}/></button>}
        </div>
      </li>)}
    </ul>
    <dialog ref={dialog} onClose={(event) => { setError(''); event.currentTarget.querySelector('form')?.reset(); }}>
      <header className="dialog-heading"><h2>{selected ? 'ویرایش حساب' : 'ساخت حساب'}</h2><button className="icon" type="button" aria-label="بستن" onClick={() => dialog.current.close()}><X/></button></header>
      <form className="form-grid" onSubmit={save} key={selected?.id || 'new'}>
        <label>نام نمایشی<input name="displayName" required maxLength={50} defaultValue={selected?.displayName || ''}/></label>
        <label>نام کاربری انگلیسی<input name="username" required minLength={3} maxLength={32} dir="ltr" defaultValue={selected?.username || ''} autoComplete="off"/></label>
        <label>{selected ? 'رمز جدید (اختیاری)' : 'رمز عبور'}<input name="password" type="password" dir="ltr" minLength={12} maxLength={72} required={!selected} autoComplete="new-password"/></label>
        {selected?.role === 'member' && <label className="check"><input name="enabled" type="checkbox" defaultChecked={selected.enabled}/> حساب فعال باشد</label>}
        <button className="primary" type="submit" disabled={busy}>{selected ? 'ذخیرهٔ تغییرات' : 'ساخت حساب'}</button>
        {error && <p className="error" role="status">{error}</p>}
      </form>
    </dialog>
  </>;
}

function Settings({ value, reload }) {
  const [status, setStatus] = useState('');
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  async function save(event) {
    event.preventDefault();
    setBusy(true);
    setStatus('');
    const entries = new FormData(event.currentTarget);
    const list = (name) => String(entries.get(name)).split(/\s+/).filter(Boolean);
    const payload = {
      name: entries.get('appName'), description: entries.get('description'),
      maxUsers: Number(entries.get('maxUsers')), maxFileMB: Number(entries.get('maxFileMB')),
      formats: entries.getAll('formats'), chatEnabled: entries.has('chatEnabled'),
      chatVisible: entries.has('chatVisible'), cleanupSeconds: Number(entries.get('cleanupSeconds')),
      messageLimit: Number(entries.get('messageLimit')), stun: list('stun'), turn: list('turn')
    };
    if (entries.has('clearSecret')) payload.turnSecret = '';
    else if (entries.get('turnSecret')) payload.turnSecret = entries.get('turnSecret');
    try {
      await api('admin/settings', 'PUT', payload);
      event.target.elements.turnSecret.value = '';
      event.target.elements.clearSecret.checked = false;
      setFailed(false);
      setStatus('تنظیمات ذخیره شد.');
      await reload();
    } catch (issue) {
      setFailed(true);
      setStatus(message(issue));
    } finally { setBusy(false); }
  }
  return <form className="form-grid settings" onSubmit={save}>
    <h2>تنظیمات اتاق</h2>
    <label>نام برنامه<input name="appName" defaultValue={value.name} maxLength={64} required/></label>
    <label>توضیحات برنامه<input name="description" defaultValue={value.description} maxLength={180}/></label>
    <div className="form-split">
      <label>حداکثر کاربران آنلاین<input name="maxUsers" type="number" defaultValue={value.maxUsers} min="2" max="24" required/></label>
      <label>حداکثر فایل محلی (مگابایت)<input name="maxFileMB" type="number" defaultValue={value.maxFileMB} min="1" max="100000" required/></label>
      <label>زمان پاک‌سازی اتاق (ثانیه)<input name="cleanupSeconds" type="number" defaultValue={value.cleanupSeconds} min="0" max="300" required/></label>
      <label>حداکثر طول پیام<input name="messageLimit" type="number" defaultValue={value.messageLimit} min="20" max="1500" required/></label>
    </div>
    <fieldset><legend>قالب‌های مجاز</legend><div className="format-options">
      {formats.map((format) => <label className="check" key={format}><input type="checkbox" name="formats" value={format} defaultChecked={value.formats.includes(format)}/>{format.toUpperCase()}</label>)}
    </div></fieldset>
    <fieldset><legend>گفت‌وگو</legend>
      <label className="check"><input name="chatEnabled" type="checkbox" defaultChecked={value.chatEnabled}/> چت فعال باشد</label>
      <label className="check"><input name="chatVisible" type="checkbox" defaultChecked={value.chatVisible}/> چت به‌طور پیش‌فرض باز باشد</label>
    </fieldset>
    <fieldset><legend>اتصال فایل دستگاه</legend>
      <label>آدرس‌های STUN<textarea name="stun" rows={2} dir="ltr" defaultValue={value.stun.join('\n')}/></label>
      <label>آدرس‌های TURN<textarea name="turn" rows={2} dir="ltr" defaultValue={value.turn.join('\n')}/></label>
      <label>کلید مشترک TURN<input name="turnSecret" type="password" dir="ltr" autoComplete="new-password" maxLength={200} placeholder={value.turnConfigured ? 'کلید قبلاً ثبت شده' : ''}/></label>
      <label className="check"><input name="clearSecret" type="checkbox"/> پاک‌کردن کلید ثبت‌شده</label>
    </fieldset>
    <button className="primary" type="submit" disabled={busy}>ذخیرهٔ تنظیمات</button>
    {status && <p className={failed ? 'error' : 'status-text'} role="status">{status}</p>}
  </form>;
}

const pages = [
  ['overview', 'نمای کلی', Activity], ['users', 'کاربران', Users], ['settings', 'تنظیمات', Settings2]
];
export function Admin({ user, onSessionLost }) {
  const [page, setPage] = useState('overview');
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  async function reload() {
    setError('');
    try {
      const value = await api('admin/' + page);
      setData({ page, value });
    } catch (issue) {
      if (issue.message === 'sign_in') void onSessionLost();
      else setError(message(issue));
    }
  }
  useEffect(() => { void reload(); }, [page]);
  return <div className="admin">
    <h1>مدیریت اتاق</h1>
    <div className="admin-grid">
      <nav className="admin-nav" aria-label="بخش‌های مدیریت">
        {pages.map(([id, label, Icon]) => <button key={id} type="button" className="quiet" aria-pressed={page === id} onClick={() => { setData(null); setPage(id); }}><Icon size={18}/>{label}</button>)}
      </nav>
      <section className="admin-content">
        {error && <p className="error" role="status">{error}</p>}
        {data?.page !== page && !error && <p role="status">در حال بارگذاری…</p>}
        {data?.page === 'overview' && page === 'overview' && <Overview value={data.value}/>}
        {data?.page === 'users' && page === 'users' && <UserManager items={data.value} user={user} reload={reload} onSessionLost={onSessionLost}/>}
        {data?.page === 'settings' && page === 'settings' && <Settings value={data.value} reload={reload}/>}
      </section>
    </div>
  </div>;
}
