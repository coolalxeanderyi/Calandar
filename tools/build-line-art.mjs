// 畫 LINE 卡片最上面的主題橫幅：每個主題的封面圖案（跟網站一樣）＋小日曆，淺色、深色各一套。
// 存成 line-art/<主題>-<light|dark>-<big|slim>.jpg，放在網站上，LINE 的卡片直接用網址顯示。
// 新增或修改主題、封面之後，要重新跑一次（需要 playwright）：
//   npm install playwright（裝在任何資料夾都可以），然後在那個資料夾執行
//   node <計劃版的資料夾>/tools/build-line-art.mjs
// 圖改了的話，把 js/lineflex.js 的 ART_VERSION 加一，LINE 才會換新的圖。
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
const require = createRequire(path.join(process.cwd(), 'noop.js'));
const { chromium } = require('playwright');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = (f) => import(pathToFileURL(path.join(root, 'js', f)).href);
const { THEMES, tintFor } = await load('themes.js');
const { coverSVG } = await load('covers.js');
const { mascot } = await load('mascot.js');
const { ART_SIZES } = await load('lineflex.js');

const SEED = 20261128; // 固定的亂數種子：每次畫出來都一樣
const out = path.join(root, 'line-art');
mkdirSync(out, { recursive: true });

// 小日曆的頭頂換成主題的顏色
const pet = (color, size) => mascot('wave', { size }).replace(/#FF8FB1/gi, color);

function page(theme, mode, size) {
  const { width, height } = ART_SIZES[size];
  const c = theme[mode];
  const cover = coverSVG(theme.cover, SEED, `la${size}`, { width, height, tint: tintFor(theme.cover, theme.id) });
  const dark = mode === 'dark' ? 'filter:brightness(0.82) saturate(0.95);' : '';
  const petSize = Math.round(height * 0.62);
  const petHtml = size === 'big' ? `<div style="position:absolute;right:${Math.round(width * 0.06)}px;bottom:${-Math.round(petSize * 0.04)}px;width:${petSize}px;height:${petSize}px">${pet(c.mascot, petSize)}</div>` : '';
  return `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:${c.bg}}#a{position:relative;width:${width}px;height:${height}px;overflow:hidden}#a .cover-svg{display:block;width:100%;height:100%;${dark}}</style><div id="a">${cover}${petHtml}</div>`;
}

const browser = await chromium.launch();
const tab = await browser.newPage({ deviceScaleFactor: 1 });
let n = 0;
for (const theme of THEMES) {
  for (const mode of ['light', 'dark']) {
    for (const size of Object.keys(ART_SIZES)) {
      const { width, height } = ART_SIZES[size];
      await tab.setViewportSize({ width, height });
      await tab.setContent(page(theme, mode, size));
      await tab.locator('#a').screenshot({ path: path.join(out, `${theme.id}-${mode}-${size}.jpg`), type: 'jpeg', quality: 82 });
      n++;
    }
  }
}
await browser.close();
console.log(`line-art：畫好 ${n} 張`);
