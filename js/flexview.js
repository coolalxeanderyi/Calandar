// 在網站上預覽 LINE 的圖文卡片（Flex Message）：照 LINE 的排法畫成網頁，大小、顏色跟手機上差不多。
// 只認得機器人用到的元件（box、text、separator、image）；預覽裡的按鈕只是樣子，按了不會怎樣。
// 尺寸照 LINE 的文件：https://developers.line.biz/en/docs/messaging-api/flex-message-layout/
import { esc } from './utils.js';

const SPACE = { none: 0, xs: 2, sm: 4, md: 8, lg: 12, xl: 16, xxl: 20 };
const FONT = { xxs: 11, xs: 13, sm: 14, md: 16, lg: 19, xl: 22, xxl: 29, '3xl': 35, '4xl': 48, '5xl': 74 };
const BORDER = { none: 0, light: 0.5, normal: 1, medium: 2, 'semi-bold': 3, bold: 4 };
const BUBBLE = { nano: 120, micro: 160, deca: 220, hecto: 241, kilo: 260, mega: 300, giga: 500 };
const IMAGE = { xxs: 40, xs: 60, sm: 80, md: 100, lg: 120, xl: 140, xxl: 160, '3xl': 180, '4xl': 200, '5xl': 240 };
const JUSTIFY = ['flex-start', 'center', 'flex-end', 'space-between', 'space-around', 'space-evenly'];
const ALIGN = ['flex-start', 'center', 'flex-end'];

const px = (v, table) => {
  if (v === undefined || v === null) return '';
  if (table && table[v] !== undefined) return `${table[v]}px`;
  return /^\d+(?:\.\d+)?(?:px|%)$/.test(String(v)) ? String(v) : '';
};
const hex = (v) => (/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(String(v || '')) ? v : '');
const css = (o) => Object.entries(o).filter(([, v]) => v !== '' && v !== null && v !== undefined).map(([k, v]) => `${k}:${v}`).join(';');
const style = (...parts) => parts.filter(Boolean).join(';');

// 橫的盒子裡，flex 是分寬度（預設 1）；直的盒子裡預設照內容的高度（預設 0）
// 橫的盒子裡的盒子設了寬度（直的盒子裡設了高度），LINE 會把 flex 當作 0
function grow(c, layout) {
  const row = layout !== 'vertical';
  const fixed = c.type === 'box' && (row ? c.width : c.height);
  const f = fixed ? 0 : Number.isInteger(c.flex) && c.flex >= 0 ? c.flex : row ? 1 : 0;
  if (!f) return 'flex:0 0 auto';
  return row ? `flex:${f} 1 0px;min-width:0` : `flex:${f} 1 auto`;
}

function node(c, i, parent) {
  if (!c || typeof c !== 'object') return '';
  const lay = parent.layout;
  // margin 是這個元件前面空多少；沒有設的話用盒子的 spacing（第一個前面不空）
  const gap = c.margin !== undefined ? px(c.margin, SPACE) : i > 0 ? px(parent.spacing, SPACE) : '';
  const before = gap ? `${lay === 'vertical' ? 'margin-top' : 'margin-left'}:${gap}` : '';
  if (c.type === 'box') return boxHtml(c, style(grow(c, lay), before));
  if (c.type === 'text') return textHtml(c, style(grow(c, lay), before));
  if (c.type === 'image') return imageHtml(c, style(grow(c, lay), before));
  if (c.type === 'separator') {
    const line = `1px solid ${hex(c.color) || '#d4d6da'}`;
    return `<div class="fx-sep" style="${lay === 'vertical' ? css({ 'margin-top': gap, 'border-top': line }) : css({ 'margin-left': gap, 'border-left': line, 'align-self': 'stretch' })}"></div>`;
  }
  if (c.type === 'filler') return `<div style="flex:${Number.isInteger(c.flex) ? c.flex : 1} 1 0px"></div>`;
  return '';
}

function boxHtml(b, extra = '') {
  const lay = b.layout === 'vertical' ? 'vertical' : b.layout === 'baseline' ? 'baseline' : 'horizontal';
  const border = b.borderWidth !== undefined ? `${px(b.borderWidth, BORDER) || '0px'} solid ${hex(b.borderColor) || 'transparent'}` : '';
  const st = style(
    `flex-direction:${lay === 'vertical' ? 'column' : 'row'}`,
    lay === 'baseline' ? 'align-items:baseline' : '',
    extra,
    css({
      padding: px(b.paddingAll, SPACE),
      'padding-top': px(b.paddingTop, SPACE),
      'padding-bottom': px(b.paddingBottom, SPACE),
      'padding-left': px(b.paddingStart, SPACE),
      'padding-right': px(b.paddingEnd, SPACE),
      background: hex(b.backgroundColor),
      'border-radius': px(b.cornerRadius, SPACE),
      border,
      width: px(b.width),
      'max-width': px(b.maxWidth),
      height: px(b.height),
      'max-height': px(b.maxHeight),
      'justify-content': JUSTIFY.includes(b.justifyContent) ? b.justifyContent : '',
      'align-items': lay !== 'baseline' && ALIGN.includes(b.alignItems) ? b.alignItems : '',
    }),
  );
  const kids = (Array.isArray(b.contents) ? b.contents : []).map((c, i) => node(c, i, { layout: lay, spacing: b.spacing })).join('');
  return `<div class="fx-box${b.action ? ' fx-tap' : ''}" style="${st}">${kids}</div>`;
}

function textHtml(t, extra) {
  const lines = t.wrap === true && Number.isInteger(t.maxLines) && t.maxLines > 0 ? t.maxLines : 0;
  const cls = t.wrap === true ? (lines ? 'fx-text fx-clamp' : 'fx-text fx-wrap') : 'fx-text fx-one';
  const words = Array.isArray(t.contents) && t.contents.length ? t.contents.map((s) => String(s?.text || '')).join('') : String(t.text ?? '');
  const st = style(extra, css({
    'font-size': px(t.size, FONT) || '16px',
    'font-weight': t.weight === 'bold' ? '700' : '',
    color: hex(t.color) || '#111111',
    'text-align': t.align === 'center' ? 'center' : t.align === 'end' ? 'right' : '',
    'text-decoration': ['underline', 'line-through'].includes(t.decoration) ? t.decoration : '',
    'align-self': t.gravity === 'center' ? 'center' : t.gravity === 'bottom' ? 'flex-end' : '',
    '-webkit-line-clamp': lines || '',
  }));
  return `<div class="${cls}" style="${st}">${esc(words)}</div>`;
}

function imageHtml(im, extra) {
  const url = String(im.url || '');
  if (!/^https?:\/\/[^\s"'<>]+$/i.test(url)) return '';
  const m = /^(\d+):(\d+)$/.exec(String(im.aspectRatio || '1:1'));
  const full = im.size === 'full';
  const st = style(extra, css({
    width: full ? '' : px(im.size, IMAGE) || '100px',
    'align-self': full ? 'stretch' : im.align === 'start' ? 'flex-start' : im.align === 'end' ? 'flex-end' : 'center',
    'aspect-ratio': m ? `${m[1]} / ${m[2]}` : '1 / 1',
    background: hex(im.backgroundColor),
  }));
  return `<div class="fx-img" style="${st}"><img src="${esc(url)}" alt="" loading="lazy" decoding="async" style="object-fit:${im.aspectMode === 'cover' ? 'cover' : 'contain'}"></div>`;
}

// 一張卡片（bubble）
export function flexHtml(msg) {
  const b = msg && msg.type === 'flex' ? msg.contents : msg;
  if (!b || b.type !== 'bubble') return '';
  const width = BUBBLE[b.size] || BUBBLE.mega;
  const blocks = ['header', 'hero', 'body', 'footer'].filter((k) => b[k] && b[k].type === 'box').map((k) => {
    const bg = hex(b.styles?.[k]?.backgroundColor) || '#ffffff';
    return `<div class="fx-block fx-${k}" style="background:${bg}">${boxHtml(b[k], 'flex:1 1 auto')}</div>`;
  }).join('');
  return `<div class="fx-bubble" style="width:${width}px">${blocks}</div>`;
}
