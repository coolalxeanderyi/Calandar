// LINE 機器人的大腦：看懂你傳的一句話，把它加進計劃版，或回答你想查的事。
// 這個檔案會被打包進 Apps Script（npm run 在 tools/build-linebot.mjs），在你的 Google 帳號裡執行，
// 所以不能用到瀏覽器才有的東西（畫面、localStorage、亂數），日期一律用傳進來的「今天」。
// 跟網站用同一套解析：在 LINE 打「明天下午3點 家教課」跟在網站上打是一樣的結果。
// 按 LINE 選單的「新增行程」「記帳」等等，會一題一題問（狀態存在 state.flow）。
// 回覆有圖文卡片的話放在 flex（lineflex.js 做的，顏色跟主題一樣），純文字的 reply 留著給卡片送不出去時用。
import { parseQuick, quickLabels } from './quickadd.js';
import { parseMoney, catsOf, catOf, fmtMoney, summarize, roundMoney, fallbackCat, daysInMonth, LEDGER_CURRENCY } from './money.js';
import { parseShop, shopCatsOf, shopCatOf, guessShopCat } from './shoplist.js';
import {
  normalize, normalizeSettings, newDoc, expandTasks, isDone, isRepeating, compareTasks, endTime, MAX_TAGS, TAG_COLORS, MONEY_MAX,
  classesOn, classStatus, compareClasses, classTime, remindMinutes, repeatLabel, goalProgress,
} from './model.js';
import { parseFriend, birthdayInfo } from './friends.js';
import { dateInfo, emojiOf } from './dates.js';
import { addDays, diffDays, fmtShort, weekdayOf, weekStartKey, orderedWeekdays, WEEKDAYS, isDateKey } from './utils.js';
import { friendFor, mergeResponse } from './forms.js';
import { parseWeather, weatherLine } from './weather.js';
import {
  lookOf, bubble, header, tag, taskRow, classRow, timeRow, kvRow, dayRow, note, line, bar, button, mix, separator, box,
  sayAction, postAction, text as ftext, fit, FIT_STEPS, textBubble, splitTitle, helpRow,
  choiceRows, withChoices, pickAction, byteSize, choiceButton,
} from './lineflex.js';

export { weatherUrl } from './weather.js'; // Apps Script 問天氣用的網址（跟網站一樣）
export { ASSISTANT_TOOLS, ASSISTANT_INSTRUCTIONS, ASSISTANT_TOOL_NAMES } from './assistant.js'; // Claude 連接器的工具
import { ASSISTANT_TOOLS, ASSISTANT_INSTRUCTIONS } from './assistant.js';
export { siteBase } from './lineflex.js'; // 網站的網址（卡片的主題橫幅放在那裡）
export { addDays }; // Apps Script 算日期用

const LIST_MAX = 30; // 「完成 3」最多記得幾項
const UNDO_FOR = 60 * 60_000; // 一小時內可以「復原」
const FLOW_FOR = 15 * 60_000; // 問到一半，15 分鐘沒回就當作不記了
const LIST_FOR = 30 * 60_000; // 剛看過清單 30 分鐘內，直接打數字就是「完成」
// LINE 的 AI 小幫手（有打開才有）：一般指令照舊；看不懂的句子裡有這些（問句、請它幫忙、要改東西），才交給 AI
const AI_PREFIX = /^(?:ai|小幫手|助理)[\s,，:：、]+/i;
const AI_HINT = /[?？]|嗎|呢|幫我|幫忙|麻煩|請你|可以|能不能|可不可以|怎麼|怎樣|什麼|甚麼|哪|幾點|幾天|幾件|幾次|多少|多久|有沒有|是不是|要不要|會不會|提醒我|記得|取消|刪掉|刪除|改到|改成|移到|延到|挪到|順延|延後|提前|空檔|有空|比較|建議|安排|規劃|計畫|計劃|整理|總結|分析|為什麼|如果|應該|覺得|告訴我|跟我說|查一下|看一下/;
const AI_TALK_FOR = 10 * 60_000; // 剛跟 AI 聊過 10 分鐘內：看不懂的話也交給 AI（例如它問「幾點？」你回「三點」）

// LINE 選單的六格送出來的字（tools 和 Apps Script 的選單設定也用這些）
export const MENU = [
  { key: 'today', label: '今天行程', text: '今天行程', emoji: '☀️' },
  { key: 'tomorrow', label: '明天行程', text: '明天行程', emoji: '🌙' },
  { key: 'money', label: '記帳', text: '記帳', emoji: '💰' },
  { key: 'event', label: '新增行程', text: '新增行程', emoji: '📅' },
  { key: 'task', label: '新增／完成任務', text: '新增或完成任務', emoji: '✅' },
  { key: 'shop', label: '購物清單', text: '購物清單', emoji: '🛒' },
];
// 選單第二頁「更多」
export const MENU_MORE = [
  { key: 'classes', label: '課表', text: '課表', emoji: '📚' },
  { key: 'week', label: '這週行程', text: '這週行程', emoji: '🗓️' },
  { key: 'spend', label: '這個月花多少', text: '這個月花多少', emoji: '📊' },
  { key: 'days', label: '生日和重要日子', text: '生日和重要日子', emoji: '🎂' },
  { key: 'search', label: '查詢', text: '查詢', emoji: '🔍' },
  { key: 'help', label: '說明', text: '說明', emoji: '❓' },
];
const MENU_TEXTS = new Set([...MENU, ...MENU_MORE].map((m) => m.text));
// 一題一題問的時候，卡片上面的小標籤
const FLOW_LABEL = { event: '📅 新增行程', task: '✏️ 新增任務', money: '💰 記帳', shop: '🛒 購物清單', search: '🔍 查詢' };
const CANCEL = { label: '取消', text: '不記了' };

export const HELP = [
  '我是你的外接大腦小幫手 🗓️',
  '按下面的選單，我會一題一題問你；也可以直接打一句話：',
  '',
  '✏️ 一句話就是任務',
  '　明天下午3點 家教課',
  '　週五 交報告 !高 #學校',
  '💰 記帳 午餐 120、收入 家教 2000',
  '🛒 買 牛奶、蛋 x2',
  '🎂 朋友 小美 3/14 喜歡貓',
  '⏳ 倒數 12/20 回台灣',
  '',
  '🔍 問我',
  '　今天、明天、這週、待辦、課表',
  '　購物清單、這個月花多少、今天花多少',
  '　生日、重要日子',
  '　查 牙醫（找全部的紀錄）',
  '',
  '✅ 按卡片上的「完成」，或打「完成 1」',
  '↩️ 復原：取消剛剛那一筆',
  '✋ 問到一半想停：打「取消」',
  '',
  '⏰ 每天的訊息、任務提醒：在計劃版「設定 → LINE 機器人」打開',
].join('\n');

// ---------- 每天的訊息（Apps Script 每 5 分鐘看一次時間，到了就傳） ----------
export const MORNING_SHOW = ['weather', 'classes', 'tasks', 'events', 'dates'];
export const MORNING_DEFAULT = {
  on: false,
  time: '07:30',
  zone: '',
  show: { weather: true, classes: true, tasks: true, events: true, dates: true },
  weekendClasses: false, // 週六、週日不放課表
};
const LATE_FOR = 180; // 時間過了 3 個小時還沒傳成功（例如 Google 當機），今天就不傳了

export function morningConfig(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const show = {};
  for (const k of MORNING_SHOW) show[k] = r.show && typeof r.show[k] === 'boolean' ? r.show[k] : MORNING_DEFAULT.show[k];
  return {
    on: r.on === true,
    time: /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(r.time) ? r.time : MORNING_DEFAULT.time,
    zone: typeof r.zone === 'string' && /^(?:UTC|[A-Za-z][A-Za-z_]*(?:\/[A-Za-z0-9_+-]+){1,2})$/.test(r.zone) ? r.zone : '',
    show,
    weekendClasses: r.weekendClasses === true,
  };
}

// 現在（那個時區的日期 day、時間 hm）要不要傳：'send' 傳、'skip' 今天太晚了就不傳、'' 還不用
export function morningDue(cfg, day, hm, sentDay) {
  if (!cfg.on || sentDay === day || !/^\d\d:\d\d$/.test(hm) || hm < cfg.time) return '';
  return toMin(hm) - toMin(cfg.time) > LATE_FOR ? 'skip' : 'send';
}

// 問候：每天換一句（同一天都一樣）
const HELLO = {
  morning: [
    '早安！新的一天，一起加油 💪', '早安 ☀️ 今天也要好好照顧自己', '早安！先喝杯水再出發吧', '早安～慢慢來，一件一件做就好',
    '早安！今天也會是不錯的一天', '早安 🌤 深呼吸，準備出發', '早安！記得吃早餐喔', '早安～今天的你也很棒',
    '早安！先把最重要的事做完吧', '早安 ☕ 排好今天，心裡就踏實了', '早安！今天也一步一步來', '早安 🌱 有進步就很好了',
  ],
  weekend: ['週末早安！今天放慢一點也沒關係 😌', '早安～週末愉快！', '週末早安 ☀️ 做點喜歡的事吧', '早安！好好休息，也好好玩', '週末早安～睡飽了嗎？', '早安 🧺 週末也別忘了照顧自己'],
  holiday: ['早安！今天放假，好好休息 😌', '早安～假期愉快！', '早安 🎉 放假的日子，做點喜歡的事吧', '早安！難得放假，慢慢來就好'],
  noon: ['午安！今天過得還順利嗎？', '午安 🍱 記得吃飯、休息一下', '午安～下午也一起加油', '午安！喝口水，再繼續'],
  evening: ['晚安！先看看明天的安排 🌙', '晚上好～今天辛苦了', '晚安 🌙 早點休息，明天見', '晚上好！明天的事先排好，今晚就放心睡'],
};
// off：'holiday'（國定假日）、true 或 'weekend'（週末）、false（平常日）
export function greetingFor(day, hm, off) {
  const h = toMin(hm) / 60;
  const list = h >= 18 ? HELLO.evening : h >= 11 ? HELLO.noon : off === 'holiday' ? HELLO.holiday : off ? HELLO.weekend : HELLO.morning;
  const n = Math.round(Date.parse(`${day}T00:00:00Z`) / 86400000) || 0;
  return list[((n % list.length) + list.length) % list.length];
}

// ---------- 小工具 ----------
const S = '[\\s:：]';
const END = '(?:[呢嗎啊呀]|是什麼|有哪些)?[?？!！。.~～\\s]*';
const SUFFIX = '(?:的)?(?:要做什麼|要做啥|要幹嘛|要忙什麼|做什麼|有什麼事|有什麼|有啥|的事|行程|待辦|任務|安排|計畫|計劃|清單)?';
const full = (words, tail = SUFFIX) => new RegExp(`^(?:${words})${tail}${END}$`, 'i');
const NUMS = /^\d+(?:[\s,，、和跟]+\d+)*$/;
const nums = (s) => [...String(s).matchAll(/\d+/g)].map((x) => Number(x[0])).filter((n) => n > 0);
const pad2 = (n) => String(n).padStart(2, '0');
const toMin = (hhmm) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};
const fromMin = (m) => `${pad2(Math.floor(m / 60) % 24)}:${pad2(m % 60)}`;

const dayLabel = (key, today) => {
  const n = diffDays(today, key);
  const rel = n === 0 ? '今天 ' : n === 1 ? '明天 ' : n === 2 ? '後天 ' : n === -1 ? '昨天 ' : '';
  return `${rel}${fmtShort(key)}（${WEEKDAYS[weekdayOf(key)]}）`;
};

function cleanTagName(name) {
  return String(name || '').replace(/^[#＃]+/, '').replace(/\s+/g, ' ').trim().slice(0, 20);
}

const clip = (s, n = 40) => {
  const chars = [...String(s || '')];
  return chars.length > n ? `${chars.slice(0, n).join('')}…` : chars.join('');
};

// 「3點到5點」「15:00-17:00」「下午3點 2小時」
function parseTimeRange(text, opts) {
  const t = String(text || '').replace(/\s+/g, '');
  const m = /^(.+?)(?:到|至|~|～|－|—|–|-)(.+)$/.exec(t);
  if (m) {
    const a = parseQuick(m[1], opts).time;
    let b = parseQuick(m[2], opts).time;
    if (a && b) {
      let dur = toMin(b) - toMin(a);
      if (dur <= 0 && toMin(b) < 12 * 60) dur += 12 * 60; // 「10點到1點」
      if (dur > 0 && dur < 24 * 60) return { time: a, duration: dur };
    }
  }
  const p = parseQuick(text, opts);
  return p.time ? { time: p.time, duration: p.duration || 0 } : null;
}

// ---------- 主程式 ----------
// input：一句話（字串）；按了日期、時間選擇器：{ pick: { date } }、{ pick: { time } }；
//        按了卡片上的按鈕：{ act: 'a=done&id=…' }
// ctx：{ today, now, settings, load(col), events?(from, to), state, newId() }
// 回傳：{ reply, quick, writes, state, flex, alt }
//   reply 是純文字（卡片送不出去時用），flex 是圖文卡片（沒有就是 null），alt 是通知上看到的那一行
// quick 的每一項：字串（按了就送出這句話）、{ label, text }、{ label, pick: 'date'|'time', data, initial }
export function handle(input, ctx) {
  const bot = makeBot(ctx);
  const obj = input && typeof input === 'object' ? input : null;
  const pick = obj ? obj.pick || null : null;
  const pickData = obj && typeof obj.data === 'string' ? obj.data : '';
  const act = obj && typeof obj.act === 'string' ? obj.act : '';
  const raw = obj ? obj.text : input;
  const text = String(raw || '').replace(/　/g, ' ').replace(/\r/g, '').trim();
  try {
    if (act) bot.act(act, pick);
    else bot.route(text, pick, pickData);
  } catch (err) {
    bot.fail(`我卡住了：${err && err.message ? err.message : err}`);
  }
  return bot.result();
}

// 每天的訊息：ctx 跟 handle 一樣，再多 weather(place)（拿 Open-Meteo 的原始資料）
export function morning(ctx, cfg) {
  const bot = makeBot(ctx);
  try {
    bot.morning(morningConfig(cfg));
  } catch (err) {
    bot.fail(`早安！今天的安排整理不出來：${err && err.message ? err.message : err}`);
  }
  return bot.result();
}

// 睡前收尾：今天還沒做完的（沒有的話 empty 是 true，就不用傳）
// week：一週的最後一天（星期一開始的話是星期日）晚上，附上下週一覽
export const EVENING_DEFAULT = { on: false, time: '21:30', zone: '', week: true };
export function eveningConfig(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    on: r.on === true,
    time: /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(r.time) ? r.time : EVENING_DEFAULT.time,
    zone: morningConfig({ zone: r.zone }).zone,
    week: r.week !== false,
  };
}
// Claude 連接器（語音助理）：執行一個工具，回傳 { data, error, writes, last }
// data 是給 Claude 看的資料；writes 跟 LINE 一樣交給 Apps Script 寫進 Firebase；last 是「復原」要用的（跟 LINE 共用）
export function assistantTool(ctx, name, args) {
  const bot = makeBot(ctx);
  let data = null;
  let error = '';
  try {
    data = bot.tool(name, args);
  } catch (err) {
    error = err && err.message ? err.message : String(err);
  }
  const r = bot.result();
  return { data, error, writes: error ? [] : r.writes, last: r.state.last === undefined ? (ctx.state || {}).last || null : r.state.last };
}

// ---------- LINE 的 AI 小幫手（Cloudflare 的免費 AI）：Apps Script 問 AI，AI 用跟 Claude 連接器同一套工具 ----------
export const AI_LABEL = '🤖 小幫手';
// 給 AI 看的說明：連接器的說明＋現在幾點＋LINE 的寫法
export function aiSystem(ctx) {
  const today = ctx.today;
  return [
    '你是使用者的計劃版「外接大腦」裡的 LINE 小幫手。',
    ASSISTANT_INSTRUCTIONS,
    `現在是 ${today}（星期${WEEKDAYS[weekdayOf(today)]}）${ctx.hm || ''}，時區 ${ctx.zone || ''}。`,
    'LINE 不會顯示 Markdown：不要用 **粗體**、# 標題、表格；要列點的話每行用「・」開頭。',
    '回覆簡短（大約 150 字以內），口氣像朋友。有新增或修改的話，清楚說做了什麼（哪一天、幾點）。',
    '刪除任務時，LINE 會跳出一張卡片讓使用者自己按「確定刪掉」，你只要說「請按確定」就好。',
    '使用者只是聊天或問一般的問題，可以直接回答，不用查計劃版。',
  ].join('\n');
}
// 工具：OpenAI 的格式（Cloudflare 的 AI 用這個）
export function aiTools() {
  return ASSISTANT_TOOLS.map((t) => ({ type: 'function', function: { name: t.name, description: `${t.title}：${t.description}`, parameters: t.inputSchema } }));
}
// AI 的回答整理成 LINE 看得懂的：拿掉思考過程、Markdown
export function aiClean(raw) {
  let s = String(raw || '');
  s = s.replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^[\s\S]*<\/think>/i, '');
  s = s.replace(/\*\*(.+?)\*\*/g, '$1').replace(/__(.+?)__/g, '$1').replace(/`([^`\n]+)`/g, '$1');
  s = s.replace(/^#{1,6}\s*/gm, '').replace(/^\s*[-*•]\s+/gm, '・').replace(/^\s*\|.*\|\s*$/gm, (row) => row.replace(/^\s*\||\|\s*$/g, '').split('|').map((x) => x.trim()).filter((x) => x && !/^:?-+:?$/.test(x)).join('　'));
  return s.replace(/\n{3,}/g, '\n\n').trim().slice(0, 1800);
}
// AI 的回答變成卡片；有改東西的話下面放「復原」
export function aiReply(ctx, text, { changed = false } = {}) {
  const bot = makeBot({ today: '', state: {}, load: () => [], newId: () => '', ...ctx });
  bot.labelled(aiClean(text) || '嗯…我想不出來，換個說法再問一次看看？', AI_LABEL);
  bot.setQuick(changed ? ['復原'] : []);
  return bot.result();
}
// AI 叫了一個工具：參數是 JSON 字串（也接受物件）；刪除要先問（LINE 上跳出卡片讓使用者自己按確定）
export function aiTool(ctx, name, rawArgs, { confirmDelete = true } = {}) {
  let args = rawArgs;
  if (typeof rawArgs === 'string') {
    try {
      args = rawArgs.trim() ? JSON.parse(rawArgs) : {};
    } catch {
      return { content: JSON.stringify({ error: '參數要是 JSON' }), error: '參數要是 JSON', writes: [] };
    }
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) args = {};
  if (confirmDelete && name === 'delete_task') {
    const t = (ctx.load('tasks') || []).find((x) => x && x.id === String(args.id || ''));
    if (!t) return { content: JSON.stringify({ error: '找不到這個任務，可能已經刪掉了' }), error: '找不到', writes: [] };
    return {
      content: JSON.stringify({ ok: false, needs_confirmation: true, summary: `還沒刪：LINE 上會跳出一張卡片，使用者按「確定刪掉」才會刪「${t.title}」` }),
      confirmDelete: t.id,
      writes: [],
    };
  }
  const out = assistantTool(ctx, name, args);
  return { content: JSON.stringify(out.error ? { error: out.error } : out.data), error: out.error, writes: out.writes, last: out.last };
}

// 一週的最後一天（weekStart：0 星期日開始、1 星期一開始）
export const weekEndDay = (weekStart) => ((weekStart === 0 ? 0 : 1) + 6) % 7;
// opts.weekEnd：網站上的預覽，當作今天是一週的最後一天
export function evening(ctx, cfg, opts = {}) {
  const bot = makeBot(ctx);
  try {
    bot.evening(eveningConfig(cfg), opts || {});
  } catch (err) {
    bot.fail(`今天的收尾整理不出來：${err && err.message ? err.message : err}`);
  }
  return bot.result();
}

// Apps Script 自己要回的話（配對、出錯、再提醒…）：也做成卡片。ctx 只要 { settings, site }
export function textReply(ctx, raw, quick = []) {
  const bot = makeBot({ today: '', state: {}, load: () => [], newId: () => '', ...ctx });
  bot.say(String(raw || ''));
  bot.setQuick(quick);
  return bot.result();
}

// 說明卡片（intro：放在最上面的一句話，例如剛配對好）
export function helpReply(ctx, intro = '', quick = []) {
  const bot = makeBot({ today: '', state: {}, load: () => [], newId: () => '', ...ctx });
  bot.help(intro);
  bot.setQuick(quick);
  return bot.result();
}

// ---------- 任務提醒（Apps Script 每 5 分鐘看一次） ----------
// [from, to] 這幾天裡要提醒的任務（照每個任務的「提醒」設定，跟 Google 日曆的提醒一樣）
// 回傳 [{ id, occ, title, date, time, end, lead, at: { date, hm } }]，at 是那個時區要提醒的日期和時間，
// lead 是提早幾分鐘（180、1440 是「前一天」的提醒：不急，則數快不夠時就不另外傳）
export function remindItems(rawTasks, from, to) {
  const tasks = (rawTasks || []).filter((d) => d && d.id).map((d) => ({ ...normalize('tasks', d), id: d.id }));
  const out = [];
  for (const t of expandTasks(tasks, from, to)) {
    if (isDone(t)) continue;
    const m = remindMinutes(t);
    if (m === null) continue;
    const at = (t.time ? toMin(t.time) : 0) - m;
    out.push({
      id: t.id, occ: t.occ || '', title: clip(t.title, 60), date: t.date, time: t.time || '',
      end: t.time && t.duration ? endTime(t) : '', lead: m,
      at: { date: addDays(t.date, Math.floor(at / 1440)), hm: fromMin(((at % 1440) + 1440) % 1440) },
    });
  }
  return out;
}
export const LATER_LEAD = 180; // 提早這麼多（分鐘）以上的提醒算「不急」

// ---------- 則數省著用（LINE 免費方案每個月 200 則，用完就到下個月才能再傳） ----------
// q：{ limit, used }（拿不到就是 null：照常傳）
// mornings：這個月還要傳幾次每天的訊息（不算這一次）；days：今天到月底還有幾天（含今天）
// 留給每天的訊息之後還剩 spare 則；剩的比天數少（tight）就開始省：睡前收尾先停、不急的提醒不另外傳，
// 剩下的給時間快到的提醒；每天的訊息一定留著
export function quotaPlan(q, mornings, days) {
  if (!q || !(q.limit > 0) || !(q.used >= 0)) return { tight: false, spare: Infinity, left: Infinity };
  const left = Math.max(0, q.limit - q.used);
  const spare = left - Math.max(0, mornings || 0);
  return { tight: spare <= Math.max(1, days || 1), spare, left };
}
// 這一次要不要傳。kinds：這次要傳的有哪些（morning 每天的訊息、evening 睡前收尾、remind 時間快到的提醒、
// later 不急的提醒、snooze 你按的再提醒）。一次傳送只算 1 則，所以只要有一樣值得傳，其他的就一起傳
export function quotaAllows(plan, kinds) {
  const list = kinds || [];
  if (list.includes('morning')) return true;
  if (!plan || !plan.tight) return true;
  if (!(plan.spare >= 1)) return false;
  return list.some((k) => k === 'remind' || k === 'snooze');
}

// 照現在的設定，到月底大概會用到幾則（同時間的會合成一則、做完了的睡前收尾不會傳，所以實際上會少一點）
// st：Apps Script 的 lineStatus（quota、morning、evening、remind）；today、hm：計劃版時區現在的日期和時間
export function quotaForecast(st, rawTasks, today, hm) {
  const q = st && st.quota;
  if (!q || !(q.used >= 0) || !/^\d{4}-\d{2}-\d{2}$/.test(today || '') || !/^\d\d:\d\d$/.test(hm || '')) return null;
  const [y, m] = today.split('-').map(Number);
  const end = `${today.slice(0, 8)}${pad2(new Date(Date.UTC(y, m, 0)).getUTCDate())}`;
  const days = diffDays(today, end) + 1;
  const count = (c) => (c && c.on ? days - 1 + (c.day !== today && hm < c.time ? 1 : 0) : 0);
  const mornings = count(st.morning);
  const evenings = count(st.evening);
  let reminders = 0;
  if (st.remind && st.remind.on) {
    const nowAt = `${today} ${hm}`;
    // 下個月 1 號的「前一天」提醒也在這個月傳
    for (const it of remindItems(rawTasks, today, addDays(end, 1))) {
      const at = `${it.at.date} ${it.at.hm}`;
      if (at > nowAt && it.at.date <= end) reminders++;
    }
  }
  const total = q.used + mornings + evenings + reminders;
  return { total, mornings, evenings, reminders, days, over: q.limit > 0 && total > q.limit };
}

// 提醒卡片：item 是 remindItems 的一項，再加上 startAt（任務開始的時間，毫秒）
export function reminder(ctx, item) {
  const bot = makeBot(ctx);
  try {
    bot.reminder(item || {});
  } catch (err) {
    bot.fail(`⏰ 提醒：${item && item.title ? item.title : ''}`);
  }
  return bot.result();
}

function makeBot(ctx) {
  const today = ctx.today;
  const settings = normalizeSettings(ctx.settings || {});
  const W = settings.weekStart;
  const cache = new Map();
  const load = (col) => {
    if (!cache.has(col)) cache.set(col, (ctx.load(col) || []).map((d) => normalize(col, d)));
    return cache.get(col);
  };
  const lines = [];
  const writes = [];
  let quick = [];
  const state = { ...(ctx.state || {}) };
  const now = ctx.now || Date.now();
  const qopts = { today, weekStart: W };

  const say = (...xs) => lines.push(...xs);

  // 圖文卡片：顏色跟計劃版的主題一樣（lineflex.js）
  // 有卡片的時候，下面的快速按鈕用 cardQuick（卡片上已經有的按鈕就不再重複）；
  // 卡片送不出去、改傳純文字時，用原本的 quick
  const look = lookOf(settings, ctx.site || '');
  let card = null;
  let alt = '';
  let cardQuick = [];
  const setCard = (c, a, q = []) => {
    card = c;
    alt = a;
    cardQuick = q.slice();
  };
  const addQuick = (q) => {
    quick.push(q);
    if (card) cardQuick.push(q);
  };
  const doneAct = (t) => postAction('完成', `a=done&id=${encodeURIComponent(t.id)}${t.occ ? `&occ=${t.occ}` : ''}`, `完成「${clip(t.title, 20)}」`);
  // 「⋯」：改日期、改時間、移到今天／明天、刪除
  const moreAct = (t) => postAction('⋯', `a=menu&id=${encodeURIComponent(t.id)}${t.occ ? `&occ=${t.occ}` : ''}`, `改「${clip(t.title, 20)}」`);
  // 逾期的任務：全部移到今天／明天（卡片上的一排小按鈕）
  const moveAllRow = (all, choices) => box('horizontal', choices.map(([label, to, shown]) => choiceButton(look, label, postAction(label, `a=move&all=${all}&to=${to}`, shown))), { spacing: 'sm', margin: 'md' });
  const taskTitle = (t, n = 60) => `${t.time ? `${t.time} ` : ''}${clip(t.title, n)}${t.priority === 'high' ? ' ❗' : ''}`;
  const evTime = (e) => (e.allDay ? '整天' : e.end ? `${e.time}–${e.end}` : e.time);
  const classSub = (c) => [c.room, c.teacher].filter(Boolean).map((x) => clip(x, 20)).join('・');
  const softAccent = mix(look.accent, look.paper, 0.45);

  // 寫入，順便記下怎麼「復原」
  const undo = [];
  function create(col, data, id = ctx.newId()) {
    const doc = newDoc(col, data);
    writes.push({ op: 'set', col, id, data: doc });
    undo.push({ op: 'delete', col, id });
    const list = cache.get(col);
    if (list) list.push(normalize(col, { id, ...doc }));
    return id;
  }
  function update(col, id, data, before) {
    const patch = { ...data, updatedAt: now };
    writes.push({ op: 'update', col, id, data: patch });
    undo.push({ op: 'update', col, id, data: { ...before, updatedAt: now } });
  }
  function remember(label) {
    state.last = { at: now, label, undo: undo.slice() };
  }
  function setList(items) {
    state.list = items.slice(0, LIST_MAX);
    state.listAt = now;
  }
  const doneButtons = (n, max = 3) => Array.from({ length: Math.min(n, max) }, (_, i) => `完成 ${i + 1}`);

  // 一題一題問：flow = { kind, step, data, at }
  function ask(kind, step, data, question, options = []) {
    state.flow = { kind, step, data, at: now };
    say(...[].concat(question));
    quick = [...options, CANCEL];
  }
  function endFlow() {
    state.flow = null;
  }

  // #標籤：沒有的就建立（跟網站一樣依序拿下一個顏色）
  function tagIds(names) {
    let tags = settings.tags.slice();
    const ids = [];
    const created = [];
    for (const raw of names) {
      const name = cleanTagName(raw);
      if (!name) continue;
      let tag = tags.find((t) => t.name.toLowerCase() === name.toLowerCase());
      if (!tag) {
        if (tags.length >= MAX_TAGS) continue;
        const used = new Set(tags.map((t) => t.color));
        const color = TAG_COLORS.map((c) => c.id).find((c) => !used.has(c)) || TAG_COLORS[tags.length % TAG_COLORS.length].id;
        tag = { id: `g${ctx.newId().slice(0, 12)}`, name, color };
        tags = [...tags, tag];
        created.push(tag);
      }
      if (!ids.includes(tag.id)) ids.push(tag.id);
    }
    if (created.length) {
      settings.tags = tags;
      writes.push({ op: 'settings', data: { tags } });
    }
    return { ids, created };
  }

  // ---------- 任務 ----------
  function saveTask(p, { kind = '任務' } = {}) {
    const { ids, created } = tagIds(p.tags || []);
    const data = { title: p.title.slice(0, 300), date: p.date || '', time: p.time || '', priority: p.priority || 'none', tags: ids };
    if (p.duration) data.duration = Math.min(Math.max(p.duration, 5), 24 * 60);
    create('tasks', data);
    const parts = [];
    if (data.date) parts.push(dayLabel(data.date, today));
    if (data.time) parts.push(p.duration ? `${data.time}–${endTime({ time: data.time, duration: data.duration })}` : data.time);
    parts.push(...quickLabels({ ...p, date: '', time: '', duration: data.time ? 0 : p.duration || 0 }, today));
    say(`✅ ${kind}：${p.title}`);
    if (parts.length) say(`　${parts.join('，')}`);
    else say('　沒有日期，放在「待辦」');
    if (created.length) say(`　新標籤 ${created.map((t) => `#${t.name}`).join(' ')}`);
    remember(`${kind}「${p.title}」`);
    quick = ['復原'];
    if (data.date) quick.push({ label: `看 ${fmtShort(data.date)}`, text: `${fmtShort(data.date)} 行程` });
    const see = data.date
      ? button(look, `看 ${fmtShort(data.date)}`, sayAction(`看 ${fmtShort(data.date)}`, `${fmtShort(data.date)} 行程`))
      : button(look, '看待辦', sayAction('看待辦', '待辦'));
    setCard(bubble(look, {
      size: 'kilo',
      art: 'slim',
      body: [
        tag(look, kind === '行程' ? '📅 新增了行程' : '✅ 新增了任務', look.tapes[0], { first: true }),
        ftext(p.title, { size: 'lg', weight: 'bold', color: look.ink, margin: 'md', wrap: true, maxLines: 4 }),
        line(look, parts.length ? parts.join('，') : '沒有日期，放在「待辦」'),
        created.length ? note(look, `新標籤 ${created.map((t) => `#${t.name}`).join(' ')}`) : null,
      ],
      foot: [button(look, '復原', sayAction('復原')), see],
    }), `✅ ${kind}：${p.title}${parts.length ? `（${parts.join('，')}）` : ''}`);
  }

  function addTask(raw) {
    const p = parseQuick(raw, qopts);
    if (!p.title) {
      say('要記什麼呢？例如「明天下午3點 家教課」');
      return;
    }
    saveTask(p);
  }

  function taskLine(t, n) {
    const mark = isDone(t) ? '☑' : '☐';
    const time = t.time ? `${t.time} ` : '';
    const pri = t.priority === 'high' ? ' ❗' : '';
    return `${n}. ${mark} ${time}${clip(t.title, 60)}${pri}`;
  }

  function eventLines(from, to) {
    if (typeof ctx.events !== 'function') return [];
    let list = [];
    try {
      list = ctx.events(from, to) || [];
    } catch (err) {
      return ['　（Google 日曆暫時讀不到）'];
    }
    return list;
  }

  const classLine = (c) => `・${classTime(c)} ${clip(c.name, 30)}${c.room ? `（${clip(c.room, 20)}）` : ''}`;

  // 某一天：課表的課、任務（重複的也展開）、Google 日曆
  function showDay(key) {
    const tasks = load('tasks');
    const list = expandTasks(tasks, key, key).sort(compareTasks);
    const classes = classesOn(load('classes'), key);
    const items = [];
    say(`📅 ${dayLabel(key, today)}`);
    if (classes.length) {
      say('', `📚 ${key === today ? '今天' : '這天'}的課`);
      for (const c of classes) say(classLine(c));
      say('', '✅ 任務');
    }
    if (!list.length) say('　沒有排任務');
    for (const t of list) {
      items.push({ col: 'tasks', id: t.id, occ: t.occ || '' });
      say(taskLine(t, items.length));
    }
    if (key === today) {
      const overdue = tasks.filter((t) => !isRepeating(t) && !isDone(t) && t.date && t.date < today).sort(compareTasks);
      if (overdue.length) {
        say('', `⚠️ 逾期 ${overdue.length} 項`);
        for (const t of overdue.slice(0, 10)) {
          items.push({ col: 'tasks', id: t.id, occ: '' });
          say(`${taskLine(t, items.length)}（${fmtShort(t.date)}）`);
        }
      }
    }
    const events = eventLines(key, key);
    if (events.length) {
      say('', '🗓 Google 日曆');
      for (const e of events) say(typeof e === 'string' ? e : `・${e.allDay ? '整天' : e.end ? `${e.time}–${e.end}` : e.time} ${clip(e.title, 50)}`);
    }
    setList(items);
    const open = items.filter((i) => {
      const t = tasks.find((x) => x.id === i.id);
      return t && !(i.occ ? t.doneOn[i.occ] : isDone(t));
    }).length;
    if (open) say('', '做完了直接打號碼，例如「1」');
    quick = open ? doneButtons(items.length) : [];
    const overdue = key === today ? tasks.filter((t) => !isRepeating(t) && !isDone(t) && t.date && t.date < today).sort(compareTasks) : [];
    const sum = daySummary(classes.length, list.filter((t) => !isDone(t)).length, events.filter((e) => typeof e !== 'string').length, overdue.length);
    setCard(fit((lim) => bubble(look, {
      head: header(look, `📅 ${dayLabel(key, today)}`, sum),
      body: dayBody(key, { classes, list, overdue, events }, lim),
      foot: [
        button(look, '新增行程', sayAction('新增行程'), { primary: true }),
        key === today ? button(look, '看明天', sayAction('看明天', '明天行程')) : button(look, '看今天', sayAction('看今天', '今天行程')),
      ],
    })), `📅 ${dayLabel(key, today)}：${sum}`);
  }

  // 「2 堂課、3 件事、1 個行程」
  function daySummary(nClasses, nTasks, nEvents, nOverdue = 0) {
    const parts = [];
    if (nClasses) parts.push(`${nClasses} 堂課`);
    if (nTasks) parts.push(`${nTasks} 件事`);
    if (nEvents) parts.push(`${nEvents} 個行程`);
    if (nOverdue) parts.push(`${nOverdue} 項逾期`);
    return parts.length ? parts.join('、') : '沒有排事情 🎉';
  }

  // 某一天的卡片內容：課、任務（有「完成」）、逾期、Google 日曆
  function dayBody(key, { classes = [], list = [], overdue = [], events = [], extra = [], taskLabel = '任務' }, lim = FIT_STEPS[0]) {
    const body = [];
    const section = (name, color) => body.push(tag(look, name, color, { first: !body.length }));
    const more = (n, shown, unit, tail = '') => (n > shown ? body.push(note(look, `還有 ${n - shown} ${unit}${tail}`)) : 0);
    if (classes.length) {
      section(key === today ? '今天的課' : '這天的課', look.tapes[2]);
      for (const c of classes.slice(0, lim.classes)) body.push(classRow(look, c.color, `${classTime(c)}　${clip(c.name, lim.title)}`, classSub(c)));
      more(classes.length, lim.classes, '堂課');
    }
    if (taskLabel) {
      section(taskLabel, look.tapes[1]);
      if (!list.length) body.push(line(look, '沒有排任務'));
      for (const t of list.slice(0, lim.tasks)) body.push(taskRow(look, taskTitle(t, lim.title), { done: isDone(t), action: doneAct(t), more: moreAct(t) }));
      more(list.length, lim.tasks, '項', '，到網站上看');
    }
    if (overdue.length) {
      section(`逾期 ${overdue.length} 項`, softAccent);
      for (const t of overdue.slice(0, lim.overdue)) body.push(taskRow(look, taskTitle(t, lim.title), { action: doneAct(t), more: moreAct(t), sub: `原本是 ${dayLabel(t.date, today)}` }));
      more(overdue.length, lim.overdue, '項', '，傳「待辦」看全部');
      body.push(moveAllRow('overdue', [['全部移到今天', 'today', '逾期的全部移到今天'], ['全部移到明天', 'tomorrow', '逾期的全部移到明天']]));
    }
    const evs = events.filter((e) => typeof e !== 'string');
    if (events.length) {
      section('Google 日曆', look.tapes[3]);
      if (!evs.length) body.push(note(look, 'Google 日曆暫時讀不到'));
      for (const e of evs.slice(0, lim.events)) body.push(timeRow(look, evTime(e), clip(e.title, lim.title)));
      more(evs.length, lim.events, '個行程');
    }
    body.push(...extra);
    return body;
  }

  function showRange(from, to, title) {
    const tasks = load('tasks');
    const list = expandTasks(tasks, from, to).sort(compareTasks);
    const events = eventLines(from, to);
    const allClasses = load('classes');
    const evByDay = new Map();
    for (const e of events) {
      if (typeof e === 'string') continue;
      if (!evByDay.has(e.date)) evByDay.set(e.date, []);
      evByDay.get(e.date).push(e);
    }
    say(`📆 ${title}（${fmtShort(from)}–${fmtShort(to)}）`);
    const items = [];
    let any = false;
    for (let k = from; k <= to; k = addDays(k, 1)) {
      const day = list.filter((t) => t.date === k);
      const evs = evByDay.get(k) || [];
      const classes = classesOn(allClasses, k);
      if (!day.length && !evs.length && !classes.length) continue;
      any = true;
      say('', dayLabel(k, today));
      for (const c of classes) say(`　📚 ${c.start} ${clip(c.name, 30)}`);
      for (const t of day) {
        items.push({ col: 'tasks', id: t.id, occ: t.occ || '' });
        say(taskLine(t, items.length));
      }
      for (const e of evs) say(`　🗓 ${e.allDay ? '' : `${e.time} `}${clip(e.title, 50)}`);
    }
    if (!any) say('　這段時間沒有排任務 🎉');
    setList(items);
    quick = items.length ? doneButtons(items.length) : [];
    // 卡片：一天一個小標籤，課、任務（有「完成」）、Google 日曆
    const open = list.filter((t) => !isDone(t)).length;
    const nEvents = events.filter((e) => typeof e !== 'string').length;
    const nClasses = (() => {
      let n = 0;
      for (let k = from; k <= to; k = addDays(k, 1)) n += classesOn(allClasses, k).length;
      return n;
    })();
    const sum = daySummary(nClasses, open, nEvents);
    const other = title === '這週' ? ['看下週', '下週行程'] : title === '下週' ? ['看這週', '這週行程'] : null;
    setCard(fit((lim) => {
      const body = [];
      let shown = 0;
      let hidden = 0;
      for (let k = from; k <= to; k = addDays(k, 1)) {
        const day = list.filter((t) => t.date === k);
        const evs = evByDay.get(k) || [];
        const classes = classesOn(allClasses, k);
        if (!day.length && !evs.length && !classes.length) continue;
        body.push(tag(look, dayLabel(k, today), k === today ? look.tapes[0] : look.tapes[1], { first: !body.length }));
        for (const c of classes.slice(0, 2)) body.push(timeRow(look, c.start || '📚', `📚 ${clip(c.name, lim.title)}`));
        if (classes.length > 2) body.push(note(look, `還有 ${classes.length - 2} 堂課`, { margin: 'xs' }));
        for (const t of day) {
          if (shown >= lim.items) {
            hidden++;
            continue;
          }
          body.push(taskRow(look, taskTitle(t, lim.title), { done: isDone(t), action: doneAct(t), more: moreAct(t) }));
          shown++;
        }
        for (const e of evs.slice(0, 2)) body.push(timeRow(look, evTime(e), `🗓 ${clip(e.title, lim.title)}`));
        if (evs.length > 2) body.push(note(look, `還有 ${evs.length - 2} 個行程`, { margin: 'xs' }));
      }
      if (hidden) body.push(note(look, `還有 ${hidden} 項任務沒列出來，到網站上看`));
      if (!body.length) body.push(line(look, '這段時間沒有排事情 🎉', { margin: 'none' }));
      return bubble(look, {
        head: header(look, `📆 ${title}`, `${fmtShort(from)}–${fmtShort(to)}・${sum}`),
        body,
        foot: other ? [button(look, other[0], sayAction(other[0], other[1]))] : [],
      });
    }), `📆 ${title}（${fmtShort(from)}–${fmtShort(to)}）：${sum}`);
  }

  // 還沒做完的任務（回傳清單上有幾項）
  function listOpenTasks(title = '📋 還沒做完的') {
    const tasks = load('tasks');
    const items = [];
    const open = tasks.filter((t) => !isRepeating(t) && !isDone(t));
    const overdue = open.filter((t) => t.date && t.date < today).sort(compareTasks);
    const todays = expandTasks(tasks, today, today).filter((t) => !isDone(t)).sort(compareTasks);
    const soon = open.filter((t) => t.date > today && t.date <= addDays(today, 7)).sort(compareTasks);
    const someday = open.filter((t) => !t.date).sort(compareTasks);
    const section = (label, list, withDate) => {
      if (!list.length) return;
      say('', `${label}（${list.length}）`);
      for (const t of list.slice(0, 10)) {
        if (items.length >= LIST_MAX) return;
        items.push({ col: 'tasks', id: t.id, occ: t.occ || '' });
        say(`${taskLine(t, items.length)}${withDate && t.date ? `（${dayLabel(t.date, today)}）` : ''}`);
      }
      if (list.length > 10) say(`　…還有 ${list.length - 10} 項，到網站上看`);
    };
    say(title);
    section('⚠️ 逾期', overdue, true);
    section('今天', todays, false);
    section('接下來 7 天', soon, true);
    section('沒有日期', someday, false);
    setList(items);
    openCard(title, { overdue, todays, soon, someday });
    return items.length;
  }

  // 還沒做完的任務卡片：每一項都有「完成」，最下面可以新增
  function openCard(title, groups) {
    const total = groups.overdue.length + groups.todays.length + groups.soon.length + groups.someday.length;
    const name = title.replace(/^📋\s*/, '');
    setCard(fit((lim) => {
      const body = [];
      let shown = 0;
      const section = (label, list, color, withDate) => {
        if (!list.length) return;
        body.push(tag(look, `${label}（${list.length}）`, color, { first: !body.length }));
        const n = Math.min(Math.max(1, lim.items - shown), Math.ceil(lim.items / 2), list.length);
        for (const t of list.slice(0, n)) {
          body.push(taskRow(look, taskTitle(t, lim.title), { action: doneAct(t), more: moreAct(t), sub: withDate && t.date ? dayLabel(t.date, today) : '' }));
          shown++;
        }
        if (list.length > n) body.push(note(look, `還有 ${list.length - n} 項，到網站上看`));
        if (list === groups.overdue) body.push(moveAllRow('overdue', [['全部移到今天', 'today', '逾期的全部移到今天'], ['全部移到明天', 'tomorrow', '逾期的全部移到明天']]));
      };
      section('逾期', groups.overdue, softAccent, true);
      section('今天', groups.todays, look.tapes[0], false);
      section('接下來 7 天', groups.soon, look.tapes[1], true);
      section('沒有日期', groups.someday, look.tapes[3], false);
      if (!body.length) body.push(line(look, '全部做完了 🎉', { margin: 'none' }));
      return bubble(look, {
        head: header(look, `📋 ${name}`, total ? `${total} 項` : '沒有了'),
        body,
        foot: [button(look, '＋新增任務', sayAction('＋新增任務', '新增任務'), { primary: true })],
      });
    }), `📋 ${name}：${total ? `${total} 項` : '全部做完了'}`);
  }

  function showTodo() {
    const n = listOpenTasks();
    if (!n) say('　全部做完了 🎉');
    quick = n ? doneButtons(n) : [];
  }

  function completeItems(list) {
    const items = state.list || [];
    const done = [];
    const missing = [];
    for (const n of list) {
      const item = items[n - 1];
      if (!item) {
        missing.push(n);
        continue;
      }
      if (item.col === 'shopping') {
        const it = load('shopping').find((x) => x.id === item.id);
        if (!it) { missing.push(n); continue; }
        if (!it.done) update('shopping', it.id, { done: true, doneAt: now }, { done: false, doneAt: null });
        done.push(`${n}. ${it.name}`);
        continue;
      }
      const t = load('tasks').find((x) => x.id === item.id);
      if (!t) { missing.push(n); continue; }
      if (item.occ) {
        if (!t.doneOn[item.occ]) update('tasks', t.id, { doneOn: { ...t.doneOn, [item.occ]: true } }, { doneOn: t.doneOn });
      } else if (!isDone(t)) {
        update('tasks', t.id, { status: 'done', doneAt: now }, { status: t.status, doneAt: t.doneAt });
      }
      done.push(`${n}. ${t.title}`);
    }
    if (done.length) {
      say('☑ 完成了！', ...done.map((x) => `　${x}`));
      remember(`完成 ${done.length} 項`);
    }
    if (missing.length) say(`找不到第 ${missing.join('、')} 項。先看「今天行程」或「待辦」的清單，再打號碼。`);
    quick = done.length ? ['復原'] : [];
  }

  function completeByName(word) {
    const key = word.toLowerCase();
    const tasks = load('tasks');
    const open = [
      ...tasks.filter((t) => !isRepeating(t) && !isDone(t)),
      ...expandTasks(tasks.filter(isRepeating), today, today).filter((t) => !isDone(t)),
    ].filter((t) => t.title.toLowerCase().includes(key));
    if (!open.length) {
      say(`找不到還沒做完、名字有「${word}」的任務。`);
      return;
    }
    if (open.length === 1) {
      setList([{ col: 'tasks', id: open[0].id, occ: open[0].occ || '' }]);
      completeItems([1]);
      return;
    }
    say(`有 ${open.length} 個任務有「${word}」，要完成哪一個？`);
    const items = [];
    for (const t of open.sort(compareTasks).slice(0, 10)) {
      items.push({ col: 'tasks', id: t.id, occ: t.occ || '' });
      say(`${taskLine(t, items.length)}${t.date ? `（${dayLabel(t.date, today)}）` : ''}`);
    }
    setList(items);
    say('打號碼就好，例如「1」');
    quick = doneButtons(items.length);
  }

  // ---------- 記帳 ----------
  function saveMoney({ type, amount, cat, title, date }) {
    const cats = catsOf(settings);
    const currency = LEDGER_CURRENCY;
    const value = roundMoney(Math.min(amount, MONEY_MAX), currency);
    const c = cats.find((x) => x.id === cat && x.type === type) || catOf({ cat, type }, cats);
    const day = date || today;
    load('ledger'); // 先讀進來，新的這筆才會一起算進這個月
    create('ledger', { type, amount: value, currency, cat: c.id, title: String(title || '').slice(0, 200), date: day });
    say(`💰 ${type === 'in' ? '收入' : '支出'} ${fmtMoney(value, currency)}：${title || c.name}`);
    say(`　${c.emoji} ${c.name}${date && date !== today ? `，${dayLabel(date, today)}` : ''}`);
    remember(`記帳 ${fmtMoney(value, currency)}`);
    quick = ['復原', '今天花多少', '這個月花多少'];
    // 收據卡片：金額、分類、這個月花了多少（有設預算就看還剩多少）
    const month = day.slice(0, 7);
    const sum = summarize(load('ledger').filter((e) => e.date.slice(0, 7) === month), currency, cats);
    const body = [
      kvRow(look, '項目', clip(title || c.name, 40)),
      kvRow(look, '分類', `${c.emoji} ${c.name}`),
      kvRow(look, '日期', dayLabel(day, today)),
      separator(look),
      ...(type === 'in'
        ? [kvRow(look, `${Number(month.slice(5))} 月收入`, fmtMoney(sum.in, currency), { strong: true })]
        : budgetRows(month, sum.out, `${Number(month.slice(5))} 月支出`)),
    ];
    setCard(bubble(look, {
      head: header(look, type === 'in' ? '💰 記了一筆收入' : '💸 記了一筆支出', '', [ftext(fmtMoney(value, currency), { size: 'xxl', weight: 'bold', color: look.ink, margin: 'sm' })], { art: 'slim' }),
      body,
      foot: [button(look, '復原', sayAction('復原')), button(look, '這個月花多少', sayAction('這個月花多少'))],
    }), `💰 ${type === 'in' ? '收入' : '支出'} ${fmtMoney(value, currency)}：${title || c.name}（${Number(month.slice(5))} 月${type === 'in' ? '收入' : '支出'} ${fmtMoney(type === 'in' ? sum.in : sum.out, currency)}）`, ['今天花多少']);
  }

  // 這個月花了多少；有設每月預算的話，加一條進度條和還剩多少
  function budgetRows(month, spent, label) {
    const cur = LEDGER_CURRENCY;
    const budget = settings.budget;
    const rows = [kvRow(look, label, fmtMoney(spent, cur), { strong: true })];
    if (!budget) return rows;
    const pct = Math.round((spent / budget) * 100);
    const left = roundMoney(budget - spent, cur);
    const color = left < 0 ? look.tag('red') : pct >= 80 ? look.tag('orange') : look.accentStrong;
    rows.push(bar(look, Math.min(100, pct), color));
    let msg;
    if (left < 0) msg = `超出預算 ${fmtMoney(-left, cur)}`;
    else if (month === today.slice(0, 7)) {
      const daysLeft = daysInMonth(month) - Number(today.slice(8)) + 1;
      msg = `預算 ${fmtMoney(budget, cur)}，還剩 ${fmtMoney(left, cur)}，平均每天可以花 ${fmtMoney(Math.floor(left / daysLeft), cur)}`;
    } else msg = `預算 ${fmtMoney(budget, cur)}，用了 ${pct}%`;
    rows.push(line(look, msg, { size: 'xs' }));
    return rows;
  }

  function addMoney(raw, { strict }) {
    const cats = catsOf(settings);
    const p = parseMoney(raw, { ...qopts, cats });
    if (p.amount === null || p.amount <= 0) {
      if (!strict) return false;
      say('沒看到金額喔，例如「記帳 午餐 120」或「收入 家教 2000」');
      return true;
    }
    saveMoney(p);
    return true;
  }

  function showMoney(from, to, title) {
    const cats = catsOf(settings);
    const cur = LEDGER_CURRENCY;
    const entries = load('ledger').filter((e) => e.date >= from && e.date <= to);
    const sum = summarize(entries, cur, cats);
    say(`💰 ${title}`);
    if (!entries.length) {
      say('　還沒有記帳');
      quick = ['記帳'];
      return;
    }
    say(`支出 ${fmtMoney(sum.out, cur)}`, `收入 ${fmtMoney(sum.in, cur)}`, `結餘 ${fmtMoney(sum.net, cur, { sign: true })}`);
    const top = [...sum.byCat].sort((a, b) => b[1] - a[1]).slice(0, 3);
    if (top.length) say(`花最多：${top.map(([id, v]) => `${cats.find((c) => c.id === id)?.name || '其他'} ${fmtMoney(v, cur)}`).join('、')}`);
    for (const [c, o] of sum.others) say(`（另外 ${c}：支出 ${fmtMoney(o.out, c)}，收入 ${fmtMoney(o.in, c)}）`);
    const recent = entries.slice().sort((a, b) => (a.date === b.date ? b.createdAt - a.createdAt : a.date < b.date ? 1 : -1)).slice(0, 8);
    say('', from === to ? '明細' : '最近幾筆');
    for (const e of recent) {
      const c = catOf(e, cats);
      const amt = fmtMoney(e.type === 'in' ? e.amount : -e.amount, e.currency || cur, { sign: true });
      say(`・${from === to ? '' : `${fmtShort(e.date)} `}${c.emoji} ${clip(e.title || c.name, 30)} ${amt}`);
    }
    // 其他時段（現在看的這個就不用再放）
    const thisMonth = from === `${today.slice(0, 7)}-01` && to === today;
    quick = [from === today && to === today ? '' : '今天花多少', thisMonth ? '' : '這個月花多少', '上個月花多少'].filter(Boolean);
    if (title.endsWith(' 月') && !thisMonth) quick = quick.filter((q) => q !== '上個月花多少');
    // 卡片：支出（有預算就看還剩多少）、收入、結餘、花最多的、最近幾筆
    const month = from.slice(0, 7);
    const wholeMonth = from === `${month}-01` && to.slice(0, 7) === month && from !== to;
    const body = [
      ...(wholeMonth ? budgetRows(month, sum.out, '支出') : [kvRow(look, '支出', fmtMoney(sum.out, cur), { strong: true })]),
      kvRow(look, '收入', fmtMoney(sum.in, cur)),
      kvRow(look, '結餘', fmtMoney(sum.net, cur, { sign: true })),
    ];
    if (top.length) {
      body.push(tag(look, '花最多', look.tapes[3]));
      for (const [id, v] of top) {
        const c = cats.find((x) => x.id === id) || catOf({ cat: id, type: 'out' }, cats);
        body.push(timeRow(look, c.emoji, c.name, { tail: fmtMoney(v, cur) }));
      }
    }
    body.push(tag(look, from === to ? '明細' : '最近幾筆', look.tapes[1]));
    for (const e of recent.slice(0, 5)) {
      const c = catOf(e, cats);
      body.push(timeRow(look, from === to ? c.emoji : fmtShort(e.date), `${from === to ? '' : `${c.emoji} `}${clip(e.title || c.name, 24)}`, {
        tail: fmtMoney(e.type === 'in' ? e.amount : -e.amount, e.currency || cur, { sign: true }),
      }));
    }
    if (entries.length > 5) body.push(note(look, `一共 ${entries.length} 筆，到網站上看全部`));
    setCard(bubble(look, {
      head: header(look, `💰 ${title}`, `${entries.length} 筆`),
      body,
      foot: [button(look, '記一筆', sayAction('記一筆', '記帳'), { primary: true })],
    }), `💰 ${title}：支出 ${fmtMoney(sum.out, cur)}、收入 ${fmtMoney(sum.in, cur)}`, quick.slice());
  }

  // ---------- 購物清單 ----------
  function splitItems(raw) {
    const out = [];
    let depth = 0;
    let cur = '';
    for (const ch of raw) {
      if ('（('.includes(ch)) depth++;
      if ('）)'.includes(ch)) depth = Math.max(0, depth - 1);
      if (!depth && /[、，,;；\n]/.test(ch)) {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
      } else cur += ch;
    }
    if (cur.trim()) out.push(cur.trim());
    return out.slice(0, 20);
  }

  function addShopping(raw) {
    const cats = shopCatsOf(settings);
    const names = [];
    for (const part of splitItems(raw)) {
      const p = parseShop(part, cats);
      if (!p.name) continue;
      const cat = p.cat || guessShopCat(p.name, cats)?.id || 'other';
      create('shopping', { name: p.name.slice(0, 100), qty: p.qty, store: p.store, price: p.price, note: p.note, cat });
      names.push(`${p.name}${p.qty ? ` ${p.qty}` : ''}`);
    }
    if (!names.length) {
      say('要買什麼呢？例如「買 牛奶、蛋 x2」');
      return;
    }
    say(`🛒 加進購物清單：${names.join('、')}`);
    remember(`購物 ${names.length} 項`);
    quick = ['復原', '購物清單'];
  }

  // 回傳清單上有幾項
  function listShopping() {
    const cats = shopCatsOf(settings);
    const items = load('shopping').filter((i) => !i.done);
    if (!items.length) return 0;
    say(`🛒 購物清單（${items.length}）`);
    const list = [];
    const order = [...cats.filter((c) => c.id !== 'other'), ...cats.filter((c) => c.id === 'other')];
    for (const c of order) {
      const group = items.filter((i) => shopCatOf(i, cats).id === c.id);
      if (!group.length) continue;
      say('', `${c.emoji} ${c.name}`);
      for (const i of group) {
        if (list.length >= LIST_MAX) break;
        list.push({ col: 'shopping', id: i.id });
        say(`${list.length}. ${i.name}${i.qty ? ` ${i.qty}` : ''}${i.store ? `（${i.store}）` : ''}`);
      }
    }
    setList(list);
    // 卡片：一類一個小標籤，每樣東西右邊有「買好了」
    setCard(fit((lim) => {
      const body = [];
      let shown = 0;
      let g = 0;
      for (const c of order) {
        const group = items.filter((i) => shopCatOf(i, cats).id === c.id);
        if (!group.length) continue;
        body.push(tag(look, `${c.emoji} ${c.name}`, look.tapes[g++ % 4], { first: !body.length }));
        const n = Math.min(Math.max(1, lim.items + 2 - shown), group.length);
        for (const i of group.slice(0, n)) {
          body.push(taskRow(look, `${clip(i.name, lim.title)}${i.qty ? ` ${clip(i.qty, 10)}` : ''}`, {
            action: postAction('買好了', `a=buy&id=${encodeURIComponent(i.id)}`, `買好了「${clip(i.name, 20)}」`),
            chipLabel: '買好了',
            sub: i.store ? clip(i.store, 20) : '',
          }));
          shown++;
        }
        if (group.length > n) body.push(note(look, `還有 ${group.length - n} 樣，到網站上看`));
      }
      body.push(note(look, '要加東西，直接打名字就好，例如「牛奶、蛋 x2」'));
      return bubble(look, {
        head: header(look, '🛒 購物清單', `${items.length} 樣要買`),
        body,
        foot: [button(look, '＋新增', sayAction('＋新增', '新增購物'), { primary: true })],
      });
    }), `🛒 購物清單：${items.slice(0, 8).map((i) => i.name).join('、')}${items.length > 8 ? '…' : ''}`);
    return list.length;
  }

  function showShopping() {
    const n = listShopping();
    if (!n) {
      ask('shop', 'items', {}, ['🛒 購物清單是空的', '要買什麼？可以一次打好幾樣，用頓號隔開，例如「牛奶、蛋 x2」']);
      return;
    }
    say('', '買好了直接打號碼，例如「1」；要加東西就直接打名字');
    ask('shopmenu', 'pick', {}, [], [{ label: '＋新增', text: '新增購物' }, ...doneButtons(n)]);
  }

  // ---------- 課表 ----------
  const NO_CLASSES = '📚 還沒有課表。到計劃版的「課表」新增，今天的課就會出現在這裡。';

  function showClassesDay(key) {
    const classes = classesOn(load('classes'), key);
    if (!load('classes').length) {
      say(NO_CLASSES);
      return;
    }
    say(`📚 ${dayLabel(key, today)}的課`);
    if (!classes.length) say('　沒有課 🎉');
    for (const c of classes) say(`${classLine(c)}${c.teacher ? `，${clip(c.teacher, 20)}` : ''}`);
    const other = key === today ? ['看明天的課', '明天的課'] : ['看今天的課', '今天的課'];
    setCard(fit((lim) => bubble(look, {
      head: header(look, `📚 ${dayLabel(key, today)}的課`, classes.length ? `${classes.length} 堂課` : '沒有課 🎉'),
      body: classes.length
        ? [...classes.slice(0, lim.classes + 3).map((c) => classRow(look, c.color, `${classTime(c)}　${clip(c.name, lim.title)}`, classSub(c))),
          classes.length > lim.classes + 3 ? note(look, `還有 ${classes.length - lim.classes - 3} 堂課`) : null]
        : [line(look, '沒有課，好好休息 🎉', { margin: 'none' })],
      foot: [button(look, other[0], sayAction(other[0], other[1])), button(look, '整個課表', sayAction('整個課表', '課表'))],
    })), `📚 ${dayLabel(key, today)}的課：${classes.length ? classes.map((c) => `${c.start} ${c.name}`).join('、') : '沒有課'}`);
  }

  function showTimetable() {
    const all = load('classes').filter((c) => classStatus(c, today) !== 'ended' && c.days.length && c.start).sort(compareClasses);
    if (!all.length) {
      say(NO_CLASSES);
      return;
    }
    say('📚 課表');
    const days = orderedWeekdays(W).map((d) => [d, all.filter((c) => c.days.includes(d))]).filter(([, list]) => list.length);
    for (const [d, list] of days) {
      say('', `星期${WEEKDAYS[d]}${d === weekdayOf(today) ? '（今天）' : ''}`);
      for (const c of list) say(`${classLine(c)}${classStatus(c, today) === 'upcoming' ? `（${fmtShort(c.from)} 開始）` : ''}`);
    }
    const total = days.reduce((n, [, list]) => n + list.length, 0);
    setCard(fit((lim) => {
      const body = [];
      let shown = 0;
      let g = 0;
      for (const [d, list] of days) {
        body.push(tag(look, `星期${WEEKDAYS[d]}${d === weekdayOf(today) ? '（今天）' : ''}`, look.tapes[g++ % 4], { first: !body.length }));
        for (const c of list) {
          if (shown >= lim.items + 4) break;
          const later = classStatus(c, today) === 'upcoming' ? `${fmtShort(c.from)} 開始` : '';
          body.push(classRow(look, c.color, `${classTime(c)}　${clip(c.name, lim.title)}`, [classSub(c), later].filter(Boolean).join('・')));
          shown++;
        }
      }
      if (total > shown) body.push(note(look, `還有 ${total - shown} 堂，到網站的「課表」看全部`));
      return bubble(look, { head: header(look, '📚 課表', `一週 ${total} 堂課`), body });
    }), `📚 課表：一週 ${total} 堂課`);
  }

  // ---------- 朋友、生日、重要日子 ----------
  function addFriend(raw) {
    const p = parseFriend(raw);
    if (!p.name) {
      say('要記哪位朋友？例如「朋友 小美 3/14 喜歡貓」');
      return;
    }
    const friends = load('friends');
    const old = friendFor({ name: p.name }, friends);
    if (old) {
      const m = mergeResponse(old, { birthday: p.birthday, likes: p.likes, dislikes: [], note: '' });
      const data = { birthday: m.birthday, likes: m.likes };
      if (p.group) data.group = p.group;
      update('friends', old.id, data, { birthday: old.birthday, likes: old.likes, group: old.group });
      say(`🎂 更新了「${old.name}」${m.birthday ? `：生日 ${birthdayText(m.birthday)}` : ''}${p.likes.length ? `，喜歡 ${m.likes.join('、')}` : ''}`);
    } else {
      create('friends', { name: p.name, birthday: p.birthday, group: p.group, likes: p.likes, remind: true });
      say(`🎂 記下朋友：${p.name}${p.birthday ? `，生日 ${birthdayText(p.birthday)}` : '（還沒有生日）'}${p.likes.length ? `，喜歡 ${p.likes.join('、')}` : ''}`);
    }
    remember(`朋友「${p.name}」`);
    quick = ['復原', '生日'];
  }

  function birthdayText(b) {
    const m = /^(?:(\d{4})-|--)(\d{2})-(\d{2})$/.exec(b || '');
    if (!m) return '';
    return `${m[1] ? `${m[1]}/` : ''}${Number(m[2])}/${Number(m[3])}`;
  }

  // 生日（朋友、重要日子裡的生日），照還有幾天排
  function birthdayRows() {
    const rows = [];
    for (const f of load('friends')) {
      const info = birthdayInfo(f, today);
      if (!info) continue;
      rows.push({
        days: info.days, emoji: '🎂', title: `${f.name} 生日`, target: info.target,
        when: info.days === 0 ? '今天！' : `還有 ${info.days} 天`,
        sub: [fmtShort(info.target), info.age ? `滿 ${info.age} 歲` : '', f.likes.length ? `喜歡 ${f.likes.slice(0, 3).join('、')}` : ''].filter(Boolean).join('・'),
        line: `🎂 ${f.name} ${fmtShort(info.target)}${info.days === 0 ? '（今天！）' : `（還有 ${info.days} 天${info.age ? `，滿 ${info.age} 歲` : ''}）`}${f.likes.length ? `\n　喜歡：${f.likes.slice(0, 5).join('、')}` : ''}`,
      });
    }
    for (const d of load('dates')) {
      if (d.kind !== 'birthday') continue;
      const info = dateInfo(d, today);
      if (!info) continue;
      rows.push({
        days: info.days, emoji: '🎂', title: d.title, target: info.target,
        when: info.isToday ? '今天！' : `還有 ${info.days} 天`,
        sub: [fmtShort(info.target), info.small].filter(Boolean).join('・'),
        line: `🎂 ${d.title} ${fmtShort(info.target)}${info.isToday ? '（今天！）' : `（還有 ${info.days} 天${info.small ? `，${info.small}` : ''}）`}`,
      });
    }
    return rows.sort((a, b) => a.days - b.days);
  }

  // 重要日子（倒數、紀念日、正數），已經過了的不算；onlyOthers：生日另外列的時候不重複
  function dateRows(onlyOthers) {
    return load('dates')
      .filter((d) => !onlyOthers || d.kind !== 'birthday')
      .map((d) => ({ d, info: dateInfo(d, today) }))
      .filter((r) => r.info && !r.info.past)
      .sort((a, b) => (a.info.counting ? 1e6 : a.info.days) - (b.info.counting ? 1e6 : b.info.days))
      .map(({ d, info }) => {
        const when = info.counting ? info.small : info.isToday ? '今天！' : `還有 ${info.days} 天`;
        return {
          emoji: emojiOf(d), title: d.title, when, sub: [fmtShort(info.target), info.counting ? '' : info.small].filter(Boolean).join('・'),
          line: `${emojiOf(d)} ${d.title}：${info.counting ? info.small : info.isToday ? '今天！' : `還有 ${info.days} 天${info.small ? `，${info.small}` : ''}`}（${fmtShort(info.target)}）`,
        };
      });
  }

  // 生日和重要日子的卡片（只要生日、只要重要日子、或兩個都要）
  function daysCard(title, sections) {
    const total = sections.reduce((n, sec) => n + sec.rows.length, 0);
    setCard(fit((lim) => {
      const body = [];
      sections.forEach((sec, i) => {
        if (!sec.rows.length) return;
        if (sections.length > 1) body.push(tag(look, sec.label, look.tapes[i % 4], { first: !body.length }));
        const n = Math.min(sec.rows.length, lim.items - 2);
        for (const r of sec.rows.slice(0, n)) body.push(dayRow(look, r.emoji, clip(r.title, lim.title), r.sub, r.when));
        if (sec.rows.length > n) body.push(note(look, `還有 ${sec.rows.length - n} 個，到網站上看`));
      });
      return bubble(look, { head: header(look, title, `${total} 個`), body });
    }), `${title}：${sections.flatMap((sec) => sec.rows.slice(0, 3)).map((r) => `${r.title}（${r.when}）`).join('、')}`);
  }

  function showBirthdays() {
    const rows = birthdayRows();
    if (!rows.length) {
      say('還沒有記任何生日。傳「朋友 小美 3/14」就能記。');
      return;
    }
    const soon = rows.filter((r) => r.days <= 60);
    say(soon.length ? '🎂 接下來 60 天的生日' : '🎂 接下來的生日');
    for (const r of (soon.length ? soon : rows).slice(0, 10)) say(r.line);
    daysCard(soon.length ? '🎂 接下來 60 天的生日' : '🎂 接下來的生日', [{ label: '生日', rows: (soon.length ? soon : rows).slice(0, 10) }]);
  }

  // 選單第二頁的「生日和重要日子」：兩種一起列
  function showDays() {
    const births = birthdayRows().filter((r) => r.days <= 60).slice(0, 10);
    const others = dateRows(true).slice(0, 12);
    if (!births.length && !others.length) {
      say('還沒有記生日和重要日子。傳「朋友 小美 3/14」記生日，傳「倒數 12/20 回台灣」加重要日子。');
      return;
    }
    say('🎂 生日和重要日子');
    if (others.length) say('', '重要日子', ...others.map((r) => r.line));
    if (births.length) say('', '接下來 60 天的生日', ...births.map((r) => r.line));
    daysCard('🎂 生日和重要日子', [{ label: '⏳ 重要日子', rows: others }, { label: '🎂 接下來的生日', rows: births }]);
  }

  function addDate(raw, prefix) {
    const p = parseQuick(raw, qopts);
    if (!p.date || !p.title) {
      say('要哪一天、什麼事？例如「倒數 12/20 回台灣」');
      return;
    }
    const kind = /生日/.test(p.title) ? 'birthday' : prefix === '紀念日' || /紀念/.test(p.title) ? 'anniversary' : 'countdown';
    create('dates', { title: p.title.slice(0, 60), date: p.date, kind });
    const info = dateInfo(normalize('dates', { title: p.title, date: p.date, kind }), today);
    say(`⏳ 重要日子：${p.title}（${dayLabel(p.date, today)}${info && !info.isToday && !info.past ? `，還有 ${info.days} 天` : ''}）`);
    remember(`重要日子「${p.title}」`);
    quick = ['復原', '重要日子'];
  }

  function showDates() {
    const rows = dateRows(false).slice(0, 12);
    if (!rows.length) {
      say('⏳ 還沒有重要日子。傳「倒數 12/20 回台灣」就能加。');
      return;
    }
    say('⏳ 重要日子');
    for (const r of rows) say(r.line);
    daysCard('⏳ 重要日子', [{ label: '重要日子', rows }]);
  }

  // ---------- 找紀錄 ----------
  function search(word) {
    const key = word.toLowerCase();
    const has = (...xs) => xs.some((x) => String(x || '').toLowerCase().includes(key));
    const cats = catsOf(settings);
    const items = [];
    const out = [];
    const tasks = load('tasks').filter((t) => has(t.title, t.notes, ...t.checklist.map((c) => c.text))).sort(compareTasks);
    if (tasks.length) {
      out.push('', `📋 任務（${tasks.length}）`);
      for (const t of tasks.slice(0, 8)) {
        items.push({ col: 'tasks', id: t.id, occ: '' });
        out.push(`${taskLine(t, items.length)}${t.date ? `（${dayLabel(t.date, today)}）` : ''}`);
      }
    }
    const money = load('ledger').filter((e) => has(e.title, e.note)).sort((a, b) => (a.date < b.date ? 1 : -1));
    if (money.length) {
      const total = money.filter((e) => e.type === 'out' && (e.currency || LEDGER_CURRENCY) === LEDGER_CURRENCY).reduce((s, e) => s + e.amount, 0);
      out.push('', `💰 記帳（${money.length} 筆${total ? `，一共花了 ${fmtMoney(roundMoney(total, LEDGER_CURRENCY), LEDGER_CURRENCY)}` : ''}）`);
      for (const e of money.slice(0, 6)) out.push(`・${fmtShort(e.date)} ${clip(e.title || catOf(e, cats).name, 30)} ${fmtMoney(e.type === 'in' ? e.amount : -e.amount, e.currency || LEDGER_CURRENCY, { sign: true })}`);
    }
    const shop = load('shopping').filter((i) => has(i.name, i.note, i.store));
    if (shop.length) out.push('', `🛒 購物（${shop.length}）`, ...shop.slice(0, 6).map((i) => `・${i.done ? '☑' : '☐'} ${i.name}${i.qty ? ` ${i.qty}` : ''}`));
    const classes = load('classes').filter((c) => has(c.name, c.room, c.teacher, c.note));
    if (classes.length) out.push('', `📚 課表（${classes.length}）`, ...classes.slice(0, 6).map((c) => `・${c.days.map((d) => WEEKDAYS[d]).join('、')} ${classLine(c).slice(1)}`));
    const friends = load('friends').filter((f) => has(f.name, f.note, f.group, ...f.likes, ...f.dislikes));
    if (friends.length) out.push('', `🎂 朋友（${friends.length}）`, ...friends.slice(0, 6).map((f) => `・${f.name}${f.birthday ? ` ${birthdayText(f.birthday)}` : ''}${f.likes.length ? `，喜歡 ${f.likes.slice(0, 4).join('、')}` : ''}`));
    const dates = load('dates').filter((d) => has(d.title, d.note));
    if (dates.length) out.push('', `⏳ 重要日子（${dates.length}）`, ...dates.slice(0, 4).map((d) => `・${d.title}（${fmtShort(d.date)}）`));
    if (!out.length) {
      say(`🔍 找不到「${word}」`);
      return;
    }
    say(`🔍「${word}」`, ...out);
    setList(items);
    quick = items.length ? doneButtons(items.length) : [];
  }

  // ---------- 復原 ----------
  function undoLast() {
    const last = state.last;
    if (!last || now - last.at > UNDO_FOR || !last.undo?.length) {
      say('沒有可以復原的（只能取消一小時內、最後一筆）。');
      return;
    }
    for (const op of last.undo) writes.push(op.op === 'update' ? { ...op, data: { ...op.data, updatedAt: now } } : op);
    state.last = null;
    say(`↩️ 已取消：${last.label}`);
    quick = [];
  }

  // ---------- 卡片上的按鈕 ----------
  // data 像 a=done&id=…&occ=2026-11-28（完成任務，重複的任務帶著是哪一天）、a=buy&id=…（買好了）
  // 舊的卡片也能按：用 id 找，不是用號碼，所以不會按錯
  function act(data, pick = null) {
    const p = {};
    for (const part of String(data).split('&')) {
      const i = part.indexOf('=');
      if (i > 0) {
        try {
          p[part.slice(0, i)] = decodeURIComponent(part.slice(i + 1));
        } catch {
          p[part.slice(0, i)] = part.slice(i + 1);
        }
      }
    }
    if (p.a === 'done' && p.id) actDone(p.id, /^\d{4}-\d{2}-\d{2}$/.test(p.occ || '') ? p.occ : '');
    else if (p.a === 'buy' && p.id) actBuy(p.id);
    else if (p.a === 'snooze') say('好，等一下再提醒你 ⏰');
    else if (p.a === 'say') actSay(p.f, p.t || '');
    else if (p.a === 'menu' && p.id) actMenu(p.id, /^\d{4}-\d{2}-\d{2}$/.test(p.occ || '') ? p.occ : '');
    else if (p.a === 'edit' && p.id) actEdit(p.id, p.f, pick);
    else if (p.a === 'move' && (p.id || p.all)) actMove(p);
    else if (p.a === 'del' && p.id) actDel(p.id, p.ok === '1');
    else if (p.a === 'keep') say('好，留著 👍');
    else say('這個按鈕已經不能用了，再按一次選單就好。');
  }

  // 一題一題問的卡片上的選項：只有最新那一題的有用（舊卡片上的按了會說過期，不會被當成一句話）
  function actSay(stamp, value) {
    const flow = state.flow;
    if (!flow || String(flow.at) !== String(stamp) || !(now - flow.at < FLOW_FOR) || !value) {
      say('這個選項已經過期了', '　用最新的那一張卡片，或重新按選單就好。');
      return;
    }
    route(value, null);
  }

  function actDone(id, occ) {
    const tasks = load('tasks');
    const t = tasks.find((x) => x.id === id);
    if (!t) {
      say('找不到這個任務，可能已經在網站上刪掉了。');
      return;
    }
    const name = clip(t.title, 40);
    if (occ ? t.doneOn[occ] : isDone(t)) {
      say(`「${name}」已經完成了 👍`);
      quick = [];
      return;
    }
    if (occ) update('tasks', t.id, { doneOn: { ...t.doneOn, [occ]: true } }, { doneOn: t.doneOn });
    else update('tasks', t.id, { status: 'done', doneAt: now }, { status: t.status, doneAt: t.doneAt });
    const day = occ || t.date;
    say(`☑ 完成了：${name}`);
    if (day === today) {
      const left = expandTasks(tasks, today, today).filter((x) => !isDone(x) && !(x.id === t.id && (x.occ || '') === occ)).length;
      say(left ? `　今天還有 ${left} 件事` : '　今天的事都做完了 🎉');
    }
    remember(`完成「${clip(t.title, 20)}」`);
    quick = ['復原'];
  }

  function actBuy(id) {
    const items = load('shopping');
    const it = items.find((x) => x.id === id);
    if (!it) {
      say('找不到這樣東西，可能已經在網站上刪掉了。');
      return;
    }
    if (it.done) {
      say(`「${clip(it.name, 40)}」已經買好了 👍`);
      quick = ['購物清單'];
      return;
    }
    update('shopping', it.id, { done: true, doneAt: now }, { done: false, doneAt: null });
    const left = items.filter((x) => !x.done && x.id !== id).length;
    say(`☑ 買好了：${clip(it.name, 40)}`, left ? `　還有 ${left} 樣要買` : '　全部買齊了 🎉');
    remember(`買好「${clip(it.name, 20)}」`);
    quick = left ? ['復原', '購物清單'] : ['復原'];
  }

  // ---------- 每天的訊息 ----------
  // 設在晚上 6 點以前：問候＋今天的安排；晚上 6 點以後：改說明天的安排
  // 照設定的時間決定（不是現在幾點），所以「試傳一則」看到的，就是到時候會收到的樣子
  function morningCard(cfg) {
    const hm = cfg.time;
    const evening = toMin(hm) >= 18 * 60;
    const key = evening ? addDays(today, 1) : today;
    const weekend = [0, 6].includes(weekdayOf(key));
    // 國定假日（Apps Script 讀 Google 日曆的台灣國定假日）：跟週末一樣不放課表
    let holiday = '';
    if (typeof ctx.holiday === 'function') {
      try {
        holiday = clip(String(ctx.holiday(key) || '').trim(), 16);
      } catch {
        holiday = '';
      }
    }
    const off = weekend || !!holiday;
    const hello = greetingFor(key, hm, holiday && !weekend ? 'holiday' : weekend);
    const tasks = cfg.show.tasks || cfg.show.dates ? load('tasks') : [];
    const classes = cfg.show.classes && (cfg.weekendClasses || !off) ? classesOn(load('classes'), key) : [];
    const list = cfg.show.tasks ? expandTasks(tasks, key, key).filter((t) => !isDone(t)).sort(compareTasks) : [];
    const overdue = cfg.show.tasks ? tasks.filter((t) => !isRepeating(t) && !isDone(t) && t.date && t.date < today).sort(compareTasks) : [];
    const events = cfg.show.events ? eventLines(key, key) : [];
    const soon = cfg.show.dates ? soonDates(7) : [];
    // 天氣
    let weather = null;
    const place = settings.weatherPlace;
    if (cfg.show.weather && place && typeof ctx.weather === 'function') {
      try {
        const raw = ctx.weather(place);
        const data = raw && Array.isArray(raw.days) ? raw : parseWeather(raw); // 網站上預覽時給的是整理好的
        // 天氣那一句也照設定的時間：早上說今天，晚上說明天（用那個地方的早上 8 點、晚上 8 點來算）
        const [y, mo, d] = today.split('-').map(Number);
        const at = data ? Date.UTC(y, mo - 1, d, evening ? 20 : 8) - (data.offset || 0) * 1000 : now;
        weather = weatherLine(data, place, at);
      } catch {
        weather = null;
      }
    }
    const nEvents = events.filter((e) => typeof e !== 'string').length;
    const sum = daySummary(classes.length, list.length, nEvents, evening ? 0 : overdue.length);
    const when = `${evening ? '明天' : '今天'} ${fmtShort(key)}（${WEEKDAYS[weekdayOf(key)]}）${holiday ? `・${holiday}` : ''}`;
    // 純文字（卡片送不出去時用，也是通知上那一行的來源）
    say(hello, `${when}：${sum}`);
    if (weather) say(`${weather.emoji} ${weather.text}`);
    for (const c of classes) say(classLine(c));
    for (const t of list.slice(0, 10)) say(`☐ ${taskTitle(t)}`);
    if (overdue.length && !evening) say(`⚠️ 逾期 ${overdue.length} 項`);
    for (const e of events) if (typeof e !== 'string') say(`🗓 ${evTime(e)} ${clip(e.title, 50)}`);
    for (const d of soon) say(`${d.emoji} ${d.text}（${d.when}）`);
    // 卡片
    const extra = [];
    if (soon.length) {
      extra.push(tag(look, '快到的日子', look.tapes[0], { first: false }));
      for (const d of soon) extra.push(timeRow(look, d.emoji, d.text, { tail: d.when }));
    }
    const warn = quotaWarn();
    if (warn) {
      say('', warn);
      extra.push(note(look, warn, { margin: 'xl', color: look.accentText }));
    }
    const nothing = !classes.length && !list.length && !(overdue.length && !evening) && !events.length;
    const head = header(look, hello, `${when}・${sum}`, weather ? [ftext(`${weather.emoji} ${weather.text}`, { size: 'sm', color: look.ink2, margin: 'md', wrap: true })] : []);
    setCard(fit((lim) => {
      const body = nothing
        ? [line(look, evening ? '明天沒有排事情，好好休息 🌙' : '今天沒有排事情，好好享受 🎉', { margin: 'none' }), ...extra]
        : dayBody(key, { classes, list, overdue: evening ? [] : overdue, events, extra, taskLabel: cfg.show.tasks ? (evening ? '明天要做的' : '今天要做的') : '' }, lim);
      if (body[0] && body[0].type === 'box' && body[0].margin === 'xl') body[0] = { ...body[0], margin: 'none' };
      return bubble(look, { head, body });
    }), `${hello} ${when}：${sum}${weather ? `｜${weather.text}` : ''}`);
  }

  // ---------- 任務提醒 ----------
  function reminderCard(it) {
    const title = clip(it.title || '任務', 60);
    const day = /^\d{4}-\d{2}-\d{2}$/.test(it.date || '') ? it.date : today;
    const mins = it.time && it.startAt ? Math.round((it.startAt - now) / 60000) : null;
    let lead;
    if (!it.time) lead = day === today ? '今天' : day === addDays(today, 1) ? '明天' : dayLabel(day, today);
    else if (mins === null) lead = '快到了';
    else if (mins <= 1) lead = '現在開始';
    else if (mins < 60) lead = `${mins} 分鐘後`;
    else if (mins < 24 * 60 && day === today) lead = `${Math.floor(mins / 60)} 小時${mins % 60 ? ` ${mins % 60} 分` : ''}後`;
    else lead = day === addDays(today, 1) ? '明天' : dayLabel(day, today);
    const when = it.time ? `${dayLabel(day, today)} ${it.time}${it.end ? `–${it.end}` : ''}` : `${dayLabel(day, today)}（整天）`;
    const id = encodeURIComponent(String(it.id || ''));
    const occ = it.occ ? `&occ=${it.occ}` : '';
    say(`⏰ ${lead}：${title}`, `　${when}`);
    setCard(bubble(look, {
      art: 'slim',
      body: [
        tag(look, `⏰ ${lead}`, look.tapes[0], { first: true }),
        ftext(title, { size: 'lg', weight: 'bold', color: look.ink, margin: 'md', wrap: true, maxLines: 4 }),
        line(look, when),
      ],
      foot: [
        button(look, '完成', postAction('完成', `a=done&id=${id}${occ}`, `完成「${clip(title, 20)}」`), { primary: true }),
      ],
    }), `⏰ ${lead}：${title}（${when}）`);
    // 再提醒：10 分鐘、30 分鐘、1 小時、明天早上
    const later = [['再 10 分鐘', '10', '10 分鐘後再提醒我'], ['再 30 分鐘', '30', '30 分鐘後再提醒我'], ['再 1 小時', '60', '1 小時後再提醒我'], ['明天早上', 'tomorrow', '明天早上再提醒我']];
    card = withChoices(look, card, choiceRows(look, later.map(([label, m, shown]) => ({ label, action: postAction(label, `a=snooze&id=${id}${occ}&m=${m}`, shown) }))));
  }

  // 則數快用完了（用到九成）：每天的訊息、睡前收尾上面提醒一句
  function quotaWarn() {
    const q = ctx.quota;
    if (!q || !(q.limit > 0) || !(q.used >= q.limit * 0.9)) return '';
    return `⚠️ 這個月 LINE 已經用了 ${q.used}／${q.limit} 則，快用完了，接下來會自動省著用（機器人回你的不算）`;
  }

  // ---------- 睡前收尾 ----------
  // 今天還沒做完的、逾期的；都做完了就不傳（empty）
  // 一週的最後一天（cfg.week）：再附上下週一覽；今天都做完了，但下週有事，也照樣傳
  let empty = false;
  let askAi = ''; // 這句要交給 AI 小幫手（Apps Script 會去問 AI，再回覆你）
  // 下週每天有幾件事（任務、Google 日曆的行程），最早的那一件，國定假日；還有下週的生日和重要日子
  function weekAhead() {
    const from = addDays(today, 1);
    const to = addDays(today, 7);
    const tasks = expandTasks(load('tasks'), from, to).filter((t) => !isDone(t)).sort(compareTasks);
    const events = eventLines(from, to).filter((e) => e && typeof e === 'object');
    const days = [];
    let total = 0;
    for (let k = from; k <= to; k = addDays(k, 1)) {
      const ts = tasks.filter((t) => t.date === k);
      const evs = events.filter((e) => e.date === k);
      let holiday = '';
      if (typeof ctx.holiday === 'function') {
        try {
          holiday = ctx.holiday(k) || '';
        } catch {
          holiday = '';
        }
      }
      // 最先列出來的那一件：不是重複的優先（每週固定的運動、課就不用一直列），再來是有時間、比較早的
      const rank = (x) => `${x.rep ? 1 : 0}${x.time ? `0${x.time}` : '1'}`;
      const first = [
        ...evs.map((e) => ({ time: e.allDay ? '' : e.time || '', title: e.title, rep: false })),
        ...ts.map((t) => ({ time: t.time || '', title: t.title, rep: isRepeating(t) })),
      ].sort((a, b) => (rank(a) < rank(b) ? -1 : rank(a) > rank(b) ? 1 : 0))[0] || null;
      const n = ts.length + evs.length;
      total += n;
      days.push({ key: k, n, first, holiday });
    }
    return { from, to, days, total, dates: soonDates(7, 1) };
  }
  const weekDayText = (d, n = 14) => {
    const parts = [];
    if (d.holiday) parts.push(`🎌 ${clip(d.holiday, 8)}`);
    parts.push(d.n ? `${d.n} 件` : '沒事');
    if (d.first) parts.push(`${d.first.time ? `${d.first.time} ` : ''}${clip(d.first.title, n)}`);
    return parts.join('・');
  };
  const weekDayLabel = (key) => `${WEEKDAYS[weekdayOf(key)]} ${fmtShort(key)}`;

  function eveningCard(cfg = {}, opts = {}) {
    const tasks = load('tasks');
    const todays = expandTasks(tasks, today, today).filter((t) => !isDone(t)).sort(compareTasks);
    const overdue = tasks.filter((t) => !isRepeating(t) && !isDone(t) && t.date && t.date < today).sort(compareTasks);
    const weekMode = cfg.week !== false && (opts.weekEnd === true || weekdayOf(today) === weekEndDay(W));
    const week = weekMode ? weekAhead() : null;
    const weekAny = !!week && (week.total > 0 || week.dates.length > 0);
    if (!todays.length && !overdue.length && !weekAny) {
      empty = true;
      say('🌙 今天的事都做完了 🎉');
      return;
    }
    const movable = todays.filter((t) => !isRepeating(t)).length + overdue.length;
    const sum = [todays.length ? `今天還有 ${todays.length} 件沒做完` : '今天的事都做完了', overdue.length ? `逾期 ${overdue.length} 件` : ''].filter(Boolean).join('，');
    const weekSum = week ? (week.total ? `下週 ${week.total} 件` : '下週還沒排事情') : '';
    const range = week ? `${fmtShort(week.from)}–${fmtShort(week.to)}` : '';
    const warn = quotaWarn();
    say('🌙 今天的收尾', sum);
    for (const t of todays) say(`☐ ${taskTitle(t)}`);
    if (overdue.length) say(`⚠️ 逾期 ${overdue.length} 項`);
    if (week) {
      say('', `📅 下週一覽（${range}）`);
      for (const d of week.days) say(`${weekDayLabel(d.key)}：${weekDayText(d, 30)}`);
      for (const d of week.dates) say(`${d.emoji} ${d.text}（${d.when}）`);
    }
    if (warn) say('', warn);
    setCard(fit((lim) => {
      const body = [];
      if (todays.length) {
        body.push(tag(look, '今天還沒做完的', look.tapes[1], { first: true }));
        for (const t of todays.slice(0, lim.tasks)) body.push(taskRow(look, taskTitle(t, lim.title), { action: doneAct(t), more: moreAct(t) }));
        if (todays.length > lim.tasks) body.push(note(look, `還有 ${todays.length - lim.tasks} 項，到網站上看`));
      }
      if (overdue.length) {
        body.push(tag(look, `逾期 ${overdue.length} 項`, softAccent, { first: !body.length }));
        for (const t of overdue.slice(0, lim.overdue)) body.push(taskRow(look, taskTitle(t, lim.title), { action: doneAct(t), more: moreAct(t), sub: `原本是 ${dayLabel(t.date, today)}` }));
        if (overdue.length > lim.overdue) body.push(note(look, `還有 ${overdue.length - lim.overdue} 項，傳「待辦」看全部`));
      }
      if (todays.some((t) => isRepeating(t))) body.push(note(look, '🔁 重複的任務不用移，明天會照常出現'));
      if (!todays.length && !overdue.length) body.push(line(look, '今天的事都做完了 🎉', { margin: 'none' }));
      if (week) {
        body.push(tag(look, `📅 下週一覽 ${range}`, look.tapes[0], { first: false }));
        for (const d of week.days) body.push(timeRow(look, weekDayLabel(d.key), weekDayText(d, Math.min(lim.title, 14))));
        if (week.dates.length) {
          body.push(tag(look, '下週的生日和重要日子', look.tapes[1], { first: false }));
          for (const d of week.dates) body.push(timeRow(look, d.emoji, d.text, { tail: d.when }));
        }
      }
      if (warn) body.push(note(look, warn, { margin: 'xl', color: look.accentText }));
      return bubble(look, {
        head: header(look, '🌙 今天的收尾', week ? `${sum}・${weekSum}` : sum),
        body,
        foot: [
          movable ? button(look, '全部移到明天', postAction('全部移到明天', 'a=move&all=open&to=tomorrow', '沒做完的全部移到明天'), { primary: true }) : null,
          week ? button(look, '看下週', sayAction('看下週', '下週行程')) : button(look, '看明天', sayAction('看明天', '明天行程')),
        ],
      });
    }), `🌙 今天的收尾：${sum}${week ? `・${weekSum}` : ''}`);
  }

  // ---------- 卡片上的「⋯」：改日期、改時間、移到今天／明天、刪除 ----------
  const findTask = (id) => load('tasks').find((x) => x.id === id);
  const whenOf = (t) => (t.date ? `${dayLabel(t.date, today)}${t.time ? ` ${t.time}${t.duration ? `–${endTime(t)}` : ''}` : '（整天）'}` : '沒有日期（待辦）');
  const smallCard = (label, title, rows, items, a) => setCard(withChoices(look, bubble(look, {
    art: 'strip',
    body: [tag(look, label, look.tapes[0], { first: true }), ftext(title, { size: 'md', weight: 'bold', color: look.ink, margin: 'md', wrap: true }), ...rows.map((r) => line(look, r))],
  }), choiceRows(look, items)), a);
  function taskGone(t) {
    if (!t) {
      say('找不到這個任務，可能已經在網站上刪掉了。');
      return true;
    }
    if (isRepeating(t)) {
      say(`🔁「${clip(t.title, 30)}」是重複的任務`, '　改日期、時間或刪除，請到計劃版上改。');
      return true;
    }
    return false;
  }
  function actMenu(id, occ) {
    const t = findTask(id);
    if (!t) {
      say('找不到這個任務，可能已經在網站上刪掉了。');
      return;
    }
    const name = clip(t.title, 40);
    if (isRepeating(t)) {
      say(`🔁 ${name}`, '　重複的任務要改日期、時間或刪除，請到計劃版上改。');
      if (occ && !(t.doneOn && t.doneOn[occ])) {
        say(`　也可以先完成 ${dayLabel(occ, today)} 這一次。`);
        smallCard('🔁 重複的任務', name, ['改日期、時間或刪除，請到計劃版上改。'], [{ label: `完成 ${fmtShort(occ)} 這次`, action: doneAct({ ...t, occ }) }], `🔁 ${name}：請到計劃版上改`);
      }
      return;
    }
    if (isDone(t)) {
      say(`「${name}」已經完成了 👍`);
      return;
    }
    const n20 = clip(t.title, 20);
    const ref = `id=${encodeURIComponent(t.id)}`;
    const tomorrow = addDays(today, 1);
    say(`✏️ ${name}`, `　${whenOf(t)}`, '要改什麼？');
    const items = [
      { label: '📅 改日期', action: pickAction('📅 改日期', 'date', `a=edit&${ref}&f=date`, t.date || today) },
      t.date ? { label: '⏰ 改時間', action: pickAction('⏰ 改時間', 'time', `a=edit&${ref}&f=time`, t.time || '09:00') } : null,
      t.time ? { label: '改成整天', action: postAction('改成整天', `a=edit&${ref}&f=notime`, `「${n20}」改成整天`) } : null,
      t.date !== today ? { label: '移到今天', action: postAction('移到今天', `a=move&${ref}&to=today`, `「${n20}」移到今天`) } : null,
      t.date !== tomorrow ? { label: '移到明天', action: postAction('移到明天', `a=move&${ref}&to=tomorrow`, `「${n20}」移到明天`) } : null,
      t.date ? { label: '不限日期', action: postAction('不限日期', `a=move&${ref}&to=none`, `「${n20}」不限日期`) } : null,
      { label: '✓ 完成', action: doneAct(t) },
      { label: '🗑 刪除', quiet: true, action: postAction('刪除', `a=del&${ref}`, `刪除「${n20}」`) },
    ].filter(Boolean);
    smallCard('✏️ 改任務', name, [whenOf(t)], items, `✏️ ${name}：要改什麼？`);
  }
  // 改了之後的卡片：可以復原、看那一天
  function changedCard(icon, head, t, patch) {
    const after = { ...t, ...patch };
    say(`${icon} ${head}：${clip(t.title, 40)}`, `　${whenOf(after)}`);
    const see = after.date ? button(look, `看 ${fmtShort(after.date)}`, sayAction(`看 ${fmtShort(after.date)}`, after.date === today ? '今天行程' : after.date === addDays(today, 1) ? '明天行程' : `${fmtShort(after.date)} 行程`)) : button(look, '看待辦', sayAction('看待辦', '待辦'));
    setCard(bubble(look, {
      art: 'strip',
      body: [tag(look, `${icon} ${head}`, look.tapes[0], { first: true }), ftext(clip(t.title, 60), { size: 'md', weight: 'bold', color: look.ink, margin: 'md', wrap: true }), line(look, whenOf(after))],
      foot: [button(look, '復原', sayAction('復原')), see],
    }), `${icon} ${head}：${clip(t.title, 40)}（${whenOf(after)}）`);
    quick = ['復原'];
  }
  const beforeOf = (t, patch) => Object.fromEntries(Object.keys(patch).map((k) => [k, t[k] === undefined ? '' : t[k]]));
  function actEdit(id, field, pick) {
    const t = findTask(id);
    if (taskGone(t)) return;
    let patch = null;
    if (field === 'date') {
      if (!pick || !/^\d{4}-\d{2}-\d{2}$/.test(pick.date || '')) {
        say('沒有選到日期，再按一次「改日期」就好。');
        return;
      }
      patch = { date: pick.date };
    } else if (field === 'time') {
      if (!pick || !/^\d{2}:\d{2}$/.test(pick.time || '')) {
        say('沒有選到時間，再按一次「改時間」就好。');
        return;
      }
      patch = { time: pick.time, date: t.date || today };
    } else if (field === 'notime') patch = { time: '' };
    else {
      say('這個按鈕已經不能用了，再按一次「⋯」就好。');
      return;
    }
    update('tasks', t.id, patch, beforeOf(t, patch));
    remember(`改「${clip(t.title, 20)}」`);
    changedCard('✏️', '改好了', t, patch);
  }
  function actMove(p) {
    const to = p.to === 'today' ? today : p.to === 'tomorrow' ? addDays(today, 1) : p.to === 'none' ? '' : null;
    if (to === null) {
      say('這個按鈕已經不能用了，再按一次選單就好。');
      return;
    }
    const where = p.to === 'today' ? '今天' : p.to === 'tomorrow' ? '明天' : '待辦（不限日期）';
    const patchOf = () => (to ? { date: to } : { date: '', time: '' });
    if (!p.all) {
      const t = findTask(p.id);
      if (taskGone(t)) return;
      if (isDone(t)) {
        say(`「${clip(t.title, 40)}」已經完成了 👍`);
        return;
      }
      const patch = patchOf();
      update('tasks', t.id, patch, beforeOf(t, patch));
      remember(`「${clip(t.title, 20)}」移到${where}`);
      changedCard('📅', `移到${where}`, t, patch);
      return;
    }
    // 全部：逾期的（all=overdue），或今天沒做完的加逾期的（all=open，睡前收尾用）；重複的任務不移
    const list = load('tasks').filter((t) => !isRepeating(t) && !isDone(t) && t.date && (p.all === 'open' ? t.date <= today : t.date < today) && t.date !== to);
    if (!list.length) {
      say('沒有要移的了 👍');
      return;
    }
    for (const t of list) update('tasks', t.id, patchOf(), beforeOf(t, patchOf()));
    remember(`${list.length} 件任務移到${where}`);
    say(`📅 移好了：${list.length} 件移到${where}`, ...list.slice(0, 8).map((t) => `・${clip(t.title, 40)}`), ...(list.length > 8 ? [`　…還有 ${list.length - 8} 件`] : []));
    const see = p.to === 'today' ? '今天行程' : '明天行程';
    setCard(bubble(look, {
      art: 'strip',
      body: [
        tag(look, `📅 移到${where}`, look.tapes[0], { first: true }),
        ftext(`移好了：${list.length} 件`, { size: 'md', weight: 'bold', color: look.ink, margin: 'md' }),
        ...list.slice(0, 8).map((t) => line(look, `・${clip(t.title, 40)}`)),
        list.length > 8 ? note(look, `還有 ${list.length - 8} 件`) : null,
      ].filter(Boolean),
      foot: [button(look, '復原', sayAction('復原')), button(look, p.to === 'today' ? '看今天' : '看明天', sayAction(p.to === 'today' ? '看今天' : '看明天', see))],
    }), `📅 ${list.length} 件任務移到${where}`);
    quick = ['復原'];
  }
  function actDel(id, ok) {
    const t = findTask(id);
    if (taskGone(t)) return;
    const name = clip(t.title, 40);
    if (!ok) {
      say(`🗑 要刪掉「${name}」嗎？`, '　刪掉之後，一小時內還可以按「復原」拿回來。');
      const ref = `id=${encodeURIComponent(t.id)}`;
      smallCard('🗑 刪除', `要刪掉「${name}」嗎？`, ['刪掉之後，一小時內還可以按「復原」拿回來。'], [
        { label: '確定刪掉', action: postAction('確定刪掉', `a=del&${ref}&ok=1`, '確定刪掉') },
        { label: '不要', quiet: true, action: postAction('不要', 'a=keep', '不要刪') },
      ], `🗑 要刪掉「${name}」嗎？`);
      return;
    }
    const { id: _id, occ: _occ, ...data } = t;
    writes.push({ op: 'delete', col: 'tasks', id: t.id });
    undo.push({ op: 'set', col: 'tasks', id: t.id, data: { ...data, updatedAt: now } });
    remember(`刪除「${clip(t.title, 20)}」`);
    say(`🗑 刪掉了：${name}`, '　一小時內可以按「復原」拿回來。');
    quick = ['復原'];
  }

  // ---------- 說明 ----------
  function showHelp(intro = '') {
    say(...(intro ? [intro, ''] : []), HELP);
    const sec = (label, i, rows) => [tag(look, label, look.tapes[i % 4], { first: i === 0 }), ...rows.map((r) => helpRow(look, ...r))];
    setCard(bubble(look, {
      head: header(look, intro || '我是你的外接大腦小幫手 🗓️', '按下面的選單，我會一題一題問你；也可以直接打一句話'),
      body: [
        ...sec('✏️ 一句話就記下來', 0, [
          ['📝', '明天下午3點 家教課', '變成任務；可以加「!高」「#標籤」'],
          ['💰', '記帳 午餐 120', '收入：收入 家教 2000'],
          ['🛒', '買 牛奶、蛋 x2', '加進購物清單'],
          ['🎂', '朋友 小美 3/14 喜歡貓', '記朋友的生日'],
          ['⏳', '倒數 12/20 回台灣', '加重要日子'],
        ]),
        ...sec('🔍 問我', 1, [
          ['📅', '今天、明天、這週、待辦', '也會列出課表的課和 Google 日曆的行程'],
          ['📚', '課表、今天的課', ''],
          ['📊', '這個月花多少、今天花多少', ''],
          ['🎂', '生日和重要日子', ''],
          ['🔍', '查 牙醫', '任務、記帳、購物、課表、朋友都會找'],
        ]),
        ...sec('👆 其他', 2, [
          ['✅', '按卡片上的「完成」，或打「完成 1」', ''],
          ['↩️', '復原', '取消剛剛那一筆'],
          ['✋', '取消', '問到一半不想記了'],
        ]),
        note(look, '⏰ 每天的訊息、任務提醒：在計劃版「設定 → LINE 機器人」打開', { margin: 'xl' }),
      ],
    }), intro ? `${intro} 傳「說明」可以再看一次怎麼用` : '我是你的外接大腦小幫手：可以這樣用');
  }

  // 7 天內的生日、重要日子（今天的排最前面）
  // within 天內的生日和重要日子（from：從第幾天開始算，0 是今天）
  function soonDates(within, from = 0) {
    const out = [];
    for (const f of load('friends')) {
      if (f.remind === false) continue;
      const info = birthdayInfo(f, today);
      if (info && info.days <= within && info.days >= from) out.push({ days: info.days, emoji: '🎂', text: `${clip(f.name, 20)} 生日${info.age ? `（${info.age} 歲）` : ''}`, when: info.days === 0 ? '今天！' : `還有 ${info.days} 天` });
    }
    for (const d of load('dates')) {
      const info = dateInfo(d, today);
      if (!info || info.past || info.counting || info.days > within || info.days < from) continue;
      out.push({ days: info.days, emoji: emojiOf(d), text: `${clip(d.title, 24)}${info.small ? `（${info.small}）` : ''}`, when: info.isToday ? '今天！' : `還有 ${info.days} 天` });
    }
    return out.sort((a, b) => a.days - b.days).slice(0, 4);
  }

  // ---------- 一題一題問 ----------
  const datePick ={ label: '📅 選日期', pick: 'date', data: 'pick=date', initial: today };
  const timePick = (date) => {
    const next = date === today ? Math.min(23, new Date(now).getHours() + 1) : 9;
    return { label: '⏰ 選時間', pick: 'time', data: 'pick=time', initial: `${pad2(next)}:00` };
  };
  const NO_DATE = /^(?:不限|沒有|不用|不知道|隨時|沒有期限|不用期限|沒期限|都可以|再說|之後再說|跳過|skip)$/i;
  const NO_TIME = /^(?:整天|全天|一整天|不用|沒有|不知道|跳過|還不知道|未定|沒有時間|不用時間|skip)$/i;
  const THIS_WEEK = /^(?:這週|這周|本週|本周|這禮拜|這個禮拜|這星期|這週內|這周內|本週內)$/;

  // 看懂日期的回答（按了選擇器，或打「12/3」「下週二」「明天下午3點」）
  const FILLER = /^[的吧喔哦呢啊好了嗎號日\s,，.。!！]*$/;
  function dateAnswer(text, pick) {
    if (pick && pick.date) return { date: pick.date, time: '' };
    const p = parseQuick(text, qopts);
    if (!p.date) return null;
    if (p.title && !FILLER.test(p.title) && isCommand(text)) return null;
    return { date: p.date, time: p.time, duration: p.duration };
  }

  // 新增行程：名稱 → 日期 → 時間
  function eventStart(rest) {
    if (rest) {
      eventStep({ kind: 'event', step: 'name', data: {} }, rest, null);
      return;
    }
    ask('event', 'name', {}, ['📅 新增行程', '行程名稱是？']);
  }

  function eventStep(flow, text, pick) {
    const d = { ...flow.data };
    if (flow.step === 'name') {
      const p = parseQuick(text, qopts);
      if (!p.title) {
        ask('event', 'name', d, '名稱呢？例如「家教課」');
        return true;
      }
      Object.assign(d, { title: p.title, date: p.date, time: p.time, duration: p.duration, priority: p.priority, tags: p.tags });
    } else if (flow.step === 'date') {
      const a = dateAnswer(text, pick);
      if (!a) {
        if (isCommand(text)) return false;
        ask('event', 'date', d, '看不懂日期 😅 可以打「12/3」「下週二」，或按「📅 選日期」', ['今天', '明天', '後天', datePick]);
        return true;
      }
      d.date = a.date;
      if (a.time && !d.time) Object.assign(d, { time: a.time, duration: a.duration || d.duration });
    } else if (flow.step === 'time') {
      if (pick && pick.time) d.time = pick.time;
      else if (NO_TIME.test(text)) d.time = '';
      else {
        const r = parseTimeRange(text, qopts);
        if (!r) {
          if (isCommand(text)) return false;
          ask('event', 'time', d, '看不懂時間 😅 可以打「下午3點」「3點到5點」，或按「⏰ 選時間」', [timePick(d.date), '整天']);
          return true;
        }
        d.time = r.time;
        if (r.duration) d.duration = r.duration;
      }
      d.timeAsked = true;
    }
    if (!d.date) {
      ask('event', 'date', d, `那「${clip(d.title, 20)}」要新增在幾月幾號？`, ['今天', '明天', '後天', datePick]);
      return true;
    }
    if (!d.time && !d.timeAsked) {
      ask('event', 'time', d, `${dayLabel(d.date, today)}，時間呢？`, [timePick(d.date), '整天']);
      return true;
    }
    endFlow();
    saveTask(d, { kind: '行程' });
    return true;
  }

  // 新增任務：名稱 → 什麼時候要完成
  function taskStart(rest) {
    if (rest) {
      taskStep({ kind: 'task', step: 'name', data: {} }, rest, null);
      return;
    }
    ask('task', 'name', {}, ['✏️ 新增任務', '任務名稱是？']);
  }

  function taskStep(flow, text, pick) {
    const d = { ...flow.data };
    if (flow.step === 'name') {
      const p = parseQuick(text, qopts);
      if (!p.title) {
        ask('task', 'name', d, '名稱呢？例如「交報告」');
        return true;
      }
      Object.assign(d, { title: p.title, date: p.date, time: p.time, duration: p.duration, priority: p.priority, tags: p.tags });
      if (!d.date) {
        ask('task', 'due', d, `「${clip(d.title, 20)}」什麼時候要完成？`, ['今天', '明天', '這週', '不限', datePick]);
        return true;
      }
    } else if (flow.step === 'due') {
      if (NO_DATE.test(text)) d.date = '';
      else if (THIS_WEEK.test(text)) d.date = addDays(weekStartKey(today, W), 6);
      else {
        const a = dateAnswer(text, pick);
        if (!a) {
          if (isCommand(text)) return false;
          ask('task', 'due', d, '看不懂日期 😅 可以打「12/3」「下週二」「不限」，或按「📅 選日期」', ['今天', '明天', '這週', '不限', datePick]);
          return true;
        }
        d.date = a.date;
        if (a.time && !d.time) d.time = a.time;
      }
    }
    endFlow();
    saveTask(d);
    addQuick({ label: '再新增一個', text: '新增任務' });
    return true;
  }

  // 新增或完成任務：先列出還沒做完的，打號碼完成，或新增
  function taskMenu() {
    const n = listOpenTasks('📋 還沒做完的任務');
    if (!n) {
      setCard(null, '');
      say('　全部做完了 🎉', '');
      ask('task', 'name', {}, '要新增任務嗎？任務名稱是？');
      return;
    }
    say('', '做完了直接打號碼，例如「1」；要新增就按「＋新增任務」或直接打名字');
    ask('taskmenu', 'pick', {}, [], [{ label: '＋新增任務', text: '新增任務' }, ...doneButtons(n)]);
    if (card) card.body.contents.push(note(look, '要新增的話，也可以直接打任務名稱'));
  }

  // 清單打開的時候：打號碼＝完成，打別的＝新增
  function menuStep(flow, text) {
    const done = /^(?:完成|做完了?|打勾|買好了?|done)?\s*(\d+(?:[\s,，、和跟]+\d+)*)$/i.exec(text);
    if (done) {
      endFlow();
      completeItems(nums(done[1]));
      return true;
    }
    if (isCommand(text)) return false;
    endFlow();
    if (flow.kind === 'shopmenu') {
      if (/^(?:新增購物|新增|＋新增|\+新增|加)$/.test(text)) ask('shop', 'items', {}, '要買什麼？可以一次打好幾樣，用頓號隔開，例如「牛奶、蛋 x2」');
      else addShopping(text.replace(/^(?:買|要買)\s*/, ''));
    } else if (/^(?:新增任務|新增|＋新增任務|\+新增任務|新任務)$/.test(text)) {
      taskStart('');
    } else {
      taskStart(text);
    }
    return true;
  }

  function shopStep(flow, text) {
    if (isCommand(text) && !/^買/.test(text)) return false;
    endFlow();
    addShopping(text.replace(/^(?:買|要買)\s*/, ''));
    return true;
  }

  // 記帳：支出還是收入 → 記什麼 → 多少錢 → 哪一類
  function moneyStart() {
    ask('money', 'type', {}, '💰 記帳：支出還是收入？', [{ label: '💸 支出', text: '支出' }, { label: '💰 收入', text: '收入' }]);
  }

  function moneyCatGuess(title, type) {
    const cats = catsOf(settings);
    const p = parseMoney(`${title} ${type === 'in' ? '+' : '-'}1`, { ...qopts, cats });
    return p.cat !== fallbackCat(type) ? p.cat : '';
  }

  function moneyStep(flow, text) {
    const d = { ...flow.data };
    const cats = catsOf(settings);
    if (flow.step === 'type') {
      if (/^(?:支出|花錢|花費|花了|付錢|out|💸\s*支出)$/i.test(text)) d.type = 'out';
      else if (/^(?:收入|賺錢|進帳|入帳|收到錢|in|💰\s*收入)$/i.test(text)) d.type = 'in';
      else {
        const p = parseMoney(text, { ...qopts, cats });
        if (p.amount > 0) {
          endFlow();
          saveMoney(p);
          return true;
        }
        if (isCommand(text)) return false;
        ask('money', 'type', d, '先選支出還是收入喔（也可以直接打「午餐 120」）', [{ label: '💸 支出', text: '支出' }, { label: '💰 收入', text: '收入' }]);
        return true;
      }
      ask('money', 'title', d, d.type === 'in' ? '什麼收入？（例如：家教、薪水）' : '記什麼？（例如：午餐、捷運）');
      return true;
    }
    if (flow.step === 'title') {
      const p = parseMoney(text, { ...qopts, cats });
      d.title = (p.title || text).slice(0, 100);
      if (p.amount > 0) d.amount = p.amount;
      if (p.date && p.date !== today) d.date = p.date;
    } else if (flow.step === 'amount') {
      const m = /(\d{1,3}(?:,\d{3})+|\d+)(?:[.．](\d{1,2}))?/.exec(text.replace(/\s+/g, ''));
      const amount = m ? Number(m[1].replace(/,/g, '') + (m[2] ? `.${m[2]}` : '')) : 0;
      if (!(amount > 0)) {
        if (isCommand(text)) return false;
        ask('money', 'amount', d, '請打數字，例如「120」');
        return true;
      }
      d.amount = amount;
    } else if (flow.step === 'cat') {
      const list = cats.filter((c) => c.type === d.type);
      const hit = list.find((c) => c.name === text || `${c.emoji} ${c.name}` === text) || list.find((c) => text.includes(c.name));
      if (!hit) {
        if (isCommand(text)) return false;
        ask('money', 'cat', d, '選一個分類就好（沒有適合的選「其他」）', list.slice(0, 11).map((c) => ({ label: `${c.emoji} ${c.name}`, text: c.name })));
        return true;
      }
      d.cat = hit.id;
    }
    if (!(d.amount > 0)) {
      ask('money', 'amount', d, `「${clip(d.title, 20)}」多少錢？`);
      return true;
    }
    if (!d.cat) d.cat = moneyCatGuess(d.title, d.type);
    if (!d.cat) {
      const list = cats.filter((c) => c.type === d.type);
      ask('money', 'cat', d, '哪一類？', list.slice(0, 11).map((c) => ({ label: `${c.emoji} ${c.name}`, text: c.name })));
      return true;
    }
    endFlow();
    saveMoney({ type: d.type, amount: d.amount, cat: d.cat, title: d.title, date: d.date || today });
    return true;
  }

  // 查詢：先問要找什麼
  function searchStep(flow, text) {
    if (isCommand(text)) return false;
    endFlow();
    search(text.slice(0, 40));
    return true;
  }

  const FLOWS = { event: eventStep, task: taskStep, taskmenu: menuStep, shopmenu: menuStep, shop: shopStep, money: moneyStep, search: searchStep };

  // ---------- 看懂一句話 ----------
  const ROUTES = [
    [/^(?:說明|幫助|help|指令|怎麼用|使用說明|功能|你會什麼|\?|？|hi|hello|嗨|哈囉|你好|安安)[!！。.~～\s]*$/i, () => showHelp()],
    [/^(?:復原|取消|收回|撤銷|undo|剛剛那筆不要|剛剛那個不要)[!！。.\s]*$/i, () => undoLast()],
    [/^(?:不記了|不用了|算了|不要了)[!！。.\s]*$/, () => say('好 👌')],
    [/^(?:新增行程|加行程|排行程|新行程|新增活動)(?:\s+([\s\S]+))?$/, (m) => eventStart((m[1] || '').trim())],
    [/^(?:新增或完成任務|新增[／/]完成任務|新增完成任務|任務選單)$/, () => taskMenu()],
    [/^(?:新增任務|加任務|新任務|新增待辦)(?:\s+([\s\S]+))?$/, (m) => taskStart((m[1] || '').trim())],
    [/^(?:新增購物|加購物)$/, () => ask('shop', 'items', {}, '要買什麼？可以一次打好幾樣，用頓號隔開，例如「牛奶、蛋 x2」')],
    [/^(?:記帳|記一筆|記帳本)[!！。.\s]*$/, () => moneyStart()],
    [/^(?:完成|做完了?|打勾|買好了?|done)\s*([\d\s,，、和跟]+)$/i, (m) => completeItems(nums(m[1]))],
    [/^(?:完成|做完了?|打勾)\s+(.+)$/, (m) => completeByName(m[1].trim())],
    [/^(今天|明天|後天)(?:的|有什麼|有哪些|有沒有|有)?課(?:嗎|呢)?[?？]?$/, (m) => showClassesDay(addDays(today, { 今天: 0, 明天: 1, 後天: 2 }[m[1]]))],
    [full('課表|我的課表|這週的課|這週課表|這週有什麼課|全部的課|上課時間', ''), () => showTimetable()],
    [full('今天|今日|今天的'), () => showDay(today)],
    [full('明天|明日'), () => showDay(addDays(today, 1))],
    [full('後天'), () => showDay(addDays(today, 2))],
    [full('昨天'), () => showDay(addDays(today, -1))],
    [/^(\d{1,2})\s*[/／月]\s*(\d{1,2})\s*[日號号]?\s*(?:的)?(?:行程|有什麼|要做什麼|安排)?[?？]?$/, (m) => {
      const p = parseQuick(`${m[1]}/${m[2]}`, qopts);
      if (p.date) showDay(p.date);
      else addTask(m[0]);
    }],
    [full('這週|這周|本週|本周|這禮拜|這個禮拜|這星期|這個星期'), () => showRange(today, addDays(weekStartKey(today, W), 6), '這週')],
    [full('下週|下周|下禮拜|下個禮拜|下星期|下個星期'), () => {
      const start = addDays(weekStartKey(today, W), 7);
      showRange(start, addDays(start, 6), '下週');
    }],
    [full('一週|一周|未來一週|未來一周|接下來|接下來一週|未來7天|這7天|七天'), () => showRange(today, addDays(today, 6), '接下來 7 天')],
    [full('待辦|待辦事項|還沒做|還沒做的|沒做完|沒做完的|未完成|逾期|還有什麼沒做|有什麼沒做|全部任務|所有任務|任務', ''), () => showTodo()],
    [full('購物|購物清單|要買什麼|要買啥|買什麼|採買|採買清單|要買的', ''), () => showShopping()],
    [full('今天(?:花了?多少錢?|的?花費|的?記帳|的?支出|用了多少錢?)', ''), () => showMoney(today, today, `今天 ${fmtShort(today)}`)],
    [full('昨天(?:花了?多少錢?|的?花費|的?記帳|的?支出)', ''), () => {
      const y = addDays(today, -1);
      showMoney(y, y, `昨天 ${fmtShort(y)}`);
    }],
    [full('這週(?:花了?多少錢?|的?花費|的?記帳|的?支出)', ''), () => {
      const start = weekStartKey(today, W);
      showMoney(start, addDays(start, 6), '這週');
    }],
    [full('上個?月(?:花了?多少錢?|的?花費|的?記帳|的?支出|的?帳)?', ''), () => {
      const first = `${today.slice(0, 7)}-01`;
      const last = addDays(first, -1);
      showMoney(`${last.slice(0, 7)}-01`, last, `${Number(last.slice(5, 7))} 月`);
    }],
    [full('(?:這個月|本月|這月)?(?:花了?多少錢?|的?花費|的?記帳|的?支出|的?帳|用了多少錢?)|帳本|花費|支出|開銷|這個月|本月', ''), () => {
      showMoney(`${today.slice(0, 7)}-01`, today, `${Number(today.slice(5, 7))} 月（到今天）`);
    }],
    [full('生日和重要日子|生日跟重要日子|重要日子和生日|快到的日子|生日和紀念日', ''), () => showDays()],
    [full('生日|誰生日|誰快生日|最近誰生日|朋友生日|生日清單|最近的生日|快到的生日|朋友', ''), () => showBirthdays()],
    [full('重要日子|重要的日子|倒數|倒數日|紀念日', ''), () => showDates()],
    [/^(?:查詢|搜尋|查|找|搜|找東西|查東西)[!！?？。.\s]*$/, () => ask('search', 'q', {}, ['🔍 要找什麼？', '打一個詞就好，例如「牙醫」「房租」「小美」，任務、記帳、購物、課表、朋友都會找'])],
    [new RegExp(`^(?:查詢|搜尋|查|找|搜)${S}+(.+)$`), (m) => search(m[1].trim())],
    [new RegExp(`^(?:記帳|記一筆)${S}*([\\s\\S]+)$`), (m) => addMoney(m[1], { strict: true })],
    [/^(?:花了?|付了?|支出)(?=\s|\d|NT\$|\$|＄)\s*([\s\S]+)$/, (m) => addMoney(m[1], { strict: true })],
    [/^(?:收入|賺了?|進帳|入帳|收到)\s*([\s\S]+)$/, (m) => addMoney(m[0], { strict: false }) || addTask(m[0])],
    [/^(?:[+＋\-－]\s*\d|NT\$\s*\d|[$＄]\s*\d)/, (m, t) => addMoney(t.replace(/^－/, '-').replace(/^＄/, '$'), { strict: true })],
    [new RegExp(`^(?:買|要買|購物|採買|補貨)${S}+([\\s\\S]+)$`), (m) => buy(m[1])],
    [/^買(?![了好到])([\s\S]+)$/, (m) => buy(m[1])],
    [new RegExp(`^(?:朋友|好友|新朋友)${S}+(.+)$`), (m) => addFriend(m[1])],
    [new RegExp(`^(重要日子|倒數|紀念日)${S}+(.+)$`), (m) => addDate(m[2], m[1])],
    [new RegExp(`^(?:任務|待辦|todo|提醒我?|記得)${S}+([\\s\\S]+)$`, 'i'), (m) => addTask(m[1])],
  ];

  // 這句話是不是一個指令（問到一半時，用來判斷「這是回答」還是「換別的事」）
  function isCommand(text) {
    return !!text && (MENU_TEXTS.has(text) || ROUTES.some(([re]) => re.test(text)));
  }

  // 「買機票 下週三」有日期，比較像任務；沒有日期才放購物清單
  function buy(rest) {
    const p = parseQuick(rest, qopts);
    if (p.date || p.time) addTask(`買${rest}`);
    else addShopping(rest);
  }

  function route(text, pick, pickData = '') {
    let flow = state.flow || null;
    if (flow && !(now - flow.at < FLOW_FOR)) {
      endFlow();
      flow = null;
    }
    const stamp = pick ? /(?:^|&)f=(\d+)/.exec(pickData || '') : null;
    if (stamp && (!flow || String(flow.at) !== stamp[1])) {
      say('這個選擇已經過期了', '　用最新的那一張卡片，或重新按選單就好。');
      return;
    }
    if (flow) {
      if (/^(?:取消|不用了|算了|不要了|不記了|cancel)[!！。.\s]*$/i.test(text) && !pick) {
        endFlow();
        say('好，不記了 👌');
        return;
      }
      if (MENU_TEXTS.has(text) || /^(?:說明|help)$/i.test(text)) endFlow();
      else if (FLOWS[flow.kind] && FLOWS[flow.kind](flow, text, pick)) return;
      else endFlow();
    }
    if (pick) {
      say('這個選擇已經過期了，再按一次選單就好。');
      return;
    }
    if (!text) {
      showHelp();
      return;
    }
    // 剛看過清單：直接打號碼就是完成
    if (NUMS.test(text) && state.list?.length && now - (state.listAt || 0) < LIST_FOR) {
      completeItems(nums(text));
      return;
    }
    for (const [re, fn] of ROUTES) {
      const m = re.exec(text);
      if (m) {
        fn(m, text);
        return;
      }
    }
    // 看不懂的句子：有打開 AI 小幫手的話，問句、請它幫忙、正在跟它聊的，交給 AI（Apps Script 去問）；其他的照舊當成一件任務
    if (ctx.ai && (AI_PREFIX.test(text) || AI_HINT.test(text) || text.length > 40 || (state.ai && now - (state.ai.at || 0) < AI_TALK_FOR))) {
      askAi = text.replace(AI_PREFIX, '').trim() || text;
      return;
    }
    addTask(text);
  }

  // 一個選項變成卡片上的按鈕：一題一題問的（stamp）用 postback，按了會檢查是不是最新那一題；其他的就是送出那句話
  function choiceOf(q, stamp) {
    if (q && typeof q === 'object' && q.pick) {
      return { label: q.label, action: pickAction(q.label, q.pick === 'time' ? 'time' : 'date', stamp ? `pick=${q.pick}&f=${stamp}` : q.data || `pick=${q.pick}`, q.initial || '') };
    }
    const label = String(typeof q === 'object' && q ? q.label || q.text : q);
    const value = String(typeof q === 'object' && q ? q.text || q.label : q);
    return {
      label,
      quiet: value === CANCEL.text,
      action: stamp ? postAction(label, `a=say&f=${stamp}&t=${encodeURIComponent(value)}`, value) : sayAction(label, value),
    };
  }

  // 每一則回覆都是卡片：沒有特別設計的，就把文字排成卡片（一題一題問的時候，上面放是哪一種）
  function autoCard(reply) {
    const flow = state.flow && state.flow.at === now ? FLOW_LABEL[state.flow.kind] || '' : '';
    const { title } = splitTitle(reply, flow);
    return { flex: textBubble(look, reply, { label: flow }), alt: flow && title !== flow ? `${flow}：${title}` : title };
  }

  // ---------- Claude 連接器（語音助理）的工具 ----------
  // 回傳資料（不是卡片），Claude 再用自己的話說給你聽；寫入跟 LINE 一樣放在 writes，也可以「復原」
  const toolFail = (msg) => {
    throw Object.assign(new Error(msg), { toolError: true });
  };
  const dateArg = (v, name) => {
    if (v === undefined || v === null || v === '') return '';
    if (!isDateKey(String(v))) toolFail(`${name} 要寫成 YYYY-MM-DD，例如 ${today}`);
    return String(v);
  };
  const timeArg = (v) => {
    if (v === undefined || v === null || v === '') return '';
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(v).trim());
    if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) toolFail('time 要寫成 HH:MM（24 小時制），例如 14:30');
    return `${pad2(Number(m[1]))}:${m[2]}`;
  };
  const textArg = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
  // 空的欄位不放，資料短一點（Claude 讀得快，也省字）
  const tidy = (o) => {
    const out = {};
    for (const [k, v] of Object.entries(o)) {
      if (v === undefined || v === null || v === '' || v === false || (Array.isArray(v) && !v.length)) continue;
      out[k] = v;
    }
    return out;
  };
  const weekdayName = (key) => `星期${WEEKDAYS[weekdayOf(key)]}`;
  const tagNames = (ids) => (ids || []).map((id) => settings.tags.find((g) => g.id === id)?.name).filter(Boolean);
  const remindText = (t) => {
    if (!t.date) return '';
    const m = remindMinutes(t);
    if (m === null) return '不提醒';
    if (!t.time) return '前一天晚上 9 點';
    if (m === 0) return '準時';
    if (m === 1440) return '前一天';
    return m >= 60 ? `前 ${m / 60} 小時` : `前 ${m} 分鐘`;
  };
  const REMIND_ARG = { default: null, none: -1, at_time: 0, 5: 5, 10: 10, 30: 30, 60: 60 };
  const remindArg = (v, time) => {
    if (v === undefined || v === null || v === '') return undefined;
    const key = String(v);
    if (key === 'day_before') return time ? 1440 : 180;
    if (!(key in REMIND_ARG)) toolFail('remind 只能是 default、none、at_time、5、10、30、60、day_before');
    // 整天的任務只有「前一天晚上 9 點」或不提醒
    if (!time && REMIND_ARG[key] !== null && REMIND_ARG[key] !== -1) return 180;
    return REMIND_ARG[key];
  };
  function taskData(t) {
    const goal = t.goalId ? load('goals').find((g) => g.id === t.goalId) : null;
    return tidy({
      id: t.id,
      title: t.title,
      when: whenOf(t),
      date: t.date,
      time: t.time,
      end: t.time ? endTime(t) : '',
      done: isDone(t),
      repeat: isRepeating(t) ? repeatLabel(t) : '',
      occurrence_date: t.occ || '',
      important: t.priority === 'high',
      tags: tagNames(t.tags),
      goal: goal ? goal.title : '',
      remind: remindText(t),
      notes: t.notes ? clip(t.notes, 300) : '',
      checklist: t.checklist.slice(0, 12).map((c) => `${c.done ? '☑' : '☐'} ${c.text}`),
    });
  }
  const classData = (c) => tidy({ name: c.name, start: c.start, end: c.end, room: c.room, teacher: c.teacher });
  const eventData = (e) => tidy({ time: e.allDay ? '' : e.time, end: e.end, all_day: !!e.allDay, title: e.title });
  function holidayOf(key) {
    if (typeof ctx.holiday !== 'function') return '';
    try {
      return clip(String(ctx.holiday(key) || '').trim(), 20);
    } catch {
      return '';
    }
  }
  function eventsIn(from, to) {
    if (typeof ctx.events !== 'function') return { list: [], error: '' };
    try {
      return { list: (ctx.events(from, to) || []).filter((e) => e && typeof e === 'object'), error: '' };
    } catch {
      return { list: [], error: 'Google 日曆暫時讀不到' };
    }
  }
  // 每一天：課、Google 日曆的行程、任務（重複的也展開）、國定假日（國定假日不列課表的課，跟每天的訊息一樣）
  function daysData(from, to) {
    const tasks = expandTasks(load('tasks'), from, to).sort(compareTasks);
    const ev = eventsIn(from, to);
    const classes = load('classes');
    const days = [];
    for (let k = from; k <= to; k = addDays(k, 1)) {
      const holiday = holidayOf(k);
      const weekend = [0, 6].includes(weekdayOf(k));
      const cls = holiday && !weekend ? [] : classesOn(classes, k);
      days.push(tidy({
        date: k,
        weekday: weekdayName(k),
        label: dayLabel(k, today),
        holiday: holiday ? `${holiday}（放假${!weekend && classesOn(classes, k).length ? '，課表的課沒有列出來' : ''}）` : '',
        classes: cls.map(classData),
        events: ev.list.filter((e) => e.date === k).map(eventData),
        tasks: tasks.filter((t) => t.date === k).map(taskData),
      }));
    }
    return { days, error: ev.error };
  }
  const nowInfo = () => tidy({ date: today, weekday: weekdayName(today), time: ctx.hm || '', timezone: ctx.zone || settings.timeZone || '' });
  function moneyBrief() {
    const cats = catsOf(settings);
    const month = today.slice(0, 7);
    const entries = load('ledger');
    const m = summarize(entries.filter((e) => e.date.slice(0, 7) === month), LEDGER_CURRENCY, cats);
    const d = summarize(entries.filter((e) => e.date === today), LEDGER_CURRENCY, cats);
    return tidy({
      currency: LEDGER_CURRENCY,
      today_spent: d.out,
      month_spent: m.out,
      month_income: m.in,
      monthly_budget: settings.budget || '',
      budget_left: settings.budget ? roundMoney(settings.budget - m.out, LEDGER_CURRENCY) : '',
    });
  }
  function weatherInfo() {
    const place = settings.weatherPlace;
    if (!place || typeof ctx.weather !== 'function') return '';
    try {
      const raw = ctx.weather(place);
      const data = raw && Array.isArray(raw.days) ? raw : parseWeather(raw);
      return data ? weatherLine(data, place, now) || '' : '';
    } catch {
      return '';
    }
  }
  const catName = (e, cats) => {
    const c = catOf(e, cats);
    return c ? c.name : '';
  };
  // 照名字找記帳分類（一樣的優先，再來是包含）
  function catByName(name, type, cats) {
    const want = String(name || '').trim().toLowerCase();
    if (!want) return null;
    const same = cats.filter((c) => c.type === type);
    return same.find((c) => c.name.toLowerCase() === want) || same.find((c) => c.name.toLowerCase().includes(want) || want.includes(c.name.toLowerCase())) || null;
  }
  const findOne = (col, id, what) => {
    const hit = load(col).find((x) => x.id === String(id || ''));
    if (!hit) toolFail(`找不到這個${what}（id ${id}），可能已經在網站上刪掉了；先用查詢的工具拿最新的 id`);
    return hit;
  };

  const TOOLS = {
    get_today(a) {
      const key = dateArg(a.date, 'date') || today;
      const { days, error } = daysData(key, key);
      const out = { now: nowInfo(), ...days[0] };
      if (error) out.calendar_error = error;
      if (key !== today) return out;
      const tasks = load('tasks');
      const overdue = tasks.filter((t) => !isRepeating(t) && !isDone(t) && t.date && t.date < today).sort(compareTasks);
      if (overdue.length) out.overdue = overdue.slice(0, 20).map(taskData);
      const noDate = tasks.filter((t) => !t.date && !isDone(t)).length;
      if (noDate) out.todo_without_date = noDate;
      const weather = weatherInfo();
      if (weather) out.weather = weather;
      const soon = soonDates(7);
      if (soon.length) out.birthdays_and_dates_soon = soon.map((s) => `${s.emoji} ${s.text}：${s.when}`);
      out.money = moneyBrief();
      const shop = load('shopping').filter((i) => !i.done);
      if (shop.length) out.shopping_to_buy = shop.slice(0, 15).map((i) => `${i.name}${i.qty ? ` ${i.qty}` : ''}`);
      return out;
    },
    get_schedule(a) {
      const from = dateArg(a.from, 'from') || today;
      const to = dateArg(a.to, 'to') || addDays(from, 6);
      if (to < from) toolFail('to 不能比 from 早');
      if (diffDays(from, to) > 30) toolFail('一次最多看 31 天，分成幾段來看');
      const { days, error } = daysData(from, to);
      return tidy({ now: nowInfo(), from, to, days, calendar_error: error });
    },
    list_tasks(a) {
      const which = ['open', 'overdue', 'no_date', 'repeating', 'done'].includes(a.which) ? a.which : 'open';
      const limit = Math.min(Math.max(Math.round(Number(a.limit) || 40), 1), 100);
      const tasks = load('tasks');
      let list;
      if (which === 'repeating') {
        list = tasks.filter((t) => isRepeating(t) && !(t.repeatUntil && t.repeatUntil < today)).sort((x, y) => (x.time || '99') < (y.time || '99') ? -1 : 1);
        return {
          which,
          count: list.length,
          tasks: list.slice(0, limit).map((t) => tidy({ id: t.id, title: t.title, repeat: repeatLabel(t), time: t.time, end: t.time ? endTime(t) : '', since: t.date, until: t.repeatUntil, important: t.priority === 'high', notes: t.notes ? clip(t.notes, 200) : '' })),
        };
      }
      if (which === 'done') list = tasks.filter((t) => !isRepeating(t) && isDone(t)).sort((x, y) => (y.doneAt || 0) - (x.doneAt || 0));
      else if (which === 'overdue') list = tasks.filter((t) => !isRepeating(t) && !isDone(t) && t.date && t.date < today).sort(compareTasks);
      else if (which === 'no_date') list = tasks.filter((t) => !t.date && !isDone(t)).sort(compareTasks);
      else list = tasks.filter((t) => !isRepeating(t) && !isDone(t)).sort(compareTasks);
      return { which, today, count: list.length, tasks: list.slice(0, limit).map(taskData), ...(list.length > limit ? { more: list.length - limit } : {}) };
    },
    search(a) {
      const word = textArg(a.query, 60);
      if (!word) toolFail('query 不能是空的');
      const key = word.toLowerCase();
      const has = (...xs) => xs.some((x) => String(x || '').toLowerCase().includes(key));
      const cats = catsOf(settings);
      const tasks = load('tasks').filter((t) => has(t.title, t.notes, ...t.checklist.map((c) => c.text)))
        .sort((x, y) => ((x.date || '9999') < (y.date || '9999') ? 1 : -1));
      const money = load('ledger').filter((e) => has(e.title, e.note, catName(e, cats))).sort((x, y) => (x.date < y.date ? 1 : -1));
      const out = { query: word, today };
      if (tasks.length) out.tasks = tasks.slice(0, 15).map(taskData);
      if (money.length) {
        out.money = money.slice(0, 15).map((e) => tidy({ date: e.date, title: e.title, category: catName(e, cats), type: e.type === 'in' ? '收入' : '支出', amount: e.amount, currency: e.currency || LEDGER_CURRENCY, note: e.note }));
        const spent = money.filter((e) => e.type === 'out' && (e.currency || LEDGER_CURRENCY) === LEDGER_CURRENCY).reduce((s, e) => s + e.amount, 0);
        out.money_total = tidy({ count: money.length, spent: roundMoney(spent, LEDGER_CURRENCY), currency: LEDGER_CURRENCY });
      }
      const shop = load('shopping').filter((i) => has(i.name, i.note, i.store));
      if (shop.length) out.shopping = shop.slice(0, 10).map((i) => tidy({ id: i.id, name: i.name, qty: i.qty, store: i.store, bought: i.done }));
      const classes = load('classes').filter((c) => has(c.name, c.room, c.teacher, c.note));
      if (classes.length) out.classes = classes.slice(0, 10).map((c) => tidy({ ...classData(c), days: c.days.map((d) => `星期${WEEKDAYS[d]}`) }));
      const friends = load('friends').filter((f) => has(f.name, f.note, f.group, ...f.likes, ...f.dislikes));
      if (friends.length) out.friends = friends.slice(0, 10).map((f) => tidy({ name: f.name, birthday: f.birthday ? birthdayText(f.birthday) : '', likes: f.likes, dislikes: f.dislikes, note: f.note }));
      const dates = load('dates').filter((d) => has(d.title, d.note));
      if (dates.length) out.dates = dates.slice(0, 10).map((d) => tidy({ title: d.title, date: d.date, note: d.note }));
      const goals = load('goals').filter((g) => has(g.title, g.why, g.area));
      if (goals.length) out.goals = goals.slice(0, 10).map((g) => tidy({ title: g.title, status: g.status, deadline: g.deadline }));
      if (Object.keys(out).length === 2) out.found = '找不到';
      return out;
    },
    get_money(a) {
      const cats = catsOf(settings);
      const month = typeof a.month === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(a.month) ? a.month : '';
      if (a.month && !month) toolFail('month 要寫成 YYYY-MM，例如 ' + today.slice(0, 7));
      let from = dateArg(a.from, 'from');
      let to = dateArg(a.to, 'to');
      if (month) {
        from = `${month}-01`;
        to = `${month}-${pad2(daysInMonth(month))}`;
      }
      if (!from && !to) {
        from = `${today.slice(0, 7)}-01`;
        to = today;
      }
      from = from || to;
      to = to || today;
      if (to < from) toolFail('to 不能比 from 早');
      let entries = load('ledger').filter((e) => e.date >= from && e.date <= to);
      let cat = null;
      if (a.category) {
        cat = catByName(a.category, a.type === 'in' ? 'in' : 'out', cats) || catByName(a.category, a.type === 'out' ? 'out' : 'in', cats);
        if (!cat) toolFail(`沒有「${a.category}」這個分類；有的分類：${cats.map((c) => c.name).join('、')}`);
        entries = entries.filter((e) => catOf(e, cats).id === cat.id && e.type === cat.type);
      }
      if (a.type === 'in' || a.type === 'out') entries = entries.filter((e) => e.type === a.type);
      const sum = summarize(entries, LEDGER_CURRENCY, cats);
      const byCat = [...sum.byCat].sort((x, y) => y[1] - x[1]).map(([id, v]) => {
        const c = cats.find((x) => x.id === id) || catOf({ cat: id, type: 'out' }, cats);
        return { category: c.name, spent: v, count: entries.filter((e) => e.type === 'out' && catOf(e, cats).id === id && (e.currency || LEDGER_CURRENCY) === LEDGER_CURRENCY).length };
      });
      const wholeMonth = from.slice(8) === '01' && from.slice(0, 7) === to.slice(0, 7) && (to === `${from.slice(0, 7)}-${pad2(daysInMonth(from.slice(0, 7)))}` || (from.slice(0, 7) === today.slice(0, 7) && to === today));
      const recent = entries.slice().sort((x, y) => (x.date === y.date ? y.createdAt - x.createdAt : x.date < y.date ? 1 : -1));
      return tidy({
        from,
        to,
        category: cat ? cat.name : '',
        currency: LEDGER_CURRENCY,
        spent: sum.out,
        income: sum.in,
        net: sum.net,
        monthly_budget: wholeMonth && !cat && settings.budget ? settings.budget : '',
        budget_left: wholeMonth && !cat && settings.budget ? roundMoney(settings.budget - sum.out, LEDGER_CURRENCY) : '',
        by_category: cat ? [] : byCat,
        other_currencies: [...sum.others].map(([c, o]) => ({ currency: c, spent: o.out, income: o.in })),
        count: entries.length,
        entries: recent.slice(0, 60).map((e) => tidy({ date: e.date, title: e.title, category: catName(e, cats), type: e.type === 'in' ? '收入' : '支出', amount: e.amount, currency: e.currency && e.currency !== LEDGER_CURRENCY ? e.currency : '', note: e.note })),
        more: entries.length > 60 ? entries.length - 60 : '',
        categories: cats.filter((c) => c.type === (a.type === 'in' ? 'in' : 'out')).map((c) => c.name),
      });
    },
    get_shopping_list(a) {
      const cats = shopCatsOf(settings);
      const items = load('shopping');
      const item = (i) => tidy({ id: i.id, name: i.name, qty: i.qty, store: i.store, category: shopCatOf(i, cats)?.name || '', price: i.price ?? '', note: i.note });
      const out = { to_buy: items.filter((i) => !i.done).sort((x, y) => x.createdAt - y.createdAt).map(item) };
      if (a.include_bought) out.bought_recently = items.filter((i) => i.done).sort((x, y) => (y.doneAt || 0) - (x.doneAt || 0)).slice(0, 20).map(item);
      return out;
    },
    get_people(a) {
      const want = textArg(a.name, 30).toLowerCase();
      const hit = (...xs) => !want || xs.some((x) => String(x || '').toLowerCase().includes(want));
      const friends = load('friends').filter((f) => hit(f.name, f.group))
        .map((f) => ({ f, info: birthdayInfo(f, today) }))
        .sort((x, y) => (x.info ? x.info.days : 999) - (y.info ? y.info.days : 999));
      const dates = load('dates').filter((d) => hit(d.title)).map((d) => ({ d, info: dateInfo(d, today) }));
      return tidy({
        today,
        friends: friends.slice(0, 40).map(({ f, info }) => tidy({
          name: f.name,
          birthday: f.birthday ? birthdayText(f.birthday) : '',
          next_birthday: info ? tidy({ date: info.target, days_until: info.days, turning: info.age || '' }) : '',
          group: f.group,
          likes: f.likes,
          dislikes: f.dislikes,
          note: f.note,
        })),
        dates: dates.slice(0, 40).map(({ d, info }) => tidy({
          title: d.title,
          date: d.date,
          kind: { countdown: '倒數日', since: '從這天開始算', birthday: '生日', anniversary: '紀念日' }[d.kind] || d.kind,
          next: info && !info.past ? info.target : '',
          days_until: info && !info.past && !info.counting ? info.days : '',
          day_count: info && info.counting ? info.small : '',
          passed: info && info.past ? `${-info.days} 天前` : '',
          note: d.note,
        })),
      });
    },
    get_goals(a) {
      const tasks = load('tasks');
      const goals = load('goals').filter((g) => a.include_done || g.status === 'active');
      return {
        today,
        goals: goals.map((g) => {
          const p = goalProgress(g, tasks);
          return tidy({
            title: g.title,
            why: g.why ? clip(g.why, 200) : '',
            status: { active: '進行中', done: '完成了', paused: '暫停' }[g.status],
            deadline: g.deadline,
            progress_percent: p.pct,
            tasks_done: g.progressMode === 'tasks' ? `${p.done}／${p.total}` : '',
            open_tasks: p.linked.filter((t) => !isDone(t)).sort(compareTasks).slice(0, 10).map(taskData),
          });
        }),
      };
    },
    get_timetable() {
      const list = load('classes').slice().sort(compareClasses);
      return {
        today,
        classes: list.map((c) => tidy({ ...classData(c), days: c.days.map((d) => `星期${WEEKDAYS[d]}`), from: c.from, until: c.until, note: c.note ? clip(c.note, 200) : '' })),
      };
    },

    add_task(a) {
      const title = textArg(a.title, 300);
      if (!title) toolFail('title 不能是空的');
      const date = dateArg(a.date, 'date');
      const time = timeArg(a.time);
      if (time && !date) toolFail('有時間的話也要給 date');
      const { ids, created } = tagIds(Array.isArray(a.tags) ? a.tags.filter((x) => typeof x === 'string').slice(0, 5) : []);
      const data = { title, date, time, priority: a.priority === 'high' ? 'high' : 'none', tags: ids };
      if (a.duration_minutes !== undefined) data.duration = Math.min(Math.max(Math.round(Number(a.duration_minutes) || 60), 5), 24 * 60);
      const remind = remindArg(a.remind, time);
      if (remind !== undefined) data.remind = remind;
      if (a.notes) data.notes = textArg(a.notes, 2000);
      load('tasks'); // 先讀進來，新的這件才會一起算
      const id = create('tasks', data);
      remember(`新增「${clip(title, 20)}」`);
      const t = load('tasks').find((x) => x.id === id) || normalize('tasks', { id, ...newDoc('tasks', data) });
      return tidy({ ok: true, summary: `新增了「${title}」：${whenOf(t)}`, task: taskData(t), new_tags: created.map((g) => g.name) });
    },
    update_task(a) {
      const t = findOne('tasks', a.id, '任務');
      const patch = {};
      if (a.title !== undefined) {
        const title = textArg(a.title, 300);
        if (!title) toolFail('title 不能是空的');
        patch.title = title;
      }
      if (a.date !== undefined) patch.date = dateArg(a.date, 'date');
      if (a.time !== undefined) patch.time = timeArg(a.time);
      if (isRepeating(t) && ('date' in patch || 'time' in patch)) toolFail(`「${t.title}」是重複的任務（${repeatLabel(t)}），日期和時間請使用者到計劃版上改`);
      if (patch.time && !(patch.date ?? t.date)) patch.date = today;
      if (patch.date === '') patch.time = '';
      if (a.duration_minutes !== undefined) patch.duration = Math.min(Math.max(Math.round(Number(a.duration_minutes) || 60), 5), 24 * 60);
      if (a.priority === 'high' || a.priority === 'normal') patch.priority = a.priority === 'high' ? 'high' : 'none';
      if (a.notes !== undefined) patch.notes = textArg(a.notes, 2000);
      const remind = remindArg(a.remind, patch.time ?? t.time);
      if (remind !== undefined) patch.remind = remind;
      if (!Object.keys(patch).length) toolFail('沒有要改的東西');
      update('tasks', t.id, patch, beforeOf(t, patch));
      remember(`改「${clip(t.title, 20)}」`);
      const after = { ...t, ...patch };
      return { ok: true, summary: `改好了「${after.title}」：${whenOf(after)}`, before: taskData(t), task: taskData(after) };
    },
    complete_task(a) {
      const t = findOne('tasks', a.id, '任務');
      const done = a.done !== false;
      if (isRepeating(t)) {
        const day = dateArg(a.date, 'date') || today;
        if (!expandTasks([t], day, day).length) toolFail(`「${t.title}」（${repeatLabel(t)}）在 ${day} 沒有這一次`);
        if (!!t.doneOn[day] === done) return { ok: true, summary: `「${t.title}」${dayLabel(day, today)}那次本來就${done ? '完成了' : '還沒做'}` };
        const doneOn = { ...t.doneOn };
        if (done) doneOn[day] = true;
        else delete doneOn[day];
        update('tasks', t.id, { doneOn }, { doneOn: t.doneOn });
        remember(`${done ? '完成' : '取消完成'}「${clip(t.title, 20)}」`);
        return { ok: true, summary: `${done ? '完成了' : '取消打勾了'}「${t.title}」${dayLabel(day, today)}那次` };
      }
      if (isDone(t) === done) return { ok: true, summary: `「${t.title}」本來就${done ? '完成了' : '還沒做'}` };
      update('tasks', t.id, done ? { status: 'done', doneAt: now } : { status: 'todo', doneAt: null }, { status: t.status, doneAt: t.doneAt });
      remember(`${done ? '完成' : '取消完成'}「${clip(t.title, 20)}」`);
      const left = expandTasks(load('tasks'), today, today).filter((x) => !isDone(x) && x.id !== t.id).length;
      return tidy({ ok: true, summary: `${done ? '完成了' : '取消打勾了'}「${t.title}」`, today_left: done && t.date === today ? left : '' });
    },
    delete_task(a) {
      const t = findOne('tasks', a.id, '任務');
      const { id: _id, occ: _occ, ...data } = t;
      writes.push({ op: 'delete', col: 'tasks', id: t.id });
      undo.push({ op: 'set', col: 'tasks', id: t.id, data: { ...data, updatedAt: now } });
      remember(`刪除「${clip(t.title, 20)}」`);
      return { ok: true, summary: `刪掉了「${t.title}」${isRepeating(t) ? `（${repeatLabel(t)}，整串都刪了）` : ''}；一小時內可以復原` };
    },
    add_expense(a) {
      const amount = Number(a.amount);
      if (!(amount > 0) || amount > MONEY_MAX) toolFail('amount 要是大於 0 的數字');
      const type = a.type === 'in' ? 'in' : 'out';
      const cats = catsOf(settings);
      const title = textArg(a.title, 200);
      let cat = a.category ? catByName(a.category, type, cats) : null;
      if (a.category && !cat) toolFail(`沒有「${a.category}」這個分類；${type === 'in' ? '收入' : '支出'}的分類有：${cats.filter((c) => c.type === type).map((c) => c.name).join('、')}`);
      if (!cat) cat = cats.find((c) => c.id === (moneyCatGuess(title, type) || fallbackCat(type)) && c.type === type) || catOf({ cat: '', type }, cats);
      const date = dateArg(a.date, 'date') || today;
      const value = roundMoney(Math.min(amount, MONEY_MAX), LEDGER_CURRENCY);
      load('ledger');
      create('ledger', { type, amount: value, currency: LEDGER_CURRENCY, cat: cat.id, title, date });
      remember(`記帳 ${fmtMoney(value, LEDGER_CURRENCY)}`);
      const month = date.slice(0, 7);
      const sum = summarize(load('ledger').filter((e) => e.date.slice(0, 7) === month), LEDGER_CURRENCY, cats);
      return tidy({
        ok: true,
        summary: `記了一筆${type === 'in' ? '收入' : '支出'} ${fmtMoney(value, LEDGER_CURRENCY)}：${title || cat.name}（${cat.name}${date !== today ? `，${dayLabel(date, today)}` : ''}）`,
        month_spent: sum.out,
        month_income: sum.in,
        currency: LEDGER_CURRENCY,
        budget_left: settings.budget && month === today.slice(0, 7) ? roundMoney(settings.budget - sum.out, LEDGER_CURRENCY) : '',
      });
    },
    add_shopping_items(a) {
      const cats = shopCatsOf(settings);
      const list = Array.isArray(a.items) ? a.items.filter((x) => typeof x === 'string' && x.trim()).slice(0, 20) : [];
      if (!list.length) toolFail('items 至少要有一樣');
      load('shopping');
      const added = [];
      for (const raw of list) {
        const p = parseShop(raw.slice(0, 200), cats);
        if (!p.name) continue;
        const cat = p.cat || guessShopCat(p.name, cats)?.id || 'other';
        const id = create('shopping', { name: p.name.slice(0, 100), qty: p.qty, store: p.store, price: p.price, note: p.note, cat });
        added.push(tidy({ id, name: p.name, qty: p.qty, store: p.store, note: p.note }));
      }
      if (!added.length) toolFail('看不出要買什麼，例如「牛奶 x2」');
      remember(`購物 ${added.length} 項`);
      return { ok: true, summary: `加進購物清單：${added.map((i) => `${i.name}${i.qty ? ` ${i.qty}` : ''}`).join('、')}`, items: added, to_buy_total: load('shopping').filter((i) => !i.done).length };
    },
    mark_bought(a) {
      const it = findOne('shopping', a.id, '東西');
      const bought = a.bought !== false;
      if (it.done === bought) return { ok: true, summary: `「${it.name}」本來就${bought ? '買好了' : '還沒買'}` };
      update('shopping', it.id, bought ? { done: true, doneAt: now } : { done: false, doneAt: null }, { done: it.done, doneAt: it.doneAt });
      remember(`${bought ? '買好' : '改回還沒買'}「${clip(it.name, 20)}」`);
      const left = load('shopping').filter((x) => !x.done && x.id !== it.id).length + (bought ? 0 : 1);
      return { ok: true, summary: `${bought ? '買好了' : '改回還沒買'}「${it.name}」`, to_buy_left: left };
    },
    undo_last_change() {
      const last = state.last;
      if (!last || now - last.at > UNDO_FOR || !last.undo?.length) return { ok: false, summary: '沒有可以復原的（只能取消一小時內、最後一個改動）' };
      for (const op of last.undo) writes.push(op.op === 'update' ? { ...op, data: { ...op.data, updatedAt: now } } : op);
      state.last = null;
      return { ok: true, summary: `已經取消：${last.label}` };
    },
  };
  function runTool(name, args) {
    const fn = Object.prototype.hasOwnProperty.call(TOOLS, name) ? TOOLS[name] : null;
    if (!fn) toolFail(`沒有 ${name} 這個工具`);
    return fn(args && typeof args === 'object' && !Array.isArray(args) ? args : {});
  }

  return {
    tool: runTool,
    // 一段文字排成卡片，上面放一個標籤（AI 小幫手的回答用）
    labelled(text, label) {
      say(text);
      const { title } = splitTitle(text, label);
      setCard(textBubble(look, text, { label }), label && title !== label ? `${label}：${title}` : title);
    },
    route,
    act,
    morning: morningCard,
    evening: eveningCard,
    reminder: reminderCard,
    help: showHelp,
    say,
    setQuick(q) {
      quick = (q || []).slice();
      cardQuick = quick.slice();
    },
    fail(msg) {
      setCard(null, '');
      say(msg);
      quick = [];
    },
    // quick：跟著這則訊息的快速按鈕；textQuick：卡片送不出去、改傳純文字時用的
    result: () => {
      const reply = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 4900);
      const auto = !card && reply ? autoCard(reply) : null;
      let flex = card || (auto ? auto.flex : null);
      let send = (card ? cardQuick : quick).slice(0, 13);
      // 預設的選項直接放在卡片下面（一題一題問的選項綁著這一題）；放不下（卡片太大）才用下面的快速按鈕
      if (flex && send.length) {
        const stamp = !card && state.flow && state.flow.at === now ? now : 0;
        const more = withChoices(look, flex, choiceRows(look, send.map((q) => choiceOf(q, stamp))));
        if (byteSize(more) <= 9900) {
          flex = more;
          send = [];
        }
      }
      return {
        reply,
        quick: send,
        textQuick: quick.slice(0, 13),
        flex,
        alt: card ? alt : auto ? auto.alt : '',
        writes,
        state,
        ...(empty ? { empty: true } : {}),
        ...(askAi ? { ai: askAi } : {}),
      };
    },
  };
}
