// 貼到 Google Apps Script 的程式碼：計劃版和 Google 日曆之間的橋樑。
// 這段程式在使用者自己的 Google 帳號裡執行（免費），計劃版用一組只屬於他的密碼跟它溝通。
// 程式刻意寫得很單純：要放進日曆的行程內容都由網站算好，這裡只負責讀寫 Google 日曆，
// 這樣網站更新時，大部分情況都不用請使用者重新貼程式。
// 真的要改這裡的程式時，把 SCRIPT_VERSION 加一，設定裡會提醒使用者更新。
import { BOT_SOURCE } from './linebot-bundle.js';

export const SCRIPT_VERSION = 12;

// 第 4 版起有 LINE 機器人：它的大腦（js/linebot.js 打包好的）接在程式碼最後面
// 第 5 版：LINE 的六格選單、一題一題問（日期、時間選擇器）
// 第 6 版：圖文卡片（卡片上的按鈕）、每天自動傳訊息（要多一個「在你不在時執行」的權限）
// 第 7 版：兩頁選單（分頁切換）、卡片的主題橫幅、任務提醒、國定假日不放課表、這個月已經傳了幾則
// 第 8 版：所有的回覆都是圖文卡片（一題一題問、說明、配對、出錯也是）
// 第 9 版：預設的選項（支出／收入、今天／明天、選日期…）直接放在卡片上
// 第 10 版：同時間的訊息合成一則、逾期一鍵移走、在 LINE 改日期／時間／刪除、再提醒多幾種時間、睡前收尾
// 第 11 版：則數快不夠時自動省著用（先留給每天的訊息）、一週最後一天的睡前收尾附上下週一覽
// 第 12 版：Claude 的連接器（在 Claude 的聊天、語音模式、CarPlay 裡問你的計劃版，也能幫你新增、修改）
export function scriptCode(key) {
  const head = TEMPLATE.replace('__PLANNER_KEY__', key).replace('__VERSION__', String(SCRIPT_VERSION));
  return `${head}\n// ---------- LINE 機器人的大腦（自動產生，跟計劃版網站用同一套解析，不用看懂） ----------\nvar matchMedia = function () { return { matches: false, addEventListener: function () {}, removeEventListener: function () {} }; };\n${BOT_SOURCE}\n`;
}

const TEMPLATE = String.raw`/**
 * 計劃版 ⇄ Google 日曆
 *
 * 這段程式讓「計劃版」網站和你的 Google 日曆自動同步：
 *   - 計劃版有日期的任務和目標期限，會放進 Google 日曆裡的「計劃版」日曆
 *   - 你 Google 日曆裡的行程，會顯示在計劃版的行事曆和「今天」（只會讀，不會改）
 *     你在 Google 日曆新增、修改或刪掉行程，計劃版開著的時候大約 30 秒內就會跟著更新
 *   - 每天把計劃版的資料備份一份到你的 Google 雲端硬碟（「計劃版備份」資料夾，留最近 30 份）
 *   - LINE 機器人（要另外設定）：在 LINE 傳訊息就能新增任務、記帳、購物清單，也能問「今天要做什麼」
 *     下面有六格選單，按「新增行程」「記帳」會一題一題問你；回覆是圖文卡片，按「完成」就打勾
 *   - 每天的訊息（在計劃版打開）：每天在你設定的時間，把問候、天氣和今天的安排傳到你的 LINE
 *   - 任務提醒（在計劃版打開）：照每個任務的「提醒」設定，時間到了在 LINE 提醒你
 *   - 睡前收尾（在計劃版打開）：晚上把今天還沒做完的傳給你，可以一鍵移到明天；星期日晚上附上下週一覽
 *     這幾個功能要每 5 分鐘看一次時間，所以會多問你一個「在你不在時執行」的權限；同時間要傳的會合成一則，
 *     LINE 每月免費的則數快不夠時會自動省著用：先留給每天的訊息，睡前收尾先停，不急的提醒不另外傳
 *   - Claude 的連接器（在計劃版打開）：在 Claude 的聊天、語音模式（iPhone 也能在 CarPlay 用）裡問你的行程、
 *     記帳、購物清單，也能請它新增任務、記帳；網址有另一組密碼，只有加了這個連接器的 Claude 用得到
 *
 * 它在你自己的 Google 帳號裡執行，只有知道下面那組密碼的計劃版能使用它。
 * 不要把這段程式、密碼和部署後的網址給別人。
 * 設定步驟在計劃版的「設定 → Google 日曆」。
 */

var PLANNER_KEY = '__PLANNER_KEY__';
var VERSION = __VERSION__;
var CALENDAR_NAME = '計劃版';

// 想確認設定好了沒：在上面選 test，按「執行」，下方的執行記錄會列出你的日曆
function test() {
  if (typeof Calendar === 'undefined') {
    throw new Error('還沒加入「Google Calendar API」服務：左邊「服務」旁邊按 ＋，選 Google Calendar API，再按「新增」。');
  }
  var cals = listCalendars_();
  ScriptApp.getProjectTriggers(); // 每天的訊息要用（「在你不在時執行」的權限）
  Logger.log('設定完成！找到 ' + cals.length + ' 個日曆：' + cals.map(function (c) { return c.name; }).join('、'));
}

function doGet(e) {
  if (e && e.parameter && e.parameter.mcp) return mcpGet_(e);
  return reply_(e && e.parameter ? e.parameter : {});
}

function doPost(e) {
  // Claude 的連接器（網址後面有 ?mcp=密碼）
  if (e && e.parameter && e.parameter.mcp) return mcp_(e);
  // LINE 傳來的訊息（網址後面有 ?line=密碼）
  if (e && e.parameter && e.parameter.line) return lineWebhook_(e);
  var req = {};
  try {
    req = JSON.parse(e && e.postData && e.postData.contents ? e.postData.contents : '{}');
  } catch (err) {
    req = {};
  }
  return reply_(req);
}

function reply_(req) {
  var out;
  try {
    out = route_(req || {});
  } catch (err) {
    out = { ok: false, error: 'failed', message: message_(err) };
  }
  out.version = VERSION;
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

function route_(req) {
  if (String(req.key || '') !== PLANNER_KEY) return { ok: false, error: 'bad-key' };
  if (typeof Calendar === 'undefined') return { ok: false, error: 'no-calendar-service' };
  if (/^line/.test(String(req.action || '')) && req.site) rememberSite_(req.site);
  if (req.action === 'ping') {
    return { ok: true, calendars: listCalendars_(), plannerCalendarId: props_().getProperty('plannerCalendarId') || '' };
  }
  if (req.action === 'events') return listEvents_(req);
  if (req.action === 'changes') return changes_(req);
  if (req.action === 'sync') return sync_(req);
  if (req.action === 'backup') return backup_(req);
  if (req.action === 'lineSetup') return lineSetup_(req);
  if (req.action === 'mcpSetup') return mcpSetup_(req);
  if (req.action === 'mcpStatus') return mcpStatus_();
  if (req.action === 'mcpOff') return mcpOff_();
  if (req.action === 'assistStatus') return { ok: true, mcp: mcpStatus_(), ai: aiStatus_() };
  if (req.action === 'aiSetup') return aiSetup_(req);
  if (req.action === 'aiStatus') return aiStatus_();
  if (req.action === 'aiOff') return aiOff_();
  if (req.action === 'aiAsk') return aiAsk_(req);
  if (req.action === 'lineStatus') return lineStatus_();
  if (req.action === 'linePair') return linePair_();
  if (req.action === 'lineReset') return lineReset_();
  if (req.action === 'lineMenu') return lineMenu_(req);
  if (req.action === 'lineMenuOff') return lineMenuOff_();
  if (req.action === 'lineMorning') return lineMorning_(req);
  if (req.action === 'lineMorningTest') return lineMorningTest_(req);
  if (req.action === 'lineRemind') return lineRemind_(req);
  if (req.action === 'lineRemindRefresh') return lineRemindRefresh_();
  if (req.action === 'lineEvening') return lineEvening_(req);
  return { ok: false, error: 'bad-action' };
}

function props_() {
  return PropertiesService.getScriptProperties();
}

function message_(err) {
  return String(err && err.message ? err.message : err);
}

// ---------- 你的日曆清單 ----------
function listCalendars_() {
  var out = [];
  var pageToken = '';
  do {
    var opts = { maxResults: 250 };
    if (pageToken) opts.pageToken = pageToken;
    var res = Calendar.CalendarList.list(opts);
    var items = res.items || [];
    for (var i = 0; i < items.length; i++) {
      var c = items[i];
      out.push({
        id: c.id,
        name: c.summaryOverride || c.summary || c.id,
        color: c.backgroundColor || '',
        primary: !!c.primary,
        selected: !!c.selected,
        role: c.accessRole || '',
      });
    }
    pageToken = res.nextPageToken || '';
  } while (pageToken);
  return out;
}

// ---------- 讀行程（給計劃版顯示用，只讀） ----------
function isDeclined_(ev) {
  var people = ev.attendees || [];
  for (var i = 0; i < people.length; i++) {
    if (people[i].self && people[i].responseStatus === 'declined') return true;
  }
  return false;
}

function isPlannerEvent_(ev) {
  return !!(ev.extendedProperties && ev.extendedProperties.private && ev.extendedProperties.private.planner === '1');
}

// 要讀哪些日曆：計劃版有指定就用指定的，沒有就用你在 Google 日曆裡勾選顯示的
function calendarIds_(req) {
  var ids = req.calendars;
  if (typeof ids === 'string') ids = ids ? ids.split(',') : [];
  if (!ids || !ids.length) {
    ids = listCalendars_().filter(function (c) { return c.selected; }).map(function (c) { return c.id; });
  }
  return ids;
}

function listEvents_(req) {
  var started = new Date();
  var from = new Date(req.from);
  var to = new Date(req.to);
  if (isNaN(from.getTime()) || isNaN(to.getTime()) || to <= from) return { ok: false, error: 'bad-range' };
  var ids = calendarIds_(req);
  var skip = props_().getProperty('plannerCalendarId') || '';
  var events = [];
  var errors = [];
  for (var i = 0; i < ids.length && events.length < 5000; i++) {
    var calId = String(ids[i] || '');
    if (!calId || calId === skip) continue;
    try {
      var pageToken = '';
      do {
        var opts = { timeMin: from.toISOString(), timeMax: to.toISOString(), singleEvents: true, orderBy: 'startTime', maxResults: 2500 };
        if (req.timeZone) opts.timeZone = String(req.timeZone);
        if (pageToken) opts.pageToken = pageToken;
        var res = Calendar.Events.list(calId, opts);
        var items = res.items || [];
        for (var j = 0; j < items.length; j++) {
          var ev = items[j];
          if (ev.status === 'cancelled' || isDeclined_(ev) || isPlannerEvent_(ev)) continue;
          var start = ev.start || {};
          var end = ev.end || {};
          events.push({
            cal: calId,
            id: ev.id,
            title: ev.summary || '',
            start: start.dateTime || start.date || '',
            end: end.dateTime || end.date || '',
            allDay: !!start.date,
            location: ev.location || '',
            link: ev.htmlLink || '',
            color: ev.colorId || '',
          });
        }
        pageToken = res.nextPageToken || '';
      } while (pageToken && events.length < 5000);
    } catch (err) {
      errors.push({ cal: calId, message: message_(err) });
    }
  }
  return { ok: true, events: events, errors: errors, now: started.toISOString() };
}

// ---------- 有沒有變動（計劃版開著的時候大約每 30 秒問一次） ----------
// 只回答「哪些行程在這段時間被新增、修改或刪掉」，不會把行程內容傳回去，所以很快。
// 多往前看 1 分鐘，免得剛改的行程 Google 還沒準備好就錯過；重複的計劃版自己會認得。
function changes_(req) {
  var now = new Date();
  var since = new Date(req.since);
  if (isNaN(since.getTime())) return { ok: false, error: 'bad-range' };
  // 太久以前的變動 Google 不給查：請計劃版整個重新讀
  if (now.getTime() - since.getTime() > 7 * 24 * 3600 * 1000) return { ok: true, now: now.toISOString(), items: [], more: true };
  var min = new Date(since.getTime() - 60 * 1000).toISOString();
  var ids = calendarIds_(req);
  var skip = props_().getProperty('plannerCalendarId') || '';
  var items = [];
  for (var i = 0; i < ids.length; i++) {
    var calId = String(ids[i] || '');
    if (!calId || calId === skip) continue;
    try {
      var res = Calendar.Events.list(calId, { updatedMin: min, showDeleted: true, maxResults: 50, fields: 'items(id,updated,extendedProperties),nextPageToken' });
      var list = res.items || [];
      for (var j = 0; j < list.length; j++) {
        if (isPlannerEvent_(list[j])) continue;
        items.push({ cal: calId, id: list[j].id, u: list[j].updated || '' });
      }
      if (res.nextPageToken || items.length > 50) return { ok: true, now: now.toISOString(), items: [], more: true };
    } catch (err) {
      // 這個日曆讀不到（例如別人取消共用）：跳過，讀行程的時候會再顯示錯誤
    }
  }
  return { ok: true, now: now.toISOString(), items: items, more: false };
}

// ---------- 把計劃版的任務放進「計劃版」日曆 ----------
function sync_(req) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return { ok: false, error: 'busy' };
  try {
    var started = Date.now();
    var zone = String(req.timeZone || Session.getScriptTimeZone());
    var calId = ensureCalendar_(String(req.name || CALENDAR_NAME), String(req.calendarId || ''), zone);
    var have = listPlannerEvents_(calId, zone);
    var want = Array.isArray(req.events) ? req.events : [];
    var wanted = {};
    for (var i = 0; i < want.length; i++) {
      if (want[i] && want[i].id) wanted[want[i].id] = true;
    }
    var result = { ok: true, calendarId: calId, created: 0, updated: 0, removed: 0, done: true, errors: [], total: want.length };
    for (var k = 0; k < want.length; k++) {
      var ev = want[k];
      if (!ev || !ev.id) continue;
      var cur = have[ev.id];
      if (cur && !differs_(ev, cur)) continue;
      if (Date.now() - started > 240000) {
        result.done = false; // 一次做不完，計劃版會再叫一次
        break;
      }
      try {
        upsert_(calId, ev, !!cur);
        if (cur) result.updated++;
        else result.created++;
      } catch (err) {
        result.errors.push({ id: ev.id, message: message_(err) });
      }
    }
    if (result.done) {
      for (var id in have) {
        // 在 Google 日曆裡單獨改過的某一次重複行程不刪，免得那一次不見
        if (wanted[id] || have[id].recurringEventId) continue;
        if (Date.now() - started > 270000) {
          result.done = false;
          break;
        }
        try {
          Calendar.Events.remove(calId, id);
          result.removed++;
        } catch (err) {
          if (!/not found|deleted|gone|404|410/i.test(message_(err))) result.errors.push({ id: id, message: message_(err) });
        }
      }
    }
    result.errors = result.errors.slice(0, 20);
    return result;
  } finally {
    lock.releaseLock();
  }
}

function ensureCalendar_(name, hint, zone) {
  var props = props_();
  var tries = [props.getProperty('plannerCalendarId'), hint];
  for (var i = 0; i < tries.length; i++) {
    if (!tries[i]) continue;
    try {
      var cal = Calendar.Calendars.get(tries[i]);
      if (cal && cal.id) {
        props.setProperty('plannerCalendarId', cal.id);
        return cal.id;
      }
    } catch (err) {
      // 這個日曆被刪掉了，往下找
    }
  }
  var list = listCalendars_();
  for (var j = 0; j < list.length; j++) {
    if (list[j].name === name && list[j].role === 'owner') {
      props.setProperty('plannerCalendarId', list[j].id);
      return list[j].id;
    }
  }
  var created = Calendar.Calendars.insert({
    summary: name,
    description: '由「計劃版」網站自動同步的任務與目標期限。在網站上修改，這裡會跟著更新。',
    timeZone: zone,
  });
  props.setProperty('plannerCalendarId', created.id);
  return created.id;
}

function listPlannerEvents_(calId, zone) {
  var map = {};
  var pageToken = '';
  do {
    var opts = { maxResults: 2500, showDeleted: false, privateExtendedProperty: 'planner=1', timeZone: zone };
    if (pageToken) opts.pageToken = pageToken;
    var res = Calendar.Events.list(calId, opts);
    var items = res.items || [];
    for (var i = 0; i < items.length; i++) map[items[i].id] = items[i];
    pageToken = res.nextPageToken || '';
  } while (pageToken);
  return map;
}

function upsert_(calId, ev, exists) {
  if (exists) return Calendar.Events.update(ev, calId, ev.id);
  try {
    return Calendar.Events.insert(ev, calId);
  } catch (err) {
    // 這個 ID 以前用過（行程被刪掉過），改成更新並恢復
    if (!/already exists|duplicate|409/i.test(message_(err))) throw err;
    ev.status = 'confirmed';
    return Calendar.Events.update(ev, calId, ev.id);
  }
}

// ---------- 備份到 Google 雲端硬碟 ----------
var BACKUP_PREFIX = '計劃版備份 ';
var BACKUP_KEEP = 30;

function backupFolder_() {
  var props = props_();
  var id = props.getProperty('backupFolderId');
  if (id) {
    try {
      var found = DriveApp.getFolderById(id);
      if (!found.isTrashed()) return found;
    } catch (err) {
      // 資料夾被刪掉了，重新建一個
    }
  }
  var folder = DriveApp.createFolder('計劃版備份');
  props.setProperty('backupFolderId', folder.getId());
  return folder;
}

function backup_(req) {
  if (!req.data || typeof req.data !== 'object') return { ok: false, error: 'bad-backup' };
  var day = /^\d{4}-\d{2}-\d{2}$/.test(String(req.day || '')) ? String(req.day) : Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  var name = BACKUP_PREFIX + day + '.json';
  var json = JSON.stringify(req.data);
  var folder = backupFolder_();
  // 同一天的備份直接覆蓋（丟到垃圾桶的不算）
  var target = null;
  var same = folder.getFilesByName(name);
  while (same.hasNext() && !target) {
    var s = same.next();
    if (!s.isTrashed()) target = s;
  }
  if (target) target.setContent(json);
  else folder.createFile(name, json, 'application/json');
  // 只留最近 30 份
  var files = [];
  var it = folder.getFiles();
  while (it.hasNext()) {
    var f = it.next();
    if (!f.isTrashed() && f.getName().indexOf(BACKUP_PREFIX) === 0) files.push(f);
  }
  files.sort(function (a, b) { return a.getName() < b.getName() ? 1 : -1; });
  for (var i = BACKUP_KEEP; i < files.length; i++) files[i].setTrashed(true);
  return { ok: true, file: name, folderUrl: folder.getUrl(), kept: Math.min(files.length, BACKUP_KEEP) };
}

function when_(t) {
  if (t && t.date) return 'd:' + t.date;
  if (t && t.dateTime) return 't:' + String(t.dateTime).slice(0, 16);
  return '';
}

function remKey_(list) {
  return JSON.stringify((list || []).map(function (r) { return r.method + ':' + r.minutes; }).sort());
}

function differs_(want, have) {
  var wantRem = remKey_(want.reminders && want.reminders.overrides);
  var haveRem = have.reminders && have.reminders.useDefault ? 'default' : remKey_(have.reminders && have.reminders.overrides);
  return (want.summary || '') !== (have.summary || '')
    || (want.description || '') !== (have.description || '')
    || (want.colorId || '') !== (have.colorId || '')
    || when_(want.start) !== when_(have.start)
    || when_(want.end) !== when_(have.end)
    || wantRem !== haveRem
    || (want.recurrence || []).join('|') !== (have.recurrence || []).join('|');
}

// ---------- LINE 機器人 ----------
// 你在 LINE 傳給機器人的話，會在這裡變成計劃版的資料（直接寫進你的 Firebase，網站馬上看得到），
// 想查的事也在這裡讀你的資料回答你。只有配對過的 LINE 帳號（你自己）能用；
// LINE 呼叫這裡時，網址後面帶著一組只有這裡知道的密碼（LINE 的設定頁看得到，不要給別人）。
var LINE_API = 'https://api.line.me/v2/bot';
var LINE_DATA_API = 'https://api-data.line.me/v2/bot';
var FIRESTORE = 'https://firestore.googleapis.com/v1';
var SECURE_TOKEN = 'https://securetoken.googleapis.com/v1/token';
var PAIR_MINUTES = 15;

function prop_(name) {
  return props_().getProperty(name) || '';
}

function json_(text) {
  try {
    return JSON.parse(text || '{}') || {};
  } catch (err) {
    return {};
  }
}

function randomKey_(n) {
  var s = '';
  while (s.length < n) s += Utilities.getUuid().replace(/-/g, '');
  return s.slice(0, n);
}

function lineApi_(method, path, body, token, extraHeaders) {
  var headers = { Authorization: 'Bearer ' + (token || prop_('lineToken')) };
  for (var h in extraHeaders || {}) headers[h] = extraHeaders[h];
  var opts = { method: method, muteHttpExceptions: true, headers: headers };
  if (body) {
    opts.contentType = 'application/json';
    opts.payload = JSON.stringify(body);
  }
  var res = UrlFetchApp.fetch(LINE_API + path, opts);
  var code = res.getResponseCode();
  var data = json_(res.getContentText());
  var detail = data.details && data.details[0] ? '（' + (data.details[0].property || '') + ' ' + (data.details[0].message || '') + '）' : '';
  return { ok: code >= 200 && code < 300, code: code, body: data, message: (data.message || ('HTTP ' + code)) + detail };
}

// 機器人的回答 → LINE 的訊息：有卡片就傳卡片（通知上看到 alt 那一行字），沒有就傳純文字
// asText：卡片被 LINE 退回時，改傳純文字
function lineMessage_(out, asText) {
  var msg;
  var quick = out.quick;
  if (out.flex && !asText) {
    msg = { type: 'flex', altText: String(out.alt || out.reply || '外接大腦').slice(0, 400), contents: out.flex };
  } else {
    msg = { type: 'text', text: String(out.reply || '').slice(0, 4900) || '…' };
    if (out.flex) quick = out.textQuick || out.quick;
  }
  if (quick && quick.length) msg.quickReply = { items: quick.slice(0, 13).map(quickItem_) };
  return msg;
}

function lineReply_(replyToken, out) {
  if (!replyToken) return;
  // out.extra：同一次回覆再多幾則（例如 AI 小幫手要刪東西時的確認卡片）
  var all = [out].concat(out.extra || []).slice(0, 5);
  var res = lineApi_('post', '/message/reply', { replyToken: replyToken, messages: all.map(function (o) { return lineMessage_(o); }) });
  if (!res.ok && all.some(function (o) { return !!o.flex; }) && res.code === 400) {
    // 卡片有地方 LINE 不收：改傳純文字，並記下原因（設定頁看得到）
    props_().setProperty('lineError', ('卡片沒送出去，改傳文字：' + res.message).slice(0, 300));
    lineApi_('post', '/message/reply', { replyToken: replyToken, messages: all.map(function (o) { return lineMessage_(o, true); }) });
  }
}

// Apps Script 自己要回的話（配對、出錯、再提醒…）也做成卡片：顏色用上次讀到的主題（不用再讀一次資料）
function lookCtx_() {
  return { settings: json_(prop_('lineLook')), site: prop_('siteUrl'), now: Date.now() };
}
function rememberLook_(settings) {
  var look = JSON.stringify({ palette: String(settings.palette || ''), theme: String(settings.theme || '') });
  if (look !== prop_('lineLook')) props_().setProperty('lineLook', look);
}
function lineSay_(replyToken, text, quick) {
  lineReply_(replyToken, PlannerBot.textReply(lookCtx_(), text, quick || []));
}

// 主動傳訊息（每天的訊息）：同一則用同一個 retryKey，網路斷掉重送時 LINE 不會傳兩次

// 訊息下面的按鈕：一句話（按了就送出），或日期、時間選擇器（選好會回到這裡的 postback）
function quickItem_(q) {
  if (q && typeof q === 'object' && q.pick) {
    var a = { type: 'datetimepicker', label: String(q.label || '選擇').slice(0, 20), data: String(q.data || 'pick=' + q.pick), mode: q.pick === 'time' ? 'time' : 'date' };
    if (q.initial) a.initial = String(q.initial);
    return { type: 'action', action: a };
  }
  var label = typeof q === 'object' && q ? String(q.label || q.text || '') : String(q);
  var text = typeof q === 'object' && q ? String(q.text || q.label || '') : String(q);
  return { type: 'action', action: { type: 'message', label: label.slice(0, 20), text: text } };
}

function lineBot_() {
  return json_(prop_('lineBot'));
}

function newPair_() {
  var code = String(Math.floor(100000 + Math.random() * 900000));
  var pair = { code: code, exp: Date.now() + PAIR_MINUTES * 60 * 1000, tries: 0 };
  props_().setProperty('linePair', JSON.stringify(pair));
  return { code: pair.code, exp: pair.exp };
}

function pair_() {
  var pair = json_(prop_('linePair'));
  return pair.code && pair.exp > Date.now() ? pair : null;
}

// 計劃版的設定頁按「連接」：檢查 LINE 的通行證和 Firebase，產生 LINE 要用的網址密碼和配對碼
function lineSetup_(req) {
  var p = props_();
  var token = String(req.token || '').trim() || prop_('lineToken');
  if (!token) return { ok: false, error: 'line-token' };
  var info = lineApi_('get', '/info', null, token);
  if (!info.ok) return { ok: false, error: 'line-token', message: info.message };
  if (!fbRemember_(req.firebase)) return { ok: false, error: 'line-firebase', message: 'missing' };
  p.setProperties({
    lineToken: token,
    lineBot: JSON.stringify({ name: info.body.displayName || '', basicId: info.body.basicId || '', picture: info.body.pictureUrl || '' }),
  });
  try {
    fsGet_('meta/settings');
  } catch (err) {
    return { ok: false, error: 'line-firebase', message: message_(err) };
  }
  if (!prop_('lineKey')) p.setProperty('lineKey', randomKey_(40));
  p.deleteProperty('lineError');
  var status = lineStatus_();
  if (!status.paired) status.pair = newPair_();
  return status;
}

function lineStatus_() {
  var setup = !!prop_('lineToken');
  var pair = pair_();
  return {
    ok: true,
    setup: setup,
    lineKey: setup ? prop_('lineKey') : '',
    bot: setup ? lineBot_() : null,
    paired: !!prop_('lineUser'),
    userName: prop_('lineUserName'),
    pair: pair ? { code: pair.code, exp: pair.exp } : null,
    lastAt: Number(prop_('lineLastAt')) || 0,
    lastError: prop_('lineError'),
    menu: !!prop_('lineMenu'),
    menuPages: prop_('lineMenu2') ? 2 : prop_('lineMenu') ? 1 : 0,
    menuAt: Number(prop_('lineMenuAt')) || 0,
    menuKey: prop_('lineMenuKey'),
    morning: setup ? morningStatus_() : null,
    remind: setup ? remindStatus_() : null,
    evening: setup ? eveningStatus_() : null,
    quota: setup && prop_('lineUser') ? quotaStatus_() : null,
    site: prop_('siteUrl'),
  };
}

// 網站的網址：卡片上的主題橫幅放在那裡（計劃版每次來問的時候順便告訴這裡）
function rememberSite_(raw) {
  var site = PlannerBot.siteBase(raw);
  if (site && site !== prop_('siteUrl')) props_().setProperty('siteUrl', site);
}

// 這個月傳了幾則（每天的訊息、提醒會算；回覆不算）。5 分鐘內問過就用上次的
function lineQuota_() {
  var cache = CacheService.getScriptCache();
  var hit = cache.get('lineQuota');
  if (hit) return json_(hit);
  var q = lineApi_('get', '/message/quota');
  var c = lineApi_('get', '/message/quota/consumption');
  var out = { limit: q.ok && q.body.type === 'limited' ? Number(q.body.value) || 0 : 0, used: c.ok ? Number(c.body.totalUsage) || 0 : -1 };
  cache.put('lineQuota', JSON.stringify(out), 300);
  return out;
}

// ---------- LINE 的選單（兩頁：常用、更多） ----------
// 圖是計劃版在瀏覽器裡照你的主題畫好送過來的（兩張）；這裡建立兩個選單、上傳圖，
// 再用「選單別名」讓上面的分頁可以切換（LINE 在手機上直接換，不用傳訊息）。
// 每一格按下去會送出的字寫在程式碼最後面的 PlannerBot.MENU（常用）、PlannerBot.MENU_MORE（更多）。
var MENU_W = 2500;
var MENU_H = 1686;
var MENU_TAB = 250; // 最上面分頁那一條的高度（跟計劃版畫的圖一樣）
var MENU_ALIASES = ['planner-a', 'planner-b'];

function menuImage_(dataUrl) {
  var m = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+\/=]+)$/.exec(String(dataUrl || ''));
  if (!m) return null;
  var bytes = Utilities.base64Decode(m[2]);
  return bytes.length > 1000000 ? null : { type: m[1], bytes: bytes };
}

function menuAreas_(items) {
  var rowH = (MENU_H - MENU_TAB) / 2;
  var tabs = MENU_ALIASES.map(function (alias, i) {
    return { bounds: { x: i * (MENU_W / 2), y: 0, width: MENU_W / 2, height: MENU_TAB }, action: { type: 'richmenuswitch', label: i ? '更多' : '常用', richMenuAliasId: alias, data: 'menu=' + (i ? 'b' : 'a') } };
  });
  return tabs.concat(items.map(function (item, i) {
    var col = i % 3;
    var row = Math.floor(i / 3);
    var x = Math.round((col * MENU_W) / 3);
    var x2 = Math.round(((col + 1) * MENU_W) / 3);
    var y = Math.round(MENU_TAB + row * rowH);
    var y2 = Math.round(MENU_TAB + (row + 1) * rowH);
    return { bounds: { x: x, y: y, width: x2 - x, height: y2 - y }, action: { type: 'message', label: item.label.slice(0, 20), text: item.text } };
  }));
}

// 別名指到新的選單（沒有就建立）
function menuAlias_(alias, id) {
  var cur = lineApi_('get', '/richmenu/alias/' + alias);
  if (cur.ok) return lineApi_('post', '/richmenu/alias/' + alias, { richMenuId: id });
  return lineApi_('post', '/richmenu/alias', { richMenuAliasId: alias, richMenuId: id });
}

function lineMenu_(req) {
  var token = prop_('lineToken');
  if (!token) return { ok: false, error: 'line-token' };
  var imgs = [menuImage_(req.image), menuImage_(req.image2)];
  if (!imgs[0] || !imgs[1]) return { ok: false, error: 'bad-image' };
  var pages = [PlannerBot.MENU, PlannerBot.MENU_MORE];
  var made = [];
  var fail = function (msg) {
    made.forEach(function (id) { lineApi_('delete', '/richmenu/' + id); });
    return { ok: false, error: 'line-menu', message: msg };
  };
  for (var i = 0; i < 2; i++) {
    var res = lineApi_('post', '/richmenu', { size: { width: MENU_W, height: MENU_H }, selected: true, name: i ? '外接大腦（更多）' : '外接大腦', chatBarText: '選單', areas: menuAreas_(pages[i]) });
    if (!res.ok || !res.body.richMenuId) return fail(res.message);
    made.push(res.body.richMenuId);
    var up = UrlFetchApp.fetch(LINE_DATA_API + '/richmenu/' + res.body.richMenuId + '/content', {
      method: 'post',
      contentType: imgs[i].type,
      payload: Utilities.newBlob(imgs[i].bytes, imgs[i].type, 'menu'),
      muteHttpExceptions: true,
      headers: { Authorization: 'Bearer ' + token },
    });
    if (up.getResponseCode() >= 300) return fail('HTTP ' + up.getResponseCode() + ' ' + up.getContentText().slice(0, 200));
  }
  var def = lineApi_('post', '/user/all/richmenu/' + made[0]);
  if (!def.ok) return fail(def.message);
  // 新的已經是預設了：分頁的別名指過去（萬一失敗，選單還是看得到，再按一次「更新」就好）
  var aliasError = '';
  for (var j = 0; j < 2 && !aliasError; j++) {
    var al = menuAlias_(MENU_ALIASES[j], made[j]);
    if (!al.ok) aliasError = al.message || 'alias';
  }
  [prop_('lineMenu'), prop_('lineMenu2')].forEach(function (old) {
    if (old && made.indexOf(old) < 0) lineApi_('delete', '/richmenu/' + old);
  });
  // look：畫這兩張圖用的主題（換了主題，計劃版會自動重畫換上來）
  props_().setProperties({ lineMenu: made[0], lineMenu2: made[1], lineMenuAt: String(Date.now()), lineMenuKey: aliasError ? '' : String(req.look || '').slice(0, 60) });
  if (aliasError) return { ok: false, error: 'line-menu', message: aliasError };
  return lineStatus_();
}

function lineMenuOff_() {
  if (prop_('lineToken')) {
    // 先拿掉分頁的別名，免得有人剛好在切換
    MENU_ALIASES.forEach(function (alias) { lineApi_('delete', '/richmenu/alias/' + alias); });
    lineApi_('delete', '/user/all/richmenu');
    [prop_('lineMenu'), prop_('lineMenu2')].forEach(function (id) {
      if (id) lineApi_('delete', '/richmenu/' + id);
    });
  }
  ['lineMenu', 'lineMenu2', 'lineMenuAt', 'lineMenuKey'].forEach(function (k) { props_().deleteProperty(k); });
  return lineStatus_();
}

// ---------- 每天的訊息 ----------
// 計劃版的設定頁存好設定（幾點、要放什麼）之後，這裡每 5 分鐘看一次時間，到了就傳給你。
// 一天只傳一次；時間過了 3 小時還沒傳成功（例如 Google 或 LINE 暫時壞掉），那天就不傳了。
function morningCfg_() {
  return PlannerBot.morningConfig(json_(prop_('morning')));
}

function morningNow_(cfg) {
  var zone = zoneOf_({ timeZone: cfg.zone });
  var now = new Date();
  return { zone: zone, day: Utilities.formatDate(now, zone, 'yyyy-MM-dd'), hm: Utilities.formatDate(now, zone, 'HH:mm'), now: now };
}

// 每 5 分鐘一次的鬧鐘（觸發條件）：開著就要有一個，關了就刪掉
function morningTrigger_(on) {
  var mine = ScriptApp.getProjectTriggers().filter(function (t) { return t.getHandlerFunction() === 'morningTick'; });
  if (on && !mine.length) ScriptApp.newTrigger('morningTick').timeBased().everyMinutes(5).create();
  for (var i = on ? 1 : 0; i < mine.length; i++) ScriptApp.deleteTrigger(mine[i]);
}

function morningHasTrigger_() {
  try {
    return ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'morningTick'; });
  } catch (err) {
    return null; // 還沒允許「在你不在時執行」
  }
}

function morningStatus_() {
  var cfg = morningCfg_();
  cfg.day = prop_('morningDay');
  cfg.lastAt = Number(prop_('morningAt')) || 0;
  cfg.lastError = prop_('morningError');
  cfg.trigger = cfg.on ? morningHasTrigger_() : false;
  return cfg;
}

// 計劃版的設定頁按「儲存」
function lineMorning_(req) {
  if (!prop_('lineToken')) return { ok: false, error: 'line-token' };
  var before = morningCfg_();
  var cfg = PlannerBot.morningConfig(req.morning || {});
  try {
    morningTrigger_(cfg.on || remindCfg_().on || eveningCfg_().on);
  } catch (err) {
    return { ok: false, error: 'need-trigger-auth', message: message_(err) };
  }
  var p = props_();
  p.setProperty('morning', JSON.stringify(cfg));
  p.deleteProperty('morningError');
  // 剛打開、或改了時間，而今天的時間已經過了：從明天開始
  var t = morningNow_(cfg);
  if (cfg.on && (!before.on || before.time !== cfg.time) && t.hm >= cfg.time && prop_('morningDay') !== t.day) p.setProperty('morningDay', t.day);
  return lineStatus_();
}

// 「現在傳一則試試看」
function lineMorningTest_(req) {
  if (!prop_('lineToken')) return { ok: false, error: 'line-token' };
  if (!prop_('lineUser')) return { ok: false, error: 'line-unpaired' };
  var cfg = req && req.morning ? PlannerBot.morningConfig(req.morning) : morningCfg_();
  var res = morningSend_(cfg, Utilities.getUuid());
  if (!res.ok) return { ok: false, error: res.code === 429 ? 'line-quota' : 'line-push', message: res.message };
  return lineStatus_();
}

// 鬧鐘每 5 分鐘叫一次：每天的訊息、任務提醒。還沒到時間就什麼都不做（很快就結束）


// 同一天的訊息用同一個 retry key（LINE 用它認出「這則已經送過了」）
function morningRetryKey_(day) {
  var saved = String(prop_('morningRetry') || '').split('|');
  if (saved[0] === day && saved[1]) return saved[1];
  var key = Utilities.getUuid();
  props_().setProperty('morningRetry', day + '|' + key);
  return key;
}

// 整理今天的安排，傳到你的 LINE；回傳 LINE 的回應 { ok, code, message }
// retryLater：讀不到計劃版的資料時先不傳，回傳 { retry: true }（登入過期例外，那要你去重新連接）
// 早上的卡片（還沒傳）：{ out, problem } 或 { retry: true }（讀不到資料、時間到的第一個小時內：等一下再試）
function buildMorning_(cfg, t, opts) {
  try {
    var settings = fsGet_('meta/settings') || {};
    rememberLook_(settings);
    return { out: PlannerBot.morning({
      today: t.day,
      now: t.now.getTime(),
      settings: settings,
      state: {},
      load: function (col) { return fsList_(col); },
      events: function (from, to) { return botEvents_(from, to, t.zone, settings); },
      weather: function (place) { return weatherRaw_(place); },
      holiday: function (day) { return holidayName_(day, t.zone); },
      quota: lineQuotaSafe_(),
      site: prop_('siteUrl'),
      newId: function () { return Utilities.getUuid().replace(/-/g, '').slice(0, 20); },
    }, cfg) };
  } catch (err) {
    var problem = message_(err);
    if (opts && opts.retryLater && !/firebase-auth/.test(problem)) {
      props_().setProperty('morningError', ('讀不到計劃版的資料，等一下會再試：' + problem).slice(0, 300));
      return { retry: true };
    }
    return { problem: problem, out: PlannerBot.textReply(lookCtx_(), /firebase-auth/.test(problem)
      ? '早安！今天的安排讀不到\n計劃版的登入過期了：請打開計劃版 → 設定 → LINE 機器人，按「重新連接」。'
      : '早安！今天的安排讀不到\n' + problem.slice(0, 120), []) };
  }
}

// 設定頁按「現在傳一則試試看」：只傳每天的訊息
function morningSend_(cfg, retryKey) {
  var t = morningNow_(cfg);
  var built = buildMorning_(cfg, t, {});
  var res = linePushMany_([lineMessage_(built.out)], retryKey);
  var problem = built.problem || '';
  if (!res.ok && res.code === 400 && built.out.flex) {
    problem = '卡片沒送出去，改傳文字：' + res.message;
    res = linePushMany_([lineMessage_(built.out, true)], Utilities.getUuid());
  }
  CacheService.getScriptCache().remove('lineQuota');
  var p = props_();
  if (res.ok || res.code === 409) {
    p.setProperty('morningAt', String(Date.now()));
    if (problem) p.setProperty('morningError', problem.slice(0, 300));
    else p.deleteProperty('morningError');
    return { ok: true, code: res.code, message: '' };
  }
  p.setProperty('morningError', (res.code === 429 ? '這個月 LINE 免費的訊息用完了' : 'LINE 沒有收下：' + res.message).slice(0, 300));
  return res;
}

// ---------- 每 5 分鐘看一次：每天的訊息、睡前收尾、任務提醒 ----------
// 這一次要傳的都放在同一次傳送裡（LINE 一次傳送只算 1 則，最多放 5 張卡片）；
// 有東西要傳的時候，15 分鐘內就要提醒的任務也一起傳，省則數
var MERGE_AHEAD = 15 * 60 * 1000;

function morningTick() {
  if (!prop_('lineToken') || !prop_('lineUser')) return;
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return; // 正在做別的事（例如同步日曆）：5 分鐘後再試
  try {
    tickAll_();
  } finally {
    lock.releaseLock();
  }
}

function tickAll_() {
  var now = Date.now();
  var parts = [];
  try {
    var m = morningPart_();
    if (m) parts.push(m);
  } catch (err) {
    props_().setProperty('morningError', message_(err).slice(0, 300));
  }
  try {
    var e = eveningPart_();
    if (e) parts.push(e);
  } catch (err) {
    props_().setProperty('eveningError', message_(err).slice(0, 300));
  }
  var rem = null;
  try {
    rem = remindCandidates_(now);
  } catch (err) {
    props_().setProperty('remindError', message_(err).slice(0, 300));
  }
  var ctx = null;
  var addReminders = function (list) {
    for (var i = 0; i < list.length && parts.length < 5; i++) {
      if (!ctx) ctx = remindCtx_(rem.zone, now);
      var part = remindPart_(list[i], ctx, rem);
      if (part) parts.push(part);
    }
  };
  if (rem) addReminders(rem.due); // 時間到的提醒
  if (parts.length) {
    // 則數快不夠了：這一次值不值得傳（每天的訊息一定傳）；要傳的話，15 分鐘內要提醒的也一起
    var kinds = parts.map(function (p) { return p.kind; });
    if (PlannerBot.quotaAllows(quotaNow_(kinds.indexOf('morning') >= 0), kinds)) {
      if (rem) addReminders(rem.soon);
      sendParts_(parts.slice(0, 5));
    } else {
      saveParts_(parts);
    }
  }
  if (rem) rem.save();
}

// 則數：還剩幾則、這個月還要留幾則給每天的訊息（withMorning：這一次就有每天的訊息，不用另外留）
function quotaNow_(withMorning) {
  var q = lineQuotaSafe_();
  var mc = morningCfg_();
  var t = morningNow_(mc);
  var y = Number(t.day.slice(0, 4));
  var mo = Number(t.day.slice(5, 7));
  var days = new Date(Date.UTC(y, mo, 0)).getUTCDate() - Number(t.day.slice(8, 10)) + 1;
  var mornings = mc.on ? days - 1 + (!withMorning && prop_('morningDay') !== t.day ? 1 : 0) : 0;
  return PlannerBot.quotaPlan(q, mornings, days);
}

// 設定頁看的則數：用了幾則、這個月自動省下幾則、現在是不是在省著用
function quotaStatus_() {
  var q = lineQuota_();
  var plan = quotaNow_(false);
  var s = json_(prop_('quotaSaved'));
  var month = morningNow_(morningCfg_()).day.slice(0, 7);
  return { limit: q.limit, used: q.used, saved: s.month === month ? Number(s.n) || 0 : 0, tight: !!plan.tight };
}

// 為了省則數，這一次不傳：每一部分自己記下（不會再試），這個月省下的則數加一
function saveParts_(parts) {
  parts.forEach(function (p) { if (p.skip) p.skip(); });
  var month = morningNow_(morningCfg_()).day.slice(0, 7);
  var s = json_(prop_('quotaSaved'));
  var n = s.month === month ? Number(s.n) || 0 : 0;
  props_().setProperty('quotaSaved', JSON.stringify({ month: month, n: n + 1, at: Date.now() }));
}

// 一次傳出去；LINE 不收卡片的話全部改傳文字。每一部分自己記下結果（傳過了、出錯了）
function sendParts_(parts) {
  var key = uuidFor_('push|' + parts.map(function (p) { return p.key; }).join(','));
  var res = linePushMany_(parts.map(function (p) { return lineMessage_(p.out); }), key);
  var why = '';
  if (!res.ok && res.code === 400) {
    why = res.message;
    res = linePushMany_(parts.map(function (p) { return lineMessage_(p.out, true); }), uuidFor_('push|' + key + '|text'));
  }
  CacheService.getScriptCache().remove('lineQuota');
  parts.forEach(function (p) { p.done(res, why); });
}

function linePushMany_(msgs, retryKey) {
  return lineApi_('post', '/message/push', { to: prop_('lineUser'), messages: msgs }, null, retryKey ? { 'X-Line-Retry-Key': retryKey } : null);
}

// 傳出去之後：送到了（或 LINE 說已經收過）、LINE 說不行（不用再試）、連不上（下次再試）
function sendResult_(res) {
  if (res.ok || res.code === 409) return 'ok';
  if (res.code >= 400 && res.code < 500) return 'refused';
  return 'later';
}
function sendProblem_(res) {
  return res.code === 429 ? '這個月 LINE 免費的訊息用完了' : 'LINE 沒有收下：' + res.message;
}

// 每天的訊息：到了時間就做好卡片（今天傳過了、或過太久就不傳）
function morningPart_() {
  var cfg = morningCfg_();
  if (!cfg.on) return null;
  var t = morningNow_(cfg);
  var due = PlannerBot.morningDue(cfg, t.day, t.hm, prop_('morningDay'));
  if (!due) return null;
  if (due === 'skip') {
    props_().setProperty('morningDay', t.day);
    return null;
  }
  // 時間到的第一個小時內，讀不到計劃版的資料（網路不穩）就等 5 分鐘再試；再晚就先傳一張卡片告訴你
  var mins = function (hm) { return Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5)); };
  var built = buildMorning_(cfg, t, { retryLater: mins(t.hm) - mins(cfg.time) < 60 });
  if (built.retry) return null;
  return {
    kind: 'morning',
    key: 'morning|' + t.day,
    out: built.out,
    done: function (res, why) {
      var p = props_();
      var r = sendResult_(res);
      if (r !== 'later') p.setProperty('morningDay', t.day);
      if (r === 'ok') {
        p.setProperty('morningAt', String(Date.now()));
        var problem = why ? '卡片沒送出去，改傳文字：' + why : built.problem || '';
        if (problem) p.setProperty('morningError', problem.slice(0, 300));
        else p.deleteProperty('morningError');
      } else p.setProperty('morningError', sendProblem_(res).slice(0, 300));
    },
  };
}

// ---------- 睡前收尾 ----------
function eveningCfg_() {
  return PlannerBot.eveningConfig(json_(prop_('evening')));
}

function eveningStatus_() {
  var cfg = eveningCfg_();
  cfg.day = prop_('eveningDay');
  cfg.none = prop_('eveningNone'); // 那一天都做完了，所以沒有傳
  cfg.saved = prop_('eveningSaved'); // 那一天為了省則數沒有傳
  cfg.lastAt = Number(prop_('eveningAt')) || 0;
  cfg.lastError = prop_('eveningError');
  cfg.trigger = cfg.on ? morningHasTrigger_() : false;
  return cfg;
}

// 計劃版的設定頁：打開、關掉、改時間
function lineEvening_(req) {
  if (!prop_('lineToken')) return { ok: false, error: 'line-token' };
  var before = eveningCfg_();
  var cfg = PlannerBot.eveningConfig(req.evening || {});
  if (req.zone) cfg.zone = PlannerBot.morningConfig({ zone: req.zone }).zone || cfg.zone;
  try {
    morningTrigger_(cfg.on || morningCfg_().on || remindCfg_().on);
  } catch (err) {
    return { ok: false, error: 'need-trigger-auth', message: message_(err) };
  }
  var p = props_();
  p.setProperty('evening', JSON.stringify(cfg));
  p.deleteProperty('eveningError');
  // 剛打開、或改了時間，而今天的時間已經過了：從明天開始
  var t = morningNow_(cfg);
  if (cfg.on && (!before.on || before.time !== cfg.time) && t.hm >= cfg.time && prop_('eveningDay') !== t.day) p.setProperty('eveningDay', t.day);
  return lineStatus_();
}

function eveningPart_() {
  var cfg = eveningCfg_();
  if (!cfg.on) return null;
  var t = morningNow_(cfg);
  var due = PlannerBot.morningDue(cfg, t.day, t.hm, prop_('eveningDay'));
  if (!due) return null;
  var p = props_();
  if (due === 'skip') {
    p.setProperty('eveningDay', t.day);
    return null;
  }
  var out;
  try {
    var settings = fsGet_('meta/settings') || {};
    rememberLook_(settings);
    out = PlannerBot.evening({
      today: t.day,
      now: t.now.getTime(),
      settings: settings,
      state: {},
      load: function (col) { return fsList_(col); },
      events: function (from, to) { return botEvents_(from, to, t.zone, settings); }, // 星期日的下週一覽才會用到
      holiday: function (day) { return holidayName_(day, t.zone); },
      quota: lineQuotaSafe_(),
      site: prop_('siteUrl'),
      newId: function () { return Utilities.getUuid().replace(/-/g, '').slice(0, 20); },
    }, cfg);
  } catch (err) {
    // 讀不到資料：等一下再試（過了一個小時就算了，不另外傳訊息）
    p.setProperty('eveningError', ('讀不到計劃版的資料：' + message_(err)).slice(0, 300));
    var mins = function (hm) { return Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5)); };
    if (mins(t.hm) - mins(cfg.time) >= 60) p.setProperty('eveningDay', t.day);
    return null;
  }
  if (out.empty) {
    // 今天的事都做完了（星期日的話，下週也沒有事）：不傳（省則數）
    p.setProperty('eveningDay', t.day);
    p.setProperty('eveningNone', t.day);
    p.deleteProperty('eveningError');
    return null;
  }
  return {
    kind: 'evening',
    key: 'evening|' + t.day,
    out: out,
    skip: function () {
      // 則數快不夠了，睡前收尾先停
      p.setProperty('eveningDay', t.day);
      p.setProperty('eveningSaved', t.day);
      p.deleteProperty('eveningError');
    },
    done: function (res, why) {
      var r = sendResult_(res);
      if (r !== 'later') p.setProperty('eveningDay', t.day);
      if (r === 'ok') {
        p.setProperty('eveningAt', String(Date.now()));
        p.deleteProperty('eveningNone');
        if (why) p.setProperty('eveningError', ('卡片沒送出去，改傳文字：' + why).slice(0, 300));
        else p.deleteProperty('eveningError');
      } else p.setProperty('eveningError', sendProblem_(res).slice(0, 300));
    },
  };
}

// ---------- 任務提醒：這一次要提醒的、15 分鐘內要提醒的 ----------
function remindCandidates_(now) {
  var cfg = remindCfg_();
  if (!cfg.on) return null;
  var zone = zoneOf_({ timeZone: cfg.zone });
  var plan = remindPlan_(zone, now);
  var sent = json_(prop_('remindSent'));
  if (!Array.isArray(sent)) sent = [];
  var snoozes = json_(prop_('remindSnooze'));
  if (!Array.isArray(snoozes)) snoozes = [];
  var due = [];
  var soon = [];
  plan.items.forEach(function (it) {
    var k = it.id + '|' + it.occ + '|' + it.at;
    // 提早 2 分鐘到晚 20 分鐘之間都算（每 5 分鐘看一次）；太久以前的就不補了
    if (sent.indexOf(k) >= 0 || it.at <= now - 20 * 60 * 1000) return;
    if (it.at <= now + 2 * 60 * 1000) due.push({ it: it, k: k });
    else if (it.at <= now + MERGE_AHEAD) soon.push({ it: it, k: k });
  });
  snoozes.forEach(function (z) {
    var k = 'z|' + z.id + '|' + z.occ + '|' + z.at;
    if (z.at <= now + 60 * 1000) {
      if (z.at > now - 30 * 60 * 1000) due.push({ it: z, k: k, snooze: true });
    } else if (z.at <= now + 5 * 60 * 1000) soon.push({ it: z, k: k, snooze: true }); // 再提醒的最多只提早 5 分鐘
  });
  var rem = {
    zone: zone, due: due, soon: soon, sent: sent, changed: false,
    save: function () {
      // 時間到了的再提醒（傳了、或太舊了）和已經一起傳掉的，從清單拿掉
      var left = snoozes.filter(function (z) {
        return z.at > now + 60 * 1000 && rem.sent.indexOf('z|' + z.id + '|' + z.occ + '|' + z.at) < 0;
      });
      if (left.length !== snoozes.length) props_().setProperty('remindSnooze', JSON.stringify(left));
      if (rem.changed) props_().setProperty('remindSent', JSON.stringify(rem.sent.slice(-150)));
    },
  };
  return rem;
}

function remindCtx_(zone, now) {
  return { zone: zone, now: now, today: Utilities.formatDate(new Date(now), zone, 'yyyy-MM-dd'), settings: fsGet_('meta/settings') || {} };
}

// 一個提醒：再確認一次任務還在、還沒做完、時間沒改，才做卡片
function remindPart_(c, ctx, rem) {
  var it = c.it;
  var fresh = fsGet_('tasks/' + it.id);
  if (fresh) fresh.id = it.id;
  var cur = fresh ? PlannerBot.remindItems([fresh], it.date, it.date).filter(function (x) { return x.occ === it.occ; })[0] : null;
  // 網站上刪掉、做完、改了時間：這次不提醒（改了時間的，重讀之後會照新的時間提醒）
  var still = c.snooze ? taskOpen_(fresh, it.occ) : !!cur && cur.time === it.time && localMs_(cur.at.date, cur.at.hm, ctx.zone) === it.at;
  if (!still) {
    rem.sent.push(c.k);
    rem.changed = true;
    if (!c.snooze) CacheService.getScriptCache().remove('remindPlan');
    return null;
  }
  var item = { id: it.id, occ: it.occ, title: (fresh && fresh.title) || it.title, date: it.date, time: it.time, end: it.end };
  item.startAt = item.time ? localMs_(item.date, item.time, ctx.zone) : 0;
  var out = PlannerBot.reminder({
    today: ctx.today, now: ctx.now, settings: ctx.settings, state: {}, site: prop_('siteUrl'),
    load: function () { return []; },
    newId: function () { return Utilities.getUuid().replace(/-/g, '').slice(0, 20); },
  }, item);
  return {
    // 你按的再提醒、時間快到的提醒、前一天的提醒（不急：則數快不夠時不另外傳）
    kind: c.snooze ? 'snooze' : Number(it.lead) >= PlannerBot.LATER_LEAD ? 'later' : 'remind',
    key: c.k,
    out: out,
    skip: function () {
      rem.sent.push(c.k);
      rem.changed = true;
      props_().setProperty('remindSavedAt', String(Date.now()));
    },
    done: function (res, why) {
      var r = sendResult_(res);
      // 送到了、或 LINE 說不行（額度用完等等）：不再試；連線問題下次再試
      if (r !== 'later') {
        rem.sent.push(c.k);
        rem.changed = true;
      }
      if (r === 'ok') {
        props_().setProperty('remindAt', String(Date.now()));
        if (why) props_().setProperty('remindError', ('卡片沒送出去，改傳文字：' + why).slice(0, 300));
        else props_().deleteProperty('remindError');
      } else props_().setProperty('remindError', sendProblem_(res).slice(0, 300));
    },
  };
}

// 這個月傳了幾則（拿不到就算了）
function lineQuotaSafe_() {
  try {
    return lineQuota_();
  } catch (err) {
    return null;
  }
}

// 天氣（Open-Meteo，免費、不用帳號）：拿原始資料，交給機器人整理成一句話
function weatherRaw_(place) {
  if (!place || !isFinite(Number(place.lat)) || !isFinite(Number(place.lon))) return null;
  try {
    var res = UrlFetchApp.fetch(PlannerBot.weatherUrl({ lat: Number(place.lat), lon: Number(place.lon) }), { muteHttpExceptions: true });
    return res.getResponseCode() === 200 ? json_(res.getContentText()) : null;
  } catch (err) {
    return null;
  }
}

// ---------- 國定假日（台灣）：每天的訊息在國定假日不放課表 ----------
// 讀 Google 日曆公開的「台灣的節日」，只算真的放假的日子（紀念日、節慶不算）
var HOLIDAY_CALS = ['zh-tw.taiwan#holiday@group.v.calendar.google.com', 'en.taiwan#holiday@group.v.calendar.google.com'];

function holidayName_(day, zone) {
  var cache = CacheService.getScriptCache();
  var hit = cache.get('hol:' + day);
  if (hit !== null) return hit === '-' ? '' : hit;
  var start = Utilities.parseDate(day + ' 00:00:00', zone, 'yyyy-MM-dd HH:mm:ss');
  var end = new Date(start.getTime() + 24 * 3600 * 1000);
  var off = false;
  var name = '';
  for (var i = 0; i < HOLIDAY_CALS.length; i++) {
    try {
      var res = Calendar.Events.list(HOLIDAY_CALS[i], { timeMin: start.toISOString(), timeMax: end.toISOString(), singleEvents: true, maxResults: 10 });
      (res.items || []).forEach(function (ev) {
        if (!ev.start || ev.start.date !== day) return;
        if (/public holiday|國定假日|公眾假期|法定假日/i.test(String(ev.description || ''))) off = true;
        if (!name && ev.summary) name = String(ev.summary); // 中文的日曆排前面：名字用中文的
      });
    } catch (err) {
      // 這個日曆讀不到：換下一個
    }
  }
  var out = off ? name.slice(0, 16) || '國定假日' : '';
  cache.put('hol:' + day, out || '-', 6 * 3600);
  return out;
}

// ---------- 任務提醒 ----------
// 照每個任務的「提醒」設定（跟 Google 日曆的提醒一樣），時間到了傳一張提醒卡片到你的 LINE。
// 每 5 分鐘看一次；今天到後天要提醒的任務，每 30 分鐘才從 Firebase 讀一次（只讀這幾天的，不會超過免費額度），
// 在網站或 LINE 改了任務會馬上重讀。提醒前會再確認一次任務還在、還沒做完。
function remindCfg_() {
  var r = json_(prop_('remind'));
  return { on: r.on === true, zone: PlannerBot.morningConfig({ zone: r.zone }).zone };
}

function remindStatus_() {
  var cfg = remindCfg_();
  cfg.trigger = cfg.on ? morningHasTrigger_() : false;
  cfg.lastAt = Number(prop_('remindAt')) || 0;
  cfg.lastError = prop_('remindError');
  return cfg;
}

// 計劃版的設定頁打開、關掉任務提醒
function lineRemind_(req) {
  if (!prop_('lineToken')) return { ok: false, error: 'line-token' };
  var cfg = { on: !!(req.remind && req.remind.on === true), zone: PlannerBot.morningConfig({ zone: req.zone }).zone };
  try {
    morningTrigger_(cfg.on || morningCfg_().on || eveningCfg_().on);
  } catch (err) {
    return { ok: false, error: 'need-trigger-auth', message: message_(err) };
  }
  props_().setProperty('remind', JSON.stringify(cfg));
  props_().deleteProperty('remindError');
  CacheService.getScriptCache().remove('remindPlan');
  return lineStatus_();
}

// 網站上改了任務：下次就重讀
function lineRemindRefresh_() {
  CacheService.getScriptCache().remove('remindPlan');
  return { ok: true };
}

// 只讀某幾個值的任務（Firestore 的查詢，讀到幾筆才算幾次）
function fsQuery_(col, field, values) {
  var url = FIRESTORE + '/projects/' + prop_('fbProject') + '/databases/(default)/documents/users/' + prop_('fbUid') + ':runQuery';
  var res = fsFetch_('post', url, { structuredQuery: {
    from: [{ collectionId: col }],
    where: { fieldFilter: { field: { fieldPath: field }, op: 'IN', value: { arrayValue: { values: values.map(function (v) { return { stringValue: v }; }) } } } },
  } });
  if (res.code !== 200) throw fsError_(res);
  return (Array.isArray(res.body) ? res.body : []).filter(function (r) { return r && r.document; }).map(function (r) {
    var d = fromFields_(r.document.fields || {});
    d.id = String(r.document.name).split('/').pop();
    return d;
  });
}

function localMs_(day, hm, zone) {
  return Utilities.parseDate(day + ' ' + hm + ':00', zone, 'yyyy-MM-dd HH:mm:ss').getTime();
}

// 今天到後天要提醒的任務（30 分鐘內讀過就用上次的）
function remindPlan_(zone, now) {
  var cache = CacheService.getScriptCache();
  var hit = json_(cache.get('remindPlan'));
  var today = Utilities.formatDate(new Date(now), zone, 'yyyy-MM-dd');
  if (hit.day === today && hit.zone === zone && Array.isArray(hit.items) && now - hit.at < 30 * 60 * 1000) return hit;
  var last = PlannerBot.addDays(today, 2);
  var tasks = fsQuery_('tasks', 'date', [today, PlannerBot.addDays(today, 1), last]).concat(fsQuery_('tasks', 'repeat', ['daily', 'weekly', 'monthly']));
  var seen = {};
  tasks = tasks.filter(function (t) { return seen[t.id] ? false : (seen[t.id] = true); });
  var items = PlannerBot.remindItems(tasks, today, last).map(function (it) {
    return { id: it.id, occ: it.occ, title: it.title, date: it.date, time: it.time, end: it.end, lead: it.lead, at: localMs_(it.at.date, it.at.hm, zone) };
  }).filter(function (it) {
    return it.at > now - 30 * 60 * 1000 && it.at < now + 36 * 3600 * 1000;
  }).sort(function (a, b) { return a.at - b.at; }).slice(0, 80);
  var plan = { day: today, zone: zone, at: now, items: items };
  cache.put('remindPlan', JSON.stringify(plan), 35 * 60);
  return plan;
}

// 同一個提醒用同一個 retry key（網路斷掉重送時，LINE 不會傳兩次）
function uuidFor_(text) {
  var hex = Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, text, Utilities.Charset.UTF_8).map(function (b) {
    return ('0' + (b & 255).toString(16)).slice(-2);
  }).join('');
  return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) + '-' + hex.slice(16, 20) + '-' + hex.slice(20, 32);
}

function taskOpen_(t, occ) {
  return !!t && (occ ? !(t.doneOn && t.doneOn[occ]) : t.status !== 'done');
}


// 提醒卡片上按「10 分鐘後再提醒」（回覆不算額度；到時候再傳的那一則會算）
function remindSnooze_(act) {
  var p = {};
  act.split('&').forEach(function (part) {
    var i = part.indexOf('=');
    if (i > 0) p[part.slice(0, i)] = decodeURIComponent(part.slice(i + 1));
  });
  var t = p.id ? fsGet_('tasks/' + p.id) : null;
  if (!t) return '找不到這個任務，可能已經在網站上刪掉了。';
  var occ = /^\d{4}-\d{2}-\d{2}$/.test(p.occ || '') ? p.occ : '';
  if (!taskOpen_(t, occ)) return '「' + String(t.title || '').slice(0, 30) + '」已經完成了 👍';
  var at;
  var label;
  if (p.m === 'tomorrow') {
    // 明天早上：有每天的訊息就跟它同一個時間（會一起傳，只算 1 則），沒有就早上 8 點
    var zone = zoneOf_({ timeZone: remindCfg_().zone });
    var mc = morningCfg_();
    var hm = mc.on ? mc.time : '08:00';
    at = localMs_(PlannerBot.addDays(Utilities.formatDate(new Date(), zone, 'yyyy-MM-dd'), 1), hm, zone);
    label = '明天早上 ' + hm.replace(/^0/, '') + ' ';
  } else {
    var minutes = Math.min(Math.max(Number(p.m) || 10, 5), 120);
    at = Date.now() + minutes * 60 * 1000;
    label = minutes % 60 === 0 ? minutes / 60 + ' 小時後' : minutes + ' 分鐘後';
  }
  var list = json_(prop_('remindSnooze'));
  if (!Array.isArray(list)) list = [];
  list = list.filter(function (z) { return !(z.id === p.id && z.occ === occ); });
  list.push({ id: p.id, occ: occ, title: String(t.title || '').slice(0, 60), date: occ || String(t.date || ''), time: String(t.time || ''), end: '', at: at });
  props_().setProperty('remindSnooze', JSON.stringify(list.slice(-20)));
  if (!remindCfg_().on) return '任務提醒沒有打開，所以不會再提醒\n到計劃版的「設定 → LINE 機器人」打開「任務提醒」就可以。';
  return '好，' + label + '再提醒你「' + String(t.title || '').slice(0, 30) + '」⏰';
}

function linePair_() {
  if (!prop_('lineToken')) return { ok: false, error: 'line-token' };
  return { ok: true, pair: newPair_() };
}

function lineReset_() {
  var p = props_();
  if (prop_('lineMenu') && prop_('lineToken')) {
    try {
      lineMenuOff_();
    } catch (err) {
      // 選單拿不掉也沒關係，通行證刪掉之後機器人就不會回了
    }
  }
  try {
    morningTrigger_(false); // 每天的訊息、任務提醒也一起停掉
  } catch (err) {
    // 還沒允許「在你不在時執行」：本來就沒有鬧鐘
  }
  ['lineToken', 'lineBot', 'lineKey', 'lineUser', 'lineUserName', 'linePair', 'lineState', 'lineError', 'lineLastAt', 'lineMenu', 'lineMenu2', 'lineMenuAt', 'lineMenuKey',
    'morning', 'morningDay', 'morningAt', 'morningError', 'morningRetry', 'remind', 'remindAt', 'remindError', 'remindSent', 'remindSnooze', 'siteUrl', 'lineLook',
    'evening', 'eveningDay', 'eveningAt', 'eveningError', 'eveningNone', 'eveningSaved', 'quotaSaved', 'remindSavedAt'].forEach(function (k) {
    p.deleteProperty(k);
  });
  // Claude 的連接器、LINE 小幫手還開著的話，讀寫計劃版的登入要留著
  if (!fbNeeded_()) fbForget_();
  return { ok: true };
}

// 還有誰要讀寫計劃版：LINE 機器人、Claude 的連接器、AI 小幫手（計劃版的「問問看」）
function fbNeeded_() {
  return !!(prop_('lineToken') || prop_('mcpKey') || prop_('aiAccount'));
}

function fbForget_() {
  var p = props_();
  ['fbProject', 'fbApiKey', 'fbUid', 'fbRefresh'].forEach(function (k) {
    p.deleteProperty(k);
  });
  CacheService.getScriptCache().remove('fbIdToken');
}

// 計劃版交過來的 Firebase 登入（LINE 機器人和 Claude 的連接器共用）
function fbRemember_(fb) {
  if (!fb || !fb.projectId || !fb.apiKey || !fb.uid || !fb.refreshToken) return false;
  props_().setProperties({ fbProject: String(fb.projectId), fbApiKey: String(fb.apiKey), fbUid: String(fb.uid), fbRefresh: String(fb.refreshToken) });
  CacheService.getScriptCache().remove('fbIdToken');
  return true;
}

function lineWebhook_(e) {
  var key = prop_('lineKey');
  if (!key || String(e.parameter.line) !== key) return ContentService.createTextOutput('');
  var body = json_(e.postData && e.postData.contents);
  var events = body.events || [];
  for (var i = 0; i < events.length; i++) {
    try {
      lineEvent_(events[i]);
    } catch (err) {
      props_().setProperty('lineError', message_(err).slice(0, 300));
    }
  }
  return ContentService.createTextOutput('ok');
}

function lineEvent_(ev) {
  if (!ev || !ev.source || ev.source.type !== 'user') return; // 群組、聊天室不回
  if (ev.deliveryContext && ev.deliveryContext.isRedelivery) return;
  var cache = CacheService.getScriptCache();
  if (ev.webhookEventId) {
    if (cache.get('ev:' + ev.webhookEventId)) return; // 同一則訊息只處理一次
    cache.put('ev:' + ev.webhookEventId, '1', 600);
  }
  // 按了選單上面的分頁：LINE 在手機上自己換，這裡什麼都不用做（也不回覆）
  if (ev.type === 'postback' && ev.postback && (/^menu=/.test(String(ev.postback.data || '')) || (ev.postback.params && ev.postback.params.newRichMenuAliasId))) return;
  var user = ev.source.userId;
  var owner = prop_('lineUser');
  if (ev.type === 'follow') {
    lineSay_(ev.replyToken, owner === user ? '歡迎回來！\n傳「說明」看看我會做什麼。' : '嗨！我是你的外接大腦小幫手 🗓️\n要先配對：到計劃版的「設定 → LINE 機器人」，把 6 位數的配對碼傳給我。');
    return;
  }
  // 按了日期、時間選擇器，或卡片上的按鈕（完成、買好了）：LINE 送來的是 postback
  //   選擇器：選好的日期、時間在 params 裡；卡片的按鈕：要做什麼寫在 data 裡（a=done&id=…）
  var pb = ev.type === 'postback' && ev.postback ? ev.postback : null;
  var params = pb && pb.params && (pb.params.date || pb.params.time || pb.params.datetime) ? pb.params : null;
  var act = pb && /^a=/.test(String(pb.data || '')) ? String(pb.data) : ''; // 卡片上的按鈕（改日期、改時間會帶著選好的日期時間）
  var pick = pb && !act ? params || {} : null; // 一題一題問的選擇器；不認得的 postback：當作過期的選擇器
  if (!pb && (ev.type !== 'message' || !ev.message)) return;
  var text = !pb && ev.message.type === 'text' ? String(ev.message.text || '') : '';
  if (owner !== user) {
    if (!pb) linePairing_(ev, user, text);
    return;
  }
  if (!pb && ev.message.type !== 'text') {
    lineSay_(ev.replyToken, '我現在只看得懂文字喔\n傳「說明」看看可以做什麼。', ['說明']);
    return;
  }
  lineApi_('post', '/chat/loading/start', { chatId: user, loadingSeconds: 10 });
  if (/^a=snooze&/.test(act)) {
    var msg;
    try {
      msg = remindSnooze_(act);
    } catch (err) {
      msg = '剛剛出了點問題：' + message_(err).slice(0, 120);
    }
    props_().setProperty('lineLastAt', String(Date.now()));
    lineSay_(ev.replyToken, msg);
    return;
  }
  var out;
  try {
    out = botHandle_(act ? { act: act, pick: params } : pick ? { pick: pick, data: String((pb && pb.data) || '') } : text);
    if (out.ai) out = aiLine_(out.ai); // 看不懂的句子：問 AI 小幫手
    props_().deleteProperty('lineError');
  } catch (err) {
    var msg = message_(err);
    props_().setProperty('lineError', msg.slice(0, 300));
    out = PlannerBot.textReply(lookCtx_(), /firebase-auth/.test(msg)
      ? '連不上計劃版的資料（登入過期了）\n請打開計劃版 → 設定 → LINE 機器人，按「重新連接」。'
      : '剛剛出了點問題，這次沒有存到\n' + msg.slice(0, 120), []);
  }
  props_().setProperty('lineLastAt', String(Date.now()));
  lineReply_(ev.replyToken, out);
}

function linePairing_(ev, user, text) {
  var pair = pair_();
  var code = text.replace(/[０-９]/g, function (d) { return String.fromCharCode(d.charCodeAt(0) - 0xfee0); }).replace(/\s/g, '');
  if (pair && code === pair.code) {
    var p = props_();
    p.setProperty('lineUser', user);
    var prof = lineApi_('get', '/profile/' + encodeURIComponent(user));
    p.setProperty('lineUserName', prof.ok ? String(prof.body.displayName || '') : '');
    p.deleteProperty('linePair');
    p.deleteProperty('lineState');
    lineReply_(ev.replyToken, PlannerBot.helpReply(lookCtx_(), '配對好了！🎉 之後傳給我的東西都會存進你的計劃版', ['今天', '說明']));
    return;
  }
  if (pair && /^\d{6}$/.test(code)) {
    pair.tries = (pair.tries || 0) + 1;
    if (pair.tries >= 5) props_().deleteProperty('linePair'); // 猜太多次：這組作廢，請重新產生
    else props_().setProperty('linePair', JSON.stringify(pair));
    lineSay_(ev.replyToken, pair.tries >= 5 ? '配對碼錯太多次了\n請在計劃版重新產生一組。' : '配對碼不對\n請再看一次計劃版上的 6 位數字。');
    return;
  }
  lineSay_(ev.replyToken, prop_('lineUser')
    ? '這是私人的機器人，只回覆主人喔。'
    : '還沒配對\n到計劃版的「設定 → LINE 機器人」，按「產生配對碼」，再把 6 位數字傳給我。');
}

// 時區：計劃版設定裡指定的 → 網站上次告訴這裡的（每天的訊息的設定）→ Apps Script 自己的
function zoneOf_(settings) {
  var tries = [String((settings && settings.timeZone) || ''), PlannerBot.morningConfig(json_(prop_('morning'))).zone];
  for (var i = 0; i < tries.length; i++) {
    if (!tries[i]) continue;
    try {
      Utilities.formatDate(new Date(), tries[i], 'yyyy');
      return tries[i];
    } catch (err) {
      // 不認得的時區，換下一個
    }
  }
  return Session.getScriptTimeZone();
}

// 看懂一句話（PlannerBot 在程式碼最後面），需要的資料從 Firebase 讀，要存的一次寫進去
// input：一句話、選擇器選好的 { pick: { date } }、{ pick: { time } }，或卡片上的按鈕 { act: 'a=done&id=…' }
function botHandle_(input) {
  var settings = fsGet_('meta/settings') || {};
  rememberLook_(settings);
  var zone = zoneOf_(settings);
  var state = json_(prop_('lineState'));
  var out = PlannerBot.handle(input, {
    today: Utilities.formatDate(new Date(), zone, 'yyyy-MM-dd'),
    now: Date.now(),
    settings: settings,
    state: state,
    load: function (col) { return fsList_(col); },
    events: function (from, to) { return botEvents_(from, to, zone, settings); },
    site: prop_('siteUrl'),
    newId: function () { return Utilities.getUuid().replace(/-/g, '').slice(0, 20); },
    ai: !!aiCfg_(), // 有打開 AI 小幫手：看不懂的句子交給 AI（out.ai）
  });
  if (out.writes && out.writes.length) {
    fsCommit_(out.writes);
    if (out.writes.some(function (w) { return w.col === 'tasks'; })) CacheService.getScriptCache().remove('remindPlan');
  }
  var saved = JSON.stringify(out.state || {});
  if (saved.length > 8000) {
    var st = out.state || {};
    saved = JSON.stringify({ list: (st.list || []).slice(0, 30), listAt: st.listAt || 0, flow: st.flow || null });
  }
  props_().setProperty('lineState', saved);
  return out;
}

// Google 日曆的行程（計劃版設定裡選的那些日曆）：給「今天」「這週」用
function botEvents_(from, to, zone, settings) {
  var start = Utilities.parseDate(from + ' 00:00:00', zone, 'yyyy-MM-dd HH:mm:ss');
  var end = Utilities.parseDate(to + ' 23:59:59', zone, 'yyyy-MM-dd HH:mm:ss');
  var req = { from: start.toISOString(), to: end.toISOString(), timeZone: zone };
  if (settings.gsPick && settings.gsCals && settings.gsCals.length) req.calendars = settings.gsCals;
  var res = listEvents_(req);
  if (!res.ok) return [];
  return res.events.map(function (e) {
    if (e.allDay) return { date: String(e.start).slice(0, 10) < from ? from : String(e.start).slice(0, 10), time: '', end: '', allDay: true, title: e.title };
    var s = new Date(e.start);
    var f = new Date(e.end);
    var day = Utilities.formatDate(s, zone, 'yyyy-MM-dd');
    var endDay = Utilities.formatDate(f, zone, 'yyyy-MM-dd');
    return {
      date: day < from ? from : day,
      time: Utilities.formatDate(s, zone, 'HH:mm'),
      end: endDay === day ? Utilities.formatDate(f, zone, 'HH:mm') : '',
      allDay: false,
      title: e.title,
    };
  }).sort(function (a, b) { return (a.date + a.time) < (b.date + b.time) ? -1 : 1; });
}

// ---------- LINE 的 AI 小幫手：Cloudflare 每天免費的 AI（Workers AI） ----------
// 在計劃版「設定 → AI 助理」貼上 Cloudflare 的帳號 ID 和通行證（只存在這裡）。
// LINE 收到機器人看不懂的句子（問句、請它幫忙…），就問 AI；AI 用跟 Claude 連接器同一套工具查、改你的計劃版。
var AI_MODELS = ['@cf/zai-org/glm-4.7-flash', '@cf/google/gemma-4-26b-a4b-it']; // 第一個不能用（下架、要付費）就換第二個
var AI_TIME = 25000; // 最多想 25 秒（LINE 的回覆要在一分鐘內）
var AI_ROUNDS = 4; // 最多來回幾次（查了再改、改了再查）

function aiCfg_() {
  var account = prop_('aiAccount');
  var token = prop_('aiToken');
  return account && token ? { account: account, token: token, model: prop_('aiModel') || AI_MODELS[0] } : null;
}

function aiSetup_(req) {
  // 換權杖的時候，沒填的就沿用原本的
  var account = String(req.account || '').trim().toLowerCase() || prop_('aiAccount');
  var token = String(req.token || '').trim() || prop_('aiToken');
  if (!/^[0-9a-f]{32}$/i.test(account)) return { ok: false, error: 'ai-account' };
  if (!/^[\w-]{20,200}$/.test(token)) return { ok: false, error: 'ai-token' };
  // AI 要讀寫計劃版：計劃版交過來的登入（LINE 機器人已經設定好的話，本來就有）
  if (!fbRemember_(req.firebase) && !prop_('fbRefresh')) return { ok: false, error: 'ai-firebase', message: 'missing' };
  var cfg = { account: account, token: token, model: AI_MODELS[0] };
  var test = aiChat_(cfg, [{ role: 'user', content: '請只回一個字：好' }], null, 30);
  if (!test.ok && test.kind === 'model') {
    cfg.model = AI_MODELS[1];
    test = aiChat_(cfg, [{ role: 'user', content: '請只回一個字：好' }], null, 30);
  }
  if (!test.ok) return { ok: false, error: test.kind === 'auth' ? 'ai-token' : test.kind === 'account' ? 'ai-account' : test.kind === 'quota' ? 'ai-quota' : 'ai-failed', message: test.message };
  props_().setProperties({ aiAccount: account, aiToken: token, aiModel: cfg.model });
  props_().deleteProperty('aiError');
  return aiStatus_();
}

function aiStatus_() {
  var cfg = aiCfg_();
  var calls = json_(prop_('aiCalls'));
  return {
    ok: true,
    on: !!cfg,
    model: cfg ? cfg.model : '',
    account: cfg ? cfg.account.slice(0, 4) + '…' + cfg.account.slice(-4) : '',
    callsToday: calls.day === Utilities.formatDate(new Date(), 'UTC', 'yyyy-MM-dd') ? Number(calls.n) || 0 : 0,
    lastAt: Number(prop_('aiLastAt')) || 0,
    lastError: prop_('aiError'),
  };
}

function aiOff_() {
  ['aiAccount', 'aiToken', 'aiModel', 'aiCalls', 'aiLastAt', 'aiError'].forEach(function (k) {
    props_().deleteProperty(k);
  });
  if (!fbNeeded_()) fbForget_();
  return aiStatus_();
}

// 問 Cloudflare 的 AI（OpenAI 的格式）；回傳 { ok, message } 或 { ok: false, kind, message }
function aiChat_(cfg, messages, tools, maxTokens) {
  var url = 'https://api.cloudflare.com/client/v4/accounts/' + encodeURIComponent(cfg.account) + '/ai/v1/chat/completions';
  var body = { model: cfg.model, messages: messages, max_completion_tokens: maxTokens || 700, temperature: 0.3, chat_template_kwargs: { enable_thinking: false } };
  if (tools) {
    body.tools = tools;
    body.tool_choice = 'auto';
  }
  var res = aiFetch_(url, cfg.token, body);
  if (!res.ok && res.code === 400 && res.kind === 'failed') {
    // 這個模型不認得某些參數：用最基本的再試一次
    delete body.chat_template_kwargs;
    body.max_tokens = body.max_completion_tokens;
    delete body.max_completion_tokens;
    delete body.temperature;
    res = aiFetch_(url, cfg.token, body);
  }
  return res;
}

function aiFetch_(url, token, body) {
  var r;
  try {
    r = UrlFetchApp.fetch(url, { method: 'post', contentType: 'application/json', headers: { Authorization: 'Bearer ' + token }, payload: JSON.stringify(body), muteHttpExceptions: true });
  } catch (err) {
    return { ok: false, kind: 'network', code: 0, message: message_(err) };
  }
  var code = r.getResponseCode();
  var j = json_(r.getContentText());
  var root = j.result && j.result.choices ? j.result : j; // 有的回傳包在 result 裡
  if (code === 200 && root.choices && root.choices.length) return { ok: true, code: 200, message: root.choices[0].message || {} };
  var errs = (j.errors || []).map(function (e) { return (e.code ? e.code + ' ' : '') + (e.message || ''); }).join('；');
  if (!errs && j.error) errs = typeof j.error === 'string' ? j.error : j.error.message || JSON.stringify(j.error);
  if (!errs) errs = 'HTTP ' + code;
  var kind = 'failed';
  if (code === 429 || /3036|daily free allocation|neurons/i.test(errs)) kind = 'quota';
  else if (code === 410 || /5035|5028|5007|no such model|deprecat|workers paid/i.test(errs)) kind = 'model';
  else if (code === 401 || /10000|authentication|unauthori[sz]ed|invalid api token|token/i.test(errs) && code === 403) kind = 'auth';
  else if (code === 404 || /7003|could not route|account/i.test(errs)) kind = 'account';
  return { ok: false, kind: kind, code: code, message: errs.slice(0, 300) };
}

function aiCount_() {
  var day = Utilities.formatDate(new Date(), 'UTC', 'yyyy-MM-dd');
  var calls = json_(prop_('aiCalls'));
  props_().setProperties({ aiCalls: JSON.stringify({ day: day, n: (calls.day === day ? Number(calls.n) || 0 : 0) + 1 }), aiLastAt: String(Date.now()) });
}

// 跟 AI 來回：AI 要用工具就幫它跑（寫入馬上存），直到它說出答案
// 回傳 { text, changed, confirm（要刪的任務 id）, error }
function aiAnswer_(text, history, opts) {
  var cfg = aiCfg_();
  if (!cfg) return { error: 'off' };
  var settings = fsGet_('meta/settings') || {};
  rememberLook_(settings);
  var zone = zoneOf_(settings);
  var ctx = function () {
    return {
      today: Utilities.formatDate(new Date(), zone, 'yyyy-MM-dd'),
      hm: Utilities.formatDate(new Date(), zone, 'HH:mm'),
      zone: zone,
      now: Date.now(),
      settings: settings,
      state: json_(prop_('lineState')),
      load: function (col) { return fsList_(col); },
      events: function (from, to) { return botEvents_(from, to, zone, settings); },
      holiday: function (d) { return holidayName_(d, zone); },
      weather: function (place) { return weatherRaw_(place); },
      site: prop_('siteUrl'),
      newId: function () { return Utilities.getUuid().replace(/-/g, '').slice(0, 20); },
    };
  };
  var started = Date.now();
  aiCount_(); // 問了幾次（一個問題算一次；AI 要用工具的話，背後會來回好幾趟）
  var messages = [{ role: 'system', content: PlannerBot.aiSystem(ctx()) }].concat(history || []).concat([{ role: 'user', content: String(text).slice(0, 1000) }]);
  var tools = PlannerBot.aiTools();
  var out = { text: '', changed: false, confirm: '', error: '', zone: zone };
  for (var round = 0; round <= AI_ROUNDS; round++) {
    var last = round === AI_ROUNDS || Date.now() - started > AI_TIME; // 最後一次：不給工具，請它直接回答
    var res = aiChat_(cfg, messages, last ? null : tools, 700);
    if (!res.ok && res.kind === 'model' && cfg.model !== AI_MODELS[1]) {
      cfg.model = AI_MODELS[1];
      props_().setProperty('aiModel', cfg.model);
      res = aiChat_(cfg, messages, last ? null : tools, 700);
    }
    if (!res.ok) {
      out.error = res.kind;
      out.message = res.message;
      break;
    }
    var msg = res.message || {};
    var calls = (msg.tool_calls || []).filter(function (c) { return c && c.function && c.function.name; }).slice(0, 6);
    if (!calls.length || last) {
      out.text = String(msg.content || '');
      break;
    }
    messages.push({
      role: 'assistant',
      content: msg.content || '',
      tool_calls: calls.map(function (c, i) {
        var args = c.function.arguments;
        return { id: c.id || 'call' + round + '_' + i, type: 'function', function: { name: c.function.name, arguments: typeof args === 'string' ? args : JSON.stringify(args || {}) } };
      }),
    });
    for (var i = 0; i < calls.length; i++) {
      var call = messages[messages.length - 1].tool_calls[i];
      var t = PlannerBot.aiTool(ctx(), call.function.name, call.function.arguments, { confirmDelete: !(opts && opts.noConfirm) });
      if (t.writes && t.writes.length) {
        fsCommit_(t.writes);
        out.changed = true;
        if (t.writes.some(function (w) { return w.col === 'tasks'; })) CacheService.getScriptCache().remove('remindPlan');
      }
      if (t.last !== undefined && (t.writes && t.writes.length || call.function.name === 'undo_last_change')) {
        var st = json_(prop_('lineState'));
        st.last = t.last || null;
        props_().setProperty('lineState', JSON.stringify(st));
      }
      if (t.confirmDelete) out.confirm = t.confirmDelete;
      messages.push({ role: 'tool', tool_call_id: call.id, name: call.function.name, content: String(t.content).slice(0, 8000) });
    }
  }
  if (out.error) props_().setProperty('aiError', ((out.message || out.error) + '').slice(0, 300));
  else props_().deleteProperty('aiError');
  return out;
}

// 額度用完的時候說幾點恢復（Cloudflare 每天 UTC 半夜 12 點重新算）
function aiResetAt_(zone) {
  var d = new Date();
  var next = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1));
  return Utilities.formatDate(next, zone || 'UTC', 'HH:mm').replace(/^0/, '');
}

function aiErrorText_(out, zone) {
  if (out.error === 'quota') return '今天免費的 AI 額度用完了，' + aiResetAt_(zone) + ' 之後就會恢復。\n一般的指令照常能用，例如「明天下午3點 看牙醫」「今天行程」。';
  if (out.error === 'auth' || out.error === 'account') return 'AI 小幫手連不上 Cloudflare（權杖或帳戶 ID 不能用了）。\n到計劃版「設定 → AI 助理」重新貼一次。';
  if (out.error === 'off') return 'AI 小幫手沒有打開：到計劃版「設定 → AI 助理」打開。';
  return 'AI 小幫手這次沒有回應，等一下再問一次看看。\n一般的指令照常能用，例如「明天下午3點 看牙醫」。';
}

// LINE：看不懂的句子交給 AI，回覆一張卡片（要刪東西的話，再加一張確認卡片）
function aiLine_(text) {
  var user = prop_('lineUser');
  if (user) lineApi_('post', '/chat/loading/start', { chatId: user, loadingSeconds: 30 });
  var state = json_(prop_('lineState'));
  var history = state.ai && Date.now() - (Number(state.ai.at) || 0) < 30 * 60000 ? (state.ai.msgs || []).slice(-8) : [];
  var out = aiAnswer_(text, history);
  if (out.error) return PlannerBot.textReply(lookCtx_(), aiErrorText_(out, out.zone || zoneOf_({})), []);
  var answer = PlannerBot.aiClean(out.text);
  var st = json_(prop_('lineState'));
  st.ai = { at: Date.now(), msgs: history.concat([{ role: 'user', content: String(text).slice(0, 500) }, { role: 'assistant', content: answer.slice(0, 800) }]).slice(-8) };
  props_().setProperty('lineState', JSON.stringify(st));
  var reply = PlannerBot.aiReply(lookCtx_(), answer, { changed: out.changed });
  if (out.confirm) reply.extra = [botHandle_({ act: 'a=del&id=' + encodeURIComponent(out.confirm) })];
  return reply;
}

// 計劃版的「問問看」：不用 LINE 也能試（不記前面聊過的）
function aiAsk_(req) {
  var q = String(req.text || '').trim();
  if (!q) return { ok: false, error: 'ai-empty' };
  if (!aiCfg_()) return { ok: false, error: 'ai-off' };
  var out = aiAnswer_(q, [], { noConfirm: false });
  if (out.error) return { ok: false, error: 'ai-' + out.error, message: aiErrorText_(out, out.zone || zoneOf_({ timeZone: req.zone })) };
  return { ok: true, text: PlannerBot.aiClean(out.text), changed: out.changed, confirm: !!out.confirm };
}

// ---------- Claude 的連接器（MCP）：在 Claude 的聊天、語音模式、CarPlay 裡問你的計劃版 ----------
// 在計劃版「設定 → Claude 語音助理」打開，會給你一個網址（這個 Apps Script 的網址 + ?mcp=密碼），
// 加到 Claude 的「連接器」裡。Claude 從 Anthropic 的伺服器打這個網址（JSON-RPC），工具在 PlannerBot（linebot.js）裡。
var MCP_PROTOCOLS = ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

function mcpSetup_(req) {
  var p = props_();
  if (!fbRemember_(req.firebase) && !prop_('fbRefresh')) return { ok: false, error: 'mcp-firebase', message: 'missing' };
  try {
    fsGet_('meta/settings');
  } catch (err) {
    return { ok: false, error: 'mcp-firebase', message: message_(err) };
  }
  if (!prop_('mcpKey') || req.rotate) p.setProperty('mcpKey', randomKey_(40));
  // 轉接站（Cloudflare Worker）的網址：計劃版測過可以用才存
  if (req.relay !== undefined) {
    var relay = String(req.relay || '').trim().replace(/\/+$/, '');
    if (relay && !/^https:\/\/[\w.-]+(?::\d+)?$/.test(relay)) return { ok: false, error: 'mcp-relay' };
    if (relay) p.setProperty('mcpRelay', relay);
    else p.deleteProperty('mcpRelay');
  }
  p.deleteProperty('mcpError');
  return mcpStatus_();
}

function mcpStatus_() {
  var key = prop_('mcpKey');
  var calls = json_(prop_('mcpCalls'));
  return {
    ok: true,
    on: !!key,
    mcpKey: key,
    relay: prop_('mcpRelay'),
    lastAt: Number(prop_('mcpLastAt')) || 0,
    lastTool: prop_('mcpLastTool'),
    lastError: prop_('mcpError'),
    callsToday: calls.day === Utilities.formatDate(new Date(), 'UTC', 'yyyy-MM-dd') ? Number(calls.n) || 0 : 0,
    tools: PlannerBot.ASSISTANT_TOOL_NAMES.length,
  };
}

function mcpOff_() {
  ['mcpKey', 'mcpRelay', 'mcpLastAt', 'mcpLastTool', 'mcpError', 'mcpCalls'].forEach(function (k) {
    props_().deleteProperty(k);
  });
  if (!fbNeeded_()) fbForget_(); // LINE 機器人、AI 小幫手也沒有在用：計劃版的登入一起拿掉
  return mcpStatus_();
}

// 用瀏覽器打開連接器的網址：說明一下就好（Claude 用的是 POST）
function mcpGet_(e) {
  var key = prop_('mcpKey');
  var ok = key && String(e.parameter.mcp) === key;
  return ContentService.createTextOutput(ok ? '外接大腦的連接器：把這個網址加到 Claude 的「連接器」就能用。' : '這個連接器的網址不對，或已經關掉了。');
}

function mcpOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function mcp_(e) {
  var key = prop_('mcpKey');
  if (!key || String(e.parameter.mcp) !== key) {
    return mcpOut_({ jsonrpc: '2.0', id: null, error: { code: -32001, message: '外接大腦：連接器的網址不對，或已經關掉了。到計劃版「設定 → Claude 語音助理」拿新的網址。' } });
  }
  var body;
  try {
    body = JSON.parse((e.postData && e.postData.contents) || '');
  } catch (err) {
    return mcpOut_({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
  }
  var batch = Array.isArray(body);
  var list = batch ? body : [body];
  var outs = [];
  for (var i = 0; i < list.length; i++) {
    var r = mcpOne_(list[i]);
    if (r) outs.push(r);
  }
  // 只有通知（沒有 id）：不用回東西
  if (!outs.length) return ContentService.createTextOutput('');
  return mcpOut_(batch ? outs : outs[0]);
}

function mcpOne_(msg) {
  var hasId = msg && msg.id !== undefined && msg.id !== null;
  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return hasId ? { jsonrpc: '2.0', id: msg.id, error: { code: -32600, message: 'Invalid Request' } } : null;
  }
  try {
    var result = mcpMethod_(msg.method, msg.params || {});
    return hasId ? { jsonrpc: '2.0', id: msg.id, result: result } : null;
  } catch (err) {
    return hasId ? { jsonrpc: '2.0', id: msg.id, error: { code: err && err.rpcCode ? err.rpcCode : -32603, message: message_(err) } } : null;
  }
}

function mcpMethod_(method, params) {
  if (method === 'initialize') {
    var want = String(params.protocolVersion || '');
    return {
      protocolVersion: MCP_PROTOCOLS.indexOf(want) >= 0 ? want : MCP_PROTOCOLS[0],
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'planner', title: '外接大腦', version: String(VERSION) },
      instructions: PlannerBot.ASSISTANT_INSTRUCTIONS,
    };
  }
  if (method === 'ping') return {};
  if (method === 'tools/list') return { tools: PlannerBot.ASSISTANT_TOOLS };
  if (method === 'tools/call') return mcpCall_(String(params.name || ''), params.arguments || {});
  if (method === 'resources/list') return { resources: [] };
  if (method === 'resources/templates/list') return { resourceTemplates: [] };
  if (method === 'prompts/list') return { prompts: [] };
  if (method === 'logging/setLevel') return {};
  if (/^notifications\//.test(method)) return {};
  var err = new Error('Method not found: ' + method);
  err.rpcCode = -32601;
  throw err;
}

function mcpCall_(name, args) {
  if (PlannerBot.ASSISTANT_TOOL_NAMES.indexOf(name) < 0) {
    var err = new Error('Unknown tool: ' + name);
    err.rpcCode = -32602;
    throw err;
  }
  var p = props_();
  var day = Utilities.formatDate(new Date(), 'UTC', 'yyyy-MM-dd');
  var calls = json_(prop_('mcpCalls'));
  p.setProperties({ mcpCalls: JSON.stringify({ day: day, n: (calls.day === day ? Number(calls.n) || 0 : 0) + 1 }), mcpLastAt: String(Date.now()), mcpLastTool: name });
  var out;
  try {
    var settings = fsGet_('meta/settings') || {};
    var zone = zoneOf_(settings);
    var state = json_(prop_('lineState'));
    out = PlannerBot.assistantTool({
      today: Utilities.formatDate(new Date(), zone, 'yyyy-MM-dd'),
      hm: Utilities.formatDate(new Date(), zone, 'HH:mm'),
      zone: zone,
      now: Date.now(),
      settings: settings,
      state: state,
      load: function (col) { return fsList_(col); },
      events: function (from, to) { return botEvents_(from, to, zone, settings); },
      holiday: function (d) { return holidayName_(d, zone); },
      weather: function (place) { return weatherRaw_(place); },
      site: prop_('siteUrl'),
      newId: function () { return Utilities.getUuid().replace(/-/g, '').slice(0, 20); },
    }, name, args);
    if (!out.error && out.writes && out.writes.length) {
      fsCommit_(out.writes);
      if (out.writes.some(function (w) { return w.col === 'tasks'; })) CacheService.getScriptCache().remove('remindPlan');
      // 「復原」跟 LINE 共用：只改最後一個改動，其他的（一題一題問到哪裡）不動
      var fresh = json_(prop_('lineState'));
      fresh.last = out.last || null;
      p.setProperty('lineState', JSON.stringify(fresh));
    }
  } catch (e) {
    out = { error: '讀寫計劃版的時候出錯了：' + message_(e) };
  }
  if (out.error) {
    p.setProperty('mcpError', String(out.error).slice(0, 300));
    return { content: [{ type: 'text', text: out.error }], isError: true };
  }
  p.deleteProperty('mcpError');
  return { content: [{ type: 'text', text: JSON.stringify(out.data) }] };
}

// ---------- 讀寫 Firebase（用你在計劃版登入的帳號，規則跟網站一樣） ----------
function fsToken_() {
  var cache = CacheService.getScriptCache();
  var hit = cache.get('fbIdToken');
  if (hit) return hit;
  var res = UrlFetchApp.fetch(SECURE_TOKEN + '?key=' + encodeURIComponent(prop_('fbApiKey')), {
    method: 'post',
    contentType: 'application/x-www-form-urlencoded',
    payload: 'grant_type=refresh_token&refresh_token=' + encodeURIComponent(prop_('fbRefresh')),
    muteHttpExceptions: true,
  });
  var body = json_(res.getContentText());
  if (res.getResponseCode() !== 200 || !body.id_token) {
    throw new Error('firebase-auth：' + (body.error && body.error.message ? body.error.message : res.getResponseCode()));
  }
  if (body.refresh_token && body.refresh_token !== prop_('fbRefresh')) props_().setProperty('fbRefresh', body.refresh_token);
  cache.put('fbIdToken', body.id_token, 50 * 60);
  return body.id_token;
}

function fsDocName_(path) {
  return 'projects/' + prop_('fbProject') + '/databases/(default)/documents/users/' + prop_('fbUid') + '/' + path;
}

function fsFetch_(method, url, payload) {
  var opts = { method: method, muteHttpExceptions: true, headers: { Authorization: 'Bearer ' + fsToken_() } };
  if (payload) {
    opts.contentType = 'application/json';
    opts.payload = JSON.stringify(payload);
  }
  var res = UrlFetchApp.fetch(url, opts);
  var code = res.getResponseCode();
  var body = json_(res.getContentText());
  if (code === 401) CacheService.getScriptCache().remove('fbIdToken');
  return { code: code, body: body };
}

function fsError_(res) {
  var e = res.body && res.body.error ? res.body.error : {};
  return new Error('Firebase ' + res.code + (e.status ? ' ' + e.status : '') + (e.message ? '：' + e.message : ''));
}

function fsGet_(path) {
  var res = fsFetch_('get', FIRESTORE + '/' + fsDocName_(path));
  if (res.code === 404) return null;
  if (res.code !== 200) throw fsError_(res);
  return fromFields_(res.body.fields || {});
}

function fsList_(col) {
  var out = [];
  var pageToken = '';
  do {
    var url = FIRESTORE + '/' + fsDocName_(col) + '?pageSize=300' + (pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : '');
    var res = fsFetch_('get', url);
    if (res.code !== 200) throw fsError_(res);
    var docs = res.body.documents || [];
    for (var i = 0; i < docs.length; i++) {
      var d = fromFields_(docs[i].fields || {});
      d.id = String(docs[i].name).split('/').pop();
      out.push(d);
    }
    pageToken = res.body.nextPageToken || '';
  } while (pageToken && out.length < 5000);
  return out;
}

function fsCommit_(writes) {
  var list = writes.map(function (w) {
    if (w.op === 'delete') return { delete: fsDocName_(w.col + '/' + w.id) };
    if (w.op === 'settings') {
      return { update: { name: fsDocName_('meta/settings'), fields: toFields_(w.data) }, updateMask: { fieldPaths: Object.keys(w.data) } };
    }
    var write = { update: { name: fsDocName_(w.col + '/' + w.id), fields: toFields_(w.data) } };
    if (w.op === 'update') {
      write.updateMask = { fieldPaths: Object.keys(w.data) };
      write.currentDocument = { exists: true }; // 網站上已經刪掉的，不要又被變回來
    }
    return write;
  });
  var res = fsFetch_('post', FIRESTORE + '/projects/' + prop_('fbProject') + '/databases/(default)/documents:commit', { writes: list });
  if (res.code !== 200) throw fsError_(res);
}

function toValue_(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Math.floor(v) === v && Math.abs(v) < 9e15 ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'string') return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toValue_) } };
  if (typeof v === 'object') return { mapValue: { fields: toFields_(v) } };
  return { nullValue: null };
}

function toFields_(o) {
  var out = {};
  Object.keys(o || {}).forEach(function (k) {
    if (o[k] !== undefined) out[k] = toValue_(o[k]);
  });
  return out;
}

function fromValue_(v) {
  if (!v) return null;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('booleanValue' in v) return v.booleanValue;
  if ('nullValue' in v) return null;
  if ('timestampValue' in v) return Date.parse(v.timestampValue);
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fromValue_);
  if ('mapValue' in v) return fromFields_(v.mapValue.fields || {});
  return null;
}

function fromFields_(fields) {
  var out = {};
  Object.keys(fields || {}).forEach(function (k) {
    out[k] = fromValue_(fields[k]);
  });
  return out;
}
`;
