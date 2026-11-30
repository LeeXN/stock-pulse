const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');

function baseSandbox(extra = {}) {
  return {
    console: { log() {}, warn() {}, error() {} },
    Intl, Date, Math, Number, String, Set, Map, Object, Array, RegExp, JSON,
    parseFloat, parseInt, isNaN, TextDecoder, AbortSignal, setTimeout, setInterval, clearInterval, ...extra
  };
}

function loadScript(relPath, exportExpr, extra = {}) {
  const sandbox = baseSandbox(extra);
  vm.createContext(sandbox);
  vm.runInContext(
    fs.readFileSync(path.join(ROOT, relPath), 'utf8') + `\nthis.__EXPORT = ${exportExpr};`,
    sandbox
  );
  return { exported: sandbox.__EXPORT, sandbox };
}

test('manifest.json does not request chrome notifications permission', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  assert.ok(!manifest.permissions.includes('notifications'));
});

test('Model requests use HTTPS remotely and permit HTTP on loopback', () => {
  const event = { addListener() {} };
  const chrome = {
    runtime: { onInstalled: event, onStartup: event, onMessage: event, onConnect: event },
    contextMenus: { onClicked: event },
    alarms: { onAlarm: event }
  };
  const { exported: request } = loadScript('js/background.js', '_getLLMRequest', { chrome, URL });
  assert.equal(request('http://127.0.0.1:8081/v1').url, 'http://127.0.0.1:8081/v1/chat/completions');
  assert.throws(() => request('http://api.example.test/v1'), /HTTPS/);
  assert.throws(() => request('https://api.example.test/v1', 'http://proxy.example.test'), /HTTPS/);
  const viaProxy = request('https://api.example.test/v1?tenant=example', 'https://proxy.example.test/?url=');
  assert.equal(viaProxy.displayUrl, 'https://proxy.example.test/');
  assert.equal(new URL(viaProxy.url).searchParams.get('url'), 'https://api.example.test/v1/chat/completions?tenant=example');
});

test('AlertsEngine evaluates change/price rules, daily dedup, and once auto-disable', () => {
  const { exported: AlertsEngine } = loadScript('js/alerts.js', 'AlertsEngine');
  const rules = [
    AlertsEngine.normalizeAlert({ id: 'a1', fullCode: 'SH:600519', code: '600519', name: '贵州茅台', market: 'SH', type: 'change_up', threshold: 3, repeat: 'daily' }),
    AlertsEngine.normalizeAlert({ id: 'a2', fullCode: 'HK:00700', code: '00700', name: '腾讯控股', market: 'HK', type: 'change_down', threshold: -2, repeat: 'once' }),
    AlertsEngine.normalizeAlert({ id: 'a3', fullCode: 'US:NVDA', code: 'NVDA', name: 'NVIDIA', market: 'US', type: 'price_above', threshold: 140, repeat: 'daily' }),
    AlertsEngine.normalizeAlert({ id: 'a4', fullCode: 'US:AAPL', code: 'AAPL', name: 'Apple', market: 'US', type: 'price_below', threshold: 200, enabled: false })
  ];
  const quotes = {
    'SH:600519': { price: 1600, changePercent: 3.5, name: '贵州茅台' },
    'HK:00700': { price: 390, changePercent: -2.4, name: '腾讯控股' },
    'US:NVDA': { price: 135, changePercent: 1.2, name: 'NVIDIA' },
    'US:AAPL': { price: 190, changePercent: -1.0, name: 'Apple' }
  };

  const first = AlertsEngine.evaluate(rules, quotes, '2026-11-28', 1000);
  assert.equal(first.changed, true);
  assert.equal(first.triggered.length, 2);
  assert.equal(first.triggered[0].alertId, 'a1');
  assert.equal(first.triggered[1].alertId, 'a2');
  // 'once' rule is disabled after firing
  const a2After = first.updatedAlerts.find(r => r.id === 'a2');
  assert.equal(a2After.enabled, false);

  // Same day does not re-trigger 'daily' rule
  const sameDay = AlertsEngine.evaluate(first.updatedAlerts, quotes, '2026-11-28', 2000);
  assert.equal(sameDay.triggered.length, 0);
  assert.equal(sameDay.changed, false);

  // Next day re-triggers 'daily' rule but not disabled 'once' rule
  const nextDay = AlertsEngine.evaluate(first.updatedAlerts, quotes, '2026-11-29', 3000);
  assert.equal(nextDay.triggered.length, 1);
  assert.equal(nextDay.triggered[0].alertId, 'a1');
});

test('MarkdownLite escapes HTML safely and renders headings, lists, bold, code, and tables', () => {
  const { exported: MarkdownLite } = loadScript('js/markdown.js', 'MarkdownLite');
  const md = [
    '## 基本面评分: **88** / 100',
    '',
    '- 营收增长 `15%`',
    '- <script>alert(1)</script>',
    '',
    '| 指标 | 数值 |',
    '| --- | --- |',
    '| ROE | 22% |'
  ].join('\n');
  const html = MarkdownLite.render(md);
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('<h2 class="md-h2">基本面评分: <strong>88</strong> / 100</h2>'));
  assert.ok(html.includes('<code>15%</code>'));
  assert.ok(html.includes('<table class="md-table">'));
  assert.ok(html.includes('<td>22%</td>'));
});

test('MarkdownLite makes progress through unfinished and extended code fences', () => {
  const { sandbox } = loadScript('js/markdown.js', 'MarkdownLite');
  sandbox.input = '# \n```c++ extra info\n<example>\n```\n```partial`';
  const html = vm.runInContext('MarkdownLite.render(input)', sandbox, { timeout: 200 });
  assert.match(html, /<p class="md-p"># <\/p>/);
  assert.match(html, /class="lang-c\+\+">&lt;example&gt;/);
  assert.match(html, /<code>partial<\/code>/);
});

test('Portfolio supports dividend, split, account tags, and closed position review summary', async () => {
  let stored = [];
  const DB = {
    async get(key, fallback) { return key === 'portfolio' ? stored : fallback; },
    async set(key, value) { if (key === 'portfolio') stored = value; }
  };
  const { exported: Portfolio } = loadScript('js/portfolio.js', 'Portfolio', { DB });

  // Buy 100 @ 10 (cost 1000) -> 1-to-2 split -> 200 shares @ avg 5 -> dividend 50 (tax 5) -> sell 100 @ 7 (rev 700)
  await Portfolio.addTrades([
    { fullCode: 'SH:600519', code: '600519', name: '茅台', market: 'SH', account: 'A股主账户', direction: 'buy', price: 10, quantity: 100, date: '2025-01-02' },
    { fullCode: 'SH:600519', code: '600519', name: '茅台', market: 'SH', direction: 'split', quantity: 2, date: '2025-02-01' },
    { fullCode: 'SH:600519', code: '600519', name: '茅台', market: 'SH', direction: 'dividend', price: 50, stampTax: 5, date: '2025-03-01' },
    { fullCode: 'SH:600519', code: '600519', name: '茅台', market: 'SH', direction: 'sell', price: 7, quantity: 100, date: '2025-04-01' }
  ]);

  const pos = stored.find(p => p.fullCode === 'SH:600519');
  assert.equal(pos.account, 'A股主账户');
  const calc = Portfolio.calcPosition(pos, 8);
  assert.equal(calc.holdingQty, 100);
  assert.equal(calc.avgCost, 5);
  assert.equal(calc.totalDividend, 45);
  // marketValue 800 + sellRev 700 + div 45 - buyCost 1000 = 545
  assert.equal(calc.pnl, 545);
  assert.equal(calc.isClosed, false);

  // Add a closed winning position and a closed losing position
  await Portfolio.addTrades([
    { fullCode: 'US:NVDA', code: 'NVDA', name: 'NVDA', market: 'US', account: '美股', direction: 'buy', price: 100, quantity: 10, date: '2025-01-10' },
    { fullCode: 'US:NVDA', code: 'NVDA', name: 'NVDA', market: 'US', direction: 'sell', price: 120, quantity: 10, date: '2025-02-10' },
    { fullCode: 'US:TSLA', code: 'TSLA', name: 'TSLA', market: 'US', account: '美股', direction: 'buy', price: 200, quantity: 5, date: '2025-01-12' },
    { fullCode: 'US:TSLA', code: 'TSLA', name: 'TSLA', market: 'US', direction: 'sell', price: 180, quantity: 5, date: '2025-02-12' }
  ]);

  const review = Portfolio.summarizeClosed(stored);
  assert.equal(review.count, 2);
  assert.equal(review.wins, 1);
  assert.equal(review.losses, 1);
  assert.equal(review.winRate, 50);
  assert.equal(review.best.pos.fullCode, 'US:NVDA');
  assert.equal(review.worst.pos.fullCode, 'US:TSLA');

  await Portfolio.setAccount('SH:600519', '长线账户');
  assert.equal(stored.find(p => p.fullCode === 'SH:600519').account, '长线账户');
});

test('Portfolio checks trades in time order and keeps the remaining cost after liquidation', async () => {
  let stored = [];
  const DB = {
    async get() { return stored; },
    async set(_key, value) { stored = value; }
  };
  const { exported: portfolio } = loadScript('js/portfolio.js', 'Portfolio', { DB });
  const buy = { fullCode: 'SH:600519', direction: 'buy', price: 10, quantity: 100, date: '2025-01-02' };
  const sell = { ...buy, direction: 'sell', price: 12, date: '2025-01-03' };
  await portfolio.addTrades([sell, buy]);
  const rebuy = { ...buy, price: 18, date: '2025-02-01' };
  await portfolio.addTrade(rebuy);
  const calc = portfolio.calcPosition(stored[0], 20);
  assert.equal(calc.avgCost, 18);
  assert.equal(calc.realizedPnl, 200);
  assert.equal(calc.unrealizedPnl, 200);
  const count = stored[0].trades.length;
  await assert.rejects(portfolio.addTrade({ ...sell, quantity: 1, date: '2025-01-01' }), /卖出数量超过当前持仓/);
  await assert.rejects(portfolio.deleteTrade(buy.fullCode, stored[0].trades.find(t => t.date === buy.date).id), /卖出数量超过当前持仓/);
  assert.equal(stored[0].trades.length, count);
});

test('Backup validation preserves existing data if a new field is invalid', async () => {
  const writes = [];
  const local = {
    get(key, done) { done({ [key]: { llmApiKey: 'local-only' } }); },
    async set(values) { writes.push(values); }
  };
  const { exported: db } = loadScript('js/storage.js', 'DB', { chrome: { storage: { local } } });
  await assert.rejects(db.importAll('{"watchlist":[],"priceAlerts":null}'), /priceAlerts/);
  assert.equal(writes.length, 0);
  await db.importAll('{"watchlist":[],"settings":{"theme":"light"}}');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].settings.llmApiKey, 'local-only');
  assert.equal(writes[0].settings.theme, 'light');
});

test('ChartManager overlay aligns benchmark index and accounts for dividends & splits', () => {
  const sandbox = baseSandbox();
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/time.js'), 'utf8'), sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/chart.js'), 'utf8') + '\nthis.__Chart = ChartManager;', sandbox);
  const ChartManager = sandbox.__Chart;

  const items = [{
    key: 'SH:600519',
    label: '茅台',
    code: '600519',
    market: 'SH',
    trades: [
      { direction: 'buy', price: 10, quantity: 100, date: '2025-01-02' },
      { direction: 'split', quantity: 2, date: '2025-01-03' },
      { direction: 'dividend', price: 100, date: '2025-01-04' }
    ],
    klineData: [
      { time: '2025-01-01', close: 10 },
      { time: '2025-01-02', close: 10 },
      { time: '2025-01-03', close: 5 },
      { time: '2025-01-04', close: 5.5 }
    ]
  }];
  const benchmark = {
    key: 'INDEX:1.000300',
    label: '沪深300',
    code: '000300',
    color: '#ffb74d',
    klineData: [
      { time: '2025-01-01', close: 4000 },
      { time: '2025-01-02', close: 4040 },
      { time: '2025-01-03', close: 4080 },
      { time: '2025-01-04', close: 4200 }
    ]
  };

  const prepared = ChartManager._prepareOverlayData(items, { mode: 'holding', benchmark });
  assert.equal(prepared.lines.length, 2);
  const stockLine = prepared.lines[0];
  const benchLine = prepared.lines[1];
  // 200 shares * 5.5 + 100 div - 1000 cost = +200 (+20%)
  assert.ok(Math.abs(stockLine.returnPct - 20) < 1e-6);
  assert.equal(benchLine.isBenchmark, true);
  // 4200 / 4000 - 1 = +5%
  assert.ok(Math.abs(benchLine.returnPct - 5) < 1e-6);
});

test('LLM.chatStream streams reasoning and content over port and Skills.preparePrompt includes extraPrompt', async () => {
  const listeners = [];
  const posted = [];
  const fakePort = {
    onMessage: { addListener(fn) { listeners.push(fn); } },
    onDisconnect: { addListener() {} },
    postMessage(msg) {
      posted.push(msg);
      if (msg.type === 'start') {
        setTimeout(() => {
          listeners.forEach(fn => fn({ type: 'reasoning', delta: '思考中' }));
          listeners.forEach(fn => fn({ type: 'chunk', delta: '结论：' }));
          listeners.forEach(fn => fn({ type: 'chunk', delta: '偏多' }));
          listeners.forEach(fn => fn({ type: 'done', usage: { total_tokens: 42 } }));
        }, 5);
      }
    },
    disconnect() {}
  };
  const chrome = {
    runtime: {
      connect() { return fakePort; },
      sendMessage: async () => ({})
    }
  };
  const DB = { async get() { return []; }, async set() {} };
  const sandbox = baseSandbox({ chrome, DB, setTimeout });
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/llm.js'), 'utf8'), sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/skills.js'), 'utf8') + '\nthis.__LLM = LLM; this.__Skills = Skills;', sandbox);

  sandbox.__LLM.init({ llmApiKey: 'k', llmBaseUrl: 'https://example.test/v1', llmModel: 'r1' });
  const prepared = await sandbox.__Skills.preparePrompt(
    'stock-technicals',
    { fullCode: 'SH:600519', code: '600519', name: '贵州茅台', market: 'SH' },
    { quote: { price: 1500, change: 10, changePercent: 0.67 }, kline: [] },
    '重点看成交量'
  );
  assert.ok(prepared.user.includes('重点看成交量'));

  const chunks = [];
  const { promise } = sandbox.__LLM.chatStream(
    { system: prepared.system, user: prepared.user },
    { onChunk: d => chunks.push(d) }
  );
  const res = await promise;
  assert.equal(res.content, '结论：偏多');
  assert.equal(res.reasoning, '思考中');
  assert.deepEqual(chunks, ['结论：', '偏多']);
});
