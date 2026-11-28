// 設定 →「LINE 機器人」：連接你自己的 LINE 官方帳號（免費），在 LINE 傳訊息就能新增、查詢計劃版的資料。
// 真正收訊息、回訊息的是你的 Apps Script（js/gas-code.js 的 LINE 那一段），這裡只負責一步一步設定。
// LINE 的通行證只存在 Apps Script 裡，不會存進計劃版的資料或備份。
import { esc } from './utils.js';
import { icon, toast, confirmDialog } from './ui.js';
import { store } from './store.js';
import { bridgeOn, bridgeCall, externalState } from './gsync.js';
import { HELP } from './linebot.js';
import { menuImage, makePreview, previewFresh, previewUrl } from './linemenu.js';

export const LINE_VERSION = 4;
export const MENU_VERSION = 5; // 六格選單、一題一題問
const POLL = 4000; // 等配對的時候，多久問一次 Apps Script

const ui = { status: null, loading: false, error: '', busy: false, msg: '', msgTone: '', token: '' };
let poller = 0;
let paintNow = () => {};

const MESSAGES = {
  'line-token': 'LINE 的通行證不對：請到 LINE Developers 重新複製「Channel access token」。',
  'line-firebase': '連不上計劃版的資料。請重新整理網頁、重新登入之後再試一次。',
  'bad-action': 'Apps Script 還是舊版的：請照「Google 日曆」裡「更新 Apps Script」的步驟換成新的程式碼。',
  'bad-image': '選單的圖做不出來，請重新整理網頁再試一次。',
  'line-menu': 'LINE 沒有接受這個選單，請再試一次。',
};
const errText = (err) => MESSAGES[err?.code] || err?.message || String(err);
const oldForMenu = () => {
  const v = externalState().version;
  return !!v && v < MENU_VERSION;
};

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
    return `<p class="gs-warn" role="status">Apps Script 要換成第 ${LINE_VERSION} 版才能用 LINE 機器人：照上面「Google 日曆」裡「更新 Apps Script」的步驟換成新的程式碼，按 test 執行時，允許「連接外部服務」的權限（給 LINE 機器人用）。</p>`;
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
    ${st.lastError ? `<p class="gs-warn" role="status">最近一次出了問題：${esc(st.lastError)}。按「重新連接」通常就好了。</p>` : ''}
    ${menuBlock(st)}
    ${msgLine()}
    <details class="line-help"><summary>可以傳什麼給它？</summary><pre class="line-help-text">${esc(HELP)}</pre></details>
    <div class="btn-row">
      ${addFriendUrl(bot) ? `<a class="btn small ghost" href="${esc(addFriendUrl(bot))}" target="_blank" rel="noopener">${icon('external')}在 LINE 打開</a>` : ''}
      <button type="button" class="btn small" data-line-setup>${icon('repeat')}重新連接</button>
      <button type="button" class="btn small ghost danger-text" data-line-off>中斷 LINE 機器人</button>
    </div>`;
}

// 聊天室下面的六格選單：照現在的主題顏色畫好，按一下就裝上
function menuBlock(st) {
  if (oldForMenu()) {
    return `<div class="line-menu"><h4 class="line-menu-title">LINE 選單</h4>
      <p class="gs-warn" role="status">要裝六格選單，先把 Apps Script 換成第 ${MENU_VERSION} 版：照上面「Google 日曆」裡「更新 Apps Script」的步驟換成新的程式碼。</p></div>`;
  }
  const img = previewFresh() ? previewUrl() : '';
  return `<div class="line-menu">
    <h4 class="line-menu-title">LINE 選單</h4>
    <p class="hint">聊天室下面的六格按鈕：今天行程、明天行程、記帳、新增行程、新增／完成任務、購物清單。顏色跟你現在的主題一樣，換了主題再按一次「更新」就會跟著換。</p>
    <div class="line-menu-frame">${img ? `<img class="line-menu-preview" src="${img}" alt="LINE 選單的樣子">` : '<p class="hint">正在畫選單…</p>'}</div>
    <div class="btn-row">
      <button type="button" class="btn small primary" data-line-menu${ui.busy ? ' disabled' : ''}>${icon('upload')}${st.menu ? '更新 LINE 選單' : '裝上 LINE 選單'}</button>
      ${st.menu ? `<button type="button" class="btn small ghost" data-line-menu-off${ui.busy ? ' disabled' : ''}>拿掉選單</button>` : ''}
    </div>
    ${st.menu && st.menuAt ? `<p class="hint">已經裝上了（${esc(when(st.menuAt))}）。</p>` : ''}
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

async function refresh() {
  if (ui.loading || !bridgeOn() || needsLineUpdate()) return;
  ui.loading = true;
  try {
    ui.status = await bridgeCall('lineStatus', {}, { timeout: 30_000 });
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
    if (wasPaired === false && paired) toast('LINE 配對好了！可以在下面裝上六格選單');
    wasPaired = ui.status ? paired : wasPaired;
  };
  sec.addEventListener('input', (e) => {
    if (e.target.matches('[data-line-token]')) ui.token = e.target.value;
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
    } else if (t.matches('[data-line-pair]')) {
      e.preventDefault();
      await run(t, async () => {
        const r = await bridgeCall('linePair', {}, { timeout: 30_000 });
        ui.status = { ...ui.status, pair: r.pair };
      });
    } else if (t.matches('[data-line-menu]')) {
      e.preventDefault();
      await run(t, async () => {
        const image = await menuImage();
        ui.status = await bridgeCall('lineMenu', { image }, { timeout: 90_000 });
        ui.msg = '選單裝好了！打開 LINE 的聊天室，下面就看得到（沒看到的話，關掉聊天室再打開一次）。';
        ui.msgTone = '';
      });
    } else if (t.matches('[data-line-menu-off]')) {
      e.preventDefault();
      await run(t, async () => {
        ui.status = await bridgeCall('lineMenuOff', {}, { timeout: 30_000 });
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
  };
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
