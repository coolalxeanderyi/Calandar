// 貼到 Google Apps Script 的程式碼：計劃版和 Google 日曆之間的橋樑。
// 這段程式在使用者自己的 Google 帳號裡執行（免費），計劃版用一組只屬於他的密碼跟它溝通。
// 程式刻意寫得很單純：要放進日曆的行程內容都由網站算好，這裡只負責讀寫 Google 日曆，
// 這樣網站更新時，大部分情況都不用請使用者重新貼程式。
// 真的要改這裡的程式時，把 SCRIPT_VERSION 加一，設定裡會提醒使用者更新。
import { BOT_SOURCE } from './linebot-bundle.js';

export const SCRIPT_VERSION = 6;

// 第 4 版起有 LINE 機器人：它的大腦（js/linebot.js 打包好的）接在程式碼最後面
// 第 5 版：LINE 的六格選單、一題一題問（日期、時間選擇器）
// 第 6 版：圖文卡片（卡片上的按鈕）、每天自動傳訊息（要多一個「在你不在時執行」的權限）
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
 *     這個功能要每 5 分鐘看一次時間，所以會多問你一個「在你不在時執行」的權限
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
  return reply_(e && e.parameter ? e.parameter : {});
}

function doPost(e) {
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
  if (req.action === 'ping') {
    return { ok: true, calendars: listCalendars_(), plannerCalendarId: props_().getProperty('plannerCalendarId') || '' };
  }
  if (req.action === 'events') return listEvents_(req);
  if (req.action === 'changes') return changes_(req);
  if (req.action === 'sync') return sync_(req);
  if (req.action === 'backup') return backup_(req);
  if (req.action === 'lineSetup') return lineSetup_(req);
  if (req.action === 'lineStatus') return lineStatus_();
  if (req.action === 'linePair') return linePair_();
  if (req.action === 'lineReset') return lineReset_();
  if (req.action === 'lineMenu') return lineMenu_(req);
  if (req.action === 'lineMenuOff') return lineMenuOff_();
  if (req.action === 'lineMorning') return lineMorning_(req);
  if (req.action === 'lineMorningTest') return lineMorningTest_(req);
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
  var res = lineApi_('post', '/message/reply', { replyToken: replyToken, messages: [lineMessage_(out)] });
  if (!res.ok && out.flex && res.code === 400) {
    // 卡片有地方 LINE 不收：改傳純文字，並記下原因（設定頁看得到）
    props_().setProperty('lineError', ('卡片沒送出去，改傳文字：' + res.message).slice(0, 300));
    lineApi_('post', '/message/reply', { replyToken: replyToken, messages: [lineMessage_(out, true)] });
  }
}

function lineSay_(replyToken, text, quick) {
  lineReply_(replyToken, { reply: text, quick: quick || [] });
}

// 主動傳訊息（每天的訊息）：同一則用同一個 retryKey，網路斷掉重送時 LINE 不會傳兩次
function linePush_(msg, retryKey) {
  return lineApi_('post', '/message/push', { to: prop_('lineUser'), messages: [msg] }, null, retryKey ? { 'X-Line-Retry-Key': retryKey } : null);
}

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
  var fb = req.firebase || {};
  if (!fb.projectId || !fb.apiKey || !fb.uid || !fb.refreshToken) return { ok: false, error: 'line-firebase', message: 'missing' };
  p.setProperties({
    lineToken: token,
    lineBot: JSON.stringify({ name: info.body.displayName || '', basicId: info.body.basicId || '', picture: info.body.pictureUrl || '' }),
    fbProject: String(fb.projectId),
    fbApiKey: String(fb.apiKey),
    fbUid: String(fb.uid),
    fbRefresh: String(fb.refreshToken),
  });
  CacheService.getScriptCache().remove('fbIdToken');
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
    menuAt: Number(prop_('lineMenuAt')) || 0,
    menuKey: prop_('lineMenuKey'),
    morning: setup ? morningStatus_() : null,
  };
}

// ---------- LINE 的六格選單 ----------
// 圖是計劃版在瀏覽器裡照你的主題顏色畫好送過來的；這裡建立選單、上傳圖、設成每個人看到的選單。
// 六格按下去會送出的字（今天行程、記帳……）寫在程式碼最後面的 PlannerBot.MENU。
function lineMenu_(req) {
  var token = prop_('lineToken');
  if (!token) return { ok: false, error: 'line-token' };
  var m = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+\/=]+)$/.exec(String(req.image || ''));
  if (!m) return { ok: false, error: 'bad-image' };
  var bytes = Utilities.base64Decode(m[2]);
  if (bytes.length > 1000000) return { ok: false, error: 'bad-image', message: 'too-big' };
  var W = 2500;
  var H = 1686;
  var areas = PlannerBot.MENU.map(function (item, i) {
    var col = i % 3;
    var row = Math.floor(i / 3);
    var x = Math.round((col * W) / 3);
    var x2 = Math.round(((col + 1) * W) / 3);
    return { bounds: { x: x, y: row * (H / 2), width: x2 - x, height: H / 2 }, action: { type: 'message', label: item.label.slice(0, 20), text: item.text } };
  });
  var made = lineApi_('post', '/richmenu', { size: { width: W, height: H }, selected: true, name: '外接大腦', chatBarText: '選單', areas: areas });
  if (!made.ok || !made.body.richMenuId) return { ok: false, error: 'line-menu', message: made.message };
  var id = made.body.richMenuId;
  var up = UrlFetchApp.fetch(LINE_DATA_API + '/richmenu/' + id + '/content', {
    method: 'post',
    contentType: m[1],
    payload: Utilities.newBlob(bytes, m[1], 'menu'),
    muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + token },
  });
  if (up.getResponseCode() >= 300) {
    lineApi_('delete', '/richmenu/' + id);
    return { ok: false, error: 'line-menu', message: 'HTTP ' + up.getResponseCode() + ' ' + up.getContentText().slice(0, 200) };
  }
  var def = lineApi_('post', '/user/all/richmenu/' + id);
  if (!def.ok) {
    lineApi_('delete', '/richmenu/' + id);
    return { ok: false, error: 'line-menu', message: def.message };
  }
  var old = prop_('lineMenu');
  if (old && old !== id) lineApi_('delete', '/richmenu/' + old);
  // look：畫這張圖用的主題（換了主題，計劃版會自動重畫一張換上來）
  props_().setProperties({ lineMenu: id, lineMenuAt: String(Date.now()), lineMenuKey: String(req.look || '').slice(0, 60) });
  return lineStatus_();
}

function lineMenuOff_() {
  var id = prop_('lineMenu');
  if (prop_('lineToken')) {
    lineApi_('delete', '/user/all/richmenu');
    if (id) lineApi_('delete', '/richmenu/' + id);
  }
  props_().deleteProperty('lineMenu');
  props_().deleteProperty('lineMenuAt');
  props_().deleteProperty('lineMenuKey');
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
    morningTrigger_(cfg.on);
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

// 鬧鐘每 5 分鐘叫一次：還沒到時間、今天傳過了，就什麼都不做（很快就結束）
function morningTick() {
  try {
    var cfg = morningCfg_();
    if (!cfg.on || !prop_('lineToken') || !prop_('lineUser')) return;
    var t = morningNow_(cfg);
    var due = PlannerBot.morningDue(cfg, t.day, t.hm, prop_('morningDay'));
    if (!due) return;
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(1000)) return; // 正在做別的事（例如同步日曆）：5 分鐘後再試
    try {
      if (prop_('morningDay') === t.day) return;
      if (due === 'skip') {
        props_().setProperty('morningDay', t.day);
        return;
      }
      // 時間到的第一個小時內，讀不到計劃版的資料（網路不穩）就等 5 分鐘再試；再晚就先傳一則文字告訴你
      var mins = function (hm) { return Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5)); };
      var res = morningSend_(cfg, morningRetryKey_(t.day), { retryLater: mins(t.hm) - mins(cfg.time) < 60 });
      if (res.retry) return;
      // 送到了，或 LINE 說不行（額度用完、通行證失效）：今天都不再試；連線問題才 5 分鐘後再試
      if (res.ok || res.code === 409 || (res.code >= 400 && res.code < 500)) props_().setProperty('morningDay', t.day);
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    props_().setProperty('morningError', message_(err).slice(0, 300));
  }
}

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
function morningSend_(cfg, retryKey, opts) {
  var t = morningNow_(cfg);
  var out;
  var problem = '';
  try {
    var settings = fsGet_('meta/settings') || {};
    out = PlannerBot.morning({
      today: t.day,
      now: t.now.getTime(),
      settings: settings,
      state: {},
      load: function (col) { return fsList_(col); },
      events: function (from, to) { return botEvents_(from, to, t.zone, settings); },
      weather: function (place) { return weatherRaw_(place); },
      newId: function () { return Utilities.getUuid().replace(/-/g, '').slice(0, 20); },
    }, cfg);
  } catch (err) {
    problem = message_(err);
    if (opts && opts.retryLater && !/firebase-auth/.test(problem)) {
      props_().setProperty('morningError', ('讀不到計劃版的資料，等一下會再試：' + problem).slice(0, 300));
      return { ok: false, code: 0, retry: true, message: problem };
    }
    out = { reply: /firebase-auth/.test(problem)
      ? '早安！今天的安排讀不到：計劃版的登入過期了。請打開計劃版 → 設定 → LINE 機器人，按「重新連接」。'
      : '早安！今天的安排讀不到：' + problem.slice(0, 120), quick: [] };
  }
  var res = linePush_(lineMessage_(out), retryKey);
  if (!res.ok && res.code === 400 && out.flex) {
    problem = '卡片沒送出去，改傳文字：' + res.message;
    res = linePush_(lineMessage_(out, true), Utilities.getUuid());
  }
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
    morningTrigger_(false); // 每天的訊息也一起停掉
  } catch (err) {
    // 還沒允許「在你不在時執行」：本來就沒有鬧鐘
  }
  ['lineToken', 'lineBot', 'lineKey', 'lineUser', 'lineUserName', 'linePair', 'lineState', 'lineError', 'lineLastAt', 'lineMenu', 'lineMenuAt', 'lineMenuKey',
    'morning', 'morningDay', 'morningAt', 'morningError', 'morningRetry', 'fbProject', 'fbApiKey', 'fbUid', 'fbRefresh'].forEach(function (k) {
    p.deleteProperty(k);
  });
  CacheService.getScriptCache().remove('fbIdToken');
  return { ok: true };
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
  var user = ev.source.userId;
  var owner = prop_('lineUser');
  if (ev.type === 'follow') {
    lineSay_(ev.replyToken, owner === user ? '歡迎回來！傳「說明」看看我會做什麼。' : '嗨！我是你的外接大腦小幫手 🗓️\n要先配對：到計劃版的「設定 → LINE 機器人」，把 6 位數的配對碼傳給我。');
    return;
  }
  // 按了日期、時間選擇器，或卡片上的按鈕（完成、買好了）：LINE 送來的是 postback
  //   選擇器：選好的日期、時間在 params 裡；卡片的按鈕：要做什麼寫在 data 裡（a=done&id=…）
  var pb = ev.type === 'postback' && ev.postback ? ev.postback : null;
  var pick = pb && pb.params && (pb.params.date || pb.params.time || pb.params.datetime) ? pb.params : null;
  var act = pb && !pick && /^a=/.test(String(pb.data || '')) ? String(pb.data) : '';
  if (pb && !pick && !act) pick = {}; // 不認得的 postback：當作過期的選擇器
  if (!pb && (ev.type !== 'message' || !ev.message)) return;
  var text = !pb && ev.message.type === 'text' ? String(ev.message.text || '') : '';
  if (owner !== user) {
    if (!pb) linePairing_(ev, user, text);
    return;
  }
  if (!pb && ev.message.type !== 'text') {
    lineSay_(ev.replyToken, '我現在只看得懂文字喔。傳「說明」看看可以做什麼。');
    return;
  }
  lineApi_('post', '/chat/loading/start', { chatId: user, loadingSeconds: 10 });
  var out;
  try {
    out = botHandle_(act ? { act: act } : pick ? { pick: pick } : text);
    props_().deleteProperty('lineError');
  } catch (err) {
    var msg = message_(err);
    props_().setProperty('lineError', msg.slice(0, 300));
    out = { reply: /firebase-auth/.test(msg)
      ? '連不上計劃版的資料（登入過期了）。請打開計劃版 → 設定 → LINE 機器人，按「重新連接」。'
      : '剛剛出了點問題，這次沒有存到：' + msg.slice(0, 120), quick: [] };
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
    lineSay_(ev.replyToken, '配對好了！🎉 之後傳給我的東西都會存進你的計劃版。\n\n' + PlannerBot.HELP, ['今天', '說明']);
    return;
  }
  if (pair && /^\d{6}$/.test(code)) {
    pair.tries = (pair.tries || 0) + 1;
    if (pair.tries >= 5) props_().deleteProperty('linePair'); // 猜太多次：這組作廢，請重新產生
    else props_().setProperty('linePair', JSON.stringify(pair));
    lineSay_(ev.replyToken, pair.tries >= 5 ? '配對碼錯太多次了，請在計劃版重新產生一組。' : '配對碼不對，請再看一次計劃版上的 6 位數字。');
    return;
  }
  lineSay_(ev.replyToken, prop_('lineUser')
    ? '這是私人的機器人，只回覆主人喔。'
    : '還沒配對：到計劃版的「設定 → LINE 機器人」，按「產生配對碼」，再把 6 位數字傳給我。');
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
  var zone = zoneOf_(settings);
  var state = json_(prop_('lineState'));
  var out = PlannerBot.handle(input, {
    today: Utilities.formatDate(new Date(), zone, 'yyyy-MM-dd'),
    now: Date.now(),
    settings: settings,
    state: state,
    load: function (col) { return fsList_(col); },
    events: function (from, to) { return botEvents_(from, to, zone, settings); },
    newId: function () { return Utilities.getUuid().replace(/-/g, '').slice(0, 20); },
  });
  if (out.writes && out.writes.length) fsCommit_(out.writes);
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
