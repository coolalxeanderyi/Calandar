// LINE 的六格選單圖：照計劃版現在的主題顏色畫（2500×1686，LINE 規定的大小），
// 在「設定 → LINE 機器人」按一下就裝到 LINE 上（Apps Script 幫你上傳）；之後換了主題，lineui.js 會自動重畫換上去。
// 六格按下去送出的字在 js/linebot.js 的 MENU，跟這裡畫的順序一樣。
import { MENU } from './linebot.js';
import { themeVars } from './themes.js';
import { lookKey, lineDark } from './lineflex.js';
import { store } from './store.js';

export const MENU_W = 2500;
export const MENU_H = 1686;
const SUB = {
  today: '看今天要做什麼',
  tomorrow: '先看明天的安排',
  money: '一題一題幫你記',
  event: '排進行事曆',
  task: '打勾或新增',
  shop: '要買什麼',
};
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

// 跟圖文卡片同一套顏色：深淺模式選「跟著系統」時用淺色（LINE 那邊不知道手機現在是不是深色）
export async function drawMenu() {
  const s = store.state.settings;
  const v = themeVars(s.palette, lineDark(s) ? 'dark' : 'light');
  const font = getComputedStyle(document.documentElement).getPropertyValue('--font').trim() || 'sans-serif';
  // 網站的字型可能還沒下載好：等一下（最多 2.5 秒），沒有就用系統字型
  try {
    await Promise.race([
      document.fonts.load(`700 120px ${font}`, MENU.map((m) => m.label).join('') + Object.values(SUB).join('')),
      new Promise((r) => setTimeout(r, 2500)),
    ]);
  } catch { /* 用系統字型 */ }

  const canvas = document.createElement('canvas');
  canvas.width = MENU_W;
  canvas.height = MENU_H;
  const ctx = canvas.getContext('2d');

  // 底色和點點，跟網站的背景一樣
  ctx.fillStyle = v['--bg'];
  ctx.fillRect(0, 0, MENU_W, MENU_H);
  ctx.fillStyle = v['--dot'];
  for (let y = 23; y < MENU_H; y += 46) {
    for (let x = 23; x < MENU_W; x += 46) {
      ctx.beginPath();
      ctx.arc(x, y, 4.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  const tapes = [v['--tape-1'], v['--tape-2'], v['--tape-3'], v['--tape-4']];
  MENU.forEach((item, i) => {
    const col = i % 3;
    const row = Math.floor(i / 3);
    const x0 = Math.round((col * MENU_W) / 3);
    const x1 = Math.round(((col + 1) * MENU_W) / 3);
    const pad = 32;
    const x = x0 + pad;
    const y = row * (MENU_H / 2) + pad + 12;
    const w = x1 - x0 - pad * 2;
    const h = MENU_H / 2 - pad * 2 - 24;
    const cx = x + w / 2;

    // 像貼在筆記本上的卡片：下面一條陰影、白色的紙、外框
    roundRect(ctx, x, y + 16, w, h, 72);
    ctx.fillStyle = v['--line'];
    ctx.fill();
    roundRect(ctx, x, y, w, h, 72);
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
    ctx.fillStyle = tapes[i % tapes.length];
    ctx.fillRect(-150, -32, 300, 64);
    ctx.restore();

    // 圖示
    ctx.beginPath();
    ctx.arc(cx, y + 290, 160, 0, Math.PI * 2);
    ctx.fillStyle = v['--accent-soft'];
    ctx.fill();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = v['--ink'];
    ctx.font = `170px ${EMOJI_FONT}`;
    ctx.fillText(item.emoji, cx, y + 300);

    // 名稱（太長就縮小到放得下）
    let size = 124;
    ctx.font = `700 ${size}px ${font}`;
    while (ctx.measureText(item.label).width > w - 100 && size > 64) {
      size -= 4;
      ctx.font = `700 ${size}px ${font}`;
    }
    ctx.fillStyle = v['--ink'];
    ctx.fillText(item.label, cx, y + 565);
    ctx.font = `62px ${font}`;
    ctx.fillStyle = v['--ink-3'];
    ctx.fillText(SUB[item.key] || '', cx, y + 680);
  });
  return canvas;
}

// 上傳用：JPEG，不超過 1 MB（LINE 的限制）
export async function menuImage() {
  const canvas = await drawMenu();
  for (const q of [0.9, 0.82, 0.72, 0.6]) {
    const url = canvas.toDataURL('image/jpeg', q);
    if (url.length * 0.75 < 950_000) return url;
  }
  throw Object.assign(new Error('選單的圖太大了'), { code: 'bad-image' });
}

// 設定裡的小預覽（換主題之後會重畫）
let cached = { key: '', url: '' };
export const previewFresh = () => cached.key === lookKey(store.state.settings);
export const previewUrl = () => cached.url;
export async function makePreview() {
  const key = lookKey(store.state.settings);
  if (cached.key === key && cached.url) return cached.url;
  const canvas = await drawMenu();
  const small = document.createElement('canvas');
  small.width = 750;
  small.height = Math.round((750 * MENU_H) / MENU_W);
  small.getContext('2d').drawImage(canvas, 0, 0, small.width, small.height);
  cached = { key, url: small.toDataURL('image/jpeg', 0.85) };
  return cached.url;
}
