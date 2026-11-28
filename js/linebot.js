// LINE 機器人的大腦：看懂你傳的一句話，把它加進計劃版，或回答你想查的事。
// 這個檔案會被打包進 Apps Script（npm run 在 tools/build-linebot.mjs），在你的 Google 帳號裡執行，
// 所以不能用到瀏覽器才有的東西（畫面、localStorage、亂數），日期一律用傳進來的「今天」。
// 跟網站用同一套解析：在 LINE 打「明天下午3點 家教課」跟在網站上打是一樣的結果。
import { parseQuick, quickLabels } from './quickadd.js';
import { parseMoney, catsOf, catOf, fmtMoney, summarize, roundMoney, LEDGER_CURRENCY } from './money.js';
import { parseShop, shopCatsOf, shopCatOf, guessShopCat } from './shoplist.js';
import { normalize, normalizeSettings, newDoc, expandTasks, isDone, isRepeating, compareTasks, endTime, MAX_TAGS, TAG_COLORS, MOODS, MONEY_MAX } from './model.js';
import { parseFriend, birthdayInfo } from './friends.js';
import { dateInfo, emojiOf } from './dates.js';
import { addDays, diffDays, fmtShort, weekdayOf, weekStartKey, WEEKDAYS } from './utils.js';
import { friendFor, mergeResponse } from './forms.js';

const LIST_MAX = 30; // 「完成 3」最多記得幾項
const UNDO_FOR = 60 * 60_000; // 一小時內可以「復原」
const QUICK = ['今天', '明天', '這週', '待辦', '購物清單', '這個月花多少'];

export const HELP = [
  '我是你的外接大腦小幫手 🗓️',
  '傳給我的東西會直接存進計劃版，也可以問我裡面的紀錄。',
  '',
  '✏️ 直接打字就是任務',
  '　明天下午3點 家教課',
  '　週五 交報告 !高 #學校',
  '💰 記帳：記帳 午餐 120、收入 家教 2000',
  '🛒 購物：買 牛奶、蛋 x2',
  '📝 日記：日記 今天好累但很充實',
  '🎂 朋友：朋友 小美 3/14 喜歡貓',
  '⏳ 重要日子：倒數 12/20 回台灣',
  '',
  '🔍 問我',
  '　今天、明天、這週、待辦',
  '　購物清單、這個月花多少、今天花多少',
  '　生日、重要日子、日記',
  '　查 牙醫（找全部的紀錄）',
  '',
  '✅ 完成 1：清單上的第 1 項打勾',
  '↩️ 復原：取消剛剛那一筆',
].join('\n');

// ---------- 小工具 ----------
const S = '[\\s:：]';
const END = '(?:[呢嗎啊呀]|是什麼|有哪些)?[?？!！。.~～\\s]*';
const SUFFIX = '(?:的)?(?:要做什麼|要做啥|要幹嘛|要忙什麼|做什麼|有什麼事|有什麼|有啥|的事|行程|待辦|任務|安排|計畫|計劃|清單)?';
const full = (words, tail = SUFFIX) => new RegExp(`^(?:${words})${tail}${END}$`, 'i');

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

// ---------- 主程式 ----------
// ctx：{ today, now, settings, load(col), events?(from, to), state, newId() }
// 回傳：{ reply, quick, writes, state }
export function handle(input, ctx) {
  const bot = makeBot(ctx);
  const text = String(input || '').replace(/　/g, ' ').replace(/\r/g, '').trim();
  try {
    bot.route(text);
  } catch (err) {
    bot.say(`我卡住了：${err && err.message ? err.message : err}`);
  }
  return bot.result();
}

function makeBot(ctx) {
  const today = ctx.today;
  const settings = normalizeSettings(ctx.settings || {});
  const cache = new Map();
  const load = (col) => {
    if (!cache.has(col)) cache.set(col, (ctx.load(col) || []).map((d) => normalize(col, d)));
    return cache.get(col);
  };
  const lines = [];
  const writes = [];
  let quick = QUICK;
  const state = { ...(ctx.state || {}) };
  const now = ctx.now || Date.now();

  const say = (...xs) => lines.push(...xs);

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
  function addTask(raw) {
    const p = parseQuick(raw, { today, weekStart: settings.weekStart });
    if (!p.title) {
      say('要記什麼呢？例如「明天下午3點 家教課」');
      return;
    }
    const { ids, created } = tagIds(p.tags);
    const data = { title: p.title.slice(0, 300), date: p.date, time: p.time, priority: p.priority || 'none', tags: ids };
    if (p.duration) data.duration = Math.min(Math.max(p.duration, 5), 24 * 60);
    create('tasks', data);
    const parts = [];
    if (p.date) parts.push(dayLabel(p.date, today));
    if (p.time) parts.push(p.duration ? `${p.time}–${endTime({ time: p.time, duration: data.duration })}` : p.time);
    const labels = quickLabels({ ...p, date: '', time: '' }, today);
    parts.push(...labels);
    say(`✅ 任務：${p.title}`);
    if (parts.length) say(`　${parts.join('，')}`);
    else say('　沒有日期，放在「待辦」');
    if (created.length) say(`　新標籤 ${created.map((t) => `#${t.name}`).join(' ')}`);
    remember(`任務「${p.title}」`);
    quick = ['復原', '今天', '明天', '待辦'];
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

  // 某一天：任務（重複的也展開）＋ Google 日曆
  function showDay(key) {
    const tasks = load('tasks');
    const list = expandTasks(tasks, key, key).sort(compareTasks);
    const items = [];
    say(`📅 ${dayLabel(key, today)}`);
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
    if (items.some((i) => i)) quick = ['完成 1', '今天', '明天', '這週'];
  }

  function showRange(from, to, title) {
    const tasks = load('tasks');
    const list = expandTasks(tasks, from, to).sort(compareTasks);
    const events = eventLines(from, to);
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
      if (!day.length && !evs.length) continue;
      any = true;
      say('', dayLabel(k, today));
      for (const t of day) {
        items.push({ col: 'tasks', id: t.id, occ: t.occ || '' });
        say(taskLine(t, items.length));
      }
      for (const e of evs) say(`　🗓 ${e.allDay ? '' : `${e.time} `}${clip(e.title, 50)}`);
    }
    if (!any) say('　這段時間沒有排任務 🎉');
    setList(items);
    quick = ['完成 1', '今天', '明天', '待辦'];
  }

  function showTodo() {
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
    say('📋 還沒做完的');
    section('⚠️ 逾期', overdue, true);
    section('今天', todays, false);
    section('接下來 7 天', soon, true);
    section('沒有日期', someday, false);
    if (!items.length) say('　全部做完了 🎉');
    setList(items);
    quick = ['完成 1', '今天', '這週'];
  }

  function completeItems(nums) {
    const list = state.list || [];
    const done = [];
    const missing = [];
    for (const n of nums) {
      const item = list[n - 1];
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
      say(`☑ 完成了！`, ...done.map((x) => `　${x}`));
      remember(`完成 ${done.length} 項`);
    }
    if (missing.length) say(`找不到第 ${missing.join('、')} 項。先傳「今天」或「待辦」看清單，再傳「完成 1」。`);
    quick = ['復原', '今天', '待辦'];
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
    say('傳「完成 1」就好');
    quick = ['完成 1', '完成 2'];
  }

  // ---------- 記帳 ----------
  function addMoney(raw, { strict }) {
    const cats = catsOf(settings);
    const p = parseMoney(raw, { today, weekStart: settings.weekStart, cats });
    if (p.amount === null || p.amount <= 0) {
      if (!strict) return false;
      say('沒看到金額喔，例如「記帳 午餐 120」或「收入 家教 2000」');
      return true;
    }
    const currency = LEDGER_CURRENCY;
    const amount = roundMoney(Math.min(p.amount, MONEY_MAX), currency);
    const cat = cats.find((c) => c.id === p.cat) || catOf({ cat: p.cat, type: p.type }, cats);
    create('ledger', { type: p.type, amount, currency, cat: p.cat, title: p.title.slice(0, 200), date: p.date });
    say(`💰 ${p.type === 'in' ? '收入' : '支出'} ${fmtMoney(amount, currency)}：${p.title || cat.name}`);
    say(`　${cat.emoji} ${cat.name}${p.date !== today ? `，${dayLabel(p.date, today)}` : ''}`);
    remember(`記帳 ${fmtMoney(amount, currency)}`);
    quick = ['復原', '今天花多少', '這個月花多少'];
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
      quick = ['今天', '購物清單'];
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
    quick = ['今天花多少', '這個月花多少', '上個月花多少'];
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

  function showShopping() {
    const cats = shopCatsOf(settings);
    const items = load('shopping').filter((i) => !i.done);
    if (!items.length) {
      say('🛒 購物清單是空的');
      quick = ['今天', '待辦'];
      return;
    }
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
    say('', '買好了傳「完成 1」');
    quick = ['完成 1', '今天'];
  }

  // ---------- 日記 ----------
  function addJournal(raw) {
    let text = raw.trim();
    let mood = 0;
    for (const [n, emoji, word] of MOODS) {
      if (text.includes(emoji) || new RegExp(`^(?:心情)?${word}[\\s，,。!！]*`).test(text)) mood = n;
    }
    const day = today;
    const old = load('journal').find((j) => j.id === day);
    if (old) {
      const merged = old.text ? `${old.text}\n${text}` : text;
      const data = { text: merged.slice(0, 2000) };
      if (mood) data.mood = mood;
      update('journal', day, data, { text: old.text, mood: old.mood });
    } else {
      create('journal', { date: day, text: text.slice(0, 2000), mood }, day);
    }
    say(`📝 寫進${dayLabel(day, today)}的日記了${mood ? ` ${MOODS[mood - 1][1]}` : ''}`);
    remember('日記');
    quick = ['復原', '日記'];
  }

  function showJournal() {
    const list = load('journal').filter((j) => j.text || j.mood).sort((a, b) => (a.id < b.id ? 1 : -1)).slice(0, 5);
    if (!list.length) {
      say('📝 還沒有日記。傳「日記 今天…」就能寫。');
      return;
    }
    say('📝 最近的日記');
    for (const j of list) {
      say('', `${dayLabel(j.id, today)}${j.mood ? ` ${MOODS[j.mood - 1][1]}` : ''}`, clip(j.text, 120) || '（只有心情）');
    }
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

  function showBirthdays() {
    const rows = [];
    for (const f of load('friends')) {
      const info = birthdayInfo(f, today);
      if (info) rows.push({ days: info.days, line: `🎂 ${f.name} ${fmtShort(info.target)}${info.days === 0 ? '（今天！）' : `（還有 ${info.days} 天${info.age ? `，滿 ${info.age} 歲` : ''}）`}${f.likes.length ? `\n　喜歡：${f.likes.slice(0, 5).join('、')}` : ''}` });
    }
    for (const d of load('dates')) {
      if (d.kind !== 'birthday') continue;
      const info = dateInfo(d, today);
      if (info) rows.push({ days: info.days, line: `🎂 ${d.title} ${fmtShort(info.target)}${info.isToday ? '（今天！）' : `（還有 ${info.days} 天${info.small ? `，${info.small}` : ''}）`}` });
    }
    rows.sort((a, b) => a.days - b.days);
    if (!rows.length) {
      say('還沒有記任何生日。傳「朋友 小美 3/14」就能記。');
      return;
    }
    const soon = rows.filter((r) => r.days <= 60);
    say(soon.length ? '🎂 接下來 60 天的生日' : '🎂 接下來的生日');
    for (const r of (soon.length ? soon : rows).slice(0, 10)) say(r.line);
  }

  function addDate(raw, prefix) {
    const p = parseQuick(raw, { today, weekStart: settings.weekStart });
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
    const rows = load('dates')
      .map((d) => ({ d, info: dateInfo(d, today) }))
      .filter((r) => r.info && !r.info.past)
      .sort((a, b) => (a.info.counting ? 1e6 : a.info.days) - (b.info.counting ? 1e6 : b.info.days));
    if (!rows.length) {
      say('⏳ 還沒有重要日子。傳「倒數 12/20 回台灣」就能加。');
      return;
    }
    say('⏳ 重要日子');
    for (const { d, info } of rows.slice(0, 12)) {
      const when = info.counting ? info.small : info.isToday ? '今天！' : `還有 ${info.days} 天${info.small ? `，${info.small}` : ''}`;
      say(`${emojiOf(d)} ${d.title}：${when}（${fmtShort(info.target)}）`);
    }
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
    const friends = load('friends').filter((f) => has(f.name, f.note, f.group, ...f.likes, ...f.dislikes));
    if (friends.length) out.push('', `🎂 朋友（${friends.length}）`, ...friends.slice(0, 6).map((f) => `・${f.name}${f.birthday ? ` ${birthdayText(f.birthday)}` : ''}${f.likes.length ? `，喜歡 ${f.likes.slice(0, 4).join('、')}` : ''}`));
    const journal = load('journal').filter((j) => has(j.text)).sort((a, b) => (a.id < b.id ? 1 : -1));
    if (journal.length) out.push('', `📝 日記（${journal.length}）`, ...journal.slice(0, 4).map((j) => `・${fmtShort(j.id)} ${clip(j.text, 50)}`));
    const dates = load('dates').filter((d) => has(d.title, d.note));
    if (dates.length) out.push('', `⏳ 重要日子（${dates.length}）`, ...dates.slice(0, 4).map((d) => `・${d.title}（${fmtShort(d.date)}）`));
    if (!out.length) {
      say(`🔍 找不到「${word}」`);
      return;
    }
    say(`🔍「${word}」`, ...out);
    setList(items);
    quick = items.length ? ['完成 1', '今天'] : QUICK;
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
    quick = QUICK;
  }

  // ---------- 看懂一句話 ----------
  const W = settings.weekStart;
  const ROUTES = [
    [/^(?:說明|幫助|help|指令|怎麼用|使用說明|功能|你會什麼|\?|？|hi|hello|嗨|哈囉|你好|安安)[!！。.~～\s]*$/i, () => say(HELP)],
    [/^(?:復原|取消|收回|撤銷|undo|剛剛那筆不要|剛剛那個不要)[!！。.\s]*$/i, () => undoLast()],
    [/^(?:完成|做完了?|打勾|買好了?|done)\s*([\d\s,，、和跟]+)$/i, (m) => completeItems([...m[1].matchAll(/\d+/g)].map((x) => Number(x[0])).filter((n) => n > 0))],
    [/^(?:完成|做完了?|打勾)\s+(.+)$/, (m) => completeByName(m[1].trim())],
    [full('今天|今日|今天的|今日的'), () => showDay(today)],
    [full('明天|明日'), () => showDay(addDays(today, 1))],
    [full('後天'), () => showDay(addDays(today, 2))],
    [full('昨天'), () => showDay(addDays(today, -1))],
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
    [full('(?:這個月|本月|這月)?(?:花了?多少錢?|的?花費|的?記帳|的?支出|的?帳|用了多少錢?)|記帳|帳本|花費|支出|開銷|這個月|本月', ''), () => {
      showMoney(`${today.slice(0, 7)}-01`, today, `${Number(today.slice(5, 7))} 月（到今天）`);
    }],
    [full('生日|誰生日|誰快生日|最近誰生日|朋友生日|生日清單|最近的生日|快到的生日|朋友', ''), () => showBirthdays()],
    [full('重要日子|重要的日子|倒數|倒數日|紀念日', ''), () => showDates()],
    [full('日記|最近的日記|今天的日記|心情', ''), () => showJournal()],
    [new RegExp(`^(?:查詢|搜尋|查|找|搜)${S}+(.+)$`), (m) => search(m[1].trim())],
    [new RegExp(`^(?:記帳|記一筆)${S}*([\\s\\S]+)$`), (m) => addMoney(m[1], { strict: true })],
    [/^(?:花了?|付了?|支出)(?=\s|\d|NT\$|\$|＄)\s*([\s\S]+)$/, (m) => addMoney(m[1], { strict: true })],
    [/^(?:收入|賺了?|進帳|入帳|收到)\s*([\s\S]+)$/, (m) => addMoney(m[0], { strict: false }) || addTask(m[0])],
    [/^(?:[+＋\-－]\s*\d|NT\$\s*\d|[$＄]\s*\d)/, (m, t) => addMoney(t.replace(/^－/, '-').replace(/^＄/, '$'), { strict: true })],
    [new RegExp(`^(?:買|要買|購物|採買|補貨)${S}+([\\s\\S]+)$`), (m) => buy(m[1])],
    [/^買(?![了好到])([\s\S]+)$/, (m) => buy(m[1])],
    [new RegExp(`^(?:日記|心情|今天心情|今日心情)${S}+([\\s\\S]+)$`), (m) => addJournal(m[1])],
    [new RegExp(`^(?:朋友|好友|新朋友)${S}+(.+)$`), (m) => addFriend(m[1])],
    [new RegExp(`^(重要日子|倒數|紀念日)${S}+(.+)$`), (m) => addDate(m[2], m[1])],
    [new RegExp(`^(?:任務|待辦|todo|提醒我?|記得)${S}+([\\s\\S]+)$`, 'i'), (m) => addTask(m[1])],
  ];

  // 「買機票 下週三」有日期，比較像任務；沒有日期才放購物清單
  function buy(rest) {
    const p = parseQuick(rest, { today, weekStart: settings.weekStart });
    if (p.date || p.time) addTask(`買${rest}`);
    else addShopping(rest);
  }

  function route(text) {
    if (!text) {
      say(HELP);
      return;
    }
    for (const [re, fn] of ROUTES) {
      const m = re.exec(text);
      if (m) {
        fn(m, text);
        return;
      }
    }
    addTask(text);
  }

  return {
    route,
    say,
    result: () => ({ reply: lines.join('\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 4900), quick, writes, state }),
  };
}
