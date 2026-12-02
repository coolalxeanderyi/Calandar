// Claude 連接器的「轉接站」：一小段 Cloudflare Worker 的程式（免費方案就夠用）。
// 為什麼需要：Apps Script 的回應一定會先轉址到另一個網址（script.googleusercontent.com），
// 但 Claude 的連接器（MCP）不跟著轉址，所以中間要有一站幫忙把結果拿回來，直接交給 Claude。
// 轉接站不存任何密碼：網址最後面那一段就是連接器的密碼，原封不動交給 Apps Script 檢查。
// 網站在「設定 → Claude 語音助理」產生這段程式（把你的 Apps Script 網址填進去），你貼到 Cloudflare 就好。

export const RELAY_VERSION = 1;

// Cloudflare Worker 的網址：https://名字.帳號.workers.dev（也接受自己的網域，但一定要 https）
export function relayUrlOf(raw) {
  let u;
  try {
    u = new URL(String(raw || '').trim());
  } catch {
    return '';
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash) return '';
  return `${u.origin}`;
}

// 給 Claude 的連接器網址：轉接站的網址 + / + 連接器的密碼
export const connectorUrl = (relay, key) => (relayUrlOf(relay) && /^\w{20,64}$/.test(key || '') ? `${relayUrlOf(relay)}/${key}` : '');

export function relayCode(execUrl) {
  if (!/^https:\/\/script\.google\.com\/(?:a\/macros\/[\w.-]+|macros)\/s\/[\w-]+\/exec$/.test(execUrl || '')) throw new Error('Apps Script 的網址不對');
  return `// 外接大腦：Claude 連接器的轉接站（Cloudflare Worker，第 ${RELAY_VERSION} 版）
// Claude 打這個網址 → 轉接站轉給你的 Apps Script → 把結果交回給 Claude。
// 為什麼要轉接：Apps Script 的回應一定會先轉址到另一個網址，Claude 的連接器不跟著轉址。
// 這裡不存任何密碼：網址最後面那一段就是連接器的密碼，原封不動交給 Apps Script 檢查。
const APPS_SCRIPT = ${JSON.stringify(execUrl)};

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version, Authorization',
};

function text(body, status, extra) {
  return new Response(body, { status, headers: { ...CORS, 'Content-Type': 'text/plain; charset=utf-8', ...(extra || {}) } });
}

function rpcError(message) {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32603, message } }), {
    status: 502,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  });
}

export default {
  async fetch(request) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    const key = new URL(request.url).pathname.split('/').filter(Boolean)[0] || '';
    if (!/^[A-Za-z0-9]{20,64}$/.test(key)) return text('這是外接大腦的連接器轉接站。', 404);
    // Claude 只用 POST；用瀏覽器打開（GET）的話說明一下（405 也告訴 MCP 客戶端：這裡沒有另外的推播通道）
    if (request.method !== 'POST') return text('外接大腦的連接器：把這個網址加到 Claude 的「連接器」就能用。', 405, { Allow: 'POST' });
    let res;
    try {
      res = await fetch(APPS_SCRIPT + '?mcp=' + encodeURIComponent(key), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: await request.text(),
        redirect: 'follow',
      });
    } catch (err) {
      return rpcError('轉接站連不到你的 Apps Script，等一下再試一次。');
    }
    const body = (await res.text()).trim();
    // 只有通知（沒有要回的）：MCP 規定回 202
    if (!body) return new Response(null, { status: 202, headers: CORS });
    if (!res.ok || !(body.startsWith('{') || body.startsWith('['))) {
      return rpcError('你的 Apps Script 沒有正常回應（' + res.status + '）：到計劃版「設定 → Claude 語音助理」看看。');
    }
    return new Response(body, { status: 200, headers: { ...CORS, 'Content-Type': 'application/json' } });
  },
};
`;
}
