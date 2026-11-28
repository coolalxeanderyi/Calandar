// LINE 聊天室下面的選單圖：兩頁（常用、更多），照計劃版現在的主題畫（每頁 2500×1686，LINE 規定的大小）。
// 最上面一條是主題的封面圖案和「常用｜更多」兩個分頁，按分頁 LINE 會在手機上直接換頁（不用傳訊息、不算則數）；
// 下面六格按下去送出的字在 js/linebot.js 的 MENU（常用）和 MENU_MORE（更多），跟這裡畫的順序一樣。
// 在「設定 → LINE 機器人」按一下就裝到 LINE 上（Apps Script 幫你上傳）；之後換了主題，lineui.js 會自動重畫換上去。
import { MENU, MENU_MORE } from './linebot.js';
import { themeVars, getTheme, tintFor } from './themes.js';
import { coverSVG } from './covers.js';
import { mascot } from './mascot.js';
import { lookKey, lineDark } from './lineflex.js';
import { store } from './store.js';

export const MENU_W = 2500;
export const MENU_H = 1686;
export const MENU_TAB = 250; // 最上面分頁那一條的高度（Apps Script 的 MENU_TAB 也是 250）
// 上傳的圖：畫好之後縮成 1200×810（LINE 選單也收這個大小，照比例放大），檔案小很多，LINE 換頁比較快
export const UPLOAD_W = 1200;
export const UPLOAD_H = 810;
// 選單的圖改了（例如這次縮小）就加一：已經裝好的選單，網站會自動重新上傳一次
export const MENU_ART = 2;
export const menuKey = (settings) => `${lookKey(settings)}|m${MENU_ART}`;
export const MENU_PAGES = [
  { id: 'a', label: '常用', items: MENU },
  { id: 'b', label: '更多', items: MENU_MORE },
];
const SUB = {
  today: '看今天要做什麼',
  tomorrow: '先看明天的安排',
  money: '一題一題幫你記',
  event: '排進行事曆',
  task: '打勾或新增',
  shop: '要買什麼',
  classes: '一週的課',
  week: '每天排了什麼',
  spend: '收支和預算',
  days: '倒數和提醒',
  search: '找任務、記帳、朋友',
  help: '可以怎麼用',
};
// 這兩格用小日曆當圖示，其他用表情符號
const PET = { today: 'wave', help: 'smile' };
const SEED = 20261128; // 封面圖案固定用同一組亂數（跟卡片的橫幅一樣）
const EMOJI_FONT = '"Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif';

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// 上面兩個角是圓的（分頁的形狀）
function tabShape(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x, y + h);
  ctx.lineTo(x, y + r);
  ctx.arcTo(x, y, x + r, y, r);
  ctx.lineTo(x + w - r, y);
  ctx.arcTo(x + w, y, x + w, y + r, r);
  ctx.lineTo(x + w, y + h);
  ctx.closePath();
}

// SVG（封面圖案、小日曆）變成可以畫在 canvas 上的圖
function svgImage(svg) {
  const src = /xmlns=/.test(svg.slice(0, 200)) ? svg : svg.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ');
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('svg'));
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(src)}`;
  });
}

async function art(s) {
  const theme = getTheme(s.palette);
  const mode = lineDark(s) ? 'dark' : 'light';
  const c = theme[mode];
  const pet = (mood) => svgImage(mascot(mood, { size: 300 }).replace(/#FF8FB1/gi, c.mascot));
  try {
    const [cover, wave, smile] = await Promise.all([
      svgImage(coverSVG(theme.cover, SEED, 'lm', { width: MENU_W, height: MENU_TAB, tint: tintFor(theme.cover, theme.id) })),
      pet('wave'),
      pet('smile'),
    ]);
    return { cover, pets: { wave, smile } };
  } catch {
    return { cover: null, pets: {} }; // 圖畫不出來：只用顏色
  }
}

async function waitFonts(font) {
  // 網站的字型可能還沒下載好：等一下（最多 2.5 秒），沒有就用系統字型
  const all = [...MENU, ...MENU_MORE].map((m) => m.label).join('') + Object.values(SUB).join('') + MENU_PAGES.map((p) => p.label).join('');
  try {
    await Promise.race([document.fonts.load(`700 120px ${font}`, all), new Promise((r) => setTimeout(r, 2500))]);
  } catch { /* 用系統字型 */ }
}

// 跟圖文卡片同一套顏色：深淺模式選「跟著系統」時用淺色（LINE 那邊不知道手機現在是不是深色）
function drawPage(page, v, font, pics, dark) {
  const canvas = document.createElement('canvas');
  canvas.width = MENU_W;
  canvas.height = MENU_H;
  const ctx = canvas.getContext('2d');

  // 下面六格的底：網站的背景色（不畫點點：點點會讓圖變大很多，LINE 換頁就要等比較久）
  ctx.fillStyle = v['--bg'];
  ctx.fillRect(0, 0, MENU_W, MENU_H);

  // 最上面：主題的封面圖案（深色模式暗一點，跟卡片的橫幅一樣）
  if (pics.cover) {
    ctx.drawImage(pics.cover, 0, 0, MENU_W, MENU_TAB);
    if (dark) {
      ctx.fillStyle = 'rgba(0,0,0,0.18)';
      ctx.fillRect(0, 0, MENU_W, MENU_TAB);
    }
  } else {
    ctx.fillStyle = v['--accent-soft'];
    ctx.fillRect(0, 0, MENU_W, MENU_TAB);
  }

  // 兩個分頁：現在這頁像筆記本的分頁接著下面，另一頁是一顆按鈕
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  MENU_PAGES.forEach((p, i) => {
    const x0 = i * (MENU_W / 2);
    const cx = x0 + MENU_W / 4;
    if (p.id === page.id) {
      tabShape(ctx, x0 + 70, 54, MENU_W / 2 - 140, MENU_TAB - 54 + 2, 64);
      ctx.fillStyle = v['--bg'];
      ctx.fill();
      ctx.fillStyle = v['--accent'];
      roundRect(ctx, cx - 70, 82, 140, 16, 8);
      ctx.fill();
      ctx.font = `700 112px ${font}`;
      ctx.fillStyle = v['--ink'];
      ctx.fillText(p.label, cx, 168);
    } else {
      roundRect(ctx, x0 + 150, 66, MENU_W / 2 - 300, 132, 66);
      ctx.globalAlpha = 0.9;
      ctx.fillStyle = v['--paper'];
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.lineWidth = 6;
      ctx.strokeStyle = v['--line'];
      ctx.stroke();
      ctx.font = `700 96px ${font}`;
      ctx.fillStyle = v['--ink-2'];
      ctx.fillText(p.label, cx, 134);
    }
  });

  // 六格
  const rowH = (MENU_H - MENU_TAB) / 2;
  const tapes = [v['--tape-1'], v['--tape-2'], v['--tape-3'], v['--tape-4']];
  page.items.forEach((item, i) => {
    const col = i % 3;
    const row = Math.floor(i / 3);
    const x0 = Math.round((col * MENU_W) / 3);
    const x1 = Math.round(((col + 1) * MENU_W) / 3);
    const pad = 32;
    const x = x0 + pad;
    const y = MENU_TAB + row * rowH + 40;
    const w = x1 - x0 - pad * 2;
    const h = rowH - 40 - 52;
    const cx = x + w / 2;

    // 像貼在筆記本上的卡片：下面一條陰影、紙、外框
    roundRect(ctx, x, y + 16, w, h, 64);
    ctx.fillStyle = v['--line'];
    ctx.fill();
    roundRect(ctx, x, y, w, h, 64);
    ctx.fillStyle = v['--paper'];
    ctx.fill();
    ctx.lineWidth = 8;
    ctx.strokeStyle = v['--line'];
    ctx.stroke();

    // 上緣的紙膠帶
    ctx.save();
    ctx.translate(cx, y + 4);
    ctx.rotate(((i % 2 ? 3 : -3) * Math.PI) / 180);
    ctx.globalAlpha = 0.92;
    ctx.fillStyle = tapes[(i + (page.id === 'b' ? 2 : 0)) % tapes.length];
    ctx.fillRect(-140, -30, 280, 60);
    ctx.restore();

    // 圖示：小日曆或表情符號
    const iy = y + 215;
    ctx.beginPath();
    ctx.arc(cx, iy, 138, 0, Math.PI * 2);
    ctx.fillStyle = v['--accent-soft'];
    ctx.fill();
    const pet = PET[item.key] && pics.pets[PET[item.key]];
    if (pet) {
      ctx.drawImage(pet, cx - 128, iy - 136, 256, 256);
    } else {
      ctx.fillStyle = v['--ink'];
      ctx.font = `150px ${EMOJI_FONT}`;
      ctx.fillText(item.emoji, cx, iy + 10);
    }

    // 名稱（太長就縮小到放得下）
    let size = 112;
    ctx.font = `700 ${size}px ${font}`;
    while (ctx.measureText(item.label).width > w - 150 && size > 60) {
      size -= 4;
      ctx.font = `700 ${size}px ${font}`;
    }
    ctx.fillStyle = v['--ink'];
    ctx.fillText(item.label, cx, y + 452);
    let small = 56;
    ctx.font = `${small}px ${font}`;
    while (ctx.measureText(SUB[item.key] || '').width > w - 80 && small > 40) {
      small -= 2;
      ctx.font = `${small}px ${font}`;
    }
    ctx.fillStyle = v['--ink-3'];
    ctx.fillText(SUB[item.key] || '', cx, y + 548);
  });
  return canvas;
}

// 兩頁都畫好（canvas）
export async function drawMenus() {
  const s = store.state.settings;
  const dark = lineDark(s);
  const v = themeVars(s.palette, dark ? 'dark' : 'light');
  const font = getComputedStyle(document.documentElement).getPropertyValue('--font').trim() || 'sans-serif';
  const [pics] = await Promise.all([art(s), waitFonts(font)]);
  return MENU_PAGES.map((p) => drawPage(p, v, font, pics, dark));
}

// 縮小（用瀏覽器最好的縮圖方式，字才不會糊）
function shrink(canvas, w, h) {
  const small = document.createElement('canvas');
  small.width = w;
  small.height = h;
  const ctx = small.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(canvas, 0, 0, w, h);
  return small;
}

// 上傳用：JPEG，每張不超過 1 MB（LINE 的限制）
function jpeg(canvas, qualities) {
  for (const q of qualities) {
    const url = canvas.toDataURL('image/jpeg', q);
    if (url.length * 0.75 < 950_000) return url;
  }
  throw Object.assign(new Error('選單的圖太大了'), { code: 'bad-image' });
}

// 平常上傳 1200×810 的小圖（每張大約 100 KB）；big：LINE 不收小圖的話，改用原本 2500×1686 的大小
export async function menuImages({ big = false } = {}) {
  const pack = (canvases) => {
    const [a, b] = big ? canvases : canvases.map((c) => shrink(c, UPLOAD_W, UPLOAD_H));
    const qs = big ? [0.8, 0.72, 0.6] : [0.86, 0.8, 0.72];
    return { image: jpeg(a, qs), image2: jpeg(b, qs) };
  };
  try {
    return pack(await drawMenus());
  } catch (err) {
    if (err.code === 'bad-image') throw err;
    // 有的瀏覽器不讓把畫了 SVG 的圖存下來：改成只用顏色畫
    return pack(await drawPlain());
  }
}

async function drawPlain() {
  const s = store.state.settings;
  const dark = lineDark(s);
  const v = themeVars(s.palette, dark ? 'dark' : 'light');
  const font = getComputedStyle(document.documentElement).getPropertyValue('--font').trim() || 'sans-serif';
  return MENU_PAGES.map((p) => drawPage(p, v, font, { cover: null, pets: {} }, dark));
}

// 設定裡的小預覽（兩頁；換主題之後會重畫）
let cached = { key: '', urls: [] };
export const previewFresh = () => cached.key === lookKey(store.state.settings);
export const previewUrls = () => cached.urls;
const previews = (canvases) => canvases.map((canvas) => shrink(canvas, 750, Math.round((750 * MENU_H) / MENU_W)).toDataURL('image/jpeg', 0.85));
export async function makePreview() {
  const key = lookKey(store.state.settings);
  if (cached.key === key) return cached.urls;
  let urls = [];
  try {
    urls = previews(await drawMenus());
  } catch {
    try {
      urls = previews(await drawPlain()); // 有的瀏覽器不讓把畫了 SVG 的圖存下來
    } catch {
      urls = [];
    }
  }
  cached = { key, urls }; // 畫不出來也記下來，不會一直重畫
  return urls;
}
