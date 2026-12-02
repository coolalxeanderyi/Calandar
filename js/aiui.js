// 設定 → AI 助理：兩種用法，都用你自己的 Apps Script（第 12 版起）
//   Claude 語音助理：Claude（聊天、語音模式、iPhone 的 CarPlay）透過「連接器」讀寫你的計劃版。
//     Claude 的連接器不跟著轉址，Apps Script 的回應一定會轉址，所以中間放一個免費的轉接站（Cloudflare Worker）。
//   LINE 小幫手：LINE 機器人看不懂的句子，交給 Cloudflare 每天免費的 AI。
// 連接器的網址（裡面有密碼）、Cloudflare 的通行證都只存在 Apps Script，不存進計劃版的資料，也不會進備份。
import { store } from './store.js';
import { esc } from './utils.js';
import { icon, toast, confirmDialog } from './ui.js';
import { bridgeOn, bridgeCall, externalState } from './gsync.js';
import { relayCode, relayUrlOf, connectorUrl } from './mcprelay.js';
import { ASSISTANT_TOOLS } from './assistant.js';

export const ASSIST_VERSION = 12; // Claude 連接器、LINE 的 AI 小幫手

const ui = {
  status: null, // { mcp, ai }（Apps Script 回的）
  loading: false,
  error: '',
  busy: false,
  msg: '',
  msgTone: '',
  where: '', // 訊息顯示在哪一塊：mcp、ai
  relay: '', // 正在輸入的轉接站網址
  newRelay: false, // 已經設定好了，想換一個轉接站
  account: '',
  token: '',
  editAi: false, // 已經打開了，想換通行證
  ask: '',
  answer: '',
};
let paintNow = () => {};

const MESSAGES = {
  timeout: 'Apps Script 太久沒回應，等一下再試一次。',
  network: '連不到 Apps Script：檢查一下網路。',
  'mcp-firebase': '連不上你的計劃版資料（登入過期了）：重新整理這一頁、確定有登入，再按一次。',
  'mcp-relay': '轉接站的網址要是 https:// 開頭。',
  'ai-firebase': '連不上你的計劃版資料（登入過期了）：重新整理這一頁、確定有登入，再按一次。',
  'ai-account': 'Cloudflare 的帳戶 ID 不對：要是 32 個英文字母和數字，在「Workers AI」→「使用 REST API」那一頁下面。',
  'ai-token': 'Cloudflare 的 API 權杖不對，或沒有 Workers AI 的權限：用「Workers AI」範本重新建立一個。',
  'ai-quota': () => `今天免費的 AI 額度用完了，${resetAt()} 之後再試一次。`,
  'ai-failed': 'Cloudflare 的 AI 這次沒有回應，等一下再試一次。',
  'ai-off': 'LINE 小幫手還沒打開。',
  'bad-action': `Apps Script 還是舊版：照上面「Google 日曆」裡「更新 Apps Script」的步驟換成第 ${ASSIST_VERSION} 版的程式碼。`,
};
const errText = (err) => {
  const m = MESSAGES[err?.code];
  return (typeof m === 'function' ? m() : m) || err?.message || String(err);
};
// Cloudflare 免費的額度每天 UTC 0 點（台灣早上 8 點）重算：換成這台裝置的時間
function resetAt() {
  const now = new Date();
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  const same = d.toDateString() === now.toDateString();
  return `${same ? '今天' : '明天'} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
}
const toolTitle = (name) => ASSISTANT_TOOLS.find((t) => t.name === name)?.title || '';

export const needsAssistUpdate = () => {
  const v = externalState().version;
  return !!v && v < ASSIST_VERSION;
};

function when(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const today = d.toDateString() === new Date().toDateString();
  const hm = `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
  return today ? `今天 ${hm}` : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

function msgLine(where) {
  return ui.msg && ui.where === where
    ? `<p class="hint${ui.msgTone === 'error' ? ' is-error' : ''}" role="status">${esc(ui.msg).replace(/\n/g, '<br>')}</p>`
    : '<p class="hint" role="status" aria-live="polite"></p>';
}

// ---------- 畫面 ----------
function body(env) {
  if (!env.lineAuth) return '<p class="hint">要用雲端帳號登入（不是試用模式）才能用 AI 助理：它讀寫的是你雲端上的計劃版。</p>';
  if (!bridgeOn()) return '<p class="hint">先在上面連接「Google 日曆」（Apps Script）。AI 助理用的是同一個 Apps Script。</p>';
  if (needsAssistUpdate()) {
    return `<p class="gs-warn" role="status">Apps Script 要換成第 ${ASSIST_VERSION} 版才能用 AI 助理：照上面「Google 日曆」裡「更新 Apps Script」的步驟換成新的程式碼（不用允許新的權限）。</p>`;
  }
  const ext = externalState();
  if (!ext.hasInfo) return `<p class="hint" role="status">${ext.infoError ? '連不上 Apps Script：先看上面「Google 日曆」的說明。' : '正在問 Apps Script…'}</p>`;
  const st = ui.status;
  if (!st) {
    return `<p class="hint" role="status">${ui.error ? esc(ui.error) : '正在問 Apps Script…'}</p>${ui.error ? '<div class="btn-row"><button type="button" class="btn small" data-ai-retry>再試一次</button></div>' : ''}`;
  }
  return `<p class="settings-text">兩種用法，都免費，都會讀寫你的計劃版（任務、行程、課表、記帳、購物清單、生日）：</p>
    <ul class="ai-ways">
      <li><b>Claude 語音助理</b>：在 Claude App 用講的，iPhone 開車時接 CarPlay 也能聊。</li>
      <li><b>LINE 小幫手</b>：在 LINE 打一句話，機器人看不懂的就交給 AI。</li>
    </ul>
    <details class="ai-cf"${st.mcp?.relay || st.ai?.on ? '' : ' open'}>
      <summary>先準備：免費的 Cloudflare 帳號（兩種用法都要）</summary>
      <p class="hint">打開 <a href="https://dash.cloudflare.com/sign-up" target="_blank" rel="noopener">Cloudflare 註冊頁</a>，用 email 註冊（免費方案，不用信用卡），收驗證信後登入。下面的步驟會寫中文和英文的按鈕名稱，看到哪一個都可以。</p>
    </details>
    <div class="ai-part" data-ai-mcp>${mcpPart(st.mcp || {})}</div>
    <div class="ai-part" data-ai-line>${aiPart(st.ai || {})}</div>`;
}

function mcpPart(m) {
  const head = '<h4 class="ai-title">🎙️ Claude 語音助理</h4>';
  if (!m.on) {
    return `${head}
      <p class="settings-text">在 Claude 裡問「我明天有什麼事？」「這個月吃東西花多少？」，或說「提醒我星期五買牛奶」，Claude 會去你的計劃版查、幫你記。用的是你自己的 Claude 方案，不用另外付錢。</p>
      <div class="btn-row"><button type="button" class="btn primary" data-mcp-on${ui.busy ? ' disabled' : ''}>開始設定</button></div>
      ${msgLine('mcp')}`;
  }
  const s = store.state.settings;
  if (!m.relay || ui.newRelay) {
    let code = '';
    try {
      code = relayCode(s.gsUrl);
    } catch {
      code = '';
    }
    return `${head}
      <p class="hint">Claude 的連接器不能直接連到 Apps Script（Apps Script 的回應會先轉到別的網址，Claude 不跟著過去），所以中間要放一個免費的「轉接站」。它只負責轉話，不存任何密碼。</p>
      <ol class="gs-steps ai-steps">
        <li><span class="gs-step-title">建立轉接站</span>
          <p>在 Cloudflare 左邊選「Workers 和 Pages」（Workers &amp; Pages）→「建立應用程式」（Create application）→ 選 Hello World（Start with Hello World! 或 Create Worker），名稱打 <code>planner-claude</code>，按「部署」（Deploy）。</p></li>
        <li><span class="gs-step-title">貼上轉接站的程式</span>
          <p>部署好之後按「編輯程式碼」（Edit code），把裡面的程式全部刪掉，貼上這段，再按右上角的「部署」（Deploy）：</p>
          <div class="btn-row"><button type="button" class="btn" data-relay-copy${code ? '' : ' disabled'}>${icon('copy')}複製轉接站的程式碼</button></div>
          ${code ? '' : '<p class="hint is-error">Apps Script 的網址看起來不對，先到上面「Google 日曆」重新連接。</p>'}</li>
        <li><span class="gs-step-title">把轉接站的網址貼回來</span>
          <p>部署好之後，上面會有一個網址，像 <code>https://planner-claude.你的名字.workers.dev</code>，複製貼在這裡：</p>
          <div class="gs-connect">
            <input type="url" inputmode="url" autocomplete="off" spellcheck="false" data-relay-url value="${esc(ui.relay)}" aria-label="轉接站的網址" placeholder="https://planner-claude.….workers.dev">
            <button type="button" class="btn primary" data-relay-save${ui.busy ? ' disabled' : ''}>${ui.busy && ui.where === 'mcp' ? '測試中…' : '測試並儲存'}</button>
          </div>
          ${msgLine('mcp')}</li>
      </ol>
      <div class="btn-row">${m.relay ? `<button type="button" class="btn small ghost" data-relay-keep${ui.busy ? ' disabled' : ''}>不換了</button>` : `<button type="button" class="btn small ghost" data-mcp-off${ui.busy ? ' disabled' : ''}>取消設定</button>`}</div>`;
  }
  const url = connectorUrl(m.relay, m.mcpKey);
  return `${head}
    <p class="settings-text gs-on">${icon('check')}轉接站可以用了</p>
    <ol class="gs-steps ai-steps">
      <li><span class="gs-step-title">加到 Claude（用電腦比較好操作）</span>
        <p>這是你的連接器網址（裡面有密碼，不要給別人）：</p>
        <div class="gs-connect"><input type="text" readonly data-connector-url value="${esc(url)}" aria-label="連接器網址"><button type="button" class="btn" data-connector-copy>${icon('copy')}複製</button></div>
        <p>打開 <a href="https://claude.ai/" target="_blank" rel="noopener">claude.ai</a> →「自訂」（Customize）→「連接器」（Connectors）→「＋」→「新增自訂連接器」（Add custom connector；有的版本是「新增」→「自訂」→「網頁」），名稱打「外接大腦」，網址貼上，按「新增」（Add）。</p></li>
      <li><span class="gs-step-title">先在家裡試一次</span>
        <p>手機打開 Claude App，開新的對話，按輸入框的「＋」確認「外接大腦」有打開，問「我明天有什麼事？」。第一次用的時候 Claude 會問能不能用「外接大腦」：選允許（有「一律允許」就選它），開車時才不用按。</p></li>
      <li><span class="gs-step-title">開車時用講的</span>
        <p>按輸入框旁邊的聲波圖示就是語音模式。iPhone 接上 CarPlay 之後，在車上的螢幕點開 Claude 就能直接聊。</p>
        <p class="hint">要它聽、說中文：Claude 的「設定」→「語音」（有的版本在「一般」或「功能」裡面）→「語言」選中文。</p></li>
    </ol>
    <p class="hint">${m.lastAt ? `Claude 今天用了 ${m.callsToday || 0} 次，最後一次是 ${esc(when(m.lastAt))}${toolTitle(m.lastTool) ? `（${esc(toolTitle(m.lastTool))}）` : ''}。` : 'Claude 還沒有用過。'}${m.lastError ? `<br><span class="is-error">上次出錯：${esc(m.lastError)}</span>` : ''}</p>
    ${msgLine('mcp')}
    <div class="btn-row">
      <button type="button" class="btn small" data-relay-test${ui.busy ? ' disabled' : ''}>測試連線</button>
      <button type="button" class="btn small" data-mcp-rotate${ui.busy ? ' disabled' : ''}>換新網址</button>
      <button type="button" class="btn small ghost" data-relay-change${ui.busy ? ' disabled' : ''}>換轉接站</button>
      <button type="button" class="btn small ghost" data-mcp-off${ui.busy ? ' disabled' : ''}>關掉</button>
    </div>`;
}

function aiPart(a) {
  const head = '<h4 class="ai-title">💬 LINE 小幫手</h4>';
  const lineOn = !!store.state.settings.lineOn;
  const intro = `<p class="settings-text">在 LINE 打「這週哪天晚上比較空？」「下週三下午幫我約牙醫，前一天提醒我」，機器人會交給 AI 去查、去排。一般的指令（選單、「記帳 午餐 120」、「明天下午3點 家教課」）照舊，不經過 AI。${lineOn ? '' : '（要先在上面設定好 LINE 機器人；沒有的話，也可以在這裡「問問看」。）'}</p>`;
  if (!a.on || ui.editAi) {
    return `${head}${intro}
      <ol class="gs-steps ai-steps">
        <li><span class="gs-step-title">建立 AI 用的權杖</span>
          <p>在 Cloudflare 左邊選「AI」→「Workers AI」，按「使用 REST API」（Use REST API）→「建立 Workers AI API 權杖」（Create a Workers AI API Token）→「建立 API 權杖」（Create API Token），把權杖複製貼在這裡：</p>
          <input type="password" autocomplete="off" spellcheck="false" data-ai-token value="${esc(ui.token)}" aria-label="Cloudflare 的 API 權杖" placeholder="${a.on ? '不換就留空' : '貼上 API 權杖'}"></li>
        <li><span class="gs-step-title">帳戶 ID</span>
          <p>同一頁下面有「帳戶 ID」（Account ID），複製貼在這裡：</p>
          <div class="gs-connect">
            <input type="text" autocomplete="off" spellcheck="false" data-ai-account value="${esc(ui.account)}" aria-label="Cloudflare 的帳戶 ID" placeholder="${a.on ? '不換就留空' : '32 個英文字母和數字'}">
            <button type="button" class="btn primary" data-ai-save${ui.busy ? ' disabled' : ''}>${ui.busy && ui.where === 'ai' ? '測試中…' : '儲存並測試'}</button>
          </div>
          ${msgLine('ai')}
          <p class="hint">權杖只會存在你的 Apps Script 裡，不會存進計劃版的資料。Cloudflare 說不會拿你的內容去訓練 AI。</p></li>
      </ol>
      ${a.on ? '<div class="btn-row"><button type="button" class="btn small ghost" data-ai-cancel>不換了</button></div>' : ''}`;
  }
  const model = /glm/i.test(a.model || '') ? 'GLM-4.7-Flash' : /gemma/i.test(a.model || '') ? 'Gemma 4' : a.model;
  return `${head}
    <p class="settings-text gs-on">${icon('check')}打開了（用 ${esc(model)}，Cloudflare 帳戶 ${esc(a.account || '')}）</p>
    ${intro}
    <p class="hint">開頭打「小幫手」的話一定會交給 AI。每天有免費的額度，用完了會在每天 ${resetAt().split(' ')[1]} 重新計算。${a.lastAt ? `今天問了 ${a.callsToday || 0} 次，最後一次是 ${esc(when(a.lastAt))}。` : ''}${a.lastError ? `<br><span class="is-error">上次出錯：${esc(a.lastError)}</span>` : ''}</p>
    <div class="ai-ask">
      <label class="label" for="ai-ask">問問看（跟在 LINE 問一樣，會真的改你的計劃版）</label>
      <div class="gs-connect">
        <input type="text" id="ai-ask" data-ai-ask value="${esc(ui.ask)}" placeholder="例如：這週哪天晚上比較空？" maxlength="300">
        <button type="button" class="btn" data-ai-send${ui.busy ? ' disabled' : ''}>${ui.busy && ui.where === 'ai' ? '想一下…' : '問'}</button>
      </div>
      ${ui.answer ? `<div class="ai-answer" data-ai-answer>${esc(ui.answer).replace(/\n/g, '<br>')}</div>` : ''}
    </div>
    ${msgLine('ai')}
    <div class="btn-row">
      <button type="button" class="btn small" data-ai-edit${ui.busy ? ' disabled' : ''}>換權杖</button>
      <button type="button" class="btn small ghost" data-ai-off${ui.busy ? ' disabled' : ''}>關掉</button>
    </div>`;
}

export function aiSection(env) {
  return `<h3 class="sub-title" id="st-ai">AI 助理</h3><div data-ai-body>${body(env)}</div>`;
}

// ---------- 跟 Apps Script 要狀態、做事 ----------
const canAsk = () => bridgeOn() && externalState().hasInfo && !needsAssistUpdate();
async function refresh() {
  if (ui.loading || !canAsk()) return;
  ui.loading = true;
  try {
    ui.status = await bridgeCall('assistStatus', {}, { timeout: 30_000 });
    ui.error = '';
  } catch (err) {
    if (!ui.status) ui.error = errText(err);
  } finally {
    ui.loading = false;
    paintNow();
  }
}

export function repaintAi() {
  paintNow();
  if (!ui.status && !ui.loading && !ui.error && canAsk()) refresh();
}

async function run(btn, where, fn) {
  if (ui.busy) return;
  ui.busy = true;
  ui.where = where;
  ui.msg = '';
  if (btn) btn.disabled = true;
  paintNow();
  try {
    await fn();
  } catch (err) {
    ui.msg = errText(err);
    ui.msgTone = 'error';
  } finally {
    ui.busy = false;
    if (btn) btn.disabled = false;
    paintNow();
  }
}
const say = (where, msg, tone = '') => {
  ui.where = where;
  ui.msg = msg;
  ui.msgTone = tone;
};

function credentials(env) {
  const c = env.lineAuth?.();
  if (!c || !c.refreshToken) throw Object.assign(new Error('請先登入'), { code: 'mcp-firebase' });
  return c;
}

async function copy(text, label) {
  try {
    await navigator.clipboard.writeText(text);
    toast(`${label}複製好了`);
  } catch {
    toast('沒辦法自動複製：請手動選取複製', { tone: 'error' });
  }
}

// 從計劃版直接打轉接站：ping 一下（轉接站會轉給 Apps Script）
async function pingRelay(relay, key) {
  const url = connectorUrl(relay, key);
  if (!url) throw new Error('轉接站的網址要是 https:// 開頭，像 https://planner-claude.你的名字.workers.dev');
  let res;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30_000);
  try {
    res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }), credentials: 'omit', cache: 'no-store', signal: ctrl.signal });
  } catch {
    throw new Error('連不到轉接站：確認網址對、程式碼有貼上並按了「部署」。');
  } finally {
    clearTimeout(timer);
  }
  const data = await res.json().catch(() => null);
  if (data && data.result) return true;
  if (data?.error?.message) throw new Error(`轉接站有回應，但 Apps Script 說：${data.error.message}`);
  throw new Error(`轉接站的回應看不懂（${res.status}）：確認貼上的是轉接站的程式碼，不是 Hello World。`);
}

export function bindAi(form, env) {
  const sec = form.querySelector('[data-ai-sec]');
  if (!sec) return () => {};
  const keep = ['[data-relay-url]', '[data-ai-token]', '[data-ai-account]', '[data-ai-ask]'];
  paintNow = () => {
    const box = sec.querySelector('[data-ai-body]');
    if (!box) return;
    const html = body(env);
    if (box.dataset.html === html) return;
    const active = document.activeElement;
    const focusSel = box.contains(active) ? keep.find((sel) => active.matches(sel)) : '';
    box.innerHTML = html;
    box.dataset.html = html;
    if (focusSel) box.querySelector(focusSel)?.focus({ preventScroll: true });
  };
  sec.addEventListener('input', (e) => {
    const t = e.target;
    if (t.matches('[data-relay-url]')) ui.relay = t.value;
    else if (t.matches('[data-ai-token]')) ui.token = t.value;
    else if (t.matches('[data-ai-account]')) ui.account = t.value;
    else if (t.matches('[data-ai-ask]')) ui.ask = t.value;
  });
  sec.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing) return;
    const t = e.target;
    const btn = t.matches('[data-relay-url]') ? '[data-relay-save]' : t.matches('[data-ai-account], [data-ai-token]') ? '[data-ai-save]' : t.matches('[data-ai-ask]') ? '[data-ai-send]' : '';
    if (!btn) return;
    e.preventDefault(); // 不要送出整個設定表單
    sec.querySelector(btn)?.click();
  });
  sec.addEventListener('click', async (e) => {
    const t = e.target.closest('button');
    if (!t || !sec.contains(t)) return;
    const st = ui.status || {};
    if (t.matches('[data-ai-retry]')) {
      ui.error = '';
      refresh();
    } else if (t.matches('[data-mcp-on]')) {
      await run(t, 'mcp', async () => {
        const mcp = await bridgeCall('mcpSetup', { firebase: credentials(env) }, { timeout: 60_000 });
        ui.status = { ...st, mcp };
      });
    } else if (t.matches('[data-relay-copy]')) {
      try {
        await copy(relayCode(store.state.settings.gsUrl), '轉接站的程式碼');
      } catch (err) {
        toast(err.message, { tone: 'error' });
      }
    } else if (t.matches('[data-relay-save]')) {
      // Cloudflare 有些地方只顯示「名字.帳號.workers.dev」：沒打 https:// 就幫忙補上
      const raw = ui.relay.trim();
      const relay = relayUrlOf(!raw || /^[a-z][\w+.-]*:/i.test(raw) ? raw : `https://${raw}`);
      await run(t, 'mcp', async () => {
        if (!relay) throw new Error('轉接站的網址要是 https:// 開頭，像 https://planner-claude.你的名字.workers.dev');
        await pingRelay(relay, st.mcp?.mcpKey);
        const mcp = await bridgeCall('mcpSetup', { firebase: credentials(env), relay }, { timeout: 60_000 });
        ui.status = { ...st, mcp };
        ui.relay = '';
        ui.newRelay = false;
        toast('轉接站可以用了');
      });
    } else if (t.matches('[data-relay-test]')) {
      await run(t, 'mcp', async () => {
        await pingRelay(st.mcp?.relay, st.mcp?.mcpKey);
        say('mcp', '連線正常：Claude → 轉接站 → 你的 Apps Script 都通。');
      });
    } else if (t.matches('[data-relay-change]')) {
      ui.relay = '';
      ui.newRelay = true;
      say('mcp', '照下面的步驟建立新的轉接站，貼上它的網址，按「測試並儲存」。');
      paintNow();
    } else if (t.matches('[data-relay-keep]')) {
      ui.newRelay = false;
      ui.relay = '';
      ui.msg = '';
      paintNow();
    } else if (t.matches('[data-connector-copy]')) {
      copy(connectorUrl(st.mcp?.relay, st.mcp?.mcpKey), '連接器網址');
    } else if (t.matches('[data-mcp-rotate]')) {
      const ok = await confirmDialog('舊的網址會馬上不能用。換好之後，要到 Claude 的「連接器」把外接大腦刪掉，用新的網址重新加一次。', { title: '換一個新的連接器網址？', confirmLabel: '換新網址' });
      if (!ok) return;
      await run(t, 'mcp', async () => {
        const mcp = await bridgeCall('mcpSetup', { firebase: credentials(env), rotate: true }, { timeout: 60_000 });
        ui.status = { ...st, mcp };
        say('mcp', '換好了：到 Claude 的連接器，用新的網址重新加一次。');
      });
    } else if (t.matches('[data-mcp-off]')) {
      const ok = await confirmDialog('連接器的網址會馬上不能用，Claude 就讀不到你的計劃版了。Cloudflare 上的轉接站可以留著，也可以到 Cloudflare 刪掉。', { title: '關掉 Claude 語音助理？', confirmLabel: '關掉', danger: true });
      if (!ok) return;
      await run(t, 'mcp', async () => {
        const mcp = await bridgeCall('mcpOff', {}, { timeout: 30_000 });
        ui.status = { ...st, mcp };
        say('mcp', '已經關掉。記得也到 Claude 的「連接器」把外接大腦刪掉。');
      });
    } else if (t.matches('[data-ai-save]')) {
      await run(t, 'ai', async () => {
        const account = ui.account.trim();
        const token = ui.token.trim();
        const on = !!st.ai?.on;
        if (!token && !on) throw new Error('先貼上 Cloudflare 的 API 權杖（第 1 步）');
        if (account ? !/^[0-9a-f]{32}$/i.test(account) : !on) throw Object.assign(new Error(MESSAGES['ai-account']), { code: 'ai-account' });
        if (on && !token && !account) throw new Error('沒有要換的：貼上新的權杖或帳戶 ID，或按「不換了」。');
        const ai = await bridgeCall('aiSetup', { account, token, firebase: credentials(env) }, { timeout: 60_000 });
        ui.status = { ...st, ai };
        ui.token = '';
        ui.account = '';
        ui.editAi = false;
        say('ai', 'LINE 小幫手打開了！在 LINE 打「這週哪天晚上比較空？」試試看，或在下面問問看。');
      });
    } else if (t.matches('[data-ai-edit]')) {
      ui.editAi = true;
      ui.msg = '';
      paintNow();
    } else if (t.matches('[data-ai-cancel]')) {
      ui.editAi = false;
      ui.token = '';
      paintNow();
    } else if (t.matches('[data-ai-send]')) {
      const q = ui.ask.trim();
      if (!q) return;
      await run(t, 'ai', async () => {
        ui.answer = '';
        let r;
        try {
          r = await bridgeCall('aiAsk', { text: q, zone: store.state.settings.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone }, { timeout: 90_000 });
        } catch (err) {
          // AI 那邊的問題（額度用完、忙線）：Apps Script 已經寫好要怎麼說
          if (/^ai-/.test(err?.code || '') && err.detail && err.detail !== err.code) throw new Error(err.detail);
          throw err;
        }
        ui.answer = r.text || '（沒有回答）';
        if (r.changed) say('ai', '有改到你的計劃版，畫面上已經更新了。');
        else if (r.confirm) say('ai', '要刪除的話，請在網站上自己刪，或在 LINE 問它（LINE 會給你確認的按鈕）。');
        ui.status = { ...st, ai: await bridgeCall('aiStatus', {}, { timeout: 30_000 }) };
      });
    } else if (t.matches('[data-ai-off]')) {
      const ok = await confirmDialog('Cloudflare 的權杖會從 Apps Script 拿掉。LINE 機器人看不懂的句子，會照舊當成一件任務。', { title: '關掉 LINE 小幫手？', confirmLabel: '關掉', danger: true });
      if (!ok) return;
      await run(t, 'ai', async () => {
        const ai = await bridgeCall('aiOff', {}, { timeout: 30_000 });
        ui.status = { ...st, ai };
        ui.answer = '';
        say('ai', '已經關掉 LINE 小幫手。');
      });
    }
  });
  paintNow();
  refresh(); // 每次打開設定都重新問一次（今天用了幾次、有沒有出錯）
  return () => {
    paintNow = () => {};
    // 關掉設定視窗：輸入到一半的權杖不要留著
    ui.token = '';
    ui.msg = '';
    ui.answer = '';
    ui.newRelay = false;
    ui.editAi = false;
  };
}
