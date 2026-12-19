export const shortcuts = [
  ['تمام‌صفحه', 'F'], ['پخش و مکث', 'Space', 'K'], ['۱۰ ثانیه عقب', '←', 'J'],
  ['۱۰ ثانیه جلو', '→', 'L'], ['تنظیم صدای فیلم', '↑', '↓'], ['قطع و وصل صدای فیلم', 'M'],
  ['انتخاب زیرنویس', 'S'], ['روشن و خاموش کردن زیرنویس', 'C'],
  ['نیم ثانیه زودتر یا دیرتر شدن زیرنویس', 'G', 'H'],
  ['پرش به درصدی از فیلم', '0 – 9'], ['راهنمای کلیدها', '?']
];

export function playerKey(event) {
  const { target, key, code, altKey, metaKey, ctrlKey, shiftKey, isComposing, repeat, defaultPrevented } = event;
  if (defaultPrevented || isComposing || altKey || metaKey || ctrlKey ||
    target.isContentEditable || target.closest?.('dialog,textarea,select,input:not([type="range"]),[role="textbox"],[role="slider"],[role="combobox"]')) return;
  if (target.type === 'range' && (key.startsWith('Arrow') || !target.closest?.('.player-controls'))) return;
  if (key === '?' || key === '؟' || (shiftKey && code === 'Slash')) return repeat ? undefined : '?';
  if (shiftKey) return;
  // Use the physical key even with a Persian keyboard layout.
  const action = /^(Key[A-Z]|Digit\d)$/.test(code) ? code.at(-1) : key === ' ' ? 'Space' :
    key.length === 1 ? key.toUpperCase() : key;
  if (action === 'Space' && target.closest?.('button,a,summary,[role="button"],[role="switch"]')) return;
  if (repeat && !/^(Arrow(Left|Right|Up|Down)|J|L)$/.test(action)) return;
  if (/^(Arrow(Left|Right|Up|Down)|Space|[FGHKJLMSC0-9])$/.test(action)) return action;
}
