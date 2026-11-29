// 設定 →「LINE 機器人」：連接你自己的 LINE 官方帳號（免費），在 LINE 傳訊息就能新增、查詢計劃版的資料。
// 真正收訊息、回訊息的是你的 Apps Script（js/gas-code.js 的 LINE 那一段），這裡只負責一步一步設定。
// LINE 的通行證只存在 Apps Script 裡，不會存進計劃版的資料或備份。
import { esc, addDays, weekdayOf } from './utils.js';
import { icon, toast, confirmDialog } from './ui.js';
import { store } from './store.js';
import { bridgeOn, bridgeCall, externalState, onExternalChange, eventsBetween } from './gsync.js';
import { HELP, MORNING_SHOW, morningConfig, morning, eveningConfig, evening, quotaForecast, weekEndDay } from './linebot.js';
import { lookKey } from './lineflex.js';
import { flexHtml } from './flexview.js';
import { weatherFor } from './weather.js';
import { mascot } from './mascot.js';
import { plannerZone, zoneCity } from './zone.js';
import { menuImages, makePreview, previewFresh, previewUrls, MENU_PAGES, menuKey } from './linemenu.js';

export const LINE_VERSION = 4;
export const MENU_VERSION = 5; // 六格選單、一題一題問
export const MORNING_VERSION = 6; // 圖文卡片、每天的訊息
export const REMIND_VERSION = 7; // 兩頁的選單、卡片的主題橫幅、任務提醒、國定假日
export const ALLCARD_VERSION = 8; // 所有的回覆都是圖文卡片
export const CHOICE_VERSION = 9; // 預設的選項放在卡片上
export const TIDY_VERSION = 10; // 同時間的訊息合成一則、逾期一鍵移走、在 LINE 改任務、再提醒多幾種、睡前收尾
export const SAVE_VERSION = 11; // 則數快不夠時自動省著用、星期日的睡前收尾附上下週一覽
const POLL = 4000; // 等配對的時候，多久問一次 Apps Script

const ui = { status: null, loading: false, error: '', busy: false, msg: '', msgTone: '', token: '', mo: null, moDirty: false, evWeek: false };
let poller = 0;
let paintNow = () => {};

const MESSAGES = {
  'line-token': 'LINE 的通行證不對：請到 LINE Developers 重新複製「Channel access token」。',
  'line-firebase': '連不上計劃版的資料。請重新整理網頁、重新登入之後再試一次。',
  'bad-action': 'Apps Script 還是舊版的：請照「Google 日曆」裡「更新 Apps Script」的步驟換成新的程式碼。',
  'bad-image': '選單的圖做不出來，請重新整理網頁再試一次。',
  'line-menu': 'LINE 沒有接受這個選單，請再試一次。',
  'need-trigger-auth': 'Apps Script 還要一個權限才能每天自動傳：打開 Apps Script，在上方選 test、按「執行」，允許「在你不在時執行」，再回來按一次「儲存」。',
  'line-quota': '這個月 LINE 免費的 200 則訊息用完了，下個月 1 號會恢復（機器人回覆你的訊息不算，還是可以用）。',
  'line-push': 'LINE 沒有收下這則訊息，等一下再試一次。',
  'line-unpaired': '要先配對好 LINE，才能傳訊息給你。',
};
const errText = (err) => MESSAGES[err?.code] || err?.message || String(err);

// 把兩頁的選單裝到 LINE 上：先用小的圖（換頁快）；LINE 不收的話，改用原本大小的圖再裝一次
async function installMenu() {
  const extra = { look: menuKey(store.state.settings), site: siteUrl() };
  try {
    return await bridgeCall('lineMenu', { ...(await menuImages()), ...extra }, { timeout: 120_000 });
  } catch (err) {
    if (err?.code !== 'line-menu') throw err;
    return bridgeCall('lineMenu', { ...(await menuImages({ big: true })), ...extra }, { timeout: 120_000 });
  }
}
// 網站的網址：Apps Script 記下來，LINE 卡片上的主題橫幅圖片放在這個網站上
const siteUrl = () => {
  try {
    return new URL('.', location.href).href;
  } catch {
    return '';
  }
};
const oldForMenu = () => {
  const v = externalState().version;
  return !!v && v < MENU_VERSION;
};
const oldForRemind = () => {
  const v = externalState().version;
  return !!v && v < REMIND_VERSION;
};
const oldForEvening = () => {
  const v = externalState().version;
  return !!v && v < TIDY_VERSION;
};
const oldForMorning = () => {
  const v = externalState().version;
  return !!v && v < MORNING_VERSION;
};
const oldForSave = () => {
  const v = externalState().version;
  return !!v && v < SAVE_VERSION;
};
// 一週的最後一天叫什麼（星期一開始的話是星期日）
const weekEndName = () => (weekEndDay(store.state.settings.weekStart) === 0 ? '星期日' : '星期六');
// 換新版 Apps Script 時，要多允許「在你不在時執行」（每天的訊息用）
export const needsMorningAuth = oldForMorning;

// 有 LINE 機器人的話，換新版 Apps Script 時要多允許「連接外部服務」
export const needsLineUpdate = () => {
  const v = externalState().version;
  return !!v && v < LINE_VERSION;
};

function when(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  const today = new Date().toDateString() === d.toDateString();
  const hm = `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
  return today ? `今天 ${hm}` : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

const webhookUrl = (st) => (st?.lineKey && store.state.settings.gsUrl ? `${store.state.settings.gsUrl}?line=${st.lineKey}` : '');
const addFriendUrl = (bot) => (bot?.basicId ? `https://line.me/R/ti/p/${encodeURIComponent(bot.basicId)}` : '');
const pairText = (code) => String(code || '').replace(/^(\d{3})(\d{3})$/, '$1 $2');

function msgLine() {
  return ui.msg ? `<p class="hint${ui.msgTone === 'error' ? ' is-error' : ''}" role="status">${esc(ui.msg)}</p>` : '<p class="hint" role="status" aria-live="polite"></p>';
}

function body(env) {
  if (!env.lineAuth) return '<p class="hint">要用雲端帳號登入（不是試用模式）才能用 LINE 機器人：它會把你傳的東西存進你的雲端資料。</p>';
  if (!bridgeOn()) return '<p class="hint">先在上面連接「Google 日曆」（Apps Script）。LINE 機器人用的是同一個 Apps Script，不用再多裝一個。</p>';
  if (needsLineUpdate()) {
    return `<p class="gs-warn" role="status">Apps Script 要換成第 ${REMIND_VERSION} 版才能用 LINE 機器人：照上面「Google 日曆」裡「更新 Apps Script」的步驟換成新的程式碼，按 test 執行時，允許「連接外部服務」和「在你不在時執行」的權限（給 LINE 機器人用）。</p>`;
  }
  const st = ui.status;
  if (!st) return `<p class="hint" role="status">${ui.error ? esc(ui.error) : '正在問 Apps Script…'}</p>${ui.error ? '<div class="btn-row"><button type="button" class="btn small" data-line-retry>再試一次</button></div>' : ''}`;
  if (!st.setup) return setupSteps();
  if (!st.paired) return pairSteps(st);
  return connected(st);
}

function setupSteps() {
  return `<p class="settings-text">在 LINE 傳訊息給你自己的機器人，就會存進計劃版，也可以問它「今天要做什麼」「這個月花多少」。免費，設定一次大約 10 分鐘，建議用電腦。</p>
    <ol class="gs-steps line-steps">
      <li><span class="gs-step-title">建立 LINE 官方帳號（免費）</span>
        <p>打開 <a href="https://manager.line.biz/" target="_blank" rel="noopener">LINE Official Account Manager</a>，用你的 LINE 登入，按「建立」，名稱可以取「外接大腦」。</p></li>
      <li><span class="gs-step-title">打開 Messaging API</span>
        <p>在官方帳號裡按右上角「設定」→ 左邊「Messaging API」→「啟用 Messaging API」。要你選服務提供者（Provider）時，新建一個就好（名字隨便取，之後不能改）。</p></li>
      <li><span class="gs-step-title">複製通行證</span>
        <p>打開 <a href="https://developers.line.biz/console/" target="_blank" rel="noopener">LINE Developers</a>，點剛剛的 Provider 和頻道 →「Messaging API」分頁，拉到最下面「Channel access token (long-lived)」，按「Issue」，把那一長串複製貼在這裡：</p>
        <div class="gs-connect">
          <input type="password" autocomplete="off" spellcheck="false" data-line-token value="${esc(ui.token)}" aria-label="LINE 的 Channel access token" placeholder="貼上 Channel access token">
          <button type="button" class="btn primary" data-line-setup${ui.busy ? ' disabled' : ''}>${ui.busy ? '連接中…' : '連接'}</button>
        </div>
        ${msgLine()}
        <p class="hint">這串通行證只會存在你的 Apps Script 裡，不會存進計劃版的資料。</p></li>
    </ol>`;
}

function pairSteps(st) {
  const url = webhookUrl(st);
  const bot = st.bot || {};
  const pair = st.pair && st.pair.exp > Date.now() ? st.pair : null;
  const left = pair ? Math.max(1, Math.round((pair.exp - Date.now()) / 60000)) : 0;
  return `<p class="settings-text gs-on">${icon('check')}找到你的機器人：${esc(bot.name || 'LINE 官方帳號')}${bot.basicId ? `（${esc(bot.basicId)}）` : ''}</p>
    <ol class="gs-steps line-steps">
      <li><span class="gs-step-title">貼上 Webhook 網址</span>
        <p>複製這個網址，貼到 LINE Developers 同一頁的「Webhook URL」，按「Update」，再把下面的「Use webhook」打開。</p>
        <div class="gs-connect"><input readonly value="${esc(url)}" data-line-webhook aria-label="Webhook 網址"><button type="button" class="btn" data-line-copy>${icon('copy')}複製</button></div>
        <p class="hint">網址裡有一組密碼，不要給別人。按「Verify」如果顯示錯誤，可以不用管，直接傳訊息試試。</p></li>
      <li><span class="gs-step-title">關掉罐頭回覆</span>
        <p>回到 LINE Official Account Manager →「設定」→「回應設定」：打開「Webhook」，把「自動回應訊息」關掉，不然每句話都會多一句官方帳號的罐頭回覆。</p></li>
      <li><span class="gs-step-title">加好友、傳配對碼</span>
        <p>用手機的 LINE ${addFriendUrl(bot) ? `<a href="${esc(addFriendUrl(bot))}" target="_blank" rel="noopener">加 ${esc(bot.name || '機器人')} 好友</a>` : '加機器人好友'}，然後把這組數字傳給它：</p>
        ${pair ? `<p class="line-pair" aria-label="配對碼 ${esc(pair.code)}">${esc(pairText(pair.code))}</p>
        <p class="hint" role="status">${left} 分鐘內有效。配對好了這裡會自己更新。</p>` : '<p class="hint">配對碼過期了，按下面的按鈕重新產生。</p>'}
        <div class="btn-row"><button type="button" class="btn small" data-line-pair>${icon('repeat')}重新產生配對碼</button></div></li>
    </ol>
    ${msgLine()}
    <div class="btn-row"><button type="button" class="btn ghost danger-text small" data-line-off>取消連接</button></div>`;
}

function connected(st) {
  const bot = st.bot || {};
  return `<p class="settings-text gs-on">${icon('check')}已連接：${st.userName ? `${esc(st.userName)} 的 LINE` : '你的 LINE'} ⇄ ${esc(bot.name || '機器人')}${bot.basicId ? `（${esc(bot.basicId)}）` : ''}</p>
    <p class="hint">${st.lastAt ? `上次使用：${esc(when(st.lastAt))}` : '還沒傳過訊息，傳「說明」給它試試看。'}</p>
    ${quotaLine(st.quota, st)}
    ${st.lastError ? `<p class="gs-warn" role="status">最近一次出了問題：${esc(st.lastError)}。按「重新連接」通常就好了。</p>` : ''}
    ${menuBlock(st)}
    ${morningBlock(st)}
    ${remindBlock(st)}
    ${eveningBlock(st)}
    ${msgLine()}
    <details class="line-help"><summary>可以傳什麼給它？</summary><pre class="line-help-text">${esc(HELP)}</pre></details>
    <div class="btn-row">
      ${addFriendUrl(bot) ? `<a class="btn small ghost" href="${esc(addFriendUrl(bot))}" target="_blank" rel="noopener">${icon('external')}在 LINE 打開</a>` : ''}
      <button type="button" class="btn small" data-line-setup>${icon('repeat')}重新連接</button>
      <button type="button" class="btn small ghost danger-text" data-line-off>中斷 LINE 機器人</button>
    </div>`;
}

// 這個月 LINE 傳了幾則（主動傳的才算：每天的訊息、睡前收尾、任務提醒、試傳；機器人回你的不算）
// 再照現在的設定估一下到月底會用到幾則；快不夠時 Apps Script 會自動省著用（第 11 版起）
function quotaLine(q, st) {
  if (!q || !(q.used >= 0)) return '';
  const high = q.limit > 0 && q.used >= q.limit * 0.9;
  const pct = q.limit > 0 ? Math.min(100, Math.round((q.used / q.limit) * 100)) : 0;
  const more = [];
  const now = zoneNow(plannerZone(store.state.settings));
  const fc = now && q.limit > 0 ? quotaForecast(st, store.state.tasks || [], now.day, now.hm) : null;
  if (fc) {
    const left = [['每天的訊息', fc.mornings], ['睡前收尾', fc.evenings], ['任務提醒', fc.reminders]].filter(([, n]) => n > 0).map(([k, n]) => `${k} ${n}`);
    const head = `照現在的設定，到月底大概會用到 ${fc.total} 則${left.length ? `（接下來還有${left.join('、')}）` : ''}`;
    more.push(fc.over
      ? `${head}，可能不夠。${oldForSave() ? `把 Apps Script 換成第 ${SAVE_VERSION} 版之後，快不夠時會自動省著用。` : '快不夠時會自動省著用：先留給每天早上的訊息，睡前收尾先停，「前一天」的提醒不另外傳。'}`
      : `${head}，夠用。`);
  }
  if (q.tight) more.push('現在正在省著用：睡前收尾先停，「前一天」的提醒不另外傳，每天早上的訊息照常傳。');
  if (q.saved > 0) more.push(`這個月已經自動省下 ${q.saved} 則。`);
  return `<div class="line-quota${high ? ' is-high' : ''}">
    ${q.limit > 0 ? `<span class="line-quota-bar" aria-hidden="true"><span style="width:${pct}%"></span></span>` : ''}
    <span class="hint">這個月已經用了 ${q.used}${q.limit > 0 ? `／${q.limit}` : ''} 則${high ? '，快用完了' : ''}（每天的訊息、睡前收尾、任務提醒、試傳都算；機器人回你的訊息不算）</span>
  </div>${more.length ? `<p class="hint line-quota-more" data-line-forecast>${more.map(esc).join('<br>')}</p>` : ''}`;
}

// 聊天室下面的選單（兩頁）：照現在的主題畫好，按一下就裝上
function menuBlock(st) {
  if (oldForMenu()) {
    return `<div class="line-menu"><h4 class="line-menu-title">LINE 選單</h4>
      <p class="gs-warn" role="status">要裝 LINE 選單，先把 Apps Script 換成第 ${REMIND_VERSION} 版：照上面「Google 日曆」裡「更新 Apps Script」的步驟換成新的程式碼。</p></div>`;
  }
  const imgs = previewFresh() ? previewUrls() : [];
  const frame = imgs.length === 2
    ? `<div class="line-menu-pages">${imgs.map((src, i) => `<figure class="line-menu-page"><img class="line-menu-preview" src="${src}" alt="LINE 選單「${MENU_PAGES[i].label}」那一頁的樣子"><figcaption>第 ${i + 1} 頁：${MENU_PAGES[i].label}</figcaption></figure>`).join('')}</div>`
    : `<p class="hint">${previewFresh() ? '這個瀏覽器畫不出選單的預覽，還是可以直接裝上。' : '正在畫選單…'}</p>`;
  const old = oldForRemind();
  return `<div class="line-menu">
    <h4 class="line-menu-title">LINE 選單</h4>
    <p class="hint">聊天室下面的選單有兩頁，按最上面的「常用｜更多」換頁。常用：今天行程、明天行程、記帳、新增行程、新增／完成任務、購物清單；更多：課表、這週行程、這個月花多少、生日和重要日子、查詢、說明。顏色和圖案跟你的主題一樣，之後換了主題，網站會自動幫你換上新的。機器人回的圖文卡片也是同一套（深淺模式選「跟著系統」時，LINE 一律用淺色）。</p>
    <div class="line-menu-frame">${frame}</div>
    ${old ? `<p class="gs-warn" role="status">選單改成兩頁了：先把 Apps Script 換成第 ${REMIND_VERSION} 版（照上面「Google 日曆」裡「更新 Apps Script」的步驟），再回來裝上新的選單。</p>` : `<div class="btn-row">
      <button type="button" class="btn small primary" data-line-menu${ui.busy ? ' disabled' : ''}>${icon('upload')}${st.menu ? '更新 LINE 選單' : '裝上 LINE 選單'}</button>
      ${st.menu ? `<button type="button" class="btn small ghost" data-line-menu-off${ui.busy ? ' disabled' : ''}>拿掉選單</button>` : ''}
    </div>`}
    ${st.menu && st.menuAt && !old ? `<p class="hint">${st.menuPages === 2 ? `已經裝上了（${esc(when(st.menuAt))}）。` : '現在 LINE 上的是舊的一頁選單，按「更新 LINE 選單」換成兩頁的。'}</p>` : ''}
  </div>`;
}

// ---------- 每天的訊息 ----------
const MO_ITEMS = {
  weather: '天氣',
  classes: '今天的課',
  tasks: '今天要做的事，還有逾期的任務',
  events: 'Google 日曆的行程',
  dates: '7 天內的生日和重要日子',
};

// 畫面上正在改、還沒儲存的設定
function moDraft() {
  if (!ui.mo || !ui.moDirty) ui.mo = morningConfig(ui.status?.morning || {});
  return ui.mo;
}

// 那個時區現在的日期和幾點
function zoneNow(zone) {
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).map((x) => [x.type, x.value]));
    return { day: `${parts.year}-${parts.month}-${parts.day}`, hm: `${parts.hour}:${parts.minute}` };
  } catch {
    return null;
  }
}

function morningStatus(saved) {
  if (!saved || !saved.on) return '<p class="hint">還沒打開。打開之後，每天到了你設定的時間就會收到。</p>';
  const out = [];
  if (saved.trigger === null) out.push('<p class="gs-warn" role="status">還沒允許「在你不在時執行」，所以不會自動傳：打開 Apps Script，在上方選 test、按「執行」，允許權限之後，再回來按一次「儲存」。</p>');
  else if (saved.trigger === false) out.push('<p class="gs-warn" role="status">每天的訊息停下來了（Apps Script 裡的觸發條件不見了）：按一次「儲存」就會重新開始。</p>');
  const now = zoneNow(saved.zone || plannerZone(store.state.settings));
  if (now && saved.trigger !== null) {
    const tomorrow = saved.day === now.day || now.hm >= saved.time;
    out.push(`<p class="hint">下一則：${tomorrow ? '明天' : '今天'} ${esc(saved.time.replace(/^0/, ''))}（${esc(zoneCity(saved.zone || plannerZone(store.state.settings)))}時間）${saved.lastAt ? `，上次傳送：${esc(when(saved.lastAt))}` : ''}</p>`);
  }
  if (saved.lastError) out.push(`<p class="gs-warn" role="status">最近一次的問題：${esc(saved.lastError)}</p>`);
  return out.join('');
}

function morningBlock(st) {
  if (oldForMorning()) {
    return `<div class="line-menu line-morning"><h4 class="line-menu-title">每天的訊息</h4>
      <p class="gs-warn" role="status">要每天自動收到訊息，還有圖文卡片，先把 Apps Script 換成第 ${REMIND_VERSION} 版：照上面「Google 日曆」裡「更新 Apps Script」的步驟換成新的程式碼，按 test 執行時，允許「在你不在時執行」的權限。</p></div>`;
  }
  const m = moDraft();
  const place = store.state.settings.weatherPlace;
  const label = (k) => (k === 'weather' ? `天氣（${place ? esc(place.name) : '要先在上面的「天氣」選地點'}）` : MO_ITEMS[k]);
  const items = MORNING_SHOW.map((k) => `<label class="gs-toggle"><input type="checkbox" data-mo-show="${k}"${m.show[k] ? ' checked' : ''}><span>${label(k)}</span></label>${k === 'classes'
    ? `<label class="gs-toggle line-mo-sub"><input type="checkbox" data-mo-weekend${m.weekendClasses ? ' checked' : ''}><span>週六、週日和國定假日也放課表</span></label>` : ''}`).join('');
  return `<div class="line-menu line-morning">
    <h4 class="line-menu-title">每天的訊息</h4>
    <label class="gs-toggle"><input type="checkbox" data-mo-on${m.on ? ' checked' : ''}><span>每天傳一則訊息到我的 LINE：問候、天氣和今天的安排</span></label>
    <div class="field line-mo-time"><label for="line-mo-time">幾點傳</label><input type="time" id="line-mo-time" data-mo-time value="${esc(m.time)}" required></div>
    <fieldset class="field"><legend>要放哪些內容</legend><div class="gs-cal-list">${items}</div></fieldset>
    <p class="hint">時間到之後 5 分鐘內會傳到；設在晚上 6 點以後，會改傳明天的安排。一天 1 則，一個月大約 30 則，在 LINE 每月免費的 200 則以內。</p>
    <p class="hint">時間照計劃版的時區：現在是${esc(zoneCity(plannerZone(store.state.settings)))}時間（在上面「Google 日曆」的「行程的時區」改）。到了別的國家，網站會問你要不要換成當地時間。</p>
    <div class="btn-row">
      <button type="button" class="btn small primary" data-mo-save${ui.busy ? ' disabled' : ''}>${icon('check')}${ui.moDirty ? '儲存' : '已儲存'}</button>
      <button type="button" class="btn small" data-mo-test${ui.busy ? ' disabled' : ''}>現在傳一則試試看</button>
    </div>
    ${morningStatus(st.morning)}
    ${moPreview(m, st)}
  </div>`;
}

// Google 日曆的行程，換成機器人用的格式（跟 Apps Script 給的一樣）
const botEvents = (from, to) => eventsBetween(from, to).map((e) => ({
  date: e.startKey < from ? from : e.startKey,
  time: e.allDay ? '' : e.startTime,
  end: e.allDay || e.endKey !== e.startKey ? '' : e.endTime,
  allDay: !!e.allDay,
  title: e.title,
}));

// 每天的訊息的預覽：用網站上現在的資料，照下一次要傳的時間畫出來（只在這裡看，不會傳出去，不算則數）
function moPreview(m, st) {
  const s = store.state.settings;
  const now = zoneNow(plannerZone(s));
  if (!now) return '';
  const day = now.hm < m.time ? now.day : addDays(now.day, 1);
  let out;
  try {
    out = morning({
      today: day,
      now: Date.now(),
      settings: s,
      state: {},
      site: siteUrl(),
      load: (col) => store.state[col] || [],
      events: botEvents,
      weather: (place) => weatherFor(place),
      newId: () => 'preview',
    }, { ...m, on: true });
  } catch {
    return '';
  }
  const card = out.flex ? flexHtml(out.flex) : `<div class="fx-bubble fx-plain">${esc(out.reply || '')}</div>`;
  return `<div class="line-preview">
    <p class="line-preview-label">預覽：${day === now.day ? '今天' : '明天'} ${esc(m.time.replace(/^0/, ''))} 會收到的樣子</p>
    <div class="line-chat" data-line-preview>
      <span class="line-chat-pic" aria-hidden="true">${mascot('smile', { size: 30 })}</span>
      <div class="line-chat-col"><span class="line-chat-name">${esc(st.bot?.name || '外接大腦')}</span>${card}</div>
    </div>
    <p class="hint">照你現在的資料畫的，只在這裡看，不會傳出去，也不算 LINE 的則數（國定假日要到時候才會看日曆決定）。</p>
  </div>`;
}

// ---------- 睡前收尾 ----------
function eveningStatus(saved) {
  if (!saved || !saved.on) return '<p class="hint">還沒打開。</p>';
  const out = [];
  if (saved.trigger === null) out.push('<p class="gs-warn" role="status">還沒允許「在你不在時執行」，所以不會傳：打開 Apps Script，在上方選 test、按「執行」，允許權限之後，再回來把睡前收尾關掉再打開。</p>');
  else if (saved.trigger === false) out.push('<p class="gs-warn" role="status">睡前收尾停下來了（Apps Script 裡的觸發條件不見了）：把它關掉再打開就會重新開始。</p>');
  const zone = saved.zone || plannerZone(store.state.settings);
  const now = zoneNow(zone);
  if (now && saved.trigger !== null) {
    if (saved.none && saved.none === now.day) out.push(`<p class="hint">今天的事都做完了${weekdayOf(now.day) === weekEndDay(store.state.settings.weekStart) && saved.week !== false ? '，下週也還沒排事情' : ''}，所以今天沒有傳 🎉</p>`);
    if (saved.saved && saved.saved === now.day) out.push('<p class="hint">LINE 這個月的則數快不夠了，今天的睡前收尾先停（每天早上的訊息照常傳）。</p>');
    const tomorrow = saved.day === now.day || now.hm >= saved.time;
    out.push(`<p class="hint">下一則：${tomorrow ? '明天' : '今天'} ${esc(saved.time.replace(/^0/, ''))}（${esc(zoneCity(zone))}時間）${saved.lastAt ? `，上次傳送：${esc(when(saved.lastAt))}` : ''}</p>`);
  }
  if (saved.lastError) out.push(`<p class="gs-warn" role="status">最近一次的問題：${esc(saved.lastError)}</p>`);
  return out.join('');
}

// 睡前收尾的預覽：用網站上現在的資料（只在這裡看，不會傳出去）
// 一週的最後一天會多一段下週一覽；平常的日子可以按「看星期日的樣子」先看看
function evPreview(cfg, st) {
  const s = store.state.settings;
  const now = zoneNow(plannerZone(s));
  if (!now) return '';
  const weekToday = weekdayOf(now.day) === weekEndDay(s.weekStart);
  const canWeek = cfg.week && !oldForSave() && !weekToday;
  const asWeek = canWeek && ui.evWeek;
  let out;
  try {
    out = evening({ today: now.day, now: Date.now(), settings: s, state: {}, site: siteUrl(), load: (col) => store.state[col] || [], events: botEvents, newId: () => 'preview' }, { ...cfg, on: true }, { weekEnd: asWeek });
  } catch {
    return '';
  }
  const card = out.empty ? '<div class="fx-bubble fx-plain">今天的事都做完了 🎉 到時候不會傳（不會浪費則數）。</div>' : out.flex ? flexHtml(out.flex) : `<div class="fx-bubble fx-plain">${esc(out.reply || '')}</div>`;
  const label = asWeek
    ? `預覽：${weekEndName()}晚上 ${esc(cfg.time.replace(/^0/, ''))} 會收到的樣子（多了下週一覽，用現在的資料畫的）`
    : `預覽：照現在的資料，${esc(cfg.time.replace(/^0/, ''))} 會收到的樣子`;
  return `<div class="line-preview">
    <p class="line-preview-label">${label}</p>
    ${canWeek ? `<div class="btn-row"><button type="button" class="btn small ghost" data-ev-week-preview aria-pressed="${asWeek}">${asWeek ? '看平常的樣子' : `看${weekEndName()}的樣子`}</button></div>` : ''}
    <div class="line-chat" data-line-ev-preview>
      <span class="line-chat-pic" aria-hidden="true">${mascot('smile', { size: 30 })}</span>
      <div class="line-chat-col"><span class="line-chat-name">${esc(st.bot?.name || '外接大腦')}</span>${card}</div>
    </div>
  </div>`;
}

function eveningBlock(st) {
  if (oldForEvening()) {
    return `<div class="line-menu line-evening"><h4 class="line-menu-title">睡前收尾</h4>
      <p class="gs-warn" role="status">要用睡前收尾，先把 Apps Script 換成第 ${TIDY_VERSION} 版：照上面「Google 日曆」裡「更新 Apps Script」的步驟換成新的程式碼。</p></div>`;
  }
  const cfg = eveningConfig(st.evening || {});
  return `<div class="line-menu line-evening">
    <h4 class="line-menu-title">睡前收尾</h4>
    <label class="gs-toggle"><input type="checkbox" data-ev-on${cfg.on ? ' checked' : ''}${ui.busy ? ' disabled' : ''}><span>每天晚上把今天還沒做完的傳給我</span></label>
    <div class="field line-mo-time"><label for="line-ev-time">幾點傳</label><input type="time" id="line-ev-time" data-ev-time value="${esc(cfg.time)}" required${ui.busy ? ' disabled' : ''}></div>
    ${oldForSave()
    ? `<p class="hint">把 Apps Script 換成第 ${SAVE_VERSION} 版之後，${weekEndName()}晚上還會附上下週一覽。</p>`
    : `<label class="gs-toggle line-mo-sub"><input type="checkbox" data-ev-week${cfg.week ? ' checked' : ''}${ui.busy ? ' disabled' : ''}><span>${weekEndName()}晚上附上下週一覽：每天有幾件事、生日和重要日子（今天都做完了，下週有事也會傳）</span></label>`}
    <p class="hint">卡片上可以一個一個完成、改日期，或按「全部移到明天」。今天的事都做完了就不傳，不會浪費則數。時間跟每天的訊息一樣，照計劃版的時區（現在是${esc(zoneCity(plannerZone(store.state.settings)))}時間）。</p>
    ${eveningStatus(st.evening)}
    ${evPreview(cfg, st)}
  </div>`;
}

// ---------- 任務提醒 ----------
function remindBlock(st) {
  if (oldForRemind()) {
    return `<div class="line-menu line-remind"><h4 class="line-menu-title">任務提醒</h4>
      <p class="gs-warn" role="status">要在 LINE 收到任務提醒，先把 Apps Script 換成第 ${REMIND_VERSION} 版：照上面「Google 日曆」裡「更新 Apps Script」的步驟換成新的程式碼。</p></div>`;
  }
  const r = st.remind || {};
  const out = [];
  if (r.on && r.trigger === null) out.push('<p class="gs-warn" role="status">還沒允許「在你不在時執行」，所以不會提醒：打開 Apps Script，在上方選 test、按「執行」，允許權限之後，再回來把任務提醒關掉再打開。</p>');
  else if (r.on && r.trigger === false) out.push('<p class="gs-warn" role="status">任務提醒停下來了（Apps Script 裡的觸發條件不見了）：把任務提醒關掉再打開就會重新開始。</p>');
  if (r.on && r.lastAt) out.push(`<p class="hint">上次提醒：${esc(when(r.lastAt))}</p>`);
  if (r.on && r.lastError) out.push(`<p class="gs-warn" role="status">最近一次的問題：${esc(r.lastError)}</p>`);
  return `<div class="line-menu line-remind">
    <h4 class="line-menu-title">任務提醒</h4>
    <label class="gs-toggle"><input type="checkbox" data-rm-on${r.on ? ' checked' : ''}${ui.busy ? ' disabled' : ''}><span>任務的時間快到了，在 LINE 提醒我</span></label>
    <p class="hint">照每個任務自己的「提醒」設定：有時間的任務預設前 10 分鐘；整天的任務要在任務裡選「前一天晚上 9 點」才會提醒；選「不提醒」的不會傳。每 5 分鐘看一次，所以可能晚幾分鐘。卡片上可以直接按「完成」或「10 分鐘後再提醒」。每一則提醒都算在每月的則數裡。時間跟每天的訊息一樣，照計劃版的時區（現在是${esc(zoneCity(plannerZone(store.state.settings)))}時間）。</p>
    ${out.join('')}
  </div>`;
}

let drawing = false;
function ensurePreview() {
  if (drawing || previewFresh()) return;
  drawing = true;
  makePreview().catch(() => {}).finally(() => {
    drawing = false;
    paintNow();
  });
}

// Apps Script 的狀態變了（例如剛換成新版）：重畫，需要的話重新問一次
export function repaintLine() {
  paintNow();
  if (!ui.status && !ui.loading && bridgeOn() && !needsLineUpdate()) refresh();
}

export function lineSection(env) {
  return `<h3 class="sub-title" id="st-line">LINE 機器人</h3><div data-line-body>${body(env)}</div>`;
}

// 記下有沒有配對好、有沒有打開任務提醒（存在設定裡：每台裝置都知道要不要幫你換 LINE 選單的顏色，
// 改了任務的時候要不要通知 Apps Script 重新看一次提醒）
function markLine(st) {
  if (!st || store.state.status !== 'ready') return;
  const s = store.state.settings;
  const on = !!(st.setup && st.paired);
  const patch = {};
  if (s.lineOn !== on) patch.lineOn = on;
  // 舊版的 Apps Script 沒有 remind：不知道就不動
  if (!on || st.remind !== undefined) {
    const remind = on && !!st.remind?.on;
    if (s.lineRemind !== remind) patch.lineRemind = remind;
  }
  if (Object.keys(patch).length) store.saveSettings(patch);
}

async function refresh() {
  if (ui.loading || !bridgeOn() || needsLineUpdate()) return;
  ui.loading = true;
  try {
    ui.status = await bridgeCall('lineStatus', { site: siteUrl() }, { timeout: 30_000 });
    markLine(ui.status);
    ui.error = '';
  } catch (err) {
    if (!ui.status) ui.error = errText(err);
  } finally {
    ui.loading = false;
  }
  paintNow();
}

function startPolling() {
  stopPolling();
  poller = setInterval(() => {
    if (ui.status?.setup && !ui.status.paired && document.visibilityState === 'visible') refresh();
  }, POLL);
}
function stopPolling() {
  clearInterval(poller);
  poller = 0;
}

function credentials(env) {
  const c = env.lineAuth?.();
  if (!c || !c.refreshToken) throw Object.assign(new Error('請先登入'), { code: 'line-firebase' });
  return c;
}

// 設定視窗打開時接上：按鈕、等配對
export function bindLine(form, env) {
  const sec = form.querySelector('[data-line-sec]');
  if (!sec) return () => {};
  let wasPaired = null;
  paintNow = () => {
    const box = sec.querySelector('[data-line-body]');
    if (!box) return;
    if (box.contains(document.activeElement) && document.activeElement.matches('[data-line-token]')) {
      ui.token = document.activeElement.value;
    }
    const html = body(env);
    if (box.dataset.html === html) return;
    const focused = box.contains(document.activeElement) ? document.activeElement.getAttribute('data-line-token') !== null : false;
    box.innerHTML = html;
    box.dataset.html = html;
    if (focused) box.querySelector('[data-line-token]')?.focus({ preventScroll: true });
    if (box.querySelector('.line-menu-frame') && !previewFresh()) ensurePreview();
    const paired = !!ui.status?.paired;
    if (wasPaired === false && paired) toast('LINE 配對好了！可以在下面裝上 LINE 選單');
    wasPaired = ui.status ? paired : wasPaired;
  };
  sec.addEventListener('input', (e) => {
    if (e.target.matches('[data-line-token]')) ui.token = e.target.value;
  });
  // 每天的訊息：改了就記在畫面上，按「儲存」才送到 Apps Script
  sec.addEventListener('change', async (e) => {
    const t = e.target;
    if (t.matches('[data-rm-on]')) {
      // 任務提醒：一改就存
      const on = t.checked;
      if (ui.busy) {
        t.checked = !on; // 上一個動作還沒做完
        return;
      }
      const box = sec.querySelector('[data-line-body]');
      if (box) box.dataset.html = ''; // 沒存成功的話，畫面要回到原本的樣子
      await run(t, async () => {
        try {
          ui.status = await bridgeCall('lineRemind', { remind: { on }, zone: plannerZone(store.state.settings), site: siteUrl() }, { timeout: 30_000 });
        } catch (err) {
          if (err?.code === 'need-trigger-auth') throw new Error('Apps Script 還要一個權限才能提醒你：打開 Apps Script，在上方選 test、按「執行」，允許「在你不在時執行」，再回來打開一次。');
          throw err;
        }
        markLine(ui.status);
        ui.msg = on ? '任務提醒打開了：任務的時間快到時，會在 LINE 提醒你。' : '已經關掉任務提醒。';
        ui.msgTone = '';
      });
      return;
    }
    if (t.matches('[data-ev-on], [data-ev-time], [data-ev-week]')) {
      // 睡前收尾：一改就存
      const cur = eveningConfig(ui.status?.evening || {});
      const next = {
        on: t.matches('[data-ev-on]') ? t.checked : cur.on,
        time: t.matches('[data-ev-time]') && /^\d\d:\d\d$/.test(t.value) ? t.value : cur.time,
        week: t.matches('[data-ev-week]') ? t.checked : cur.week,
      };
      if (ui.busy) {
        if (t.matches('[data-ev-on]')) t.checked = cur.on;
        if (t.matches('[data-ev-week]')) t.checked = cur.week;
        return;
      }
      const box = sec.querySelector('[data-line-body]');
      if (box) box.dataset.html = ''; // 沒存成功的話，畫面要回到原本的樣子
      await run(t, async () => {
        try {
          ui.status = await bridgeCall('lineEvening', { evening: next, zone: plannerZone(store.state.settings), site: siteUrl() }, { timeout: 30_000 });
        } catch (err) {
          if (err?.code === 'need-trigger-auth') throw new Error('Apps Script 還要一個權限才能每天晚上傳：打開 Apps Script，在上方選 test、按「執行」，允許「在你不在時執行」，再回來打開一次。');
          throw err;
        }
        ui.msg = t.matches('[data-ev-week]')
          ? (next.week ? `${weekEndName()}晚上的睡前收尾會附上下週一覽。` : `${weekEndName()}晚上的睡前收尾不附下週一覽了。`)
          : next.on ? `睡前收尾打開了：每天 ${next.time.replace(/^0/, '')} 會把今天還沒做完的傳給你。` : '已經關掉睡前收尾。';
        ui.msgTone = '';
      });
      return;
    }
    if (!t.matches('[data-mo-on], [data-mo-show], [data-mo-weekend], [data-mo-time]')) return;
    const m = moDraft();
    ui.mo = {
      ...m,
      on: t.matches('[data-mo-on]') ? t.checked : m.on,
      time: t.matches('[data-mo-time]') && /^\d\d:\d\d$/.test(t.value) ? t.value : m.time,
      weekendClasses: t.matches('[data-mo-weekend]') ? t.checked : m.weekendClasses,
      show: t.matches('[data-mo-show]') ? { ...m.show, [t.dataset.moShow]: t.checked } : m.show,
    };
    ui.moDirty = true;
    paintNow();
  });
  sec.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches('[data-line-token]')) {
      e.preventDefault();
      setup(env);
    }
  });
  sec.addEventListener('click', async (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.matches('[data-line-setup]')) {
      e.preventDefault();
      setup(env);
    } else if (t.matches('[data-line-retry]')) {
      e.preventDefault();
      ui.error = '';
      paintNow();
      refresh();
    } else if (t.matches('[data-line-copy]')) {
      e.preventDefault();
      const input = sec.querySelector('[data-line-webhook]');
      try {
        await navigator.clipboard.writeText(input.value);
        toast('已複製 Webhook 網址，貼到 LINE Developers');
      } catch {
        input.focus();
        input.select();
        toast('沒辦法自動複製，請自己複製框框裡的網址');
      }
    } else if (t.matches('[data-ev-week-preview]')) {
      e.preventDefault();
      ui.evWeek = !ui.evWeek;
      paintNow();
    } else if (t.matches('[data-line-pair]')) {
      e.preventDefault();
      await run(t, async () => {
        const r = await bridgeCall('linePair', {}, { timeout: 30_000 });
        ui.status = { ...ui.status, pair: r.pair };
      });
    } else if (t.matches('[data-mo-save]')) {
      e.preventDefault();
      await run(t, async () => {
        const morning = { ...moDraft(), zone: plannerZone(store.state.settings) };
        ui.status = await bridgeCall('lineMorning', { morning, site: siteUrl() }, { timeout: 30_000 });
        ui.moDirty = false;
        ui.mo = null;
        ui.msg = morning.on ? `已儲存：每天 ${morning.time.replace(/^0/, '')} 會傳到你的 LINE。` : '已經關掉每天的訊息。';
        ui.msgTone = '';
      });
    } else if (t.matches('[data-mo-test]')) {
      e.preventDefault();
      await run(t, async () => {
        const morning = { ...moDraft(), on: true, zone: plannerZone(store.state.settings) };
        ui.status = await bridgeCall('lineMorningTest', { morning, site: siteUrl() }, { timeout: 60_000 });
        ui.msg = `傳出去了！打開 LINE 看看（試傳的這則也算在每月免費的 200 則裡）。${ui.moDirty ? '畫面上的設定還沒儲存，記得按「儲存」。' : ''}`;
        ui.msgTone = '';
      });
    } else if (t.matches('[data-line-menu]')) {
      e.preventDefault();
      await run(t, async () => {
        ui.status = await installMenu();
        ui.msg = '選單裝好了！打開 LINE 的聊天室，下面就看得到，按最上面的「更多」換到第二頁（沒看到的話，關掉聊天室再打開一次）。';
        ui.msgTone = '';
      });
    } else if (t.matches('[data-line-menu-off]')) {
      e.preventDefault();
      await run(t, async () => {
        ui.status = await bridgeCall('lineMenuOff', { site: siteUrl() }, { timeout: 30_000 });
        ui.msg = '已經拿掉選單了。';
        ui.msgTone = '';
      });
    } else if (t.matches('[data-line-off]')) {
      e.preventDefault();
      const ok = await confirmDialog('Apps Script 會忘掉 LINE 的通行證，機器人就不會再回你了。要再用的話重新連接就好。', { title: '中斷 LINE 機器人？', confirmLabel: '中斷', danger: true });
      if (!ok) return;
      await run(t, async () => {
        await bridgeCall('lineReset', {}, { timeout: 30_000 });
        ui.status = { setup: false, paired: false };
        markLine(ui.status);
        ui.token = '';
        toast('已中斷 LINE 機器人。LINE Developers 裡的 Webhook 也可以關掉');
      });
    }
  });
  paintNow();
  refresh();
  startPolling();
  return () => {
    stopPolling();
    paintNow = () => {};
    // 關掉設定視窗：沒存的每天的訊息就不要了（按「儲存設定」的話，上面已經先存了）
    ui.mo = null;
    ui.moDirty = false;
  };
}

// 設定視窗按「儲存設定」時，每天的訊息改了還沒按自己的「儲存」，就一起存
export async function saveLinePending() {
  if (!ui.moDirty || !ui.mo || ui.busy || !bridgeOn()) return;
  const morning = { ...ui.mo, zone: plannerZone(store.state.settings) };
  try {
    ui.status = await bridgeCall('lineMorning', { morning, site: siteUrl() }, { timeout: 30_000 });
    ui.moDirty = false;
    ui.mo = null;
    toast(morning.on ? `每天的訊息也存好了：每天 ${morning.time.replace(/^0/, '')} 傳到 LINE` : '每天的訊息也存好了：已經關掉');
  } catch (err) {
    toast(`每天的訊息沒有存到：${errText(err)}`, { tone: 'error' });
  }
}

// ---------- 換了主題，LINE 的選單也自動換顏色；時區變了，每天的訊息和任務提醒也跟著換 ----------
// 有用 LINE 機器人的話才會去問 Apps Script；這台裝置記得上次對過的結果，沒變就不會再問
// （Apps Script 換了新版、網站換了網址，也會再對一次：新版的要知道網站在哪裡，卡片才有主題橫幅）
const SYNC_KEY = 'planner.line.synced';
let syncTimer = 0;
let syncBusy = false;
const syncWant = () => {
  const s = store.state.settings;
  return `${store.state.user?.uid || ''}|${s.gsUrl || ''}|${menuKey(s)}|${plannerZone(s)}|v${externalState().version || 0}|${siteUrl()}`;
};
function readSynced() {
  try {
    return localStorage.getItem(SYNC_KEY) || '';
  } catch {
    return '';
  }
}
function writeSynced(v) {
  try {
    localStorage.setItem(SYNC_KEY, v);
  } catch { /* 無痕模式：下次再對一次 */ }
}

export function startLineSync() {
  let last = '';
  let tasksSeen = null;
  let tasksSig = '';
  const kick = (delay) => {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(syncLine, delay);
  };
  store.subscribe(() => {
    if (store.state.status !== 'ready') return;
    // 任務改了（新增、改時間、做完、刪掉）：有打開任務提醒的話，通知 Apps Script 重新看一次
    if (store.state.tasks !== tasksSeen) {
      tasksSeen = store.state.tasks;
      const sig = remindSig(tasksSeen);
      if (tasksSig && sig !== tasksSig && store.state.settings.lineRemind) {
        clearTimeout(remindTimer);
        remindTimer = setTimeout(pingRemind, 20_000); // 連續改好幾個：改完 20 秒後一起通知一次
      }
      tasksSig = sig;
    }
    const want = syncWant();
    if (want === last) return;
    kick(last ? 4000 : 8000); // 換了主題：等 4 秒（可能還在挑）；剛打開網站：等 8 秒
    last = want;
  });
  onExternalChange(() => {
    if (store.state.status === 'ready' && readSynced() !== syncWant()) kick(8000);
  });
}

// 跟提醒有關的欄位（只有這些變了才需要通知）
const remindSig = (tasks) => (tasks || []).map((t) => [t.id, t.title, t.date, t.time, t.duration, t.remind, t.repeat, t.repeatDays, t.repeatUntil, t.status, t.doneOn ? Object.keys(t.doneOn).length : 0].join('|')).join('\n');
let remindTimer = 0;
async function pingRemind() {
  if (!bridgeOn() || !store.state.settings.lineRemind) return;
  const v = externalState().version;
  if (!v || v < REMIND_VERSION) return;
  try {
    await bridgeCall('lineRemindRefresh', { site: siteUrl() }, { timeout: 30_000 });
  } catch { /* 沒通知到也沒關係：Apps Script 30 分鐘內也會自己重新看 */ }
}

async function syncLine() {
  if (syncBusy) {
    syncTimer = setTimeout(syncLine, 5000); // 上一次還在換：等它換完再對一次
    return;
  }
  if (!bridgeOn() || store.state.status !== 'ready' || !store.state.settings.lineOn) return; // 沒有用 LINE 機器人：不用問
  const v = externalState().version;
  if (!v || v < MORNING_VERSION) return; // 舊版的 Apps Script 不記得選單是哪個主題
  const want = syncWant();
  if (readSynced() === want) return;
  syncBusy = true;
  let done = false;
  try {
    const s = store.state.settings;
    let st = await bridgeCall('lineStatus', { site: siteUrl() }, { timeout: 30_000 });
    markLine(st);
    if (st.setup && st.paired) {
      const look = menuKey(s);
      // 舊版的 Apps Script（第 6 版）只能裝一頁的選單：先不動，等換成第 7 版
      if (v >= REMIND_VERSION && st.menu && (st.menuKey !== look || st.menuPages !== 2)) {
        const before = String(st.menuKey || '');
        const pages = st.menuPages;
        st = await installMenu();
        // 主題沒變、只是圖改了（例如縮小）：說更新好了就好
        const sameTheme = before.split('|').slice(0, 2).join('|') === lookKey(s);
        toast(pages !== 2 ? 'LINE 的選單換成兩頁的了：按最上面的「更多」換頁' : sameTheme ? 'LINE 的選單更新好了：圖變小了，換頁會快一點' : before ? 'LINE 的選單也換成新主題的顏色了' : 'LINE 的選單更新好了，顏色跟你的主題一樣');
      }
      const zone = plannerZone(s);
      if (st.morning?.on && st.morning.zone !== zone) {
        st = await bridgeCall('lineMorning', { morning: { ...morningConfig(st.morning), zone }, site: siteUrl() }, { timeout: 30_000 });
      }
      if (st.evening?.on && st.evening.zone !== zone) {
        st = await bridgeCall('lineEvening', { evening: eveningConfig(st.evening), zone, site: siteUrl() }, { timeout: 30_000 });
      }
      if (st.remind?.on && st.remind.zone !== zone) {
        st = await bridgeCall('lineRemind', { remind: { on: true }, zone, site: siteUrl() }, { timeout: 30_000 });
      }
      ui.status = st;
      paintNow();
    }
    writeSynced(want);
    done = true;
  } catch { /* 連不上 Apps Script：下次打開或換主題時再試 */ } finally {
    syncBusy = false;
  }
  // 換的時候主題又變了：再對一次
  if (done && syncWant() !== want) syncTimer = setTimeout(syncLine, 4000);
}

async function run(btn, fn) {
  if (ui.busy) return;
  ui.busy = true;
  ui.msg = '';
  btn.disabled = true;
  try {
    await fn();
  } catch (err) {
    ui.msg = errText(err);
    ui.msgTone = 'error';
  } finally {
    ui.busy = false;
    btn.disabled = false;
    paintNow();
  }
}

async function setup(env) {
  if (ui.busy) return;
  const first = !ui.status?.setup;
  const token = ui.token.trim();
  if (first && !token) {
    ui.msg = '先貼上 LINE 的 Channel access token';
    ui.msgTone = 'error';
    paintNow();
    return;
  }
  ui.busy = true;
  ui.msg = '';
  paintNow();
  try {
    const payload = { firebase: credentials(env) };
    if (token) payload.token = token;
    ui.status = await bridgeCall('lineSetup', payload, { timeout: 60_000 });
    markLine(ui.status);
    ui.token = '';
    ui.msg = first ? '' : '重新連接好了';
    ui.msgTone = '';
  } catch (err) {
    ui.msg = errText(err);
    ui.msgTone = 'error';
  } finally {
    ui.busy = false;
    paintNow();
  }
}
