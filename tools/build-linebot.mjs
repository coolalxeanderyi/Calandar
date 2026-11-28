// 把 LINE 機器人的大腦（js/linebot.js 和它用到的網站程式）打包成一段可以放進 Apps Script 的程式，
// 存成 js/linebot-bundle.js。改了 linebot.js、任務／記帳／購物的解析或資料格式之後，要重新跑一次：
//   npm install esbuild（裝在任何資料夾都可以），然後在那個資料夾執行
//   node <計劃版的資料夾>/tools/build-linebot.mjs
// 打包好的程式會跟著「Apps Script 程式碼」一起被複製（js/gas-code.js）。
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(path.join(process.cwd(), 'noop.js'));
const { build } = require('esbuild');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const out = await build({
  entryPoints: [path.join(root, 'js/linebot.js')],
  bundle: true,
  format: 'iife',
  globalName: 'PlannerBot',
  target: 'es2019',
  minify: true,
  charset: 'utf8',
  legalComments: 'none',
  write: false,
});
const code = out.outputFiles[0].text.trim();
writeFileSync(
  path.join(root, 'js/linebot-bundle.js'),
  `// 自動產生（tools/build-linebot.mjs），不要手動改：LINE 機器人的大腦，會放進 Apps Script 的程式碼裡。\nexport const BOT_SOURCE = ${JSON.stringify(code)};\n`,
);
console.log(`js/linebot-bundle.js：${(code.length / 1024).toFixed(1)} KB`);
