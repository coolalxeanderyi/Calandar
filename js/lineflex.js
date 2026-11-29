// LINE 的圖文卡片（Flex Message）：顏色跟計劃版的主題一樣。
// 這個檔案會跟 linebot.js 一起打包進 Apps Script，不能用到瀏覽器才有的東西。
// 卡片的格式照 LINE 的規定：https://developers.line.biz/en/reference/messaging-api/#flex-message
// 只用 box、text、separator 三種元件；按鈕是有 action 的 box，這樣按鈕的字也能用主題的顏色。
import { getTheme } from './themes.js';

// 標籤和課的顏色（跟 css/style.css 的 --tag-* 一樣；改了那邊，這裡也要一起改）
export const TAG_HEX = {
  light: { blue: '#2a78d6', orange: '#eb6834', aqua: '#1baf7a', yellow: '#eda100', magenta: '#e87ba4', green: '#008300', violet: '#6250d6', red: '#e34948' },
  dark: { blue: '#3987e5', orange: '#d95926', aqua: '#199e70', yellow: '#c98500', magenta: '#d55181', green: '#0ca30c', violet: '#9085e9', red: '#e66767' },
};

// 深淺模式選「跟著系統」時，機器人不知道手機現在是不是深色模式，LINE 一律用淺色
export const lineDark = (settings) => settings?.theme === 'dark';
// 卡片和選單用的是哪一套顏色（換主題之後，這個字串會變）
export const lookKey = (settings) => `${getTheme(settings?.palette).id}|${lineDark(settings) ? 'dark' : 'light'}`;

// 卡片最上面的主題橫幅（tools/build-line-art.mjs 畫的，放在網站的 line-art 資料夾）
// 大的放在大卡片（有小日曆），細的放在小卡片；圖改了要把 ART_VERSION 加一，LINE 才會換新的
export const ART_VERSION = 1;
export const ART_SIZES = {
  big: { width: 1000, height: 350, ratio: '20:7' },
  slim: { width: 1000, height: 250, ratio: '4:1' },
};
// 網站的網址（例如 https://xxx.github.io/Calandar/）：只收 https，最後一定有 /
export function siteBase(url) {
  const m = /^(https:\/\/[a-z0-9.-]+(?::\d+)?\/[^?#\s"'<>]*)/i.exec(String(url || '').trim());
  if (!m || m[1].length > 200) return '';
  return m[1].endsWith('/') ? m[1] : m[1].replace(/[^/]*$/, '');
}

// 橫幅圖片放在哪裡：網站的網址；在自己電腦上試網站（http://localhost）時，網站上的預覽也看得到
const artBase = (site) => {
  const s = String(site || '');
  if (/^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?\//i.test(s)) return s.replace(/[?#].*$/, '').replace(/[^/]*$/, '');
  return siteBase(s);
};

export function lookOf(settings, site = '') {
  const theme = getTheme(settings?.palette);
  const dark = lineDark(settings);
  const c = dark ? theme.dark : theme.light;
  const tags = TAG_HEX[dark ? 'dark' : 'light'];
  return { ...c, dark, palette: theme.id, emoji: theme.emoji, key: lookKey(settings), site: artBase(site), tag: (id) => tags[id] || tags.blue };
}

export const artUrl = (look, size) => (look.site ? `${look.site}line-art/${look.palette}-${look.dark ? 'dark' : 'light'}-${size}.jpg?v=${ART_VERSION}` : '');
// size：big（大卡片，有小日曆）、slim（小卡片）、strip（很短的卡片：細的那張再裁短一點）
export function banner(look, size = 'big') {
  const file = size === 'strip' ? 'slim' : size;
  const url = ART_SIZES[file] ? artUrl(look, file) : '';
  return url ? { type: 'image', url, size: 'full', aspectRatio: size === 'strip' ? '6:1' : ART_SIZES[file].ratio, aspectMode: 'cover' } : null;
}

// 兩個顏色混在一起（a 佔 t，0～1），用來做淡淡的底色（不用半透明，各種手機看起來都一樣）
export function mix(a, b, t) {
  const num = (c) => {
    const m = /^#([0-9a-f]{6})$/i.exec(String(c || ''));
    return m ? parseInt(m[1], 16) : 0;
  };
  const x = num(a);
  const y = num(b);
  const ch = (s) => Math.round(((x >> s) & 255) * t + ((y >> s) & 255) * (1 - t));
  return `#${[16, 8, 0].map((s) => ch(s).toString(16).padStart(2, '0')).join('')}`;
}

const chars = (s) => [...String(s ?? '')];
export const clipText = (s, n) => {
  const c = chars(s);
  return c.length > n ? `${c.slice(0, n - 1).join('')}…` : c.join('');
};

// LINE 規定一張卡片的 JSON 最多 10 KB（中文一個字 3 bytes），留一點空間
export const MAX_BYTES = 9500;
export function byteSize(obj) {
  const s = JSON.stringify(obj);
  let n = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0);
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
  }
  return n;
}

// 東西太多時，一次比一次少列幾項，直到卡片放得下
export const FIT_STEPS = [
  { classes: 5, tasks: 6, overdue: 3, events: 4, items: 12, title: 50 },
  { classes: 4, tasks: 5, overdue: 2, events: 3, items: 9, title: 36 },
  { classes: 3, tasks: 4, overdue: 2, events: 2, items: 7, title: 28 },
  { classes: 2, tasks: 3, overdue: 1, events: 2, items: 5, title: 22 },
  { classes: 1, tasks: 2, overdue: 1, events: 1, items: 3, title: 16 },
];
export function fit(make) {
  let card = null;
  for (const lim of FIT_STEPS) {
    card = make(lim);
    if (byteSize(card) <= MAX_BYTES) return card;
  }
  return card;
}

// ---------- 元件 ----------
// LINE 不收空白的文字，空的時候放一個「—」；會很長的字才換行（wrap），短的字不用
export const text = (t, o = {}) => ({ type: 'text', text: clipText(String(t ?? '').trim() || '—', 600), ...o });
export const box = (layout, contents, o = {}) => ({ type: 'box', layout, contents: contents.filter(Boolean), ...o });
export const separator = (look, margin = 'lg') => ({ type: 'separator', margin, color: look.line });

// 按鈕的動作：送出一句話（聊天室會看到你按了什麼）、或悄悄送一段資料給機器人
const label20 = (s) => clipText(s, 20);
// 日期、時間選擇器（data 會跟著選好的日期、時間一起送回來）
export const pickAction = (label, mode, data, initial = '') => ({ type: 'datetimepicker', label: label20(label), data: String(data).slice(0, 300), mode, ...(initial ? { initial } : {}) });
export const sayAction = (label, msg = label) => ({ type: 'message', label: label20(label), text: clipText(msg, 300) });
export const postAction = (label, data, shown) => ({ type: 'postback', label: label20(label), data: String(data).slice(0, 300), displayText: clipText(shown || label, 300) });

// 大按鈕（卡片最下面）：primary 用主題色，其他用淡淡的底色
export function button(look, label, action, { primary = false } = {}) {
  return box('vertical', [text(label, { size: 'sm', weight: 'bold', align: 'center', color: primary ? look.onAccent : look.accentText })], {
    flex: 1,
    backgroundColor: primary ? look.accent : look.wash,
    borderColor: primary ? look.accentStrong : look.line,
    borderWidth: '1px',
    cornerRadius: '12px',
    paddingAll: '9px',
    action,
  });
}

// 每一列右邊的小按鈕（完成、買好了）
export function chip(look, label, action) {
  return box('vertical', [text(label, { size: 'xs', weight: 'bold', color: look.onAccent })], {
    flex: 0, backgroundColor: look.accent, cornerRadius: '14px', paddingAll: '5px', paddingStart: '12px', paddingEnd: '12px', action,
  });
}

// 分區的小標籤，像網站上的紙膠帶（alignItems 讓它只有字那麼寬）
export function tag(look, label, color, { first = false } = {}) {
  return box('vertical', [
    box('vertical', [text(label, { size: 'xs', weight: 'bold', color: look.ink })], {
      backgroundColor: color, cornerRadius: '10px', paddingAll: '3px', paddingStart: '10px', paddingEnd: '10px',
    }),
  ], { alignItems: 'flex-start', margin: first ? 'none' : 'xl' });
}

// 卡片最上面：主題橫幅（知道網站網址的話）、標題、副標題，下面可以再加幾行
// 沒有橫幅的時候，標題上面放一小段紙膠帶
export function header(look, title, sub, extra = [], { art = 'big' } = {}) {
  const img = art ? banner(look, art) : null;
  const words = box('vertical', [
    img ? null : box('vertical', [], { width: '44px', height: '8px', backgroundColor: look.tapes[0], cornerRadius: '3px' }),
    text(title, { size: 'lg', weight: 'bold', color: look.ink, margin: img ? 'none' : 'md', wrap: true, maxLines: 3 }),
    sub ? text(sub, { size: 'sm', color: look.ink2, margin: 'xs', wrap: true }) : null,
    ...extra,
  ], { paddingAll: '16px', paddingTop: img ? '12px' : '16px', paddingBottom: '14px' });
  return img ? box('vertical', [img, words], { paddingAll: '0px' }) : words;
}

// head：header() 做的標題區；沒有標題的小卡片用 art 放一條細的橫幅
export function bubble(look, { head = null, body = [], foot = [], size = 'mega', art = '' }) {
  const out = { type: 'bubble', size, styles: { body: { backgroundColor: look.paper } } };
  const strip = !head && art ? banner(look, art) : null;
  if (head || strip) {
    out.header = head || box('vertical', [strip], { paddingAll: '0px' });
    out.styles.header = { backgroundColor: look.accentSoft };
  }
  out.body = box('vertical', body.length ? body : [text('—', { size: 'xs' })], { paddingAll: '16px', paddingTop: head ? '14px' : '18px' });
  const buttons = foot.filter(Boolean);
  if (buttons.length) {
    out.footer = box('horizontal', buttons, { spacing: 'sm', paddingAll: '12px', paddingTop: 'none' });
    out.styles.footer = { backgroundColor: look.paper };
  }
  return out;
}

// ---------- 純文字的回覆也做成卡片 ----------
// 第一行是標題（粗體），其他行照順序放；「　」開頭的是補充說明（小字），空行是分段。
// label：上面的小標籤（例如一題一題問的時候「💰 記帳」）；第一行剛好就是標籤的話，就不重複
// 短的（標題加兩行以內）用很細的橫幅，長的用細的橫幅
// 拆出標題和其他行（標題前面如果已經寫了標籤，例如「💰 記帳：支出還是收入？」，就把標籤拿掉）
export function splitTitle(raw, label = '') {
  const rows = String(raw || '').replace(/\r/g, '').split('\n').map((r) => r.replace(/\s+$/, ''));
  while (rows.length && !rows[0].trim()) rows.shift();
  let title = (rows.shift() || '…').trim();
  if (label && title === label.trim() && rows.some((r) => r.trim())) {
    while (rows.length && !rows[0].trim()) rows.shift();
    title = rows.shift().trim();
  } else if (label && title.startsWith(label.trim())) {
    title = title.slice(label.trim().length).replace(/^[：:\s]+/, '') || title;
  }
  return { title, rows };
}

export function textBubble(look, raw, { label = '' } = {}) {
  const { title, rows } = splitTitle(raw, label);
  const filled = rows.filter((r) => r.trim()).length;
  const make = (max) => {
    const body = [];
    if (label) body.push(tag(look, label, look.tapes[0], { first: true }));
    body.push(text(clipText(title, 120), { size: 'md', weight: 'bold', color: look.ink, wrap: true, margin: label ? 'md' : 'none' }));
    let gap = 'sm';
    let n = 0;
    for (const r of rows) {
      if (!r.trim()) {
        gap = 'lg';
        continue;
      }
      if (n >= max) {
        body.push(note(look, '…還有更多，到計劃版上看'));
        break;
      }
      const sub = /^[　\s]/.test(r);
      body.push(text(clipText(r.trim(), 160), sub ? { size: 'xs', color: look.ink3, margin: 'xs', wrap: true } : { size: 'sm', color: look.ink2, margin: gap, wrap: true }));
      gap = 'sm';
      n++;
    }
    return bubble(look, { art: filled <= 2 ? 'strip' : 'slim', body });
  };
  for (const max of [40, 24, 14, 8, 4]) {
    const b = make(max);
    if (byteSize(b) <= MAX_BYTES) return b;
  }
  return make(2);
}

// ---------- 卡片下面的選項（預設的選擇直接放在卡片上） ----------
// items：[{ label, action, quiet }]；一排最多 3 個（剛好 4 個就排 2×2），quiet（取消）單獨一排、淡一點
export function choiceButton(look, label, action, { quiet = false } = {}) {
  return box('vertical', [text(label, { size: 'sm', weight: quiet ? 'regular' : 'bold', align: 'center', color: quiet ? look.ink3 : look.accentText })], {
    flex: 1,
    backgroundColor: quiet ? look.paper : look.wash,
    borderColor: look.line,
    borderWidth: '1px',
    cornerRadius: '12px',
    paddingAll: '8px',
    action,
  });
}
export function choiceRows(look, items) {
  const main = items.filter((x) => !x.quiet);
  const quiet = items.filter((x) => x.quiet);
  // 字比較多（超過 5 個字）就一排兩個，免得被截掉
  const per = main.length === 4 || main.some((x) => [...String(x.label)].length > 5) ? 2 : 3;
  const rows = [];
  for (let i = 0; i < main.length; i += per) {
    rows.push(box('horizontal', main.slice(i, i + per).map((x) => choiceButton(look, x.label, x.action)), { spacing: 'sm', margin: rows.length ? 'sm' : 'none' }));
  }
  if (quiet.length) rows.push(box('horizontal', quiet.map((x) => choiceButton(look, x.label, x.action, { quiet: true })), { spacing: 'sm', margin: rows.length ? 'sm' : 'none' }));
  return rows;
}
// 把選項加到卡片最下面（原本的按鈕還在，選項排在它下面）
export function withChoices(look, b, rows) {
  if (!b || !rows.length) return b;
  let first = null;
  if (b.footer) {
    const { paddingAll, paddingTop, paddingBottom, paddingStart, paddingEnd, ...row } = b.footer;
    first = row;
  }
  const all = first ? [first, ...rows.map((r, i) => (i === 0 ? { ...r, margin: 'sm' } : r))] : rows;
  return {
    ...b,
    footer: box('vertical', all, { paddingAll: '12px', paddingTop: 'none' }),
    styles: { ...(b.styles || {}), footer: { backgroundColor: look.paper } },
  };
}

// 說明卡片的一列：左邊表情符號，右邊例子（粗體）和說明（小字）
export function helpRow(look, emoji, main, sub = '') {
  return box('horizontal', [
    text(emoji, { flex: 0, size: 'sm' }),
    box('vertical', [
      text(main, { size: 'sm', weight: 'bold', color: look.ink, wrap: true }),
      sub ? text(sub, { size: 'xs', color: look.ink3, margin: 'xs', wrap: true }) : null,
    ], { flex: 1 }),
  ], { spacing: 'md', margin: 'md' });
}

// ---------- 一列一列的內容 ----------
// 任務：左邊是名稱，右邊是「完成」（做完的劃掉）
// more：「⋯」按鈕（改日期、改時間、刪除）
export function taskRow(look, title, { done = false, action = null, chipLabel = '完成', sub = '', more = null } = {}) {
  const name = text(title, { size: 'sm', color: done ? look.ink3 : look.ink, wrap: true, maxLines: 3, ...(done ? { decoration: 'line-through' } : {}) });
  const left = sub ? box('vertical', [name, text(sub, { size: 'xs', color: look.ink3, margin: 'xs' })], { flex: 1 }) : { ...name, flex: 1 };
  const right = done ? text('✓', { flex: 0, size: 'sm', weight: 'bold', color: look.accentText }) : action ? chip(look, chipLabel, action) : null;
  const dots = more && !done ? moreChip(look, more) : null;
  return box('horizontal', [left, dots, right], { spacing: 'sm', margin: 'md', alignItems: 'center' });
}
export function moreChip(look, action) {
  return box('vertical', [text('⋯', { size: 'xs', weight: 'bold', color: look.accentText, align: 'center' })], {
    flex: 0, backgroundColor: look.wash, borderColor: look.line, borderWidth: '1px', cornerRadius: '14px', paddingAll: '4px', paddingStart: '10px', paddingEnd: '10px', action,
  });
}

// 課：左邊一條課的顏色，底色是很淡的同一個顏色
export function classRow(look, color, title, sub = '') {
  const c = look.tag(color);
  return box('horizontal', [
    box('vertical', [], { width: '4px', backgroundColor: c, cornerRadius: '2px' }),
    box('vertical', [
      text(title, { size: 'sm', weight: 'bold', color: look.ink, wrap: true, maxLines: 2 }),
      sub ? text(sub, { size: 'xs', color: look.ink2, margin: 'xs' }) : null,
    ], { flex: 1, paddingStart: '10px' }),
  ], { backgroundColor: mix(c, look.paper, look.dark ? 0.24 : 0.12), cornerRadius: '8px', paddingAll: '8px', margin: 'sm' });
}

// 時間＋名稱（Google 日曆的行程、記帳明細）
export function timeRow(look, left, right, { tail = '' } = {}) {
  return box('horizontal', [
    text(left, { flex: 0, size: 'sm', weight: 'bold', color: look.accentText }),
    text(right, { flex: 1, size: 'sm', color: look.ink, wrap: true, maxLines: 2 }),
    tail ? text(tail, { flex: 0, size: 'sm', color: look.ink2, align: 'end' }) : null,
  ], { spacing: 'md', margin: 'sm' });
}

// 生日、重要日子：左邊圖示，中間名稱（下面一行小字），右邊還有幾天
export function dayRow(look, emoji, title, sub, tail) {
  return box('horizontal', [
    text(emoji, { flex: 0, size: 'md' }),
    box('vertical', [
      text(title, { size: 'sm', weight: 'bold', color: look.ink, wrap: true, maxLines: 2 }),
      sub ? text(sub, { size: 'xs', color: look.ink3, margin: 'xs', wrap: true, maxLines: 2 }) : null,
    ], { flex: 1 }),
    text(tail, { flex: 0, size: 'sm', weight: 'bold', color: look.accentText }),
  ], { spacing: 'md', margin: 'md', alignItems: 'center' });
}

// 左邊名稱、右邊數值
export function kvRow(look, k, v, { strong = false } = {}) {
  return box('horizontal', [
    text(k, { flex: 2, size: 'sm', color: look.ink3 }),
    text(v, { flex: 5, size: strong ? 'md' : 'sm', color: look.ink, align: 'end', wrap: true, ...(strong ? { weight: 'bold' } : {}) }),
  ], { margin: 'sm' });
}

export const note = (look, t, o = {}) => text(t, { size: 'xs', color: look.ink3, margin: 'md', wrap: true, ...o });
export const line = (look, t, o = {}) => text(t, { size: 'sm', color: look.ink2, margin: 'sm', wrap: true, ...o });

// 進度條（預算用了多少）
export function bar(look, pct, color) {
  const p = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
  return box('horizontal', [
    box('vertical', [], { flex: p, backgroundColor: color }),
    box('vertical', [], { flex: 100 - p }),
  ], { height: '8px', cornerRadius: '4px', backgroundColor: look.wash2, margin: 'md' });
}

// 整則訊息：卡片＋通知上看到的那一行字
export const flexMessage = (contents, alt) => ({ type: 'flex', altText: clipText(String(alt || '').replace(/\s+/g, ' ').trim() || '外接大腦', 400), contents });
