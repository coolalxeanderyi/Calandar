// 給 Claude 用的「連接器」（MCP）：工具的名稱、說明和參數。
// 你在 Claude（網頁、手機、語音模式、CarPlay）裡問「我明天有什麼事」，Claude 會用這些工具讀你的計劃版，
// 或幫你新增任務、記帳、加購物清單。實際讀寫的程式在 linebot.js（makeBot 裡的 runTool），
// 跟 LINE 機器人用同一套資料處理；在 Apps Script 裡執行（js/gas-code.js 的 mcp_）。
// 這個檔案也會被打包進 Apps Script，所以不能用到瀏覽器才有的東西。

export const ASSISTANT_INSTRUCTIONS = [
  '這是使用者自己的計劃版「外接大腦」：任務、行程、Google 日曆、課表、記帳、購物清單、朋友的生日和喜好、重要日子、目標。',
  '使用者問到自己的安排、空檔、花費、要買什麼、誰快生日、某件事什麼時候做過，先用這裡的工具查，不要用猜的。',
  '今天幾號、星期幾、現在幾點，以 get_today 回傳的 now 為準（計劃版的時區）；「明天」「下週三」這種說法，先換算成 YYYY-MM-DD 再用。',
  '要新增或修改的資訊不清楚（例如沒說哪一天），先問一句；刪除之前一定要先問使用者確定。改錯了可以用 undo_last_change 取消最後一個改動。',
  '回答用繁體中文。語音對話時說得簡短自然，像朋友在旁邊提醒，不要念出 id 或欄位名稱。',
].join('\n');

const DATE = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' };
const TIME = { type: 'string', pattern: '^(\\d{2}:\\d{2})?$' };
const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const EDIT = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const REMIND = {
  type: 'string',
  enum: ['default', 'none', 'at_time', '5', '10', '30', '60', 'day_before'],
  description: '提醒（要打開 LINE 的任務提醒才會收到）：default＝照預設（有時間的前 10 分鐘、整天的不提醒）、none＝不提醒、at_time＝準時、5／10／30／60＝前幾分鐘、day_before＝前一天（整天的是前一天晚上 9 點）',
};
const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const tool = (name, title, description, inputSchema, annotations) => ({ name, title, description, inputSchema, annotations: { title, ...annotations } });

export const ASSISTANT_TOOLS = [
  tool('get_today', '看今天（或某一天）',
    '某一天的總覽：現在幾點、那天星期幾、國定假日、課表的課、Google 日曆的行程、任務（重複的也算）。看今天的話，還有逾期沒做完的、沒有日期的待辦有幾件、天氣、快到的生日和重要日子、今天和這個月花了多少、購物清單還要買什麼。不給 date 就是今天。使用者問「今天／明天有什麼事」「我現在要幹嘛」時先用這個。',
    obj({ date: { ...DATE, description: '哪一天（YYYY-MM-DD）；不給就是今天' } }), READ),
  tool('get_schedule', '看一段時間的行程',
    '從 from 到 to（最多 31 天）每一天的課、Google 日曆的行程、任務（重複的也算）、國定假日。用來回答「這週有什麼事」「哪天比較空」「下週三下午有沒有空」。',
    obj({ from: { ...DATE, description: '第一天（YYYY-MM-DD）' }, to: { ...DATE, description: '最後一天（YYYY-MM-DD）' } }, ['from', 'to']), READ),
  tool('list_tasks', '看任務清單',
    'which：open＝所有還沒做完的（逾期、今天、之後、沒有日期的待辦）；overdue＝逾期還沒做完的；no_date＝沒有日期的待辦；repeating＝重複的任務（每天、每週…）；done＝最近完成的。',
    obj({
      which: { type: 'string', enum: ['open', 'overdue', 'no_date', 'repeating', 'done'], description: '要看哪一種，預設 open' },
      limit: { type: 'integer', minimum: 1, maximum: 100, description: '最多幾件，預設 40' },
    }), READ),
  tool('search', '搜尋',
    '在任務（做完的也算）、記帳、購物清單、課表、朋友、重要日子、目標裡，找名稱或備註有這幾個字的。用來回答「上次剪頭髮是什麼時候」「我記過哪些跟牙醫有關的事」。',
    obj({ query: { type: 'string', minLength: 1, description: '要找的字，越短越容易找到，例如「牙醫」' } }, ['query']), READ),
  tool('get_money', '看記帳',
    '某段時間的支出、收入、結餘、每個分類各花多少、每一筆明細（新的在前）。給 month（YYYY-MM）或 from／to；都不給就是這個月。category 只看某個分類（用名字，例如「餐飲」）；type 只看支出（out）或收入（in）。看整個月時，有設預算就會說還剩多少。',
    obj({
      month: { type: 'string', pattern: '^\\d{4}-\\d{2}$', description: '哪個月（YYYY-MM）' },
      from: { ...DATE, description: '從哪天（YYYY-MM-DD）' },
      to: { ...DATE, description: '到哪天（YYYY-MM-DD）' },
      category: { type: 'string', description: '分類名稱，例如「餐飲」「交通」' },
      type: { type: 'string', enum: ['out', 'in'], description: 'out＝支出、in＝收入' },
    }), READ),
  tool('get_shopping_list', '看購物清單',
    '購物清單上還沒買的東西（數量、店、分類、備註）。include_bought 為 true 時，也列出最近買好的。',
    obj({ include_bought: { type: 'boolean', description: '要不要也列出最近買好的' } }), READ),
  tool('get_people', '看朋友和重要日子',
    '朋友的生日（下次生日是哪天、還有幾天、滿幾歲）、喜歡和不喜歡的東西、群組、備註；還有重要日子（倒數日、紀念日、從哪天開始算的）。給 name 只看名字或標題有這幾個字的。',
    obj({ name: { type: 'string', description: '朋友的名字或重要日子的標題（可以只打一部分）' } }), READ),
  tool('get_goals', '看目標',
    '目標的進度（連到目標的任務做完幾件）、期限、還沒做完的任務。include_done 為 true 時也列出完成或暫停的目標。',
    obj({ include_done: { type: 'boolean', description: '要不要也列出完成、暫停的目標' } }), READ),
  tool('get_timetable', '看課表',
    '一週的課表：每堂課是星期幾、幾點到幾點、教室、老師、從哪天到哪天。問某一天有什麼課，用 get_today 或 get_schedule。',
    obj({}), READ),
  tool('add_task', '新增任務或行程',
    '新增一件任務（有時間的就是行程）。不給 date＝放進沒有日期的待辦；有 time 才有時間，duration_minutes 是多久（預設 60）。tags 是標籤名字，沒有的會自動建立。',
    obj({
      title: { type: 'string', minLength: 1, description: '要做的事，例如「看牙醫」' },
      date: { ...DATE, description: '哪一天（YYYY-MM-DD）；不給＝沒有日期' },
      time: { ...TIME, description: '幾點開始（HH:MM，24 小時制）；不給＝整天' },
      duration_minutes: { type: 'integer', minimum: 5, maximum: 1440, description: '多久（分鐘），預設 60' },
      remind: REMIND,
      priority: { type: 'string', enum: ['high', 'normal'], description: 'high＝重要' },
      notes: { type: 'string', description: '備註' },
      tags: { type: 'array', items: { type: 'string' }, maxItems: 5, description: '標籤名字，例如 ["工作"]' },
    }, ['title']), WRITE),
  tool('update_task', '修改任務',
    '改一件任務的名稱、日期、時間、多久、提醒、重要、備註（只給要改的）。date 給空字串＝改成沒有日期（待辦）；time 給空字串＝改成整天。重複的任務不能改日期和時間（請使用者到計劃版上改）。id 從 get_today、get_schedule、list_tasks、search 拿。',
    obj({
      id: { type: 'string', minLength: 1, description: '任務的 id' },
      title: { type: 'string', minLength: 1, description: '新的名稱' },
      date: { type: 'string', pattern: '^(\\d{4}-\\d{2}-\\d{2})?$', description: '新的日期（YYYY-MM-DD）；空字串＝沒有日期' },
      time: { ...TIME, description: '新的時間（HH:MM）；空字串＝整天' },
      duration_minutes: { type: 'integer', minimum: 5, maximum: 1440, description: '多久（分鐘）' },
      remind: REMIND,
      priority: { type: 'string', enum: ['high', 'normal'], description: 'high＝重要、normal＝一般' },
      notes: { type: 'string', description: '新的備註（會取代原本的）' },
    }, ['id']), EDIT),
  tool('complete_task', '完成任務',
    '把任務打勾（done 給 false＝取消打勾）。重複的任務要給 date：哪一天的那一次（預設今天）。',
    obj({
      id: { type: 'string', minLength: 1, description: '任務的 id' },
      date: { ...DATE, description: '重複的任務：哪一天的那一次（預設今天）' },
      done: { type: 'boolean', description: '預設 true；false＝取消打勾' },
    }, ['id']), EDIT),
  tool('delete_task', '刪除任務',
    '刪掉一件任務（重複的任務會整串刪掉）。刪之前一定要先問使用者確定。刪錯了一小時內可以用 undo_last_change 拿回來。',
    obj({ id: { type: 'string', minLength: 1, description: '任務的 id' } }, ['id']),
    { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false }),
  tool('add_expense', '記帳',
    '記一筆支出或收入。amount 是金額；title 是項目（例如「午餐」）；type：out 支出（預設）、in 收入；category 是分類名字（不給就照項目自動猜）；date 不給＝今天。',
    obj({
      amount: { type: 'number', exclusiveMinimum: 0, description: '金額' },
      title: { type: 'string', description: '項目，例如「午餐」「家教費」' },
      type: { type: 'string', enum: ['out', 'in'], description: 'out＝支出（預設）、in＝收入' },
      category: { type: 'string', description: '分類名字，例如「餐飲」；不給就自動猜' },
      date: { ...DATE, description: '哪一天（YYYY-MM-DD）；不給＝今天' },
    }, ['amount']), WRITE),
  tool('add_shopping_items', '加進購物清單',
    'items 每一樣東西一個字串，可以寫數量、價錢、店家和備註，例如「牛奶 x2」「衛生紙 #全聯」「優格（要無糖的）」。',
    obj({ items: { type: 'array', items: { type: 'string', minLength: 1 }, minItems: 1, maxItems: 20, description: '要買的東西' } }, ['items']), WRITE),
  tool('mark_bought', '買好了',
    '把購物清單上的一樣東西打勾（bought 給 false＝改回還沒買）。id 從 get_shopping_list 拿。',
    obj({ id: { type: 'string', minLength: 1, description: '購物清單上那樣東西的 id' }, bought: { type: 'boolean', description: '預設 true' } }, ['id']), EDIT),
  tool('undo_last_change', '復原上一個改動',
    '取消最後一個改動（一小時內；在這裡或 LINE 機器人做的都算，只能取消最後一個）。',
    obj({}), { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false }),
];

export const ASSISTANT_TOOL_NAMES = ASSISTANT_TOOLS.map((t) => t.name);
