export const base = import.meta.env.BASE_URL;
export const errors = {
  screen_busy: 'یکی از اعضا در حال اشتراک صفحه است.',
  history_error: 'ذخیرهٔ تاریخچه روی سرور با مشکل روبه‌رو شد.',
  history_missing: 'این مورد دیگر در تاریخچه نیست. فهرست را دوباره بگیرید.',
  network: 'ارتباط قطع شد. دوباره امتحان کنید.',
  invalid_login: 'نام کاربری یا رمز عبور درست نیست.',
  sign_in: 'دوباره وارد حساب شوید.',
  admin_only: 'این صفحه برای مدیر اتاق در دسترس است.',
  admin_protected: 'حساب مدیر از این قسمت غیرفعال یا حذف نمی‌شود.',
  room_full: 'اتاق پر است. کمی بعد دوباره امتحان کنید.',
  try_later: 'تعداد درخواست‌ها زیاد شده. کمی بعد دوباره امتحان کنید.',
  invalid_url: 'لینک مستقیم فیلم با HTTPS وارد کنید.',
  invalid_source: 'منبع انتخاب‌شده را بررسی کنید.',
  invalid_format: 'این قالب در اتاق فعال نیست.',
  file_too_large: 'حجم فایل از حد اتاق بیشتر است.',
  invalid_message: 'طول پیام را بررسی کنید.',
  chat_disabled: 'چت اتاق غیرفعال است.',
  stale_playback: 'زمان پخش به‌روز شد. دوباره امتحان کنید.',
  host_unavailable: 'ارتباط با دستگاه فرستنده قطع است.',
  invalid_account: 'نام کاربری و رمز عبور را بررسی کنید. رمز باید حداقل ۱۲ کاراکتر و حداکثر ۷۲ بایت باشد.',
  username_taken: 'این نام کاربری قبلاً ثبت شده.',
  user_missing: 'این حساب پیدا نشد.',
  invalid_settings: 'مقادیر تنظیمات را بررسی کنید.',
  invalid_search: 'عبارت جست‌وجو را بررسی کنید.',
  catalog_unavailable: 'این منبع فعلاً پاسخ نمی‌دهد.',
  subtitles_unavailable: 'این نسخهٔ زیرنویس فعلاً در دسترس نیست.',
  queue_missing: 'این مورد از صف برداشته شده.',
  queue_duplicate: 'این فیلم در صف هست.',
  queue_full: 'صف تماشا پر شده.'
};
export const message = (error) => errors[error?.message || error] || 'عملیات انجام نشد. دوباره امتحان کنید.';
export async function api(endpoint, method = 'GET', body = undefined, signal = undefined) {
  let response;
  if ((endpoint.startsWith('catalog/') || endpoint.startsWith('subtitles/')) && AbortSignal.timeout && AbortSignal.any) {
    const deadline = AbortSignal.timeout(endpoint.startsWith('catalog/play/') ? 26000 : 13000);
    signal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  }
  try {
    response = await fetch(base + 'api/' + endpoint, method === 'GET'
      ? { cache: 'no-store', signal }
      : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  } catch {
    throw new Error('network');
  }
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) throw new Error(result?.error || 'network');
  return result;
}
export function localPreference(key, value) {
  try {
    if (value !== undefined) localStorage.setItem('watch:' + key, value);
    return localStorage.getItem('watch:' + key);
  } catch { return null; }
}
export const number = new Intl.NumberFormat('fa-IR');
export function makeTab() {
  const ID = crypto.getRandomValues(new Uint8Array(16));
  ID[6] = 0x40 | (ID[6] & 15);
  ID[8] = 0x80 | (ID[8] & 63);
  const bytes = Array.from(ID, (item) => item.toString(16).padStart(2, '0')).join('');
  return bytes.replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5');
}
