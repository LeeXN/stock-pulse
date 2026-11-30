/**
 * app.js - 主控制器（行情、持仓、预警、AI 分析与侧边栏）
 */
(async function () {
  'use strict';

  // ===== State =====
  let state = {
    currentStock: null,
    currentPeriod: 'daily',
    currentTab: 'chart',
    chartSource: 'portfolio', // 'market' | 'portfolio' | 'watchlist'
    chartSelections: {},
    chartExtras: { portfolio: [], watchlist: [] },
    _chartSourceSeq: 0,
    _marketRequestSeq: 0,
    marketQuotes: {},
    chartStocks: [],          // stocks shown as chips in chart tab
    watchlist: [],
    portfolio: [],
    stockGroups: [],           // [{id, name}]
    activeGroupFilter: 'all',  // 'all' or group id
    // 排序状态：{ key: 'code'|'name'|'price'|'change'|'volume'|'pnl'|'pnlPercent'|'marketValue', dir: 'asc'|'desc' }
    sort: {
      chart: { key: 'change', dir: 'desc' },
      watchlist: { key: 'change', dir: 'desc' },
      portfolio: { key: 'pnl', dir: 'desc' }
    },
    settings: {
      refreshInterval: 10, theme: 'dark', klineCount: 120,
      timezoneMode: 'exchange', timezone: 'Asia/Shanghai',
      quoteProvider: 'tencent', klineProvider: 'eastmoney',
      llmProvider: 'openai', llmBaseUrl: 'https://api.openai.com/v1',
      llmApiKey: '', llmModel: 'gpt-4o-mini', llmVisionModel: 'gpt-4o-mini',
      llmMaxTokens: 4096,
      corsProxy: '',
      portfolioBaseCurrency: 'CNY',
      privacyMode: false
    },
    indicators: { boll: false, macd: false, kdj: false },
    refreshTimer: null,
    marketTimer: null,
    quotes: {},
    _klineCache: {},          // 缓存最近一次 K 线数据，供指标切换时复用
    _klineCacheByPeriod: {},  // 按标的和周期保存最后一次成功数据，失败时回退
    _historyState: {},
    _chartRequestSeq: 0,
    _loadingChart: false,     // 防止并发 loadChart
    _lastChartKey: '',
    _chartStatus: '',
    _quoteStatus: '',
    _overlayRequestSeq: 0,
    _overlayKlineCache: {},
    overlayMode: 'holding',
    overlayBenchmark: '',
    overlayLines: [],
    _portfolioRequestSeq: 0,
    portfolioView: 'list',      // 'list' | 'closed' | 'overlay'
    activeAccountFilter: null, // null = all, empty string = untagged
    priceAlerts: [],
    alertLogs: [],
    unreadAlertCount: 0,
    aiHistory: [],
    aiSession: null,
    aiStreamAbort: null,
    aiDataRevision: 0,
    batchPortfolioRows: [],
    chartSummaryCollapsed: false,
    marketCollapsed: false,
    chartCollapsed: false
  };

  const OVERLAY_BENCHMARKS = {
    'INDEX:1.000001': { fullCode: 'INDEX:1.000001', code: '000001', label: '上证指数', color: '#ffb74d' },
    'INDEX:1.000300': { fullCode: 'INDEX:1.000300', code: '000300', label: '沪深300', color: '#ffb74d' },
    'INDEX:0.399006': { fullCode: 'INDEX:0.399006', code: '399006', label: '创业板指', color: '#ffb74d' },
    'INDEX:100.HSI':  { fullCode: 'INDEX:100.HSI',  code: 'HSI',    label: '恒生指数', color: '#ffb74d' },
    'INDEX:124.HSTECH': { fullCode: 'INDEX:124.HSTECH', code: 'HSTECH', label: '恒生科技', color: '#ffb74d' },
    'INDEX:100.SPX':  { fullCode: 'INDEX:100.SPX',  code: 'SPX',    label: '标普500', color: '#ffb74d' },
    'INDEX:100.NDX':  { fullCode: 'INDEX:100.NDX',  code: 'NDX',    label: '纳指100', color: '#ffb74d' },
    'CRYPTO:BTCUSDT': { fullCode: 'CRYPTO:BTCUSDT', code: 'BTC',    label: 'Bitcoin', color: '#ffb74d' }
  };

  function isPrivacyMode() {
    return !!(state.settings && state.settings.privacyMode);
  }

  function maskAmount(text) {
    return isPrivacyMode() ? '****' : text;
  }

  function applyPrivacyMode() {
    const active = isPrivacyMode();
    document.body.classList.toggle('privacy-mode', active);
    const btn = document.getElementById('privacyBtn');
    if (btn) {
      btn.classList.toggle('active', active);
      btn.textContent = active ? '🙈' : '👁';
      btn.setAttribute('aria-pressed', String(active));
      btn.title = active
        ? '隐私脱敏模式已开启（Alt+P 关闭）：已隐藏持仓金额与股数'
        : '隐私脱敏模式（Alt+P）：隐藏持仓金额与股数';
    }
    ChartManager.setTradeMarkerPrivacy?.(active);
  }

  function redrawPrivateAmounts() {
    applyPrivacyMode();
    renderOverlayLegend(state.overlayLines);
    for (const id of ['portfolioList', 'portfolioClosed', 'portfolioSummary']) document.getElementById(id).replaceChildren();
    if (state.currentTab === 'portfolio') renderPortfolio(true);
  }

  async function togglePrivacyMode() {
    state.settings.privacyMode = !isPrivacyMode();
    redrawPrivateAmounts();
    try { await DB.set('settings', state.settings); }
    catch (err) { console.warn('[Privacy] Failed to save setting:', err); }
  }

  // ===== 排序工具 =====
  function sortStocks(stocks, sortState, quotes) {
    const { key, dir } = sortState;
    const mult = dir === 'asc' ? 1 : -1;
    return [...stocks].sort((a, b) => {
      const qa = quotes[a.fullCode] || {};
      const qb = quotes[b.fullCode] || {};
      let va, vb;
      switch (key) {
        case 'code':    va = a.code || ''; vb = b.code || ''; return mult * va.localeCompare(vb);
        case 'name':    va = qa.name || a.name || ''; vb = qb.name || b.name || ''; return mult * va.localeCompare(vb);
        case 'price':   va = qa.price || 0; vb = qb.price || 0; break;
        case 'change':  va = qa.changePercent || 0; vb = qb.changePercent || 0; break;
        case 'volume':  va = qa.volume || 0; vb = qb.volume || 0; break;
        default: return 0;
      }
      return mult * (va - vb);
    });
  }

  function sortPositions(positions, sortState, quotes) {
    const { key, dir } = sortState;
    const mult = dir === 'asc' ? 1 : -1;
    return [...positions].sort((a, b) => {
      const qa = quotes[a.fullCode] || {};
      const qb = quotes[b.fullCode] || {};
      const ca = Portfolio.calcPosition(a, qa.price || 0);
      const cb = Portfolio.calcPosition(b, qb.price || 0);
      let va, vb;
      switch (key) {
        case 'code':       va = a.code || ''; vb = b.code || ''; return mult * va.localeCompare(vb);
        case 'name':       va = a.name || ''; vb = b.name || ''; return mult * va.localeCompare(vb);
        case 'price':      va = qa.price || 0; vb = qb.price || 0; break;
        case 'change':     va = qa.changePercent || 0; vb = qb.changePercent || 0; break;
        case 'pnl':        va = ca.pnl; vb = cb.pnl; break;
        case 'pnlPercent': va = ca.pnlPercent; vb = cb.pnlPercent; break;
        case 'marketValue':va = ca.marketValue; vb = cb.marketValue; break;
        case 'holdingQty': va = ca.holdingQty; vb = cb.holdingQty; break;
        default: return 0;
      }
      return mult * (va - vb);
    });
  }

  function sortIndicator(currentKey, sortState) {
    if (currentKey !== sortState.key) return '';
    return sortState.dir === 'asc' ? ' ▲' : ' ▼';
  }

  function formatPrice(value, market, kind, fallback = '--') {
    const num = Number(value);
    if (!Number.isFinite(num)) return fallback;
    // 指数报价是点位，不能沿用同市场个股的币种和价格精度。
    if (kind === 'index') return `${num.toFixed(2)} 点`;
    const mkt = String(market || '').toUpperCase();
    const currencyByMarket = {
      HK: 'HKD',
      US: 'USD',
      JP: 'JPY',
      KR: 'KRW',
      EU: 'EUR',
      TW: 'TWD',
      IN: 'INR',
      VN: 'VND',
      CRYPTO: 'USD'
    };
    const digits = mkt === 'HK'
      ? 3
      : (mkt === 'CRYPTO' ? (num >= 1000 ? 2 : (num >= 1 ? 4 : 6)) : 2);
    const price = num.toFixed(digits);
    const currency = currencyByMarket[mkt];
    return currency ? `${price} ${currency}` : price;
  }

  function formatChange(value, fallback = '--') {
    const num = Number(value);
    if (!Number.isFinite(num)) return fallback;
    return `${num >= 0 ? '+' : ''}${num.toFixed(2)}%`;
  }

  function formatVolume(value) {
    const num = Number(value);
    if (!Number.isFinite(num) || num <= 0) return '--';
    if (num >= 1e8) return (num / 1e8).toFixed(1) + '亿';
    if (num >= 1e4) return (num / 1e4).toFixed(0) + '万';
    return String(num);
  }

  function formatAmountByCurrency(value, currency, digits = 0, fallback = '--') {
    const num = Number(value);
    if (!Number.isFinite(num)) return fallback;
    const ccy = String(currency || '').toUpperCase();
    return ccy ? `${num.toFixed(digits)} ${ccy}` : num.toFixed(digits);
  }

  function formatSignedAmountByCurrency(value, currency, digits = 0, fallback = '--') {
    const num = Number(value);
    if (!Number.isFinite(num)) return fallback;
    if (num > 0) return `+${formatAmountByCurrency(num, currency, digits, fallback)}`;
    if (num < 0) return `-${formatAmountByCurrency(Math.abs(num), currency, digits, fallback)}`;
    return formatAmountByCurrency(0, currency, digits, fallback);
  }

  function isValidDateInput(value) {
    const text = String(value || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
    if (typeof TimeUtils !== 'undefined') return TimeUtils.normalizeDate(text) === text;
    const match = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return false;
    const date = new Date(Date.UTC(Number(match[1]), Number(match[2]), 0));
    return Number(match[3]) >= 1 && Number(match[3]) <= date.getUTCDate();
  }

  function makeImportDedupeKey(row, fullCode) {
    return [
      'batch', fullCode, row.sourceLine || '', row.direction || '', row.price || '',
      row.quantity || '', row.date || '', row.time || '', row.commission || 0,
      row.stampTax || 0, row.note || ''
    ].map(value => String(value).trim()).join('|');
  }

  function toggleSort(page, key) {
    const s = state.sort[page];
    if (s.key === key) {
      s.dir = s.dir === 'asc' ? 'desc' : 'asc';
    } else {
      s.key = key;
      s.dir = (key === 'code' || key === 'name') ? 'asc' : 'desc';
    }
  }

  // ===== Init =====
  async function init() {
    const stored = await DB.getAll();
    state.watchlist = stored.watchlist || [];
    state.portfolio = stored.portfolio || [];
    state.stockGroups = stored.stockGroups || [];
    state.priceAlerts = stored.priceAlerts || [];
    state.alertLogs = stored.alertLogs || [];
    state.aiHistory = stored.aiHistory || [];
    state.settings = { ...state.settings, ...stored.settings };
    applyPrivacyMode();
    updateAlertsBadge();
    for (const key of ['marketCollapsed', 'chartCollapsed', 'chartSummaryCollapsed']) {
      state[key] = stored.chartLayout?.[key] === true;
    }
    applyChartLayout();
    if (!stored.settings || !Object.prototype.hasOwnProperty.call(stored.settings, 'llmVisionModel')) {
      const preset = LLM.getPreset(state.settings.llmProvider);
      state.settings.llmVisionModel = preset ? (preset.visionModel || '') : '';
      await DB.set('settings', state.settings);
    }
    const changedSettings = {};
    if (typeof MarketAPI !== 'undefined') {
      const rawMarketIndices = state.settings.marketIndices || MarketAPI.DEFAULT_SELECTED;
      const normalizedMarketIndices = MarketAPI.normalizeSecids(rawMarketIndices);
      const oldStr = JSON.stringify(rawMarketIndices);
      const newStr = JSON.stringify(normalizedMarketIndices);
      if (oldStr !== newStr) {
        state.settings.marketIndices = normalizedMarketIndices;
        changedSettings.marketIndices = normalizedMarketIndices;
      }
    }
    const allowedBaseCurrencies = new Set(['CNY', 'HKD', 'USD']);
    const baseCurrency = String(state.settings.portfolioBaseCurrency || 'CNY').toUpperCase();
    if (!allowedBaseCurrencies.has(baseCurrency)) {
      state.settings.portfolioBaseCurrency = 'CNY';
      changedSettings.portfolioBaseCurrency = 'CNY';
    } else if (state.settings.portfolioBaseCurrency !== baseCurrency) {
      state.settings.portfolioBaseCurrency = baseCurrency;
      changedSettings.portfolioBaseCurrency = baseCurrency;
    }
    if (Object.keys(changedSettings).length > 0) {
      await DB.set('settings', state.settings);
    }
    if (stored.settings && stored.settings.indicators) {
      state.indicators = { ...state.indicators, ...stored.settings.indicators };
    }
    state.currentStock = stored.currentStock || null;
    if (state.currentStock?.secid || state.currentStock?.fullCode?.startsWith('INDEX:')) state.chartSource = 'market';

    // 同步指标按钮高亮
    document.querySelectorAll('.ind-btn[data-ind]').forEach(b => {
      b.classList.toggle('active', !!state.indicators[b.dataset.ind]);
    });


    // 初始化 API 提供商
    StockAPI.init(state.settings);
    OCR.init(state.settings);
    LLM.init(state.settings);
    refreshOCRAvailability();

    applyTheme(state.settings.theme);
    bindEvents();
    await rebuildChartChips();
    renderGroupFilterBar();
    listenBackgroundMessages();
    listenStorageChanges();

    ChartManager.init('chartContainer', {
      market: state.currentStock && state.currentStock.market,
      settings: state.settings
    });
    ChartManager.setCrosshairInfoElement('chartCrosshairInfo');
    ChartManager.setLegendElement('chartLegend');
    ChartManager.setHistoryLoader(() => loadMoreHistory());
    if (state.currentStock) {
      showStockInfo(state.currentStock);
      loadChart();
    } else if (state.chartStocks.length > 0) {
      showStockInfo(state.chartStocks[0]);
      loadChart();
    }
    // Batch fetch quotes for summary table
    refreshChartQuotes();

    startAutoRefresh();
    updateMarketTime();
    setInterval(updateMarketTime, 1000);
    // 大盘指数：使用 refreshInterval 设置，默认 10s
    startMarketRefresh();
    refreshMarketBar();
    refreshAlertOnlyQuotes();
  }

  // ===== Tab Switching =====
  function switchTab(tab) {
    state.currentTab = tab;
    document.querySelectorAll('.tab-btn').forEach(b =>
      b.classList.toggle('active', b.dataset.tab === tab));
    document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
    document.getElementById(tab + 'Tab').classList.add('active');

    if (tab === 'watchlist') renderWatchlist();
    if (tab === 'portfolio') renderPortfolio();
    if (tab === 'chart') {
      setTimeout(() => {
        ChartManager.init('chartContainer', {
          market: state.currentStock && state.currentStock.market,
          settings: state.settings
        });
        ChartManager.setCrosshairInfoElement('chartCrosshairInfo');
        ChartManager.setLegendElement('chartLegend');
        if (state.currentStock) loadChart();
      }, 50);
    }
  }

  // ===== Chart Chips (multi-stock) =====
  async function rebuildChartChips() {
    const sourceName = state.chartSource;
    const requestId = ++state._chartSourceSeq;
    const source = sourceName === 'market'
      ? MarketAPI.getChartStocks(state.settings.marketIndices)
      : await DB.get(sourceName, []);
    if (requestId !== state._chartSourceSeq || sourceName !== state.chartSource) return;
    if (sourceName !== 'market') state[sourceName] = source;
    const sourceCodes = new Set(source.map(s => s.fullCode));
    const extras = (state.chartExtras[sourceName] || []).filter(s => !sourceCodes.has(s.fullCode));
    state.chartStocks = [
      ...source.map(s => ({ ...s, fromSource: true })),
      ...extras
    ];
    const selectedCode = state.chartSelections[sourceName] || state.currentStock?.fullCode;
    const selected = state.chartStocks.find(s => s.fullCode === selectedCode) || state.chartStocks[0];
    if (selected && selected.fullCode !== state.currentStock?.fullCode) showStockInfo(selected);
    else if (selected) state.currentStock = selected;
    else clearStockDisplay();
    syncChartControls();
    renderChartChips();
    renderStockSummaryTable();
  }

  function syncChartControls() {
    const market = state.chartSource === 'market';
    if (market && state.currentPeriod === 'realtime') state.currentPeriod = 'daily';
    document.querySelectorAll('.src-btn').forEach(btn => btn.classList.toggle('active', btn.dataset.src === state.chartSource));
    document.querySelectorAll('.period-btn').forEach(btn => {
      btn.disabled = market && btn.dataset.period === 'realtime';
      btn.title = btn.disabled ? '市场分组暂不支持分时' : '';
      btn.classList.toggle('active', btn.dataset.period === state.currentPeriod);
    });
    document.getElementById('chartAddStockBtn').hidden = market;
    if (market) document.getElementById('chartSearchRow').style.display = 'none';
  }

  async function switchChartSource(source, fullCode) {
    if (state.currentStock) state.chartSelections[state.chartSource] = state.currentStock.fullCode;
    if (state.chartSource !== 'market') state.chartExtras[state.chartSource] = state.chartStocks.filter(s => !s.fromSource);
    state.chartSource = source;
    if (fullCode) state.chartSelections[source] = fullCode;
    // 在读取分组数据之前使旧请求失效，避免迟到响应绘制到新的分组。
    clearStockDisplay();
    await rebuildChartChips();
    if (state.chartSource !== source) return;
    if (state.currentStock) loadChart();
    refreshChartQuotes();
  }

  function renderChartChips() {
    const container = document.getElementById('chartChips');
    container.innerHTML = '';
    for (const stock of state.chartStocks) {
      const chip = document.createElement('span');
      const isActive = state.currentStock && state.currentStock.fullCode === stock.fullCode;
      chip.className = 'chip' + (isActive ? ' active' : '');

      const label = document.createElement('span');
      label.textContent = stock.name;
      chip.appendChild(label);

      if (!stock.fromSource) {
        const removeBtn = document.createElement('span');
        removeBtn.className = 'chip-remove';
        removeBtn.setAttribute('data-code', stock.fullCode);
        removeBtn.title = '移除';
        removeBtn.textContent = '×';
        chip.appendChild(removeBtn);
      }

      chip.addEventListener('click', (e) => {
        if (e.target.classList.contains('chip-remove')) {
          removeChartStock(stock.fullCode);
          return;
        }
        showStockInfo(stock);
        loadChart();
        renderChartChips();
      });
      container.appendChild(chip);
    }
  }

  async function addChartStock(stock) {
    if (state.chartSource === 'market') await switchChartSource('watchlist');
    if (state.chartStocks.find(s => s.fullCode === stock.fullCode)) {
      // Already exists, just select it
      showStockInfo(stock);
      loadChart();
      renderChartChips();
      return;
    }
    state.chartStocks.push({
      fullCode: stock.fullCode, code: stock.code,
      name: stock.name, market: stock.market, fromSource: false
    });
    state.chartExtras[state.chartSource] = state.chartStocks.filter(s => !s.fromSource);
    showStockInfo(stock);
    loadChart();
    renderChartChips();
  }

  function removeChartStock(fullCode) {
    const stock = state.chartStocks.find(s => s.fullCode === fullCode);
    if (stock && stock.fromSource) return; // 源股不可删
    state.chartStocks = state.chartStocks.filter(s => s.fullCode !== fullCode);
    state.chartExtras[state.chartSource] = state.chartStocks.filter(s => !s.fromSource);
    if (state.currentStock && state.currentStock.fullCode === fullCode) {
      state.currentStock = state.chartStocks.length > 0 ? state.chartStocks[0] : null;
      if (state.currentStock) {
        showStockInfo(state.currentStock);
        loadChart();
      } else {
        clearStockDisplay();
      }
    }
    renderChartChips();
  }

  // ===== Stock Summary Table (同花顺风格) =====
  async   function renderStockSummaryTable() {
    const container = document.getElementById('stockSummaryTable');
    if (!container) return;
    const stocks = state.chartStocks;
    if (!stocks.length) {
      container.replaceChildren();
      return;
    }
    const s = state.sort.chart;
    const sorted = sortStocks(stocks, s, state.quotes);

    const table = document.createElement('table');
    const thead = document.createElement('thead');
    const headRow = document.createElement('tr');
    const headers = [
      ['code', '代码'],
      ['name', '名称'],
      ['price', '最新价'],
      ['change', '涨跌幅'],
      ['volume', '成交量']
    ];
    headers.forEach(([key, label]) => {
      const th = document.createElement('th');
      th.className = key === 'code' ? 'stock-col-code sortable' : 'sortable';
      th.dataset.sort = key;
      th.textContent = label + sortIndicator(key, s);
      th.addEventListener('click', () => {
        toggleSort('chart', key);
        renderStockSummaryTable();
      });
      th.style.cursor = 'pointer';
      headRow.appendChild(th);
    });
    const sparkHead = document.createElement('th');
    sparkHead.textContent = '30日走势';
    headRow.appendChild(sparkHead);
    thead.appendChild(headRow);
    table.appendChild(thead);

    const tbody = document.createElement('tbody');
    for (const stock of sorted) {
      const q = state.quotes[stock.fullCode] || {};
      const change = q.changePercent || 0;
      const cls = change >= 0 ? 'price-up' : 'price-down';
      const isActive = state.currentStock && state.currentStock.fullCode === stock.fullCode;
      const priceStr = q.price ? formatPrice(q.price, q.market, q.kind) : '--';
      const changeStr = q.price ? formatChange(change) : '--';
      const vol = formatVolume(q.volume);

      const row = document.createElement('tr');
      row.className = isActive ? 'active' : '';
      row.dataset.code = stock.fullCode;
      row.addEventListener('click', () => {
        const code = row.dataset.code;
        const selectedStock = state.chartStocks.find(s => s.fullCode === code);
        if (selectedStock) {
          showStockInfo(selectedStock);
          loadChart();
          renderChartChips();
          renderStockSummaryTable();
        }
      });

      const codeCell = document.createElement('td');
      codeCell.className = 'stock-col-code';
      codeCell.textContent = stock.code;
      row.appendChild(codeCell);

      const nameCell = document.createElement('td');
      nameCell.className = 'stock-col-name';
      nameCell.textContent = q.name || stock.name;
      row.appendChild(nameCell);

      const priceCell = document.createElement('td');
      priceCell.className = cls;
      priceCell.textContent = priceStr;
      row.appendChild(priceCell);

      const changeCell = document.createElement('td');
      changeCell.className = cls;
      changeCell.textContent = changeStr;
      row.appendChild(changeCell);

      const volCell = document.createElement('td');
      volCell.textContent = vol;
      row.appendChild(volCell);

      const sparkCell = document.createElement('td');
      sparkCell.className = 'stock-col-spark';
      sparkCell.id = `spark-${stock.fullCode.replace(/[:.]/g, '_')}`;
      sparkCell.textContent = '--';
      row.appendChild(sparkCell);
      tbody.appendChild(row);
    }
    table.appendChild(tbody);
    const scrollTop = container.scrollTop;
    const scrollLeft = container.scrollLeft;
    container.innerHTML = '';
    container.appendChild(table);
    container.scrollTop = scrollTop;
    container.scrollLeft = scrollLeft;

    loadSparklines(stocks);
  }


  // ===== Sparkline: 并发限流 + 本地缓存 =====
  const SPARKLINE_CACHE_TTL = 60 * 60 * 1000; // 1 hour
  const SPARKLINE_CONCURRENCY = 2;

  async function loadSparklines(stocks) {
    // Load persistent cache from storage
    let persistCache = {};
    try {
      const stored = await DB.get('_sparklineCache');
      if (stored && stored.data && Date.now() - stored.ts < SPARKLINE_CACHE_TTL) {
        persistCache = stored.data;
      }
    } catch (_) {}

    const toFetch = [];
    for (const stock of stocks) {
      const cellId = 'spark-' + stock.fullCode.replace(/[:.]/g, '_');
      const cell = document.getElementById(cellId);
      if (!cell) continue;
      cell.replaceChildren();

      // 1. Try in-memory cache (from klineCache — loaded by loadChart)
      let klines = state._klineCache[stock.fullCode];
      // 2. Try persistent sparkline cache
      if (!klines && persistCache[stock.fullCode]) {
        klines = persistCache[stock.fullCode];
        state._klineCache[stock.fullCode] = klines;
      }
      if (klines && klines.length >= 2) {
        renderSparklineSVG(cell, klines);
      } else {
        toFetch.push({ stock, cell });
      }
    }

    // Fetch missing sparklines with concurrency limit
    let idx = 0;
    const updatedCache = { ...persistCache };
    async function fetchNext() {
      while (idx < toFetch.length) {
        const { stock, cell } = toFetch[idx++];
        try {
          const klines = await StockAPI.getKline(stock.fullCode, 'daily', 30);
          if (klines && klines.length >= 2) {
            state._klineCache[stock.fullCode] = klines;
            updatedCache[stock.fullCode] = klines;
            renderSparklineSVG(cell, klines);
          } else {
            cell.textContent = '';
          }
        } catch (err) {
          cell.textContent = '不可用';
          cell.title = err.message || 'K线请求失败';
        }
        // Small delay between requests to be nice to the API
        await new Promise(r => setTimeout(r, 200));
      }
    }
    // Run N workers in parallel
    const workers = [];
    for (let i = 0; i < SPARKLINE_CONCURRENCY; i++) workers.push(fetchNext());
    await Promise.all(workers);

    // Persist updated cache
    try { await DB.set('_sparklineCache', { data: updatedCache, ts: Date.now() }); } catch (_) {}
  }

  function renderSparklineSVG(cell, klines) {
    const closes = klines.slice(-30).map(k => k.close);
    if (closes.length < 2) { cell.textContent = ''; return; }
    const min = Math.min(...closes);
    const max = Math.max(...closes);
    const range = max - min || 1;
    const w = 60, h = 20;
    const points = closes.map((v, i) => {
      const x = (i / (closes.length - 1)) * w;
      const y = h - ((v - min) / range) * h;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    const isUp = closes[closes.length - 1] >= closes[0];
    const color = isUp ? 'var(--up)' : 'var(--down)';
    cell.innerHTML = `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
      `<polyline points="${points.join(' ')}" fill="none" stroke="${color}" stroke-width="1.5"/>` +
      '</svg>';
  }

  async function buildSparkline(stock) {
    // Legacy wrapper — kept for compatibility
    const cellId = 'spark-' + stock.fullCode.replace(/[:.]/g, '_');
    const cell = document.getElementById(cellId);
    if (!cell) return;
    let klines = state._klineCache[stock.fullCode];
    if (!klines) {
      try {
        klines = await StockAPI.getKline(stock.fullCode, 'daily', 30);
        state._klineCache[stock.fullCode] = klines;
      } catch (err) { cell.textContent = '不可用'; cell.title = err.message || 'K线请求失败'; return; }
    }
    if (!klines || klines.length < 2) { cell.textContent = ''; return; }
    renderSparklineSVG(cell, klines);
  }

  async function refreshChartQuotes() {
    if (!state.chartStocks.length) return;
    const codes = state.chartStocks.map(s => s.fullCode);
    state._quoteStatus = '';
    try {
      const quotes = await StockAPI.getQuotes(codes);
      state.quotes = { ...state.quotes, ...quotes };
      if (state.currentStock && quotes[state.currentStock.fullCode]) {
        updateStockDisplay(quotes[state.currentStock.fullCode]);
      }
      if (Object.keys(quotes).length < codes.length) state._quoteStatus = '部分行情暂不可用';
      for (const stock of state.chartStocks) {
        const q = quotes[stock.fullCode];
        if (q && q.name) stock.name = q.name;
      }
      // Update prices in-place (don't rebuild table — preserves sparklines)
      updateSummaryTablePrices();
      checkPriceAlerts(quotes);
      // Full table rebuild only if table doesn't exist yet
      const container = document.getElementById('stockSummaryTable');
      if (!container || !container.querySelector('table')) {
        renderStockSummaryTable();
      }
    } catch (e) {
      state._quoteStatus = '行情请求失败';
      console.warn('[refreshChartQuotes] failed:', e);
    }
  }

  function updateSummaryTablePrices() {
    const container = document.getElementById('stockSummaryTable');
    if (!container) return;
    for (const stock of state.chartStocks) {
      const q = state.quotes[stock.fullCode] || {};
      const row = container.querySelector(`tr[data-code="${stock.fullCode}"]`);
      if (!row) continue;
      const change = q.changePercent || 0;
      const cls = change >= 0 ? 'price-up' : 'price-down';
      const priceStr = q.price ? formatPrice(q.price, q.market, q.kind) : '--';
      const changeStr = q.price ? formatChange(change) : '--';
      const vol = formatVolume(q.volume);
      const cells = row.querySelectorAll('td');
      if (cells[2]) { cells[2].className = cls; cells[2].textContent = priceStr; }
      if (cells[3]) { cells[3].className = cls; cells[3].textContent = changeStr; }
      if (cells[4]) { cells[4].textContent = vol; }
      // Update name
      if (cells[1] && q.name) cells[1].textContent = q.name;
    }
  }

  // ===== Chart Loading =====
  async function loadChart() {
    if (!state.currentStock) return;
    const currentStock = state.currentStock;
    const period = state.currentPeriod;
    const requestId = ++state._chartRequestSeq;
    state._loadingChart = true;
    updateHistoryButton();
    setChartStatus('正在加载…');
    try {
      // 自动初始化图表（如果尚未创建）
      if (!ChartManager.chart) {
        try { ChartManager.init('chartContainer'); } catch (e) { console.error('[Chart] init failed:', e); }
      }
      if (!ChartManager.chart) {
        document.getElementById('stockName').textContent = '图表初始化失败';
        return;
      }
      const { fullCode } = currentStock;
      ChartManager.setTimeContext(currentStock.market, state.settings);
      const chartKey = `${fullCode}:${period}`;
      const preserveRange = state._lastChartKey === chartKey;

      try {
        if (period === 'realtime') {
          const data = await StockAPI.getRealtime(fullCode);
          if (requestId !== state._chartRequestSeq) return;
          if (!data.points || data.points.length === 0) {
            console.warn('[loadChart] realtime data empty for', fullCode);
            setChartStatus('无分时数据（可能已休市）', true);
          } else {
            setChartStatus('');
          }
          ChartManager.renderRealtime(data, {
            market: currentStock.market,
            settings: state.settings,
            preserveRange
          });
        } else {
          const cacheKey = `${fullCode}:${period}`;
          let klines = [];
          let status = '';
          try {
            const fetched = await StockAPI.getKline(fullCode, period, state.settings.klineCount);
            if (requestId !== state._chartRequestSeq) return;
            if (Array.isArray(fetched) && fetched.length > 0) {
              // 实时报价刷新只覆盖近期数据，保留用户已加载的更早历史。
              klines = mergeKlines(state._klineCacheByPeriod[cacheKey] || [], fetched);
              state._klineCacheByPeriod[cacheKey] = klines;
              if (period === 'daily') state._klineCache[fullCode] = klines;
            } else {
              klines = state._klineCacheByPeriod[cacheKey] || [];
              status = klines.length ? '行情暂不可用，显示上次成功数据' : '暂无K线数据，请重试或稍后再试';
            }
          } catch (err) {
            if (requestId !== state._chartRequestSeq) return;
            console.warn('[loadChart] kline fetch failed:', err);
            klines = state._klineCacheByPeriod[cacheKey] || [];
            status = klines.length ? '行情暂不可用，显示上次成功数据' : `K线加载失败：${err.message || '请求失败'}`;
          }
          const lastTime = klines[klines.length - 1]?.time;
          const dateText = lastTime ? `最近一根 K 线：${lastTime}` : '';
          setChartStatus([status, dateText, currentStock.market === 'CRYPTO' ? '涨跌幅为近24小时' : ''].filter(Boolean).join(' · '), !!status);
          const pos = state.portfolio.find(p => p.fullCode === fullCode);
          const trades = pos ? pos.trades : [];
          ChartManager.renderKline(klines, trades, {
            period,
            boll: state.indicators.boll,
            macd: state.indicators.macd,
            kdj: state.indicators.kdj,
            preserveRange
          });
        }
        state._lastChartKey = chartKey;
        updateHistoryButton();
      } catch (err) {
        if (requestId !== state._chartRequestSeq) return;
        console.error('[loadChart] error:', err);
        setChartStatus(`加载失败：${err.message || '请求失败'}`, true);
      }

      try {
        const quotes = await StockAPI.getQuotes([fullCode]);
        if (requestId !== state._chartRequestSeq) return;
        if (quotes[fullCode]) {
          updateStockDisplay(quotes[fullCode]);
        } else {
          console.warn('[loadChart] no quote data for', fullCode, 'in response:', Object.keys(quotes));
        }
      } catch (err) {
        if (requestId !== state._chartRequestSeq) return;
        console.error('[loadChart] quote fetch error for', fullCode, ':', err.message);
      }
    } finally {
      if (requestId === state._chartRequestSeq) state._loadingChart = false;
    }
  }

  function setChartStatus(text, retry = false) {
    state._chartStatus = text;
    document.getElementById('chartStatusText').textContent = text;
    document.getElementById('chartRetryBtn').hidden = !retry;
  }

  function mergeKlines(previous, fetched) {
    return [...new Map([...previous, ...fetched].map(bar => [bar.time, bar])).values()]
      .sort((a, b) => a.time.localeCompare(b.time));
  }

  function updateHistoryButton() {
    const button = document.getElementById('chartHistoryBtn');
    const key = `${state.currentStock?.fullCode}:${state.currentPeriod}`;
    const history = state._historyState[key] || {};
    button.hidden = state.currentPeriod === 'realtime' || !state._klineCacheByPeriod[key]?.length;
    button.disabled = !!history.loading || !!history.done;
    button.textContent = history.loading ? '正在加载历史…' : history.done ? '已到最早可用数据' : history.error ? '重试加载更早' : '加载更早';
    button.title = history.error || '向历史方向拖动图表也会自动加载；范围取决于数据源';
  }

  async function loadMoreHistory() {
    const stock = state.currentStock;
    const period = state.currentPeriod;
    if (!stock || period === 'realtime' || state._loadingChart) return;
    const key = `${stock.fullCode}:${period}`;
    const cached = state._klineCacheByPeriod[key];
    const history = state._historyState[key] ||= {};
    if (!cached?.length || history.loading || history.done) return;
    const requestId = state._chartRequestSeq;
    history.loading = true;
    history.error = '';
    updateHistoryButton();
    try {
      const count = cached.length + Math.max(240, Number(state.settings.klineCount) || 120);
      const fetched = await StockAPI.getKline(stock.fullCode, period, count);
      if (requestId !== state._chartRequestSeq) return;
      if (!Array.isArray(fetched) || !fetched.length) throw new Error('历史行情暂不可用，请重试');
      const merged = mergeKlines(cached, fetched);
      history.done = merged[0].time === cached[0].time;
      state._klineCacheByPeriod[key] = merged;
      if (period === 'daily') state._klineCache[stock.fullCode] = merged;
      const trades = state.portfolio.find(p => p.fullCode === stock.fullCode)?.trades || [];
      ChartManager.renderKline(merged, trades, { ...state.indicators, period, preserveRange: true });
      setChartStatus(`历史范围：${merged[0].time} ~ ${merged.at(-1).time} · 共 ${merged.length} 根`);
    } catch (err) {
      if (requestId !== state._chartRequestSeq) return;
      history.error = err.message || '历史加载失败，请重试';
    } finally {
      history.loading = false;
      updateHistoryButton();
    }
  }

  function applyChartLayout() {
    document.getElementById('marketSection').classList.toggle('collapsed', state.marketCollapsed);
    document.getElementById('chartTab').classList.toggle('chart-collapsed', state.chartCollapsed);
    document.getElementById('chartDetail').hidden = state.chartCollapsed;
    document.getElementById('stockSummaryTable').style.display = state.chartSummaryCollapsed ? 'none' : '';
    for (const [id, collapsed] of [
      ['toggleMarketBtn', state.marketCollapsed], ['toggleChartBtn', state.chartCollapsed],
      ['toggleSummaryBtn', state.chartSummaryCollapsed]
    ]) {
      const button = document.getElementById(id);
      button.textContent = collapsed ? '展开' : '收起';
      button.setAttribute('aria-expanded', String(!collapsed));
    }
    document.getElementById('toggleMarketBtn').title = state.marketCollapsed ? '展开全球市场' : '收起全球市场，保留一行';
  }

  function updateStockDisplay(q) {
    const baseName = `${q.name || state.currentStock?.name || q.code || ''} (${q.code || state.currentStock?.code || ''})`;
    document.getElementById('stockName').textContent = baseName;
    const priceEl = document.getElementById('stockPrice');
    priceEl.textContent = formatPrice(q.price, q.market, q.kind);
    const sign = q.change >= 0 ? '+' : '';
    const changeEl = document.getElementById('stockChange');
    changeEl.textContent = `${sign}${Number(q.change || 0).toFixed(2)} (${sign}${Number(q.changePercent || 0).toFixed(2)}%)`;
    const cls = (q.change || 0) >= 0 ? 'price-up' : 'price-down';
    priceEl.className = 'stock-price ' + cls;
    changeEl.className = 'stock-change ' + cls;
    document.getElementById('stockVol').textContent = `量:${formatVolume(q.volume)}`;
  }

  function showStockInfo(stock) {
    if (state.currentStock?.fullCode !== stock.fullCode) {
      ++state._chartRequestSeq;
      state._loadingChart = false;
      ChartManager.clearMain();
    }
    state.currentStock = stock;
    state.chartSelections[state.chartSource] = stock.fullCode;
    document.querySelectorAll('.market-item').forEach(btn => btn.classList.toggle('active', btn.dataset.fullCode === stock.fullCode));
    setChartStatus('');
    DB.set('currentStock', stock);
    ChartManager.setTimeContext(stock && stock.market, state.settings);
    updateMarketTime();
    document.getElementById('stockName').textContent = `${stock.name} (${stock.code})`;
    document.getElementById('stockPrice').textContent = '--';
    document.getElementById('stockChange').textContent = '--';
    document.getElementById('stockVol').textContent = '';
  }

  function clearStockDisplay() {
    ++state._chartRequestSeq;
    state._loadingChart = false;
    state.currentStock = null;
    document.querySelectorAll('.market-item').forEach(btn => btn.classList.remove('active'));
    setChartStatus(state.chartSource === 'market' ? '尚未选择市场标的，请在设置中勾选指数或币种' : '');
    document.getElementById('stockName').textContent = '--';
    document.getElementById('stockPrice').textContent = '--';
    document.getElementById('stockChange').textContent = '--';
    document.getElementById('stockVol').textContent = '';
    if (ChartManager && typeof ChartManager.clearMain === 'function') ChartManager.clearMain();
    updateMarketTime();
  }

  // ===== Search Helper =====
  function bindSearch(inputEl, resultsEl, onSelect, search = value => StockAPI.search(value)) {
    let timer = null;
    let latestResults = [];
    let searchRevision = 0;
    inputEl.addEventListener('input', () => {
      clearTimeout(timer);
      const revision = ++searchRevision;
      latestResults = [];
      const val = inputEl.value.trim();
      if (!val) { resultsEl.classList.remove('show'); return; }
      timer = setTimeout(async () => {
        try {
          const matches = await search(val);
          if (revision !== searchRevision || inputEl.value.trim() !== val) return;
          latestResults = matches;
          renderSearchResults(resultsEl, latestResults, selected => {
            ++searchRevision;
            onSelect(selected);
          });
        } catch (err) {
          if (revision !== searchRevision || inputEl.value.trim() !== val) return;
          latestResults = [];
          resultsEl.replaceChildren();
          resultsEl.classList.remove('show');
          inputEl.title = err.message || '搜索失败';
        }
      }, 300);
    });
    inputEl.addEventListener('keydown', async (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      clearTimeout(timer);
      const revision = ++searchRevision;
      const value = inputEl.value.trim();
      if (!value) return;
      let selected = latestResults[0];
      if (!selected) {
        try {
          const results = await search(value);
          if (revision !== searchRevision || inputEl.value.trim() !== value) return;
          selected = results[0];
        } catch (err) {
          inputEl.title = err.message || '搜索失败';
          return;
        }
      }
      if (selected) {
        onSelect(selected);
        resultsEl.classList.remove('show');
      }
    });
    inputEl.addEventListener('blur', () => {
      setTimeout(() => resultsEl.classList.remove('show'), 200);
    });
    inputEl.addEventListener('focus', () => {
      if (resultsEl.children.length > 0) resultsEl.classList.add('show');
    });
  }

  function parseBatchTargets(text) {
    const lines = String(text || '').split(/[\n,;，；\t]+/).map(s => s.trim()).filter(Boolean);
    const out = [];
    const seen = new Set();
    const isAddress = (s) => /^0x[a-fA-F0-9]{40}$/.test(s);
    for (const line of lines) {
      if (isAddress(line)) {
        const k = `addr:${line.toLowerCase()}`;
        if (seen.has(k)) continue;
        seen.add(k);
        out.push({ type: 'address', value: line });
        continue;
      }
      const token = line.split(/\s+/)[0] || '';
      if (!token) continue;
      const k = `query:${token.toLowerCase()}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ type: 'query', value: token });
    }
    return out;
  }

  function renderSearchResults(container, results, onSelect) {
    container.innerHTML = '';
    if (!results.length) { container.classList.remove('show'); return; }
    for (const r of results) {
      const div = document.createElement('div');
      div.className = 'search-item';

      const codeEl = document.createElement('span');
      codeEl.className = 'code';
      codeEl.textContent = r.code;
      const nameEl = document.createElement('span');
      nameEl.className = 'name';
      nameEl.textContent = r.name;
      const marketEl = document.createElement('span');
      marketEl.className = 'market';
      marketEl.textContent = r.market;

      div.appendChild(codeEl);
      div.appendChild(nameEl);
      div.appendChild(marketEl);
      div.addEventListener('mousedown', (e) => {
        e.preventDefault();
        onSelect(r);
        container.classList.remove('show');
      });
      container.appendChild(div);
    }
    container.classList.add('show');
  }

  // ===== Watchlist =====
  async function addToWatchlist(stock) {
    if (state.watchlist.find(w => w.fullCode === stock.fullCode)) return;
    state.watchlist.push({
      fullCode: stock.fullCode, code: stock.code,
      name: stock.name, market: stock.market
    });
    await DB.set('watchlist', state.watchlist);
    if (state.chartSource === 'watchlist') await rebuildChartChips();
    renderWatchlist();
  }

  async function addManyToWatchlist(stocks) {
    let added = 0;
    for (const s of stocks) {
      if (!state.watchlist.find(w => w.fullCode === s.fullCode)) {
        state.watchlist.push({ fullCode: s.fullCode, code: s.code, name: s.name, market: s.market });
        added++;
      }
    }
    await DB.set('watchlist', state.watchlist);
    if (state.chartSource === 'watchlist') await rebuildChartChips();
    return added;
  }

  async function removeFromWatchlist(fullCode) {
    const stock = state.watchlist.find(w => w.fullCode === fullCode);
    if (stock && !confirm(`确定删除自选股「${stock.name || stock.code}」？`)) return;
    state.watchlist = state.watchlist.filter(w => w.fullCode !== fullCode);
    await DB.set('watchlist', state.watchlist);
    if (state.chartSource === 'watchlist') await rebuildChartChips();
    renderWatchlist();
  }

  async function renderWatchlist() {
    const table = document.getElementById('watchlistTable');
    // 按分组过滤
    let stocks = state.watchlist;
    if (state.activeGroupFilter !== 'all') {
      stocks = stocks.filter(w => w.groupId === state.activeGroupFilter);
    }
    if (!stocks.length) {
      const msg = state.activeGroupFilter !== 'all'
        ? '该分组暂无标的'
        : '暂无标的，点击"添加"或"批量"按钮';
      table.innerHTML = '';
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      const icon = document.createElement('div');
      icon.className = 'icon';
      icon.innerHTML = '&#9734;';
      const text = document.createElement('div');
      text.textContent = msg;
      empty.appendChild(icon);
      empty.appendChild(text);
      table.appendChild(empty);
      return;
    }
    const codes = stocks.map(w => w.fullCode);
    let quotes = {};
    let quoteError = '';
    try {
      quotes = await StockAPI.getQuotes(codes);
    } catch (err) {
      quoteError = err.message || '行情请求失败';
      console.warn('[Watchlist] quote request failed:', err);
    }
    state.quotes = { ...state.quotes, ...quotes };
    checkPriceAlerts(quotes);
    // 排序
    const s = state.sort.watchlist;
    const sorted = sortStocks(stocks, s, state.quotes);
    // 排序工具栏
    let toolbar = '<div class="sort-bar">';
    const fields = [
      { key: 'code', label: '代码' },
      { key: 'name', label: '名称' },
      { key: 'price', label: '价格' },
      { key: 'change', label: '涨跌' }
    ];
    for (const f of fields) {
      const active = s.key === f.key;
      const cls = active ? ' sort-btn active' : ' sort-btn';
      const arrow = active ? (s.dir === 'asc' ? ' ▲' : ' ▼') : '';
      toolbar += `<button class="${cls}" data-key="${f.key}">${f.label}${arrow}</button>`;
    }
    toolbar += '</div>';
    table.innerHTML = toolbar;
    // Bind sort clicks
    table.querySelectorAll('.sort-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        toggleSort('watchlist', btn.dataset.key);
        renderWatchlist();
      });
    });
    for (const stock of sorted) {
      const q = state.quotes[stock.fullCode] || {};
      const change = q.changePercent || 0;
      const cls = change >= 0 ? 'price-up' : 'price-down';
      const row = document.createElement('div');
      row.className = 'wl-row';

      const codeEl = document.createElement('span');
      codeEl.className = 'wl-code';
      codeEl.textContent = stock.code;
      const nameEl = document.createElement('span');
      nameEl.className = 'wl-name';
      nameEl.title = '点击跳转东财';
      nameEl.textContent = q.name || stock.name;
      const priceEl = document.createElement('span');
      priceEl.className = `wl-price ${cls}${q.price ? '' : ' quote-missing'}`;
      priceEl.textContent = q.price ? formatPrice(q.price, q.market) : (quoteError ? '请求失败' : '暂无数据');
      if (!q.price) priceEl.title = quoteError || '该标的没有返回行情数据';
      const changeEl = document.createElement('span');
      changeEl.className = `wl-change ${cls}`;
      changeEl.textContent = q.price ? formatChange(change) : '--';
      const actionsEl = document.createElement('span');
      actionsEl.className = 'wl-actions-cell';
      const alertBtn = document.createElement('button');
      alertBtn.className = 'wl-action wl-alert';
      alertBtn.setAttribute('data-code', stock.fullCode);
      alertBtn.title = '设置涨跌幅/价格预警';
      alertBtn.textContent = '🔔';
      const jumpBtn = document.createElement('button');
      jumpBtn.className = 'wl-action wl-jump';
      jumpBtn.setAttribute('data-code', stock.fullCode);
      jumpBtn.title = '在东方财富查看';
      jumpBtn.textContent = '↗';
      const delBtn = document.createElement('button');
      delBtn.className = 'wl-action wl-del';
      delBtn.setAttribute('data-code', stock.fullCode);
      delBtn.title = '删除';
      delBtn.textContent = '×';
      actionsEl.appendChild(alertBtn);
      actionsEl.appendChild(jumpBtn);
      if (!q.price) {
        const retryBtn = document.createElement('button');
        retryBtn.className = 'wl-action wl-retry';
        retryBtn.title = '重试行情';
        retryBtn.textContent = '↻';
        retryBtn.addEventListener('click', async (e) => {
          e.stopPropagation();
          retryBtn.disabled = true;
          await renderWatchlist();
        });
        actionsEl.appendChild(retryBtn);
      }
      actionsEl.appendChild(delBtn);

      row.appendChild(codeEl);
      row.appendChild(nameEl);
      row.appendChild(priceEl);
      row.appendChild(changeEl);
      row.appendChild(actionsEl);
      if (q.name && q.name !== stock.name) {
        stock.name = q.name;
        DB.set('watchlist', state.watchlist);
      }
      row.addEventListener('click', async (e) => {
        if (e.target.closest('.wl-action')) return;
        await switchChartSource('watchlist', stock.fullCode);
        switchTab('chart');
      });
      row.querySelector('.wl-alert').addEventListener('click', (e) => {
        e.stopPropagation();
        openAlertsModal(stock);
      });
      row.querySelector('.wl-jump').addEventListener('click', (e) => {
        e.stopPropagation();
        jumpToEastmoney(stock);
      });
      row.querySelector('.wl-del').addEventListener('click', (e) => {
        e.stopPropagation();
        removeFromWatchlist(stock.fullCode);
      });
      table.appendChild(row);
    }
  }

  // ===== Portfolio =====
  function getPortfolioAccounts() {
    const accounts = new Set();
    for (const pos of state.portfolio) {
      const acc = String(pos.account || '').trim();
      if (acc) accounts.add(acc);
    }
    return [...accounts];
  }

  function getFilteredPortfolio() {
    if (state.activeAccountFilter === null) return state.portfolio;
    return state.portfolio.filter(p => String(p.account || '').trim() === state.activeAccountFilter);
  }

  function renderPortfolioAccountBar() {
    const bar = document.getElementById('portfolioAccountBar');
    if (!bar) return;
    const accounts = getPortfolioAccounts();
    if (!accounts.length) {
      bar.style.display = 'none';
      state.activeAccountFilter = null;
      return;
    }
    if (state.activeAccountFilter && !accounts.includes(state.activeAccountFilter)) {
      state.activeAccountFilter = null;
    }
    bar.style.display = 'flex';
    bar.replaceChildren();

    const addBtn = (key, label) => {
      const btn = document.createElement('button');
      btn.className = `group-filter-btn${state.activeAccountFilter === key ? ' active' : ''}`;
      btn.textContent = label;
      btn.addEventListener('click', () => {
        state.activeAccountFilter = key;
        renderPortfolioAccountBar();
        if (state.portfolioView === 'overlay') renderOverlayChart();
        else renderPortfolio();
      });
      bar.appendChild(btn);
    };

    addBtn(null, `全部 (${state.portfolio.length})`);
    for (const acc of accounts) {
      const cnt = state.portfolio.filter(p => String(p.account || '').trim() === acc).length;
      addBtn(acc, `${acc} (${cnt})`);
    }
    const untagged = state.portfolio.filter(p => !String(p.account || '').trim()).length;
    if (untagged > 0) addBtn('', `未归类 (${untagged})`);
  }

  async function renderPortfolio(useCachedQuotes = false) {
    const requestId = ++state._portfolioRequestSeq;
    const portfolio = await DB.get('portfolio', []);
    if (requestId !== state._portfolioRequestSeq) return;
    state.portfolio = portfolio;
    renderPortfolioAccountBar();
    const list = document.getElementById('portfolioList');
    const closedEl = document.getElementById('portfolioClosed');
    const closedTabBtn = document.getElementById('closedPositionsTabBtn');
    const filtered = getFilteredPortfolio();

    if (!filtered.length) {
      list.innerHTML = '';
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      const icon = document.createElement('div');
      icon.className = 'icon';
      icon.innerHTML = '&#128202;';
      const text = document.createElement('div');
      text.textContent = state.activeAccountFilter === null ? '暂无持仓记录' : '该账户暂无持仓记录';
      empty.appendChild(icon);
      empty.appendChild(text);
      list.appendChild(empty);
      if (closedEl) closedEl.innerHTML = '<div class="empty-state"><div>暂无已清仓标的</div></div>';
      if (closedTabBtn) closedTabBtn.textContent = '已清仓';
      await renderPortfolioSummary([]);
      return;
    }

    const activePositions = [];
    const closedPositions = [];
    for (const pos of filtered) {
      const calc0 = Portfolio.calcPosition(pos, 0);
      if (calc0.isClosed) closedPositions.push(pos);
      else activePositions.push(pos);
    }
    if (closedTabBtn) {
      closedTabBtn.textContent = closedPositions.length ? `已清仓 (${closedPositions.length})` : '已清仓';
    }

    const codes = activePositions.map(p => p.fullCode);
    let quotes = useCachedQuotes ? state.quotes : {};
    if (!useCachedQuotes && codes.length) {
      try {
        quotes = await StockAPI.getQuotes(codes);
      } catch (err) {
        console.warn('[Portfolio] quote request failed:', err);
      }
    }
    if (requestId !== state._portfolioRequestSeq) return;
    state.quotes = { ...state.quotes, ...quotes };
    checkPriceAlerts(quotes);

    // 排序
    const s = state.sort.portfolio;
    const sorted = sortPositions(activePositions, s, quotes);

    // 排序工具栏
    let toolbar = '<div class="sort-bar">';
    const fields = [
      { key: 'name', label: '名称' },
      { key: 'pnl', label: '盈亏' },
      { key: 'pnlPercent', label: '盈亏%' },
      { key: 'change', label: '今日涨跌幅' },
      { key: 'marketValue', label: '市值' },
      { key: 'price', label: '现价' }
    ];
    for (const f of fields) {
      const active = s.key === f.key;
      const cls = active ? ' sort-btn active' : ' sort-btn';
      const arrow = active ? (s.dir === 'asc' ? ' ▲' : ' ▼') : '';
      toolbar += `<button class="${cls}" data-key="${f.key}">${f.label}${arrow}</button>`;
    }
    toolbar += '</div>';

    list.innerHTML = toolbar;
    list.querySelectorAll('.sort-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        toggleSort('portfolio', btn.dataset.key);
        renderPortfolio();
      });
    });

    const summaryData = [];
    if (!sorted.length) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.innerHTML = '<div>当前无持仓中标的，可在「已清仓」查看历史复盘</div>';
      list.appendChild(empty);
    }

    for (const pos of sorted) {
      const q = state.quotes[pos.fullCode] || {};
      if (q.name && q.name !== pos.name) { pos.name = q.name; }
      const currentPrice = Number(q.price) > 0 && Number.isFinite(Number(q.price)) ? Number(q.price) : 0;
      const calc = Portfolio.calcPosition(pos, currentPrice);
      if (currentPrice || !calc.holdingQty) summaryData.push({ ...calc, market: pos.market });
      const color = Portfolio.getColor(pos.colorIndex || 0);
      const pnlCls = currentPrice ? (calc.pnl >= 0 ? 'price-up' : 'price-down') : '';
      const card = document.createElement('div');
      card.className = 'pos-card';

      const top = document.createElement('div');
      top.className = 'pos-card-top';
      const titleWrap = document.createElement('div');
      const nameEl = document.createElement('span');
      nameEl.className = 'pos-card-name';
      nameEl.style.color = color;
      nameEl.textContent = pos.name;
      const codeEl = document.createElement('span');
      codeEl.className = 'pos-card-code';
      codeEl.textContent = pos.code;
      titleWrap.appendChild(nameEl);
      titleWrap.appendChild(codeEl);

      const accTag = document.createElement('span');
      accTag.className = 'pos-account-tag';
      accTag.textContent = pos.account ? pos.account : '+ 账户';
      accTag.title = '点击设置或修改账户标签';
      accTag.addEventListener('click', async (e) => {
        e.stopPropagation();
        const next = prompt(`为「${pos.name}」设置账户标签（留空则清除）：`, pos.account || '');
        if (next === null) return;
        state.portfolio = await Portfolio.setAccount(pos.fullCode, next);
        renderPortfolio();
      });
      titleWrap.appendChild(accTag);

      const pnlEl = document.createElement('span');
      pnlEl.className = `pos-card-pnl ${pnlCls}`;
      const pnlAmt = maskAmount(`${calc.pnl >= 0 ? '+' : ''}${calc.pnl.toFixed(2)}`);
      pnlEl.textContent = currentPrice ? `${pnlAmt} (${calc.pnlPercent >= 0 ? '+' : ''}${calc.pnlPercent.toFixed(2)}%)` : '--';
      top.appendChild(titleWrap);
      top.appendChild(pnlEl);

      const bottom = document.createElement('div');
      bottom.className = 'pos-card-bottom';
      const positionCurrency = CurrencyFX.getCurrencyByMarket(pos.market);
      const bottomFields = [
        ['持仓', maskAmount(Number(calc.holdingQty.toFixed(6)))],
        ['均价', maskAmount(calc.avgCost.toFixed(2))],
        ['现价', currentPrice > 0 ? formatPrice(currentPrice, pos.market) : '--'],
        ['市值', currentPrice ? maskAmount(formatAmountByCurrency(calc.marketValue, positionCurrency, 0)) : '--']
      ];
      if (calc.totalDividend > 0) {
        bottomFields.push(['分红', maskAmount(formatAmountByCurrency(calc.totalDividend, positionCurrency, 2))]);
      }
      for (const [label, value] of bottomFields) {
        const span = document.createElement('span');
        span.textContent = `${label}:${value}`;
        bottom.appendChild(span);
      }

      const dayChange = document.createElement('span');
      const fresh = quotes[pos.fullCode];
      const hasDayChange = fresh?.price > 0 && fresh.changePercent != null &&
        fresh.changePercent !== '' && Number.isFinite(Number(fresh.changePercent));
      dayChange.className = 'pos-day-change' + (hasDayChange ? (fresh.changePercent >= 0 ? ' price-up' : ' price-down') : '');
      dayChange.textContent = `${pos.market === 'CRYPTO' ? '近24小时' : '今日涨跌幅'}:${hasDayChange ? formatChange(fresh.changePercent) : '--'}`;
      bottom.appendChild(dayChange);

      const actions = document.createElement('div');
      actions.className = 'pos-card-actions';
      const buttons = [
        ['view-chart', 'K线'],
        ['add-trade', '追加'],
        ['show-trades', `记录(${pos.trades.length})`],
        ['pos-alert', '🔔'],
        ['pos-jump', '↗']
      ];
      for (const [cls, label] of buttons) {
        const btn = document.createElement('button');
        btn.className = cls;
        btn.setAttribute('data-code', pos.fullCode);
        btn.textContent = label;
        actions.appendChild(btn);
      }
      const delBtn = document.createElement('button');
      delBtn.className = 'del-pos';
      delBtn.setAttribute('data-code', pos.fullCode);
      delBtn.textContent = '删除';
      actions.appendChild(delBtn);
      if (!q.price) {
        const retryBtn = document.createElement('button');
        retryBtn.className = 'retry-quote';
        retryBtn.setAttribute('data-code', pos.fullCode);
        retryBtn.textContent = '重试行情';
        retryBtn.title = '重新请求当前标的行情';
        actions.appendChild(retryBtn);
      }

      const tradesWrap = document.createElement('div');
      tradesWrap.className = 'pos-trades';
      tradesWrap.id = `trades-${pos.fullCode.replace(':', '-')}`;
      tradesWrap.style.display = 'none';

      card.appendChild(top);
      card.appendChild(bottom);
      card.appendChild(actions);
      card.appendChild(tradesWrap);

      card.querySelector('.view-chart').addEventListener('click', async () => {
        await switchChartSource('portfolio', pos.fullCode);
        switchTab('chart');
      });
      card.querySelector('.add-trade').addEventListener('click', () => openPositionModal(pos));
      card.querySelector('.show-trades').addEventListener('click', () => toggleTrades(pos));
      card.querySelector('.pos-alert').addEventListener('click', () => openAlertsModal(pos));
      card.querySelector('.pos-jump').addEventListener('click', () => jumpToEastmoney(pos));
      const retryQuote = card.querySelector('.retry-quote');
      if (retryQuote) retryQuote.addEventListener('click', () => renderPortfolio());
      card.querySelector('.del-pos').addEventListener('click', async () => {
        if (confirm(`确认删除 ${pos.name} 的所有记录？`)) {
          state.portfolio = await Portfolio.deletePosition(pos.fullCode);
          renderPortfolio();
          if (state.chartSource === 'portfolio') await rebuildChartChips();
        }
      });
      list.appendChild(card);
    }

    await renderClosedPositions(closedPositions, requestId);
    if (requestId !== state._portfolioRequestSeq) return;
    const closedData = closedPositions.map(pos => ({ ...Portfolio.calcPosition(pos, 0), market: pos.market }));
    await renderPortfolioSummary([...summaryData, ...closedData], activePositions, requestId);
  }

  async function renderClosedPositions(closedPositions, requestId) {
    const container = document.getElementById('portfolioClosed');
    if (!container) return;
    container.replaceChildren();

    const review = Portfolio.summarizeClosed(closedPositions);
    if (!review.count) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.innerHTML = '<div>暂无已清仓标的，全部卖出后会自动归档到此复盘</div>';
      container.appendChild(empty);
      return;
    }

    const baseCurrency = String(state.settings.portfolioBaseCurrency || 'CNY').toUpperCase();
    let ratesInfo = null;
    try { ratesInfo = await CurrencyFX.getRates(); } catch (_) {}
    if (requestId !== state._portfolioRequestSeq) return;
    let totalRealized = 0;
    for (const item of review.items) {
      const fromCcy = CurrencyFX.getCurrencyByMarket(item.pos.market);
      const converted = fromCcy === baseCurrency
        ? item.calc.pnl
        : CurrencyFX.convert(item.calc.pnl, fromCcy, baseCurrency, ratesInfo);
      if (Number.isFinite(converted)) totalRealized += converted;
    }

    const banner = document.createElement('div');
    banner.className = 'closed-review-banner';
    const realizedCls = totalRealized >= 0 ? 'price-up' : 'price-down';
    const avgCls = review.avgReturnPct >= 0 ? 'price-up' : 'price-down';
    banner.innerHTML = `
      <div class="closed-stat"><span class="closed-stat-label">清仓标的</span><span class="closed-stat-value">${review.count} 只</span></div>
      <div class="closed-stat"><span class="closed-stat-label">胜率</span><span class="closed-stat-value">${review.winRate.toFixed(1)}% (${review.wins}胜/${review.losses}负)</span></div>
      <div class="closed-stat"><span class="closed-stat-label">累计已实现</span><span class="closed-stat-value ${realizedCls}">${maskAmount(formatSignedAmountByCurrency(totalRealized, baseCurrency, 0))}</span></div>
      <div class="closed-stat"><span class="closed-stat-label">平均收益率</span><span class="closed-stat-value ${avgCls}">${review.avgReturnPct >= 0 ? '+' : ''}${review.avgReturnPct.toFixed(2)}%</span></div>
      <div class="closed-stat"><span class="closed-stat-label">最佳标的</span><span class="closed-stat-value price-up">${escapeHtml(review.best.pos.name)} (${review.best.calc.pnlPercent >= 0 ? '+' : ''}${review.best.calc.pnlPercent.toFixed(1)}%)</span></div>
    `;
    container.appendChild(banner);

    for (const { pos, calc } of review.items) {
      const pnlCls = calc.pnl >= 0 ? 'price-up' : 'price-down';
      const ccy = CurrencyFX.getCurrencyByMarket(pos.market);
      const card = document.createElement('div');
      card.className = 'pos-card';

      const top = document.createElement('div');
      top.className = 'pos-card-top';
      const titleWrap = document.createElement('div');
      titleWrap.innerHTML = `<span class="pos-card-name">${escapeHtml(pos.name)}</span><span class="pos-card-code">${escapeHtml(pos.code)}</span>` +
        (pos.account ? `<span class="pos-account-tag">${escapeHtml(pos.account)}</span>` : '');
      const pnlEl = document.createElement('span');
      pnlEl.className = `pos-card-pnl ${pnlCls}`;
      pnlEl.textContent = `${maskAmount(formatSignedAmountByCurrency(calc.pnl, ccy, 2))} (${calc.pnlPercent >= 0 ? '+' : ''}${calc.pnlPercent.toFixed(2)}%)`;
      top.appendChild(titleWrap);
      top.appendChild(pnlEl);

      const bottom = document.createElement('div');
      bottom.className = 'pos-card-bottom';
      const metaFields = [
        ['周期', `${calc.firstTradeDate || '--'} ~ ${calc.lastTradeDate || '--'}`],
        ['累计投入', maskAmount(formatAmountByCurrency(calc.totalBuyCost, ccy, 0))],
        ['卖出回收', maskAmount(formatAmountByCurrency(calc.totalSellRevenue, ccy, 0))]
      ];
      if (calc.totalDividend > 0) {
        metaFields.push(['分红', maskAmount(formatAmountByCurrency(calc.totalDividend, ccy, 2))]);
      }
      for (const [label, value] of metaFields) {
        const span = document.createElement('span');
        span.textContent = `${label}:${value}`;
        bottom.appendChild(span);
      }

      const actions = document.createElement('div');
      actions.className = 'pos-card-actions';
      const showBtn = document.createElement('button');
      showBtn.textContent = `记录(${pos.trades.length})`;
      showBtn.addEventListener('click', () => toggleTrades(pos, `closed-trades-${pos.fullCode.replace(':', '-')}`));
      const rebuyBtn = document.createElement('button');
      rebuyBtn.textContent = '再买';
      rebuyBtn.addEventListener('click', () => openPositionModal(pos));
      const delBtn = document.createElement('button');
      delBtn.className = 'del-pos';
      delBtn.textContent = '删除';
      delBtn.addEventListener('click', async () => {
        if (confirm(`确认删除已清仓标的 ${pos.name} 的全部历史记录？`)) {
          state.portfolio = await Portfolio.deletePosition(pos.fullCode);
          renderPortfolio();
        }
      });
      actions.appendChild(showBtn);
      actions.appendChild(rebuyBtn);
      actions.appendChild(delBtn);

      const tradesWrap = document.createElement('div');
      tradesWrap.className = 'pos-trades';
      tradesWrap.id = `closed-trades-${pos.fullCode.replace(':', '-')}`;
      tradesWrap.style.display = 'none';

      card.appendChild(top);
      card.appendChild(bottom);
      card.appendChild(actions);
      card.appendChild(tradesWrap);
      container.appendChild(card);
    }
  }

  async function renderPortfolioSummary(data, activePositions = [], requestId = state._portfolioRequestSeq) {
    const el = document.getElementById('portfolioSummary');
    const missingQuotes = activePositions.length - data.filter(item => !item.isClosed).length;
    if (!data.length) {
      el.textContent = missingQuotes ? '暂无可用报价，暂无法汇总' : '';
      return;
    }
    const baseCurrency = String(state.settings.portfolioBaseCurrency || 'CNY').toUpperCase();
    let ratesInfo = null;
    try {
      ratesInfo = await CurrencyFX.getRates();
    } catch (e) {
      console.warn('[Portfolio] fx rates unavailable:', e.message || String(e));
    }
    if (requestId !== state._portfolioRequestSeq) return;

    const missingPairs = new Set();
    const convertAmount = (amount, fromCurrency) => {
      const raw = Number(amount);
      if (!Number.isFinite(raw)) return null;
      const from = String(fromCurrency || '').toUpperCase();
      if (!from) return null;
      if (from === baseCurrency) return raw;
      const converted = CurrencyFX.convert(raw, from, baseCurrency, ratesInfo);
      if (!Number.isFinite(converted)) {
        missingPairs.add(`${from}->${baseCurrency}`);
        return null;
      }
      return converted;
    };

    let totalValue = 0;
    let totalCost = 0;
    let totalPnl = 0;
    for (const d of data) {
      const fromCurrency = CurrencyFX.getCurrencyByMarket(d.market);
      const v = convertAmount(d.marketValue, fromCurrency);
      const c = convertAmount(d.totalBuyCost, fromCurrency);
      const p = convertAmount(d.pnl, fromCurrency);
      if (v !== null) totalValue += v;
      if (c !== null) totalCost += c;
      if (p !== null) totalPnl += p;
    }

    // 今日盈亏 = 持仓数 * (现价 - 昨收)
    let todayPnl = 0;
    for (const pos of activePositions) {
      const q = state.quotes[pos.fullCode] || {};
      if (q.price && q.prevClose) {
        const rawToday = (q.price - q.prevClose) * Portfolio.calcPosition(pos, q.price).holdingQty;
        const fromCurrency = CurrencyFX.getCurrencyByMarket(pos.market);
        const convertedToday = convertAmount(rawToday, fromCurrency);
        if (convertedToday !== null) todayPnl += convertedToday;
      }
    }

    const totalReturnPct = totalCost > 0 ? (totalPnl / totalCost * 100) : 0;
    const cls = totalPnl >= 0 ? 'price-up' : 'price-down';
    const tcls = todayPnl >= 0 ? 'price-up' : 'price-down';
    const missingNote = missingPairs.size
      ? `<div class="summary-item"><span class="summary-label">提示</span><span class="summary-value">部分币种未计入汇总（缺少汇率：${[...missingPairs].join(', ')}）</span></div>`
      : '';
    el.innerHTML = `
      <div class="summary-item"><span class="summary-label">总市值</span><span class="summary-value">${maskAmount(formatAmountByCurrency(totalValue, baseCurrency, 0))}</span></div>
      <div class="summary-item"><span class="summary-label">今日</span><span class="summary-value ${tcls}">${maskAmount(formatSignedAmountByCurrency(todayPnl, baseCurrency, 0))}</span></div>
      <div class="summary-item"><span class="summary-label">总盈亏</span><span class="summary-value ${cls}">${maskAmount(formatSignedAmountByCurrency(totalPnl, baseCurrency, 0))} (${totalReturnPct >= 0?'+':''}${totalReturnPct.toFixed(2)}%)</span></div>
      ${missingNote}
      ${missingQuotes ? `<div class="summary-item"><span class="summary-label">缺少报价</span><span class="summary-value">${missingQuotes} 个标的未计入汇总</span></div>` : ''}
    `;
  }

  function toggleTrades(pos, customContainerId) {
    const el = document.getElementById(customContainerId || ('trades-' + pos.fullCode.replace(':','-')));
    if (!el) return;
    if (el.style.display === 'none') {
      el.style.display = 'block';
      el.innerHTML = '';
      for (const t of [...pos.trades].sort((a,b) => {
        const left = `${a.date || ''} ${a.time || ''}`;
        const right = `${b.date || ''} ${b.time || ''}`;
        return left.localeCompare(right);
      })) {
        const dirMeta = {
          buy: { cls: 'trade-buy', label: '买' },
          sell: { cls: 'trade-sell', label: '卖' },
          dividend: { cls: 'trade-dividend', label: '息' },
          split: { cls: 'trade-split', label: '拆' }
        }[t.direction] || { cls: 'trade-buy', label: '买' };
        const row = document.createElement('div');
        row.className = 'pos-trade-row';
        const qtyUnit = pos.market === 'CRYPTO' ? '币' : '股';
        const tradeDate = `${t.date || '--'}${t.time ? ' ' + t.time : ''}`;
        let detailHtml = '';
        if (t.direction === 'dividend') {
          const gross = (Number(t.price) || 0) * (Number(t.quantity) > 0 ? Number(t.quantity) : 1);
          detailHtml = `<span>分红 ${escapeHtml(maskAmount(gross.toFixed(2)))}</span><span>税:${escapeHtml(maskAmount(Number(t.stampTax || 0).toFixed(2)))}</span>`;
        } else if (t.direction === 'split') {
          detailHtml = `<span>比例 ${escapeHtml(t.quantity)}x</span>`;
        } else {
          detailHtml = `<span>${escapeHtml(maskAmount(t.price))}</span><span>${escapeHtml(maskAmount(String(t.quantity) + qtyUnit))}</span><span>费:${escapeHtml(maskAmount(Number(t.commission || 0).toFixed(2)))} 税:${escapeHtml(maskAmount(Number(t.stampTax || 0).toFixed(2)))}</span>`;
        }
        row.innerHTML = `<span class="${dirMeta.cls}">${dirMeta.label}</span><span>${escapeHtml(tradeDate)}</span>${detailHtml}<span>${escapeHtml(t.note && maskAmount(t.note) || '')}</span><button class="wl-del">&times;</button>`;
        row.querySelector('.wl-del').addEventListener('click', async () => {
          if (!confirm(`确定删除 ${tradeDate} 的这笔记录？`)) return;
          try {
            state.portfolio = await Portfolio.deleteTrade(pos.fullCode, t.id);
          } catch (err) {
            alert(err.message || '无法删除交易记录');
            return;
          }
          renderPortfolio();
        });
        el.appendChild(row);
      }
    } else {
      el.style.display = 'none';
    }
  }

  // ===== Portfolio return comparison =====
  function formatOverlayTime(time, market) {
    if (typeof time === 'string') return time.replace('T', ' ').slice(0, 10);
    if (typeof TimeUtils !== 'undefined') {
      const zone = TimeUtils.resolveTimeZone(market, state.settings);
      return TimeUtils.formatDate(time, zone);
    }
    return String(time || '--');
  }

  function renderOverlayLegend(lines) {
    const legend = document.getElementById('overlayLegend');
    if (!legend) return;
    legend.replaceChildren();
    for (const line of lines || []) {
      const item = document.createElement('span');
      item.className = 'overlay-legend-item';
      item.dataset.overlayKey = line.key;

      const visibility = document.createElement('button');
      visibility.type = 'button';
      visibility.className = 'overlay-visibility-btn';
      visibility.title = '显示/隐藏此标的';
      visibility.addEventListener('click', () => {
        ChartManager.toggleOverlayLineVisibility(line.key);
        syncOverlayLegendState();
      });
      item.appendChild(visibility);

      const focus = document.createElement('button');
      focus.type = 'button';
      focus.className = 'overlay-focus-btn';
      focus.title = '点击高亮，再次点击取消高亮';
      const dot = document.createElement('i');
      dot.className = 'overlay-legend-dot';
      dot.style.background = line.color;
      focus.appendChild(dot);
      const displayLabel = line.code && line.code !== line.label
        ? `${line.label} (${line.code})` : line.label;
      focus.title = `${displayLabel} · 点击高亮，再次点击取消高亮`;
      focus.appendChild(document.createTextNode(displayLabel));
      if (line.isBenchmark) {
        const tag = document.createElement('span');
        tag.className = 'overlay-benchmark-tag';
        tag.textContent = '基准';
        focus.appendChild(tag);
      }
      focus.addEventListener('click', () => {
        ChartManager.toggleOverlayHighlight(line.key);
        syncOverlayLegendState();
      });
      item.appendChild(focus);

      const returnEl = document.createElement('span');
      returnEl.className = `overlay-legend-return ${line.returnPct >= 0 ? 'price-up' : 'price-down'}`;
      const returnText = `${line.returnPct >= 0 ? '+' : ''}${line.returnPct.toFixed(2)}%`;
      const pnlText = line.metric === 'holding' && Number.isFinite(Number(line.pnl)) && !isPrivacyMode()
        ? ` · ${formatSignedAmountByCurrency(line.pnl, line.currency, 2)}` : '';
      returnEl.textContent = `${returnText}${pnlText}`;
      returnEl.title = line.isBenchmark ? '大盘基准同期涨跌幅' : (line.metric === 'holding' ? '实际累计收益率 · 实际盈亏金额' : '区间股价涨跌幅');
      item.appendChild(returnEl);
      legend.appendChild(item);
    }
    syncOverlayLegendState();
  }

  function syncOverlayLegendState() {
    const legend = document.getElementById('overlayLegend');
    if (!legend) return;
    const viewState = ChartManager.getOverlayViewState();
    legend.querySelectorAll('[data-overlay-key]').forEach(item => {
      const key = item.dataset.overlayKey;
      const visible = viewState.visible[key] !== false;
      const highlighted = viewState.highlightKey === key;
      item.classList.toggle('highlighted', highlighted);
      item.classList.toggle('muted', !visible);
      const visibility = item.querySelector('.overlay-visibility-btn');
      if (visibility) visibility.textContent = visible ? '●' : '○';
      const focus = item.querySelector('.overlay-focus-btn');
      if (focus) focus.setAttribute('aria-label', highlighted ? '取消高亮' : '高亮此标的');
    });
  }

  function syncOverlayMetricUI() {
    const metricEl = document.getElementById('overlayMetric');
    const titleEl = document.getElementById('overlayTitle');
    const hintEl = document.getElementById('overlayMetricHint');
    const mode = state.overlayMode === 'price' ? 'price' : 'holding';
    if (metricEl) metricEl.value = mode;
    if (titleEl) titleEl.textContent = mode === 'holding' ? '持仓收益对比' : '股价表现对比';
    if (hintEl) {
      hintEl.textContent = mode === 'holding'
        ? '按交易记录计算累计收益'
        : '共同区间首日收盘价 = 0%';
      hintEl.title = mode === 'holding'
        ? '收益率 =（持仓市值 + 累计卖出净收入 + 分红净收入 - 累计买入成本）÷ 累计买入成本'
        : '价格表现 =（区间末收盘价 ÷ 区间首日收盘价 - 1）× 100%';
    }
  }

  function getMarketToday(market) {
    if (typeof TimeUtils !== 'undefined') {
      const zone = TimeUtils.getExchangeTimeZone(market);
      const parts = TimeUtils.getZonedParts(Date.now() / 1000, zone);
      if (parts) {
        return `${parts.year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
      }
    }
    return new Date().toISOString().slice(0, 10);
  }

  async function loadOverlayKline(pos, count, forceRefresh = false) {
    const cacheKey = `${pos.fullCode}:daily:${count}`;
    const cached = state._overlayKlineCache[cacheKey];
    if (!forceRefresh && cached && Date.now() - cached.timestamp < 5 * 60 * 1000 && cached.data.length) {
      return { klines: cached.data, source: 'cache', error: '' };
    }

    let lastError = '';
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const klines = await StockAPI.getKline(pos.fullCode, 'daily', count);
        if (Array.isArray(klines) && klines.length) {
          state._overlayKlineCache[cacheKey] = { data: klines, timestamp: Date.now() };
          return { klines, source: 'network', error: '' };
        }
        lastError = '行情源返回空数据';
      } catch (error) {
        lastError = error && error.message ? error.message : '请求失败';
      }
      if (attempt === 0) await new Promise(resolve => setTimeout(resolve, 250));
    }

    // 复用主图/迷你图已经拿到的日 K，网络暂时限流时仍可展示。
    const fallback = state._klineCache[pos.fullCode];
    if (Array.isArray(fallback) && fallback.length && fallback.every(item => /^\d{4}[-/]\d{1,2}[-/]\d{1,2}$/.test(String(item.time || '')))) {
      return { klines: fallback, source: 'chart-cache', error: lastError };
    }
    return { klines: [], source: 'empty', error: lastError || '无日 K 数据' };
  }

  async function renderOverlayChart(forceRefresh = false) {
    const statusEl = document.getElementById('overlayStatus');
    const positions = getFilteredPortfolio().filter(pos => pos && pos.fullCode);
    const mode = state.overlayMode === 'price' ? 'price' : 'holding';
    const benchCode = state.overlayBenchmark || '';
    const benchMeta = benchCode ? OVERLAY_BENCHMARKS[benchCode] : null;
    const requestId = ++state._overlayRequestSeq;
    state.overlayLines = [];
    renderOverlayLegend(state.overlayLines);
    syncOverlayMetricUI();

    ChartManager.initOverlay('overlayChart', {
      market: positions[0] && positions[0].market,
      settings: state.settings
    });
    ChartManager.clearOverlay();

    if (!positions.length) {
      if (statusEl) {
        statusEl.className = 'overlay-status error';
        statusEl.textContent = '暂无持仓记录，先添加交易后再查看收益对比。';
      }
      return;
    }

    const count = Number(state.settings.klineCount) || 120;
    if (statusEl) {
      statusEl.className = 'overlay-status';
      statusEl.textContent = mode === 'holding'
        ? `正在加载 ${positions.length} 个标的的日 K 和交易记录...`
        : `正在加载 ${positions.length} 个标的的近 ${count} 根日 K...`;
    }

    let latestQuotes = {};
    if (mode === 'holding') {
      try {
        latestQuotes = await StockAPI.getQuotes(positions.map(pos => pos.fullCode)) || {};
        state.quotes = { ...state.quotes, ...latestQuotes };
      } catch (error) {
        console.warn('[Portfolio comparison] latest quotes unavailable:', error.message || String(error));
      }
    }

    // 行情源对批量历史请求较敏感，逐个加载并缓存，避免持仓较多时整批限流。
    const results = new Array(positions.length);
    for (let index = 0; index < positions.length; index++) {
      if (requestId !== state._overlayRequestSeq) return;
      const pos = positions[index];
      const loaded = await loadOverlayKline(pos, count, forceRefresh === true);
      results[index] = { pos, ...loaded };
      if (statusEl) {
        statusEl.textContent = `正在加载日 K：${index + 1}/${positions.length} · ${pos.name || pos.code}`;
      }
    }
    if (requestId !== state._overlayRequestSeq) return;

    const minimumKlineCount = mode === 'holding' ? 1 : 2;
    const valid = results.filter(result => result && result.klines.length >= minimumKlineCount);
    const failed = results.filter(result => result && result.klines.length < minimumKlineCount);

    let benchmarkPayload = null;
    if (benchMeta && valid.length) {
      if (statusEl) statusEl.textContent = `正在加载大盘基准：${benchMeta.label}...`;
      const benchLoaded = await loadOverlayKline({ fullCode: benchMeta.fullCode }, Math.max(count, 250), forceRefresh === true);
      if (requestId !== state._overlayRequestSeq) return;
      if (benchLoaded.klines && benchLoaded.klines.length >= 2) {
        benchmarkPayload = {
          key: '__benchmark',
          label: benchMeta.label,
          code: benchMeta.code,
          color: benchMeta.color,
          klineData: benchLoaded.klines
        };
      }
    }

    const prepared = ChartManager.renderOverlayLines(valid.map(result => ({
      key: result.pos.fullCode,
      label: result.pos.name || result.pos.code || result.pos.fullCode,
      code: result.pos.code,
      color: Portfolio.getColor(result.pos.colorIndex || 0),
      currency: CurrencyFX.getCurrencyByMarket(result.pos.market),
      market: result.pos.market,
      trades: result.pos.trades,
      latestPrice: latestQuotes[result.pos.fullCode] && latestQuotes[result.pos.fullCode].price,
      latestTime: getMarketToday(result.pos.market),
      klineData: result.klines
    })), { mode, settings: state.settings, benchmark: benchmarkPayload });
    state.overlayLines = prepared.lines;
    renderOverlayLegend(state.overlayLines);

    if (!prepared.lines.length) {
      if (statusEl) {
        statusEl.className = 'overlay-status error';
        statusEl.textContent = mode === 'holding'
          ? `没有找到可关联的交易记录或日 K 数据（已获取 ${valid.length}/${positions.length} 个标的），请检查交易日期和数据源。`
          : '没有足够的日 K 数据，暂时无法生成价格表现对比。';
      }
      return;
    }

    const market = positions[0].market;
    const rangeText = `${formatOverlayTime(prepared.startTime, market)} 至 ${formatOverlayTime(prepared.endTime, market)}`;
    const countShown = prepared.lines.filter(line => !line.isBenchmark).length;
    const failedText = (failed.length ? ` · ${failed.length} 个标的无足够数据` : '') +
      (benchMeta && !prepared.benchmark ? ` · ${benchMeta.label}缺少同期数据` : '');
    if (statusEl) {
      statusEl.className = failedText ? 'overlay-status' : 'overlay-status ok';
      statusEl.textContent = mode === 'holding'
        ? `交易记录收益区间：${rangeText} · 已显示 ${countShown}/${positions.length} 个标的${failedText}`
        : prepared.comparisonScope === 'individual'
          ? `各标的可用区间：${rangeText} · 已显示 ${countShown}/${positions.length} 个标的${failedText}`
          : `共同区间：${rangeText} · 已显示 ${countShown}/${positions.length} 个标的${failedText}`;
    }
  }

  // ===== 大盘指数条 =====
  function renderMarketIndicesCheckboxes() {
    const container = document.getElementById('marketIndicesCheckboxes');
    if (!container || typeof MarketAPI === 'undefined') return;
    const selected = new Set(MarketAPI.normalizeSecids(state.settings.marketIndices || MarketAPI.DEFAULT_SELECTED));
    container.innerHTML = '';
    for (const [group, indices] of Object.entries(MarketAPI.MARKETS)) {
      const label = document.createElement('div');
      label.className = 'market-group-label';
      label.textContent = group;
      container.appendChild(label);
      for (const idx of indices) {
        const lbl = document.createElement('label');
        const cb = document.createElement('input');
        cb.type = 'checkbox'; cb.value = idx.secid;
        cb.checked = selected.has(idx.secid);
        cb.addEventListener('change', async () => {
          const checked = [...container.querySelectorAll('input[type=checkbox]:checked')].map(c => c.value);
          state.settings.marketIndices = checked;
          await DB.set('settings', state.settings);
          if (state.chartSource === 'market') {
            await rebuildChartChips();
            if (state.currentStock) loadChart();
            refreshChartQuotes();
          }
          refreshMarketBar();
        });
        lbl.appendChild(cb);
         const suffix = idx.market === 'CRYPTO' ? ' (Crypto)' : '';
         lbl.appendChild(document.createTextNode(' ' + idx.name + suffix));
         container.appendChild(lbl);
      }
    }
  }

  async function refreshMarketBar() {
    const bar = document.getElementById('marketBar');
    if (!bar) return;
    const requestId = ++state._marketRequestSeq;
    const stocks = MarketAPI.getChartStocks(state.settings.marketIndices);
    const render = (quotes = {}) => {
      bar.replaceChildren();
      if (!stocks.length) {
        bar.textContent = '未选择市场标的，可在设置中勾选';
        return;
      }
      for (const stock of stocks) {
        const fresh = quotes[stock.secid];
        const item = fresh || state.marketQuotes[stock.secid];
        const fmt = item && MarketAPI.formatChange(item);
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.fullCode = stock.fullCode;
        button.className = 'market-item' + (item ? (item.change >= 0 ? ' price-up' : ' price-down') : '') + (!fresh ? ' quote-missing' : '');
        button.classList.toggle('active', state.currentStock?.fullCode === stock.fullCode);
        button.title = `查看${stock.name}K线` + (!fresh ? ' · 报价暂不可用' : '') + (stock.market === 'CRYPTO' ? ' · 涨跌幅为近24小时' : '');
        button.addEventListener('click', async () => {
          await switchChartSource('market', stock.fullCode);
          switchTab('chart');
        });
        for (const [className, value] of [['market-name', stock.name], ['market-price', fmt?.priceStr || '--'], ['market-change', fresh ? fmt?.changeStr || '--' : '暂不可用']]) {
          const span = document.createElement('span');
          span.className = className;
          span.textContent = value;
          button.appendChild(span);
        }
        bar.appendChild(button);
      }
    };
    // 定时刷新期间保留上一帧报价，首次加载先生成可点击的入口。
    if (!bar.querySelector('.market-item') || stocks.map(stock => stock.fullCode).join(',') !== [...bar.querySelectorAll('.market-item')].map(btn => btn.dataset.fullCode).join(',')) render();
    try {
      const interval = state.settings.refreshInterval ?? 10;
      const data = await MarketAPI.fetchAll(state.settings.marketIndices, interval * 1000);
      if (requestId !== state._marketRequestSeq) return;
      const quotes = Object.fromEntries(data.map(item => [item.secid, item]));
      Object.assign(state.marketQuotes, quotes);
      render(quotes);
      const alertQuotes = {};
      for (const item of data) {
        const fc = String(item.secid || '').startsWith('CRYPTO:') ? item.secid : `INDEX:${item.secid}`;
        alertQuotes[fc] = item;
      }
      checkPriceAlerts(alertQuotes);
    } catch (err) {
      if (requestId !== state._marketRequestSeq) return;
      console.error('[Market] refreshMarketBar error:', err);
      render();
    }
  }

  // ===== 弹窗（独立窗口） =====
  function openPopoutWindow() {
    if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.sendMessage) return;
    chrome.runtime.sendMessage({ type: 'sp:open-window' });
  }

  // ===== 插件内涨跌幅/价格预警（无需 notifications 权限） =====
  function updateAlertsBadge() {
    const badge = document.getElementById('alertsBadge');
    if (!badge) return;
    const count = state.unreadAlertCount;
    badge.hidden = !(count > 0);
    badge.textContent = count > 99 ? '99+' : String(count);
  }

  function showAlertToast(item) {
    const container = document.getElementById('alertToastContainer');
    if (!container) return;
    const toast = document.createElement('div');
    const isDown = item.type === 'change_down' || item.type === 'price_below';
    toast.className = `alert-toast ${isDown ? 'down' : 'up'}`;

    const body = document.createElement('div');
    body.className = 'alert-toast-body';
    const title = document.createElement('div');
    title.className = 'alert-toast-title';
    title.textContent = `🔔 ${item.name} (${item.code}) ${item.conditionText}`;
    const meta = document.createElement('div');
    meta.className = 'alert-toast-meta';
    const pctText = item.changePercent != null ? ` (${formatChange(item.changePercent)})` : '';
    meta.textContent = `当前 ${formatPrice(item.price, item.market)}${pctText}`;
    body.appendChild(title);
    body.appendChild(meta);

    const actions = document.createElement('div');
    actions.className = 'alert-toast-actions';
    const viewBtn = document.createElement('button');
    viewBtn.className = 'secondary-btn';
    viewBtn.textContent = '看K线';
    viewBtn.addEventListener('click', async () => {
      toast.remove();
      const stock = { fullCode: item.fullCode, code: item.code, name: item.name, market: item.market };
      if (item.fullCode.startsWith('INDEX:')) {
        const secid = item.fullCode.slice(6);
        const selected = MarketAPI.normalizeSecids(state.settings.marketIndices || MarketAPI.DEFAULT_SELECTED);
        if (!selected.includes(secid)) {
          const extras = (state.chartExtras.market || []).filter(s => s.fullCode !== item.fullCode);
          state.chartExtras.market = [...extras, { ...stock, secid, kind: 'index', fromSource: false }];
        }
        await switchChartSource('market', item.fullCode);
      } else {
        await addChartStock(stock);
      }
      switchTab('chart');
    });
    const closeBtn = document.createElement('button');
    closeBtn.className = 'secondary-btn';
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', () => toast.remove());
    actions.appendChild(viewBtn);
    actions.appendChild(closeBtn);

    toast.appendChild(body);
    toast.appendChild(actions);
    container.appendChild(toast);
    // 最多保留 3 条同屏提示，12 秒后自动淡出
    while (container.children.length > 3) container.firstElementChild.remove();
    setTimeout(() => { if (toast.parentNode) toast.remove(); }, 12000);
  }

  async function writeAlertData(update) {
    // 侧边栏与独立窗口同时刷新时，先读取最新规则再更新，避免重复触发或覆盖修改。
    const write = async () => {
      const [rules, logs] = await Promise.all([DB.get('priceAlerts', []), DB.get('alertLogs', [])]);
      const next = update(rules, logs);
      if (!next) return;
      await DB.setMany(next);
      state.priceAlerts = next.priceAlerts ?? rules;
      state.alertLogs = next.alertLogs ?? logs;
      if (document.getElementById('alertsModal')?.style.display === 'flex') renderAlertsModal();
    };
    if (navigator.locks) await navigator.locks.request('stock-pulse-alerts', write);
    else await write();
  }

  async function checkPriceAlerts(quotesMap) {
    if (typeof AlertsEngine === 'undefined' || !state.priceAlerts.some(rule => rule.enabled) || !quotesMap) return;
    let triggered = [];
    try {
      await writeAlertData((rules, logs) => {
        const result = AlertsEngine.evaluate(rules, quotesMap, getMarketToday);
        triggered = result.triggered;
        if (result.changed) return { priceAlerts: result.updatedAlerts, alertLogs: [...triggered, ...logs].slice(0, 50) };
      });
    } catch (err) {
      console.warn('[Alerts] Failed to store triggers:', err);
      return;
    }
    state.unreadAlertCount += triggered.length;
    updateAlertsBadge();
    let shouldChime = false;
    for (const item of triggered) {
      showAlertToast(item);
      if (item.sound) shouldChime = true;
    }
    if (shouldChime) AlertsEngine.playChime();
  }

  async function refreshAlertOnlyQuotes(codes) {
    const monitored = codes || state.priceAlerts.filter(a => a.enabled &&
      (a.repeat !== 'daily' || a.lastTriggeredDate !== getMarketToday(a.market))
    ).map(a => a.fullCode);
    if (!monitored.length) return;
    try {
      const quotes = await StockAPI.getQuotes([...new Set(monitored)]);
      state.quotes = { ...state.quotes, ...quotes };
      await checkPriceAlerts(quotes);
    } catch (_) {}
  }

  function openAlertsModal(prefillStock) {
    state.unreadAlertCount = 0;
    updateAlertsBadge();
    const stock = prefillStock || state.currentStock;
    const searchEl = document.getElementById('alertStockSearch');
    const codeEl = document.getElementById('alertStockCode');
    const labelEl = document.getElementById('alertStockLabel');
    delete searchEl.dataset.stock;
    if (stock && stock.fullCode) {
      codeEl.value = stock.fullCode;
      labelEl.textContent = `${stock.name || stock.code} (${stock.code})`;
      searchEl.value = stock.name || stock.code;
      searchEl.dataset.stock = JSON.stringify({
        fullCode: stock.fullCode, code: stock.code, name: stock.name || stock.code, market: stock.market
      });
    } else {
      codeEl.value = '';
      labelEl.textContent = '';
      searchEl.value = '';
    }
    document.getElementById('alertThreshold').value = '';
    renderAlertsModal();
    openModal('alertsModal');
  }

  function renderAlertsModal() {
    const ruleList = document.getElementById('alertsRuleList');
    const logList = document.getElementById('alertsLogList');
    const countEl = document.getElementById('alertsRuleCount');
    if (countEl) countEl.textContent = `${state.priceAlerts.length} 条`;

    if (ruleList) {
      ruleList.replaceChildren();
      if (!state.priceAlerts.length) {
        const empty = document.createElement('div');
        empty.className = 'skill-hint';
        empty.textContent = '暂无预警规则，请在上方添加。';
        ruleList.appendChild(empty);
      } else {
        for (const rule of state.priceAlerts) {
          const item = document.createElement('div');
          item.className = `alert-rule-item${rule.enabled ? '' : ' disabled'}`;
          const main = document.createElement('div');
          main.className = 'alert-rule-main';
          const title = document.createElement('div');
          title.className = 'alert-rule-title';
          title.textContent = `${rule.name} (${rule.code}) · ${AlertsEngine.formatCondition(rule)}`;
          const sub = document.createElement('div');
          sub.className = 'alert-rule-sub';
          const freq = rule.repeat === 'once' ? '仅一次' : '每日一次';
          const triggeredText = rule.lastTriggeredDate ? ` · 上次触发 ${rule.lastTriggeredDate}` : '';
          sub.textContent = `${rule.enabled ? '监控中' : '已暂停'} · ${freq}${rule.sound ? ' · 声音' : ''}${triggeredText}`;
          main.appendChild(title);
          main.appendChild(sub);

          const actions = document.createElement('div');
          actions.className = 'alert-rule-actions';
          const toggleBtn = document.createElement('button');
          toggleBtn.className = 'secondary-btn';
          toggleBtn.textContent = rule.enabled ? '暂停' : '启用';
          toggleBtn.addEventListener('click', async () => {
            try {
              const enabled = !rule.enabled;
              await writeAlertData(rules => ({ priceAlerts: rules.map(item => {
                if (item.id !== rule.id) return item;
                return enabled && item.repeat === 'once'
                  ? { ...item, enabled, lastTriggeredDate: '', lastTriggeredAt: 0, lastTriggeredValue: null }
                  : { ...item, enabled };
              }) }));
              if (enabled) await refreshAlertOnlyQuotes([rule.fullCode]);
            } catch (err) { alert(err.message || '预警规则保存失败'); }
          });
          const delBtn = document.createElement('button');
          delBtn.className = 'danger-btn';
          delBtn.textContent = '删除';
          delBtn.addEventListener('click', async () => {
            try {
              await writeAlertData(rules => ({ priceAlerts: rules.filter(item => item.id !== rule.id) }));
            } catch (err) { alert(err.message || '删除预警失败'); }
          });
          actions.appendChild(toggleBtn);
          actions.appendChild(delBtn);

          item.appendChild(main);
          item.appendChild(actions);
          ruleList.appendChild(item);
        }
      }
    }

    if (logList) {
      logList.replaceChildren();
      if (!state.alertLogs.length) {
        const empty = document.createElement('div');
        empty.className = 'skill-hint';
        empty.textContent = '暂无触发记录。';
        logList.appendChild(empty);
      } else {
        for (const log of state.alertLogs.slice(0, 20)) {
          const item = document.createElement('div');
          item.className = 'alert-log-item';
          const timeStr = log.triggeredAt ? new Date(log.triggeredAt).toLocaleString('zh-CN', { hour12: false }) : (log.date || '');
          const pct = log.changePercent != null ? ` (${formatChange(log.changePercent)})` : '';
          item.innerHTML = `<div class="alert-rule-main"><div class="alert-rule-title">${escapeHtml(log.name)} (${escapeHtml(log.code)}) · ${escapeHtml(log.conditionText)}</div><div class="alert-rule-sub">${escapeHtml(timeStr)} · 现价 ${escapeHtml(formatPrice(log.price, log.market))}${escapeHtml(pct)}</div></div>`;
          logList.appendChild(item);
        }
      }
    }
  }

  async function addPriceAlert() {
    const fullCode = document.getElementById('alertStockCode').value.trim();
    const type = document.getElementById('alertType').value;
    const threshold = parseFloat(document.getElementById('alertThreshold').value);
    const repeat = document.getElementById('alertRepeat').value;
    const sound = document.getElementById('alertSound').checked;
    const searchEl = document.getElementById('alertStockSearch');
    let stockMeta = { fullCode, code: fullCode.split(':')[1] || '', name: '', market: fullCode.split(':')[0] || '' };
    if (searchEl.dataset.stock) {
      try {
        const parsed = JSON.parse(searchEl.dataset.stock);
        if (parsed.fullCode === fullCode) stockMeta = parsed;
      } catch (_) {}
    }
    const candidate = AlertsEngine.normalizeAlert({
      ...stockMeta, type, threshold, repeat, sound, enabled: true
    });
    const err = AlertsEngine.validateAlert(candidate);
    if (err) { alert(err); return; }
    const addBtn = document.getElementById('addAlertBtn');
    addBtn.disabled = true;
    try {
      await writeAlertData(rules => ({ priceAlerts: [candidate, ...rules] }));
      document.getElementById('alertThreshold').value = '';
      await refreshAlertOnlyQuotes([candidate.fullCode]);
    } catch (err) {
      alert(err.message || '预警规则保存失败');
    } finally {
      addBtn.disabled = false;
    }
  }

  // ===== AI 助手（流式输出 + Markdown + 多轮追问 + 历史记录） =====
  function getStockAIHistory(fullCode) {
    if (!fullCode) return [];
    return state.aiHistory.filter(h => h.fullCode === fullCode);
  }

  function renderAIHistorySelect() {
    const sel = document.getElementById('aiHistorySelect');
    if (!sel) return;
    const stock = state.currentStock;
    const items = stock ? getStockAIHistory(stock.fullCode) : [];
    sel.innerHTML = '';
    const first = document.createElement('option');
    first.value = '';
    first.textContent = `历史记录 (${items.length})`;
    sel.appendChild(first);
    for (const h of items) {
      const opt = document.createElement('option');
      opt.value = h.id;
      const dt = h.createdAt ? new Date(h.createdAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }) : '';
      opt.textContent = `${dt} · ${h.skillName || 'AI 分析'}`;
      if (state.aiSession && state.aiSession.id === h.id) opt.selected = true;
      sel.appendChild(opt);
    }
  }

  async function updateAIHistory(update) {
    const write = async () => {
      const history = update(await DB.get('aiHistory', []));
      if (!history) return;
      await DB.set('aiHistory', history);
      state.aiHistory = history;
      renderAIHistorySelect();
    };
    if (navigator.locks) await navigator.locks.request('stock-pulse-ai-history', write);
    else await write();
  }

  function resetAISession() {
    state.aiDataRevision++;
    state.aiSession = null;
    state.aiStreamAbort?.();
    document.getElementById('aiFollowupInput').value = '';
    renderAIChatThread();
  }

  async function saveAISessionToHistory(session, revision) {
    if (!session || !session.fullCode) return;
    const snapshot = {
      id: session.id,
      fullCode: session.fullCode,
      stockName: session.stockName,
      skillId: session.skillId,
      skillName: session.skillName,
      createdAt: session.createdAt,
      updatedAt: Date.now(),
      messages: session.messages.map(m => ({ ...m }))
    };
    await updateAIHistory(history => {
      if (revision !== state.aiDataRevision) return;
      // 每只股票最多保留 5 条，总计最多 30 条。
      const perStock = new Map();
      const pruned = [];
      for (const h of [snapshot, ...history.filter(item => item.id !== session.id)]) {
        const cnt = perStock.get(h.fullCode) || 0;
        if (cnt < 5 && pruned.length < 30) {
          perStock.set(h.fullCode, cnt + 1);
          pruned.push(h);
        }
      }
      return pruned;
    });
  }

  function renderAIChatThread(scrollToEnd = false) {
    const thread = document.getElementById('aiChatThread');
    const followupBar = document.getElementById('aiFollowupBar');
    if (!thread) return;
    const session = state.aiSession;
    const wrap = thread.parentElement;
    const sameThread = session && thread.dataset.sessionId === session.id;
    const scrollTop = wrap?.scrollTop || 0;
    const stickToBottom = scrollToEnd || !sameThread || !wrap || wrap.scrollHeight - scrollTop - wrap.clientHeight < 24;
    const openReasoning = new Set(sameThread
      ? [...thread.querySelectorAll('.ai-reasoning[open]')].map(el => el.parentElement.dataset.messageIndex)
      : []);
    thread.dataset.sessionId = session?.id || '';
    thread.replaceChildren();
    if (!session || !session.messages || !session.messages.length) {
      const empty = document.createElement('div');
      empty.className = 'ai-thread-empty';
      empty.textContent = '选择 Skill 后点击「运行分析」，支持流式输出、Markdown 排版与多轮追问。';
      thread.appendChild(empty);
      if (followupBar) followupBar.style.display = 'none';
      return;
    }

    for (const [index, msg] of session.messages.entries()) {
      if (msg.role === 'system') continue;
      const box = document.createElement('div');
      box.className = `ai-msg ${msg.role === 'user' ? 'ai-msg-user' : 'ai-msg-assistant'}`;
      box.dataset.messageIndex = String(index);

      if (msg.role === 'user') {
        box.textContent = msg.displayLabel || msg.content;
      } else {
        const head = document.createElement('div');
        head.className = 'ai-msg-head';
        const roleLabel = document.createElement('span');
        roleLabel.textContent = msg.label || session.skillName || 'AI 分析';
        const copyBtn = document.createElement('button');
        copyBtn.className = 'secondary-btn ai-msg-copy';
        copyBtn.textContent = '复制';
        copyBtn.disabled = !msg.content;
        copyBtn.addEventListener('click', async () => {
          try {
            await navigator.clipboard.writeText(msg.content || '');
            copyBtn.textContent = '已复制';
            setTimeout(() => { copyBtn.textContent = '复制'; }, 1200);
          } catch (_) {}
        });
        head.appendChild(roleLabel);
        head.appendChild(copyBtn);
        box.appendChild(head);

        if (msg.reasoning) {
          const details = document.createElement('details');
          details.className = 'ai-reasoning';
          details.open = openReasoning.has(box.dataset.messageIndex);
          const summary = document.createElement('summary');
          summary.textContent = '思考过程（点击展开）';
          const rBody = document.createElement('div');
          rBody.className = 'ai-reasoning-body';
          rBody.textContent = msg.reasoning;
          details.appendChild(summary);
          details.appendChild(rBody);
          box.appendChild(details);
        }

        const body = document.createElement('div');
        body.className = 'ai-md-body';
        if (msg.content) {
          body.innerHTML = typeof MarkdownLite !== 'undefined'
            ? MarkdownLite.render(msg.content)
            : escapeHtml(msg.content).replace(/\n/g, '<br>');
        } else if (!msg.error) {
          const hint = document.createElement('span');
          hint.className = 'hint';
          hint.textContent = msg.finished ? (msg.stopped ? '生成已停止' : '模型未返回正文内容') : '正在思考与生成...';
          body.appendChild(hint);
        }
        if (msg.error) {
          const error = document.createElement('pre');
          error.className = 'md-pre';
          error.textContent = '分析失败：' + msg.error;
          body.appendChild(error);
        }
        box.appendChild(body);
      }
      thread.appendChild(box);
    }

    if (wrap) wrap.scrollTop = stickToBottom ? wrap.scrollHeight : scrollTop;
    const canFollowUp = session.messages.some(msg => msg.role === 'assistant' && msg.content && !msg.error);
    if (followupBar) followupBar.style.display = canFollowUp ? 'flex' : 'none';
  }

  function openAIModal() {
    const stock = state.currentStock;
    const infoEl = document.getElementById('aiStockInfo');
    if (stock) {
      infoEl.textContent = `${stock.name} (${stock.code})`;
    } else {
      infoEl.textContent = '请先在 K 线图选择一只股票';
    }
    document.getElementById('aiExtraPrompt').value = '';
    if (!document.getElementById('aiRunBtn').disabled) document.getElementById('aiStatus').textContent = '';
    if (stock?.fullCode !== state.aiSession?.fullCode) {
      state.aiStreamAbort?.();
      const latest = stock ? getStockAIHistory(stock.fullCode)[0] : null;
      state.aiSession = latest ? { ...latest, messages: latest.messages.map(m => ({ ...m })) } : null;
    }
    renderAISkills();
    renderAIHistorySelect();
    renderAIChatThread(true);
    openModal('aiModal');
  }

  async function renderAISkills() {
    const list = document.getElementById('aiSkillsList');
    const skills = await Skills.list();
    list.innerHTML = '';
    for (const s of skills) {
      const card = document.createElement('label');
      card.className = 'ai-skill-card';
      card.innerHTML = `
        <input type="radio" name="ai-skill" value="${escapeHtml(s.id)}" ${skills.indexOf(s) === 0 ? 'checked' : ''}>
        <div>
          <div class="ai-skill-name">${escapeHtml(s.name)}${s.builtin ? ' <span class="badge">内置</span>' : ''}</div>
          <div class="ai-skill-desc">${escapeHtml(s.description || '')}</div>
        </div>
      `;
      list.appendChild(card);
    }
  }

  function setAIRequestBusy(busy) {
    for (const id of ['aiRunBtn', 'aiFollowupBtn', 'aiHistorySelect', 'aiClearHistoryBtn']) {
      document.getElementById(id).disabled = busy;
    }
  }

  async function streamAssistantReply(session, statusEl) {
    const stopBtn = document.getElementById('aiStopBtn');
    const revision = state.aiDataRevision;
    const apiMessages = session.messages
      .filter(m => !m.failed && (m.role !== 'assistant' || (m.content && !m.error)))
      .map(m => ({ role: m.role, content: m.content }));

    const userMsg = session.messages[session.messages.length - 1];
    const assistantMsg = { role: 'assistant', content: '', reasoning: '', label: session.skillName || 'AI 分析' };
    session.messages.push(assistantMsg);
    renderAIChatThread(true);

    setAIRequestBusy(true);
    stopBtn.style.display = '';

    let rafId = null;
    const scheduleRender = () => {
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        renderAIChatThread();
      });
    };

    const { promise, abort } = LLM.chatStream({ messages: apiMessages, temperature: 0.5 }, {
      onReasoning: (_delta, fullReasoning) => {
        assistantMsg.reasoning = fullReasoning;
        statusEl.textContent = '模型推理中...';
        scheduleRender();
      },
      onChunk: (_delta, fullContent) => {
        assistantMsg.content = fullContent;
        statusEl.textContent = '流式生成中...';
        scheduleRender();
      }
    });
    state.aiStreamAbort = abort;

    try {
      const res = await promise;
      if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
      assistantMsg.content = res.content || assistantMsg.content;
      assistantMsg.reasoning = res.reasoning || assistantMsg.reasoning;
      assistantMsg.finished = true;
      assistantMsg.stopped = res.aborted;
      if (!assistantMsg.content && userMsg) userMsg.failed = true;
      renderAIChatThread();
      statusEl.textContent = res.aborted ? '已停止' : (assistantMsg.content ? '完成' : '未返回正文');
      if (assistantMsg.content || assistantMsg.reasoning) {
        try { await saveAISessionToHistory(session, revision); }
        catch (err) { statusEl.textContent += ' · 历史保存失败'; }
      }
    } catch (err) {
      if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
      assistantMsg.error = err.message || String(err);
      if (userMsg) userMsg.failed = true;
      renderAIChatThread();
      statusEl.textContent = '请求失败';
    } finally {
      state.aiStreamAbort = null;
      setAIRequestBusy(false);
      stopBtn.style.display = 'none';
    }
  }

  async function runAISkill() {
    if (document.getElementById('aiRunBtn').disabled) return;
    if (!state.currentStock) {
      alert('请先在 K 线图选择一只股票');
      return;
    }
    if (!state.settings.llmApiKey) {
      if (confirm('尚未配置 LLM API Key，是否打开设置？')) {
        closeAllModals();
        document.getElementById('settingsBtn').click();
      }
      return;
    }
    const sel = document.querySelector('input[name="ai-skill"]:checked');
    if (!sel) { alert('请选择一个 Skill'); return; }
    const skillId = sel.value;
    const stock = state.currentStock;
    const revision = state.aiDataRevision;
    const extra = document.getElementById('aiExtraPrompt').value.trim();
    const statusEl = document.getElementById('aiStatus');

    statusEl.textContent = '正在拉取行情和 K 线...';
    setAIRequestBusy(true);

    try {
      const klines = await StockAPI.getKline(stock.fullCode, 'daily', state.settings.klineCount);
      state._klineCache[stock.fullCode] = klines;
      const quotes = await StockAPI.getQuotes([stock.fullCode]);
      const q = quotes[stock.fullCode] || {};
      if (q.name && q.name !== stock.name) { stock.name = q.name; }
      statusEl.textContent = '正在拉取基本面和公告...';
      const enrichment = await Enrichment.fetchAll(stock.fullCode).catch(() => ({}));
      statusEl.textContent = '连接大模型（流式）...';
      const prepared = await Skills.preparePrompt(skillId, stock, { quote: q, kline: klines, enrichment }, extra);
      if (revision !== state.aiDataRevision || state.currentStock?.fullCode !== stock.fullCode) return;
      state.aiSession = {
        id: crypto.randomUUID(),
        fullCode: stock.fullCode,
        stockName: stock.name || stock.code,
        skillId: prepared.skill.id,
        skillName: prepared.skill.name,
        createdAt: Date.now(),
        messages: [
          { role: 'system', content: prepared.system },
          {
            role: 'user',
            content: prepared.user,
            displayLabel: `运行「${prepared.skill.name}」${extra ? ' · 补充：' + extra : ''}`
          }
        ]
      };
      await streamAssistantReply(state.aiSession, statusEl);
    } catch (err) {
      statusEl.textContent = '准备上下文失败：' + (err.message || err);
    } finally {
      setAIRequestBusy(false);
    }
  }

  async function sendAIFollowup() {
    const input = document.getElementById('aiFollowupInput');
    const statusEl = document.getElementById('aiStatus');
    const question = (input && input.value || '').trim();
    if (!question || !state.aiSession) return;
    if (document.getElementById('aiRunBtn').disabled || state.aiSession.fullCode !== state.currentStock?.fullCode) return;
    input.value = '';
    state.aiSession.messages.push({ role: 'user', content: question, displayLabel: question });
    statusEl.textContent = '连接大模型（流式）...';
    await streamAssistantReply(state.aiSession, statusEl);
  }

  // ===== Skills 管理 =====
  function openSkillsModal() {
    renderSkillsList();
    switchSkillsTab('list');
    document.getElementById('editingSkillId').value = '';
    clearSkillForm();
    openModal('skillsModal');
  }

  function switchSkillsTab(tab) {
    document.querySelectorAll('.skills-tab-btn').forEach(b =>
      b.classList.toggle('active', b.dataset.skillsTab === tab));
    document.getElementById('skillsListPanel').style.display = tab === 'list' ? 'block' : 'none';
    document.getElementById('skillsEditPanel').style.display = tab === 'edit' ? 'block' : 'none';
    document.getElementById('skillsImportPanel').style.display = tab === 'import' ? 'block' : 'none';
  }

  async function renderSkillsList() {
    const list = document.getElementById('skillsList');
    const skills = await Skills.list();
    // 检测哪些是覆盖了内置的 _user 版本
    const userSkills = await DB.get('userSkills', []);
    const userOverrideIds = new Set(userSkills.filter(s => s.id.endsWith('_user')).map(s => s.id));
    list.innerHTML = '';
    for (const s of skills) {
      const card = document.createElement('div');
      card.className = 'skill-card';
      const licenseTag = s.license ? ` <span class="badge badge-license">${escapeHtml(s.license)}</span>` : '';
      const isOverride = userOverrideIds.has(s.id);
      const badge = s.builtin ? ' <span class="badge">内置</span>'
        : isOverride ? ' <span class="badge" style="background:#e67e22">已修改</span>'
        : '';
      card.innerHTML = `
        <div class="skill-card-main">
          <div class="skill-card-name">${escapeHtml(s.name)}${badge}${licenseTag}</div>
          <div class="skill-card-desc">${escapeHtml(s.description || '')}</div>
        </div>
        <div class="skill-card-actions">
          <button class="secondary-btn skill-copy" data-id="${escapeHtml(s.id)}" title="复制为 SKILL.md">📋 复制</button>
          <button class="secondary-btn skill-edit" data-id="${escapeHtml(s.id)}">编辑</button>
          ${isOverride ? '<button class="secondary-btn skill-reset" data-id="' + escapeHtml(s.id) + '" title="恢复内置默认">重置</button>' : ''}
          ${s.builtin ? '' : '<button class="danger-btn skill-del" data-id="' + escapeHtml(s.id) + '">删除</button>'}
        </div>
      `;
      card.querySelector('.skill-copy').addEventListener('click', () => copySkillAsMarkdown(s.id));
      card.querySelector('.skill-edit').addEventListener('click', () => loadSkillToForm(s.id));
      const delBtn = card.querySelector('.skill-del');
      if (delBtn) {
        delBtn.addEventListener('click', async () => {
          if (!confirm(`确认删除 Skill「${s.name}」？`)) return;
          await Skills.remove(s.id);
          renderSkillsList();
        });
      }
      const resetBtn = card.querySelector('.skill-reset');
      if (resetBtn) {
        resetBtn.addEventListener('click', async () => {
          if (!confirm(`确认将「${s.name}」恢复为内置默认？您的修改将丢失。`)) return;
          await Skills.remove(s.id);
          renderSkillsList();
        });
      }
      list.appendChild(card);
    }
  }

  async function copySkillAsMarkdown(skillId) {
    const s = await Skills.get(skillId);
    if (!s) return;
    const md = Skills.toMarkdown(s);
    try {
      await navigator.clipboard.writeText(md);
      flashStatus('aiStatus', '✓ 已复制为 SKILL.md 到剪贴板，可粘贴到任何 LLM 平台');
    } catch (e) {
      // 降级方案：弹窗显示让用户手动复制
      prompt('复制以下 SKILL.md 内容（Ctrl+A 全选 → Ctrl+C 复制）：', md);
    }
  }

  async function importSkillFromMarkdown() {
    const text = document.getElementById('skillImportText').value.trim();
    const status = document.getElementById('skillImportStatus');
    if (!text) {
      status.textContent = '✗ 内容为空';
      status.className = 'skill-import-status error';
      return;
    }
    try {
      const skill = Skills.fromMarkdown(text);
      if (!skill.systemPrompt && !skill.userTemplate) {
        status.textContent = '✗ 解析失败：找不到「## 系统提示词」或「## 用户提示词模板」代码块';
        status.className = 'skill-import-status error';
        return;
      }
      await Skills.save(skill);
      status.textContent = `✓ 已导入「${skill.name}」`;
      status.className = 'skill-import-status success';
      document.getElementById('skillImportText').value = '';
      await renderSkillsList();
      setTimeout(() => switchSkillsTab('list'), 800);
    } catch (e) {
      status.textContent = '✗ 解析失败：' + e.message;
      status.className = 'skill-import-status error';
    }
  }

  function fillImportExample() {
    const s = Skills._BUILTIN[0];
    document.getElementById('skillImportText').value = Skills.toMarkdown(s);
  }

  // 简易 HTML escape
  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // 通用状态提示（3 秒自动清空）
  function flashStatus(elementId, message) {
    const el = document.getElementById(elementId);
    if (!el) return;
    const oldText = el.textContent;
    el.textContent = message;
    setTimeout(() => { if (el.textContent === message) el.textContent = oldText; }, 3000);
  }

  async function loadSkillToForm(id) {
    const s = await Skills.get(id);
    if (!s) return;
    document.getElementById('editingSkillId').value = s.id;
    document.getElementById('skillName').value = s.name;
    document.getElementById('skillDesc').value = s.description || '';
    document.getElementById('skillSystem').value = s.systemPrompt || '';
    document.getElementById('skillTemplate').value = s.userTemplate || '';
    switchSkillsTab('edit');
  }

  function clearSkillForm() {
    document.getElementById('editingSkillId').value = '';
    document.getElementById('skillName').value = '';
    document.getElementById('skillDesc').value = '';
    document.getElementById('skillSystem').value = '';
    document.getElementById('skillTemplate').value = '';
  }

  async function saveSkill() {
    const name = document.getElementById('skillName').value.trim();
    const desc = document.getElementById('skillDesc').value.trim();
    const sys = document.getElementById('skillSystem').value.trim();
    const tpl = document.getElementById('skillTemplate').value.trim();
    if (!name || !sys || !tpl) { alert('名称/系统提示词/用户提示词模板 都不能为空'); return; }
    const editingId = document.getElementById('editingSkillId').value;
    const all = await Skills.list();
    const existing = editingId ? all.find(s => s.id === editingId) : null;
    const skill = {
      id: existing ? existing.id : ('user_' + Date.now()),
      name, description: desc, systemPrompt: sys, userTemplate: tpl,
      builtin: existing ? !!existing.builtin : false
    };
    await Skills.save(skill);
    clearSkillForm();
    switchSkillsTab('list');
    renderSkillsList();
  }

  async function testLLMConnection() {
    const statusEl = document.getElementById('llmTestStatus');
    const copyBtn = document.getElementById('llmCopyBtn');
    const maxTokens = state.settings.llmMaxTokens || 4096;
    statusEl.textContent = `测试中…（最长 30s，max tokens: ${maxTokens}）`;
    statusEl.className = 'llm-test-status';
    statusEl.removeAttribute('title');
    if (copyBtn) copyBtn.style.display = 'none';
    try {
      const res = await LLM.chat({
        system: 'You are a ping service. Reply with the single word PONG.',
        user: 'ping',
        temperature: 0
      });
      // 有 usage 说明连接通了（即使 content 为空也可能是推理模型 token 不够）
      const hasUsage = res && res.usage && (res.usage.total_tokens > 0 || res.usage.completion_tokens > 0);
      if (res && res.content) {
        const preview = res.content.replace(/\s+/g, ' ').slice(0, 60);
        statusEl.textContent = `✓ 连接成功（max tokens: ${maxTokens}，模型返回：${preview}）`;
        statusEl.classList.add('ok');
      } else if (hasUsage) {
        // 连接通了但 content 为空 → 推理模型 token 不够输出正文
        statusEl.textContent = `✓ 连接成功（max tokens: ${maxTokens}，模型已响应，但 content 为空）`;
        statusEl.classList.add('ok');
      } else {
        statusEl.textContent = `⚠ 返回为空（max tokens: ${maxTokens}，无 usage 数据，模型可能未正常工作）`;
        statusEl.classList.add('warn');
      }
    } catch (err) {
      const raw = (err && err.message) || String(err);
      statusEl.textContent = '✗ ' + raw;
      statusEl.classList.add('err');
      statusEl.title = raw;
      if (copyBtn) {
        copyBtn.style.display = '';
        copyBtn.dataset.text = raw;
      }
    }
  }

  async function copyLLMError() {
    const btn = document.getElementById('llmCopyBtn');
    const text = btn && btn.dataset.text;
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      const old = btn.textContent;
      btn.textContent = '✓ 已复制';
      setTimeout(() => { btn.textContent = old; }, 1500);
    } catch (e) {
      btn.textContent = '复制失败';
    }
  }

  // ===== K线 AI 解读（顶栏按钮） =====
  async function runChartAI() {
    if (!state.currentStock) {
      alert('请先在 K 线图选择一只股票');
      return;
    }
    openAIModal();
  }

  // ===== Modals =====
  function openModal(modalId) {
    document.getElementById('modalOverlay').style.display = 'flex';
    document.getElementById(modalId).style.display = 'flex';
  }

  function closeAllModals() {
    document.getElementById('modalOverlay').style.display = 'none';
    document.querySelectorAll('.modal').forEach(m => m.style.display = 'none');
  }

  function syncPositionDirectionFields() {
    const dir = document.getElementById('posDirection').value;
    const priceGroup = document.getElementById('posPriceGroup');
    const priceLabel = document.getElementById('posPriceLabel');
    const priceInput = document.getElementById('posPrice');
    const qtyGroup = document.getElementById('posQuantityGroup');
    const qtyLabel = document.getElementById('posQuantityLabel');
    const qtyInput = document.getElementById('posQuantity');
    const feeRow = document.getElementById('posFeeRow');
    const taxGroup = document.getElementById('posTaxGroup');

    if (dir === 'dividend') {
      priceGroup.style.display = '';
      priceLabel.textContent = '现金分红总额';
      priceInput.placeholder = '如：250.00';
      qtyGroup.style.display = 'none';
      feeRow.style.display = '';
      taxGroup.style.display = '';
    } else if (dir === 'split') {
      priceGroup.style.display = 'none';
      qtyGroup.style.display = '';
      qtyLabel.textContent = '拆股/送转倍数（1拆2 填 2）';
      qtyInput.placeholder = '如：2 或 1.5';
      feeRow.style.display = 'none';
      taxGroup.style.display = 'none';
    } else {
      priceGroup.style.display = '';
      priceLabel.textContent = '价格';
      priceInput.placeholder = '0.00';
      qtyGroup.style.display = '';
      qtyLabel.textContent = '数量（按市场单位）';
      qtyInput.placeholder = '0';
      feeRow.style.display = '';
      taxGroup.style.display = '';
    }
  }

  function openPositionModal(existingPos) {
    const searchEl = document.getElementById('posStockSearch');
    delete searchEl.dataset.stock;
    const market = existingPos?.market || 'SH';
    document.getElementById('posDate').value = typeof TimeUtils !== 'undefined'
      ? TimeUtils.todayInputValue(TimeUtils.getExchangeTimeZone(market))
      : new Date().toISOString().split('T')[0];
    document.getElementById('posPrice').value = '';
    document.getElementById('posQuantity').value = '';
    document.getElementById('posTime').value = '';
    document.getElementById('posCommission').value = '';
    document.getElementById('posStampTax').value = '';
    document.getElementById('posNote').value = '';
    document.getElementById('posDirection').value = 'buy';
    const accountInput = document.getElementById('posAccount');
    const accountList = document.getElementById('posAccountList');
    if (accountList) {
      accountList.replaceChildren();
      for (const acc of getPortfolioAccounts()) {
        const opt = document.createElement('option');
        opt.value = acc;
        accountList.appendChild(opt);
      }
    }
    if (accountInput) accountInput.value = existingPos?.account || '';
    syncPositionDirectionFields();
    if (existingPos) {
      document.getElementById('posStockCode').value = existingPos.fullCode;
      document.getElementById('posStockLabel').textContent = `${existingPos.name} (${existingPos.code})`;
      document.getElementById('posStockSearch').value = existingPos.name;
      document.getElementById('posStockSearch').disabled = true;
    } else {
      document.getElementById('posStockCode').value = '';
      document.getElementById('posStockLabel').textContent = '';
      document.getElementById('posStockSearch').value = '';
      document.getElementById('posStockSearch').disabled = false;
    }
    openModal('addPositionModal');
  }

  // ===== Batch Import =====
  async function handleBatchWatchlist() {
    const text = document.getElementById('batchWatchInput').value.trim();
    const statusEl = document.getElementById('batchWatchStatus');
    const submitBtn = document.getElementById('batchWatchSubmit');
    if (!text) return;
    submitBtn.disabled = true;
    statusEl.innerHTML = '解析中...';
    const parsed = parseBatchTargets(text);
    if (!parsed.length) {
      statusEl.innerHTML = '<span class="err">未识别到有效标的（代码 / 名称 / 合约地址）</span>';
      submitBtn.disabled = false;
      return;
    }
    // Search each target to get canonical result
    statusEl.innerHTML = `识别到 ${parsed.length} 个目标，正在查询...`;
    const resolved = [];
    for (const p of parsed) {
      const results = await StockAPI.search(p.value);
      let match = null;
      if (p.type === 'address') {
        match = results.find(r => r.fullCode.startsWith('CRYPTO:ADDR_')) || results[0];
      } else {
        const val = p.value.toUpperCase();
        match = results.find(r => String(r.code || '').toUpperCase() === val) ||
          results.find(r => String(r.fullCode || '').toUpperCase().endsWith(':' + val)) ||
          results[0];
      }
      if (match) {
        resolved.push(match);
        statusEl.innerHTML += `<br><span class="ok">+ ${escapeHtml(match.name)} (${escapeHtml(match.code)})</span>`;
      } else {
        statusEl.innerHTML += `<br><span class="err">? ${escapeHtml(p.value)} 未找到</span>`;
      }
    }
    if (resolved.length) {
      const added = await addManyToWatchlist(resolved);
      statusEl.innerHTML += `<br><b>成功添加 ${added} 个标的</b>`;
      renderWatchlist();
    }
    submitBtn.disabled = false;
    closeAllModals();
  }

  function resetBatchPortfolioImport(clearInput = true) {
    state.batchPortfolioRows = [];
    const input = document.getElementById('batchPortfolioInput');
    const status = document.getElementById('batchPortfolioStatus');
    const preview = document.getElementById('batchPortfolioPreview');
    const table = document.getElementById('batchPortfolioPreviewTable');
    const submit = document.getElementById('batchPortfolioSubmit');
    const confirm = document.getElementById('batchPortfolioConfirm');
    const reset = document.getElementById('batchPortfolioReset');
    if (input && clearInput) input.value = '';
    const fileInput = document.getElementById('batchPortfolioFile');
    const fileName = document.getElementById('batchPortfolioFileName');
    if (fileInput) fileInput.value = '';
    if (fileName) fileName.textContent = '';
    if (status) status.textContent = '';
    if (preview) preview.style.display = 'none';
    if (table) table.replaceChildren();
    if (submit) { submit.style.display = ''; submit.disabled = false; submit.textContent = '解析并预览'; }
    if (confirm) { confirm.style.display = 'none'; confirm.disabled = false; }
    if (reset) reset.style.display = 'none';
  }

  async function resolveBatchPortfolioRows(rows) {
    const uniqueCodes = [...new Set(rows.map(row => String(row.code || '').trim()).filter(Boolean))];
    const matches = {};
    let cursor = 0;
    async function worker() {
      while (cursor < uniqueCodes.length) {
        const code = uniqueCodes[cursor++];
        try {
          const parsed = OCR.parseBatchCodes(code)[0];
          // 搜索接口按代码/名称返回结果；不要把内部的 SH:600519 格式直接传给它。
          const searchValue = parsed ? parsed.code : code;
          const results = await StockAPI.search(searchValue);
          // 已识别出市场时，只接受同市场结果，避免股票搜索失败后误选同数字代码的加密货币交易对。
          const match = StockAPI.matchSearchResult(parsed, results);
          matches[code] = match || null;
        } catch (_) {
          matches[code] = null;
        }
      }
    }
    await Promise.all([worker(), worker(), worker()]);
    for (const row of rows) {
      row.match = matches[String(row.code || '').trim()] || null;
      row.matchLabel = row.match ? `${row.match.name} (${row.match.code})` : '未找到标的';
    }
    return rows;
  }

  function addPreviewInput(cell, field, value, type = 'text') {
    const input = document.createElement('input');
    input.type = type;
    input.className = 'batch-preview-field';
    input.dataset.field = field;
    input.value = value == null ? '' : value;
    if (type === 'number') {
      input.step = 'any';
      input.min = '0';
    }
    cell.appendChild(input);
    return input;
  }

  function renderBatchPortfolioPreview(rows) {
    const preview = document.getElementById('batchPortfolioPreview');
    const table = document.getElementById('batchPortfolioPreviewTable');
    if (!preview || !table) return;
    table.replaceChildren();
    const headers = ['行', '标的', '方向', '价格', '数量', '日期', '时间', '手续费', '印花税', '备注'];
    const thead = document.createElement('thead');
    const headRow = document.createElement('tr');
    headers.forEach(label => {
      const th = document.createElement('th');
      th.textContent = label;
      headRow.appendChild(th);
    });
    thead.appendChild(headRow);
    table.appendChild(thead);

    const tbody = document.createElement('tbody');
    rows.forEach((row, index) => {
      const tr = document.createElement('tr');
      tr.dataset.index = String(index);
      const lineCell = document.createElement('td');
      lineCell.textContent = String(row.sourceLine || index + 1);
      tr.appendChild(lineCell);

      const codeCell = document.createElement('td');
      addPreviewInput(codeCell, 'code', row.code);
      const matchHint = document.createElement('small');
      matchHint.className = row.match ? 'preview-match ok' : 'preview-match err';
      matchHint.textContent = row.matchLabel || '待匹配';
      codeCell.appendChild(matchHint);
      tr.appendChild(codeCell);

      const directionCell = document.createElement('td');
      const direction = document.createElement('select');
      direction.className = 'batch-preview-field';
      direction.dataset.field = 'direction';
      [['buy', '买入'], ['sell', '卖出']].forEach(([value, label]) => {
        const option = document.createElement('option');
        option.value = value; option.textContent = label;
        option.selected = row.direction === value;
        direction.appendChild(option);
      });
      directionCell.appendChild(direction);
      tr.appendChild(directionCell);

      const numericFields = [
        ['price', row.price], ['quantity', row.quantity], ['date', row.date, 'date'],
        ['time', row.time, 'time'], ['commission', row.commission], ['stampTax', row.stampTax]
      ];
      for (const [field, value, type = 'number'] of numericFields) {
        const cell = document.createElement('td');
        addPreviewInput(cell, field, value, type);
        tr.appendChild(cell);
      }
      const noteCell = document.createElement('td');
      addPreviewInput(noteCell, 'note', row.note || '');
      tr.appendChild(noteCell);
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    preview.style.display = 'block';
  }

  function readBatchPortfolioPreview() {
    const table = document.getElementById('batchPortfolioPreviewTable');
    if (!table) return state.batchPortfolioRows;
    table.querySelectorAll('tbody tr').forEach(tr => {
      const index = Number(tr.dataset.index);
      const row = state.batchPortfolioRows[index];
      if (!row) return;
      tr.querySelectorAll('[data-field]').forEach(input => {
        const field = input.dataset.field;
        row[field] = input.value.trim();
        if (['price', 'quantity', 'commission', 'stampTax'].includes(field)) row[field] = Number(input.value) || 0;
      });
    });
    return state.batchPortfolioRows;
  }

  async function previewBatchPortfolio() {
    const text = document.getElementById('batchPortfolioInput').value.trim();
    const statusEl = document.getElementById('batchPortfolioStatus');
    const submitBtn = document.getElementById('batchPortfolioSubmit');
    const confirmBtn = document.getElementById('batchPortfolioConfirm');
    const resetBtn = document.getElementById('batchPortfolioReset');
    if (!text) { statusEl.textContent = '请先粘贴或输入交易记录'; return; }
    submitBtn.disabled = true;
    statusEl.textContent = '正在解析并匹配标的...';
    const parsed = OCR.parseBatchPortfolio(text);
    if (!parsed.length) {
      statusEl.innerHTML = '<span class="err">未识别到有效交易记录，请检查代码、价格和数量格式。</span>';
      submitBtn.disabled = false;
      return;
    }
    state.batchPortfolioRows = await resolveBatchPortfolioRows(parsed);
    renderBatchPortfolioPreview(state.batchPortfolioRows);
    const found = state.batchPortfolioRows.filter(row => row.match).length;
    const invalid = state.batchPortfolioRows.filter(row => !row.price || !row.quantity || !isValidDateInput(row.date)).length;
    statusEl.innerHTML = `识别到 <b>${state.batchPortfolioRows.length}</b> 条记录，已匹配 ${found} 条。` +
      (invalid ? ` <span class="warn">${invalid} 条价格、数量或日期待修正</span>，修改预览后再确认。` : ' 请核对后确认导入。');
    submitBtn.style.display = 'none';
    confirmBtn.style.display = '';
    resetBtn.style.display = '';
    submitBtn.disabled = false;
  }

  async function confirmBatchPortfolio() {
    const statusEl = document.getElementById('batchPortfolioStatus');
    const confirmBtn = document.getElementById('batchPortfolioConfirm');
    const rows = readBatchPortfolioPreview();
    confirmBtn.disabled = true;
    statusEl.textContent = '正在重新校验标的...';
    await resolveBatchPortfolioRows(rows);
    const invalid = rows.filter(row => !row.match || !Number.isFinite(Number(row.price)) || Number(row.price) <= 0 ||
      !Number.isFinite(Number(row.quantity)) || Number(row.quantity) <= 0 || !isValidDateInput(row.date) ||
      !Number.isFinite(Number(row.commission || 0)) || Number(row.commission || 0) < 0 ||
      !Number.isFinite(Number(row.stampTax || 0)) || Number(row.stampTax || 0) < 0 ||
      !['buy', 'sell'].includes(row.direction));
    if (invalid.length) {
      renderBatchPortfolioPreview(rows);
      statusEl.innerHTML = `<span class="err">有 ${invalid.length} 条记录无法导入：请检查标的、价格、数量、日期和费用。</span>`;
      confirmBtn.disabled = false;
      return;
    }
    const trades = rows.map(row => ({
        fullCode: row.match.fullCode,
        code: row.match.code,
        name: row.match.name,
        market: row.match.market,
        direction: row.direction,
        price: Number(row.price),
        quantity: Number(row.quantity),
        date: row.date,
        time: row.time,
        commission: Number(row.commission) || 0,
        stampTax: Number(row.stampTax) || 0,
        note: row.note,
        sourceLine: row.sourceLine,
        dedupeKey: makeImportDedupeKey(row, row.match.fullCode)
    }));
    let result;
    try {
      result = await Portfolio.addTrades(trades);
    } catch (err) {
      statusEl.innerHTML = `<span class="err">导入未写入任何记录：${escapeHtml(err.message || '交易校验失败')}</span>`;
      confirmBtn.disabled = false;
      return;
    }
    state.portfolio = result.portfolio;
    if (state.chartSource === 'portfolio') await rebuildChartChips();
    if (state.currentTab === 'portfolio') await renderPortfolio();
    statusEl.innerHTML = `<span class="ok">已导入 ${result.added} 条交易记录。</span>` +
      (result.duplicates ? ` 跳过 ${result.duplicates} 条重复记录。` : '') + ' 可直接关闭窗口。';
    confirmBtn.disabled = false;
  }

  // 保留旧调用名，OCR 导入路径仍然可以复用新的预览流程。
  async function handleBatchPortfolio() {
    return previewBatchPortfolio();
  }

  // ===== OCR =====
  async function handleOCR(file, target) {
    const previewEl = document.getElementById('ocrPreview');
    const imgEl = document.getElementById('ocrPreviewImg');
    const progressEl = document.getElementById('ocrProgress');
    const fillEl = document.getElementById('ocrProgressFill');
    const textEl = document.getElementById('ocrProgressText');
    const resultTextEl = document.getElementById('ocrResultText');
    const statusEl = document.getElementById('ocrEngineStatus');

    if (!OCR.isEnabled()) {
      alert('OCR 引擎未启用：' + OCR.getUnavailabilityReason() + '\n\n请在设置 → AI / 大模型 中配置 API Key、Base URL 和视觉模型。');
      return;
    }

    document.getElementById('ocrTarget').value = target;
    resultTextEl.value = '';
    resultTextEl.disabled = true;

    // 先显示原图作为快速反馈
    const reader = new FileReader();
    reader.onload = e => { imgEl.src = e.target.result; previewEl.style.display = 'block'; };
    reader.readAsDataURL(file);

    progressEl.style.display = 'flex';
    fillEl.style.width = '5%';
    textEl.textContent = '准备图片...';
    statusEl.textContent = '调用大模型视觉中...';

    try {
      const result = await OCR.recognizeImage(file, (p, status) => {
        const pct = Math.round(p * 100);
        fillEl.style.width = pct + '%';
        textEl.textContent = `${status || '识别中'} ${pct}%`;
        if (status) statusEl.textContent = status;
      }, target);

      fillEl.style.width = '100%';
      const confidenceLabel = Number.isFinite(result.confidence)
        ? `置信度 ${Math.round(result.confidence)}%`
        : '结果需要人工核对';
      const isPortfolio = target === 'portfolio';
      const countLabel = isPortfolio
        ? `${result.text.split('\n').filter(l => l.trim()).length} 行数据`
        : `${result.codes.length} 个代码`;
      textEl.textContent = `识别完成（大模型视觉，${confidenceLabel}，共 ${countLabel}）`;
      statusEl.textContent = '引擎就绪（大模型视觉）';
      statusEl.classList.remove('err');

      if (result.preview) imgEl.src = result.preview;

      const display = isPortfolio
        ? (result.text || '').trim()
        : (result.codes.length > 0 ? result.codes.join('\n') : (result.text || '').trim());
      resultTextEl.value = display;
      resultTextEl.disabled = false;
      resultTextEl.focus();
    } catch (err) {
      console.error(err);
      fillEl.style.width = '100%';
      const errMsg = err && err.message ? err.message : String(err);
      textEl.textContent = `OCR 识别失败：${errMsg}`;
      statusEl.textContent = OCR.isEnabled() ? '识别出错，可重试' : ('引擎不可用：' + OCR.getUnavailabilityReason());
      statusEl.classList.add('err');
      resultTextEl.placeholder = 'OCR 不可用，请直接输入或粘贴代码：\n600519\n00700\n000858\n...';
      resultTextEl.disabled = false;
    }
  }

  function handleClipboardPaste(e) {
    if (!e.clipboardData) return;
    const items = e.clipboardData.items;
    for (const item of items) {
      if (item.type && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) {
          e.preventDefault();
          const target = document.getElementById('ocrTarget').value;
          handleOCR(file, target);
          return;
        }
      }
    }
  }

  async function handleOCRSubmit() {
    const submitBtn = document.getElementById('ocrSubmitBtn');
    const target = document.getElementById('ocrTarget').value;
    const text = document.getElementById('ocrResultText').value;
    if (!text.trim()) return;
    submitBtn.disabled = true;
    try {
      if (target === 'watchlist') {
        document.getElementById('batchWatchInput').value = text;
        closeAllModals();
        openModal('batchWatchModal');
        await handleBatchWatchlist();
      } else {
        document.getElementById('batchPortfolioInput').value = text;
        closeAllModals();
        openModal('batchPortfolioModal');
        await handleBatchPortfolio();
      }
    } catch (err) {
      console.error('[OCR Submit]', err);
      alert('导入出错：' + (err.message || err));
    }
    submitBtn.disabled = false;
  }

  // ===== Auto Refresh =====
  function startAutoRefresh() {
    stopAutoRefresh();
    const interval = state.settings.refreshInterval;
    if (interval > 0) {
      state.refreshTimer = setInterval(async () => {
        if (state.currentTab === 'chart') {
          // 历史 K 线不需要随每次报价刷新重复请求；分时图才需要重新拉取。
          if (state.currentStock && (state.currentPeriod === 'realtime' || state.chartSource === 'market') && !state._loadingChart) await loadChart();
          await refreshChartQuotes();
        }
        else if (state.currentTab === 'watchlist') {
          await renderWatchlist();
        }
        else if (state.currentTab === 'portfolio') {
          await renderPortfolio();
        }
        await refreshAlertOnlyQuotes();
      }, interval * 1000);
    }
  }

  /**
   */

  function stopAutoRefresh() {
    if (state.refreshTimer) { clearInterval(state.refreshTimer); state.refreshTimer = null; }
  }

  function startMarketRefresh() {
    stopMarketRefresh();
    const interval = state.settings.refreshInterval ?? 10;
    if (interval > 0) {
      state.marketTimer = setInterval(refreshMarketBar, interval * 1000);
    }
  }

  function stopMarketRefresh() {
    if (state.marketTimer) { clearInterval(state.marketTimer); state.marketTimer = null; }
  }

  function updateMarketTime() {
    const market = (state.currentStock && state.currentStock.market) || 'SH';
    const timezone = typeof TimeUtils !== 'undefined'
      ? TimeUtils.resolveTimeZone(market, state.settings)
      : 'Asia/Shanghai';
    const timeStr = typeof TimeUtils !== 'undefined'
      ? TimeUtils.formatTime(Date.now() / 1000, timezone)
      : new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const status = typeof TimeUtils !== 'undefined' && TimeUtils.isMarketTrading(Date.now() / 1000, market)
      ? '交易中' : '休市';
    const zoneLabel = state.settings.timezoneMode === 'local' ? '本地' :
      (state.settings.timezoneMode === 'custom' ? (state.settings.timezone || '自定义') : '交易所');
    document.getElementById('marketTime').textContent = `${timeStr} ${status} · ${zoneLabel}`;
  }

  function applyTheme(theme) {
    document.body.setAttribute('data-theme', theme);
    if (ChartManager.chart) ChartManager.updateTheme(theme);
  }

  function applyAccentColor(color) {
    document.documentElement.style.setProperty('--accent', color);
    // 计算半透明版本用于 hover 等
    const r = parseInt(color.slice(1,3), 16);
    const g = parseInt(color.slice(3,5), 16);
    const b = parseInt(color.slice(5,7), 16);
    document.documentElement.style.setProperty('--accent-rgb', `${r},${g},${b}`);
  }

  function syncTimezoneField() {
    const modeEl = document.getElementById('timezoneMode');
    const timezoneEl = document.getElementById('timezone');
    if (!modeEl || !timezoneEl) return;
    const custom = modeEl.value === 'custom';
    timezoneEl.style.display = custom ? 'block' : 'none';
    timezoneEl.disabled = !custom;
  }

  /**
   * 设置模态框：根据当前数据源显示 / 隐藏 token / key 输入框
   * 字段以 data-providers 或 data-token-providers 标记支持的提供商 ID（逗号分隔），
   *   如果列表里包含 tushare/juhe（数据源付费）→ 看 quoteProvider/klineProvider
   */
  function toggleProviderFields() {
    const quoteCur = document.getElementById('quoteProvider') && document.getElementById('quoteProvider').value;
    const klineCur = document.getElementById('klineProvider') && document.getElementById('klineProvider').value;
    const intlQuoteCur = document.getElementById('intlQuoteProvider') && document.getElementById('intlQuoteProvider').value;
    const intlKlineCur = document.getElementById('intlKlineProvider') && document.getElementById('intlKlineProvider').value;
    document.querySelectorAll('.provider-only, .token-field').forEach(el => {
      const supported = (el.dataset.providers || el.dataset.tokenProviders || '').split(',').filter(Boolean);
      const isDataField = supported.some(p => p === 'tushare' || p === 'juhe');
      if (!isDataField) {
        el.style.display = 'none';
        return;
      }
      const visible = (quoteCur && supported.includes(quoteCur)) || (klineCur && supported.includes(klineCur)) ||
        (intlQuoteCur && supported.includes(intlQuoteCur)) || (intlKlineCur && supported.includes(intlKlineCur));
      el.style.display = visible ? '' : 'none';
    });
  }

  /**
   * 刷新设置面板里的 OCR 状态行 + 全局 OCR 入口按钮启用状态
   * 在 LLM 字段变化 / 启动 / 打开设置时调用
   */
  function refreshOCRAvailability() {
    OCR.init(state.settings);
    const enabled = OCR.isEnabled();
    const reason = OCR.getUnavailabilityReason();
    const line = document.getElementById('ocrStatusLine');
    if (line) {
      line.textContent = enabled
        ? '✓ OCR 可用（将使用 ' + (state.settings.llmVisionModel || state.settings.llmModel || '视觉模型') + '）'
        : '✗ OCR 不可用：' + reason;
      line.className = 'ocr-status-line ' + (enabled ? 'ok' : 'err');
    }
    document.querySelectorAll('.ocr-entry-btn').forEach(btn => {
      btn.disabled = !enabled;
      btn.title = enabled ? '' : 'OCR 不可用：' + reason + '（请在设置 → AI / 大模型 中配置）';
    });
  }

  /**
   * 根据 provider 能力（caps）动态填充 quoteProvider / klineProvider 下拉框
   */
  function fillProviderDropdowns() {
    const providers = StockAPI.listProviders();
    const quoteSel = document.getElementById('quoteProvider');
    const klineSel = document.getElementById('klineProvider');
    const intlQuoteSel = document.getElementById('intlQuoteProvider');
    const intlKlineSel = document.getElementById('intlKlineProvider');

    const fillOpts = (sel, cap, addDefault, marketScope) => {
      if (!sel) return;
      const cur = sel.value;
      sel.innerHTML = '';
      if (addDefault) {
        const opt0 = document.createElement('option');
        opt0.value = ''; opt0.textContent = '跟随上方设置';
        sel.appendChild(opt0);
      }
      providers.filter(p => p.caps[cap] && (!marketScope || (p.markets || []).includes(marketScope))).forEach(p => {
        const opt = document.createElement('option');
        opt.value = p.id;
        opt.textContent = p.label + (p.requires.length ? ' · 需 ' + p.requires.join('/') : '');
        sel.appendChild(opt);
      });
      // 恢复当前值（如果还存在），否则 fallback 到第一个
      if ([...sel.options].some(o => o.value === cur)) sel.value = cur;
      else if (!addDefault && sel.options.length) sel.value = sel.options[0].value;
    };

    fillOpts(quoteSel, 'quote', false, 'domestic');
    fillOpts(klineSel, 'kline', false, 'domestic');
    fillOpts(intlQuoteSel, 'quote', true, 'intl');
    fillOpts(intlKlineSel, 'kline', true, 'intl');
    toggleProviderFields();
  }

  /**
   * 切换数据源后统一刷新所有视图
   */
  async function refreshAll() {
    // 重新计算每只股票
    if (state.currentTab === 'chart' && state.currentStock) {
      await loadChart();
    } else if (state.currentTab === 'watchlist') {
      await renderWatchlist();
    } else if (state.currentTab === 'portfolio') {
      await renderPortfolio();
    }
  }

  async function reloadRuntimeFromStorage() {
    const stored = await DB.getAll();
    state.watchlist = stored.watchlist || [];
    state.portfolio = stored.portfolio || [];
    state.stockGroups = stored.stockGroups || [];
    state.priceAlerts = stored.priceAlerts || [];
    state.alertLogs = stored.alertLogs || [];
    state.aiHistory = stored.aiHistory || [];
    state.settings = { ...state.settings, ...(stored.settings || {}) };
    applyPrivacyMode();
    updateAlertsBadge();
    for (const key of ['marketCollapsed', 'chartCollapsed', 'chartSummaryCollapsed']) {
      state[key] = stored.chartLayout?.[key] === true;
    }
    applyChartLayout();
    if (!stored.settings || !Object.prototype.hasOwnProperty.call(stored.settings, 'llmVisionModel')) {
      const preset = LLM.getPreset(state.settings.llmProvider);
      state.settings.llmVisionModel = preset ? (preset.visionModel || '') : '';
    }
    state.indicators = { ...state.indicators, ...(state.settings.indicators || {}) };
    document.querySelectorAll('.ind-btn[data-ind]').forEach(btn => {
      btn.classList.toggle('active', !!state.indicators[btn.dataset.ind]);
    });
    state.currentStock = stored.currentStock || null;
    state.chartSource = state.currentStock?.secid || state.currentStock?.fullCode?.startsWith('INDEX:') ? 'market' : 'portfolio';
    state.chartSelections = {};
    state.chartExtras = { portfolio: [], watchlist: [] };
    state.chartStocks = [];
    state.quotes = {};
    state._klineCache = {};
    state._klineCacheByPeriod = {};
    state._historyState = {};
    state._overlayKlineCache = {};
    state._lastChartKey = '';

    StockAPI.init(state.settings);
    OCR.init(state.settings);
    LLM.init(state.settings);
    refreshOCRAvailability();
    applyTheme(state.settings.theme);
    applyAccentColor(state.settings.accentColor || '#4fc3f7');
    fillProviderDropdowns();
    for (const [id, key] of [
      ['quoteProvider', 'quoteProvider'], ['klineProvider', 'klineProvider'],
      ['intlQuoteProvider', 'intlQuoteProvider'], ['intlKlineProvider', 'intlKlineProvider']
    ]) {
      const el = document.getElementById(id);
      if (el && state.settings[key] != null) el.value = state.settings[key];
    }
    renderGroupFilterBar();
    await rebuildChartChips();

    if (state.currentStock) {
      showStockInfo(state.currentStock);
      await loadChart();
    } else if (state.chartStocks.length) {
      showStockInfo(state.chartStocks[0]);
      await loadChart();
    } else {
      clearStockDisplay();
    }
    if (state.currentTab === 'watchlist') await renderWatchlist();
    if (state.currentTab === 'portfolio') await renderPortfolio();
    await refreshChartQuotes();
    startAutoRefresh();
    startMarketRefresh();
    refreshMarketBar();
  }

  // ===== 跳转东方财富 =====
  function jumpToEastmoney(stock) {
    if (!stock) return;
    chrome.runtime.sendMessage({ type: 'sp:open-eastmoney', stock });
  }

  // ===== Group Management =====
  async function addGroup(name) {
    if (!name.trim()) return;
    const id = 'grp_' + Date.now().toString(36);
    state.stockGroups.push({ id, name: name.trim() });
    await DB.set('stockGroups', state.stockGroups);
    renderGroupFilterBar();
    renderGroupModalList();
  }

  async function renameGroup(id, newName) {
    const g = state.stockGroups.find(g => g.id === id);
    if (!g) return;
    g.name = newName.trim();
    await DB.set('stockGroups', state.stockGroups);
    renderGroupFilterBar();
    renderGroupModalList();
    if (state.currentTab === 'watchlist') renderWatchlist();
  }

  async function deleteGroup(id) {
    state.stockGroups = state.stockGroups.filter(g => g.id !== id);
    // 清除该分组下股票的 groupId
    for (const stock of state.watchlist) {
      if (stock.groupId === id) delete stock.groupId;
    }
    await DB.set('stockGroups', state.stockGroups);
    await DB.set('watchlist', state.watchlist);
    if (state.activeGroupFilter === id) state.activeGroupFilter = 'all';
    renderGroupFilterBar();
    renderGroupModalList();
    if (state.currentTab === 'watchlist') renderWatchlist();
  }

  async function assignStockToGroup(fullCode, groupId) {
    const stock = state.watchlist.find(w => w.fullCode === fullCode);
    if (!stock) return;
    if (groupId) stock.groupId = groupId;
    else delete stock.groupId;
    await DB.set('watchlist', state.watchlist);
    renderGroupFilterBar();
    if (state.currentTab === 'watchlist') renderWatchlist();
  }

  function renderGroupFilterBar() {
    const bar = document.getElementById('groupFilterBar');
    if (!bar) return;
    bar.replaceChildren();

    const allBtn = document.createElement('button');
    allBtn.className = `group-filter-btn${state.activeGroupFilter === 'all' ? ' active' : ''}`;
    allBtn.dataset.group = 'all';
    allBtn.textContent = '全部';
    allBtn.addEventListener('click', () => {
      state.activeGroupFilter = 'all';
      renderGroupFilterBar();
      renderWatchlist();
    });
    bar.appendChild(allBtn);

    for (const g of state.stockGroups) {
      const count = state.watchlist.filter(w => w.groupId === g.id).length;
      const btn = document.createElement('button');
      btn.className = `group-filter-btn${state.activeGroupFilter === g.id ? ' active' : ''}`;
      btn.dataset.group = g.id;
      btn.textContent = `${g.name} (${count})`;
      btn.addEventListener('click', () => {
        state.activeGroupFilter = g.id;
        renderGroupFilterBar();
        renderWatchlist();
      });
      bar.appendChild(btn);
    }
  }

  function renderGroupModalList() {
    const list = document.getElementById('groupList');
    if (!list) return;
    list.replaceChildren();
    if (!state.stockGroups.length) {
      const empty = document.createElement('div');
      empty.style.color = 'var(--text-muted)';
      empty.style.fontSize = '11px';
      empty.style.padding = '8px';
      empty.textContent = '暂无分组，请在上方创建';
      list.appendChild(empty);
      return;
    }
    for (const g of state.stockGroups) {
      const count = state.watchlist.filter(w => w.groupId === g.id).length;
      const div = document.createElement('div');
      div.className = 'group-item';

      const nameSpan = document.createElement('span');
      nameSpan.className = 'group-item-name';
      nameSpan.textContent = g.name;
      const countSpan = document.createElement('span');
      countSpan.className = 'group-item-count';
      countSpan.textContent = `${count} 只`;
      const editBtn = document.createElement('button');
      editBtn.className = 'group-edit';
      editBtn.dataset.id = g.id;
      editBtn.title = '重命名';
      editBtn.textContent = '编辑';
      editBtn.addEventListener('click', () => {
        const newName = prompt('重命名分组:', g.name);
        if (newName && newName.trim()) renameGroup(g.id, newName);
      });
      const delBtn = document.createElement('button');
      delBtn.className = 'group-del';
      delBtn.dataset.id = g.id;
      delBtn.title = '删除';
      delBtn.textContent = '删除';
      delBtn.addEventListener('click', () => {
        if (confirm(`确定删除分组「${g.name}」？该组下的股票不会被删除。`)) deleteGroup(g.id);
      });

      div.appendChild(nameSpan);
      div.appendChild(countSpan);
      div.appendChild(editBtn);
      div.appendChild(delBtn);
      list.appendChild(div);
    }

    const stockSelect = document.getElementById('assignStockSelect');
    const groupSelect = document.getElementById('assignGroupSelect');
    if (stockSelect) {
      stockSelect.innerHTML = '';
      const defaultOpt = document.createElement('option');
      defaultOpt.value = '';
      defaultOpt.textContent = '选择自选股...';
      stockSelect.appendChild(defaultOpt);
      for (const w of state.watchlist) {
        const grp = state.stockGroups.find(g => g.id === w.groupId);
        const label = grp ? `${w.name} (${w.code}) [${grp.name}]` : `${w.name} (${w.code})`;
        const opt = document.createElement('option');
        opt.value = w.fullCode;
        opt.textContent = label;
        stockSelect.appendChild(opt);
      }
    }
    if (groupSelect) {
      groupSelect.innerHTML = '';
      const defaultOpt = document.createElement('option');
      defaultOpt.value = '';
      defaultOpt.textContent = '不分组';
      groupSelect.appendChild(defaultOpt);
      for (const g of state.stockGroups) {
        const opt = document.createElement('option');
        opt.value = g.id;
        opt.textContent = g.name;
        groupSelect.appendChild(opt);
      }
    }
  }

  // ===== 监听 background 消息 =====
  function listenBackgroundMessages() {
    if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.onMessage) return;
    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (!msg || !msg.type) return;
      if (msg.type === 'sp:add-watchlist') {
        addToWatchlist(msg.stock).then(() => {
          sendResponse({ ok: true });
        });
        return true;
      }
    });
  }

  /**
   * 监听 storage 变化：多 panel 共享数据时保持同步
   */
  function listenStorageChanges() {
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.onChanged) return;
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      if (changes.watchlist) {
        state.watchlist = changes.watchlist.newValue || [];
        if (state.chartSource === 'watchlist') rebuildChartChips();
      }
      if (changes.portfolio) {
        state.portfolio = changes.portfolio.newValue || [];
        if (state.chartSource === 'portfolio') rebuildChartChips();
      }
      if (changes.priceAlerts) {
        state.priceAlerts = changes.priceAlerts.newValue || [];
      }
      if (changes.alertLogs) state.alertLogs = changes.alertLogs.newValue || [];
      if (changes.aiHistory) {
        state.aiHistory = changes.aiHistory.newValue || [];
        if (!changes.aiHistory.newValue) resetAISession();
        renderAIHistorySelect();
      }
      if ((changes.priceAlerts || changes.alertLogs) && document.getElementById('alertsModal')?.style.display === 'flex') {
        renderAlertsModal();
      }
      if (changes.settings && !!changes.settings.newValue?.privacyMode !== isPrivacyMode()) {
        state.settings.privacyMode = !!changes.settings.newValue?.privacyMode;
        redrawPrivateAmounts();
      }
      if (changes.settings && JSON.stringify(changes.settings.newValue?.marketIndices) !== JSON.stringify(state.settings.marketIndices)) {
        state.settings.marketIndices = changes.settings.newValue?.marketIndices;
        if (state.chartSource === 'market') rebuildChartChips().then(() => {
          if (state.currentStock) loadChart();
          refreshChartQuotes();
        });
        refreshMarketBar();
      }
    });
  }

  // ===== Event Binding =====
  function bindEvents() {
    // Tabs
    document.querySelectorAll('.tab-btn').forEach(btn => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    // Period buttons
    document.querySelectorAll('.period-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        if (btn.disabled) return;
        document.querySelectorAll('.period-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        state.currentPeriod = btn.dataset.period;
        loadChart();
      });
    });
    document.getElementById('chartRetryBtn').addEventListener('click', () => loadChart());
    document.getElementById('chartHistoryBtn').addEventListener('click', () => loadMoreHistory());

    const summaryTable = document.getElementById('stockSummaryTable');
    summaryTable.addEventListener('wheel', event => {
      if (event.ctrlKey || event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
      const headerHeight = summaryTable.querySelector('thead')?.getBoundingClientRect().height || 0;
      const rowHeight = summaryTable.querySelector('tbody tr')?.getBoundingClientRect().height || 28;
      const visibleHeight = summaryTable.clientHeight - headerHeight;
      if (visibleHeight <= 0 || summaryTable.scrollHeight <= summaryTable.clientHeight) return;
      // 鼠标一格可能超过整个列表视口；保留一行重叠，避免直接越过未看到的标的。
      const limit = Math.max(rowHeight, visibleHeight - rowHeight);
      const pixels = event.deltaY * (event.deltaMode === 1 ? rowHeight : event.deltaMode === 2 ? visibleHeight : 1);
      event.preventDefault();
      summaryTable.scrollTop += Math.max(-limit, Math.min(limit, pixels));
    }, { passive: false });

    for (const [id, key] of [
      ['toggleMarketBtn', 'marketCollapsed'], ['toggleChartBtn', 'chartCollapsed'],
      ['toggleSummaryBtn', 'chartSummaryCollapsed']
    ]) {
      document.getElementById(id).addEventListener('click', () => {
        state[key] = !state[key];
        applyChartLayout();
        DB.set('chartLayout', {
          marketCollapsed: state.marketCollapsed, chartCollapsed: state.chartCollapsed,
          chartSummaryCollapsed: state.chartSummaryCollapsed
        });
      });
    }

    // Indicator toggles
    document.querySelectorAll('.ind-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const name = btn.dataset.ind;
        if (state.currentPeriod === 'realtime') {
          alert('分时图不支持技术指标');
          return;
        }
        btn.classList.toggle('active');
        state.indicators[name] = btn.classList.contains('active');
        // 持久化设置
        const settings = { ...state.settings, indicators: state.indicators };
        state.settings = settings;
        DB.set('settings', settings);
        // 复用缓存的 K 线数据切换
        const klines = state.currentStock && state._klineCacheByPeriod[`${state.currentStock.fullCode}:${state.currentPeriod}`];
        if (klines) {
          ChartManager.toggleIndicator(name, klines);
        } else {
          loadChart();
        }
      });
    });

    // Chart source toggle
    document.querySelectorAll('.src-btn').forEach(btn => {
      btn.addEventListener('click', () => switchChartSource(btn.dataset.src));
    });

    // Chart add stock button
    document.getElementById('chartAddStockBtn').addEventListener('click', () => {
      const row = document.getElementById('chartSearchRow');
      row.style.display = row.style.display === 'none' ? 'flex' : 'none';
      if (row.style.display === 'flex') document.getElementById('chartStockSearch').focus();
    });
    document.getElementById('chartSearchClose').addEventListener('click', () => {
      document.getElementById('chartSearchRow').style.display = 'none';
    });

    // Chart search
    bindSearch(
      document.getElementById('chartStockSearch'),
      document.getElementById('chartSearchResults'),
      (stock) => {
        addChartStock(stock);
        document.getElementById('chartStockSearch').value = '';
      }
    );

    // Watchlist: single add
    document.getElementById('addWatchBtn').addEventListener('click', () => {
      openModal('addWatchModal');
      setTimeout(() => document.getElementById('watchSearchInput').focus(), 50);
    });
    bindSearch(
      document.getElementById('watchSearchInput'),
      document.getElementById('watchSearchResults'),
      (stock) => {
        addToWatchlist(stock);
        document.getElementById('watchSearchInput').value = '';
        // Don't close modal — allow adding more
      }
    );

    // Watchlist: batch
    document.getElementById('batchWatchBtn').addEventListener('click', () => {
      document.getElementById('batchWatchInput').value = '';
      document.getElementById('batchWatchStatus').innerHTML = '';
      openModal('batchWatchModal');
    });
    document.getElementById('batchWatchSubmit').addEventListener('click', handleBatchWatchlist);

    // Watchlist: OCR
    document.getElementById('ocrWatchBtn').addEventListener('click', () => {
      resetOCRModal();
      document.getElementById('ocrTarget').value = 'watchlist';
      openModal('ocrModal');
      warmupOCR();
    });

    // Group management
    document.getElementById('groupManageBtn').addEventListener('click', () => {
      renderGroupModalList();
      openModal('groupModal');
    });
    document.getElementById('addGroupBtn').addEventListener('click', () => {
      const input = document.getElementById('newGroupName');
      addGroup(input.value);
      input.value = '';
    });
    document.getElementById('newGroupName').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        addGroup(e.target.value);
        e.target.value = '';
      }
    });
    document.getElementById('assignGroupBtn').addEventListener('click', async () => {
      const fullCode = document.getElementById('assignStockSelect').value;
      const groupId = document.getElementById('assignGroupSelect').value;
      if (!fullCode) { alert('请选择一个自选标的'); return; }
      await assignStockToGroup(fullCode, groupId);
      renderGroupModalList();
      const stock = state.watchlist.find(w => w.fullCode === fullCode);
      const grp = state.stockGroups.find(g => g.id === groupId);
      alert(`已将 ${stock ? stock.name : fullCode} 移动到${grp ? '「' + grp.name + '」' : '未分组'}`);
    });

    // Portfolio: add single
    document.getElementById('addPositionBtn').addEventListener('click', () => openPositionModal(null));

    // Portfolio: batch
    document.getElementById('batchPortfolioBtn').addEventListener('click', () => {
      resetBatchPortfolioImport();
      openModal('batchPortfolioModal');
    });
    document.getElementById('batchPortfolioSubmit').addEventListener('click', handleBatchPortfolio);
    document.getElementById('batchPortfolioConfirm').addEventListener('click', confirmBatchPortfolio);
    document.getElementById('batchPortfolioReset').addEventListener('click', () => resetBatchPortfolioImport(false));
    document.getElementById('batchPortfolioFile').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      document.getElementById('batchPortfolioInput').value = await file.text();
      document.getElementById('batchPortfolioFileName').textContent = file.name;
      await previewBatchPortfolio();
    });

    // Portfolio: OCR
    document.getElementById('ocrPortfolioBtn').addEventListener('click', () => {
      resetOCRModal();
      document.getElementById('ocrTarget').value = 'portfolio';
      openModal('ocrModal');
      warmupOCR();
    });

    // Position search
    bindSearch(
      document.getElementById('posStockSearch'),
      document.getElementById('posSearchResults'),
      (stock) => {
        document.getElementById('posStockCode').value = stock.fullCode;
        document.getElementById('posStockLabel').textContent = `${stock.name} (${stock.code})`;
        document.getElementById('posStockSearch').value = stock.name;
        document.getElementById('posStockSearch').dataset.stock = JSON.stringify(stock);
      }
    );

    // Save position
    document.getElementById('posDirection').addEventListener('change', syncPositionDirectionFields);
    document.getElementById('savePositionBtn').addEventListener('click', async event => {
      const fullCode = document.getElementById('posStockCode').value.trim();
      if (!fullCode) { alert('请先选择标的'); return; }
      const direction = document.getElementById('posDirection').value;
      const price = direction === 'split' ? 1 : parseFloat(document.getElementById('posPrice').value);
      const quantity = direction === 'dividend' ? 1 : parseFloat(document.getElementById('posQuantity').value);
      const date = document.getElementById('posDate').value;
      const commission = direction === 'split' ? 0 : parseFloat(document.getElementById('posCommission').value || '0');
      const stampTax = direction === 'split' ? 0 : parseFloat(document.getElementById('posStampTax').value || '0');
      const account = (document.getElementById('posAccount')?.value || '').trim();
      if (direction !== 'split' && (!Number.isFinite(price) || price <= 0)) {
        alert(direction === 'dividend' ? '分红金额必须大于 0' : '价格必须大于 0'); return;
      }
      if (direction !== 'dividend' && (!Number.isFinite(quantity) || quantity <= 0)) {
        alert(direction === 'split' ? '拆股倍数必须大于 0（如 1拆2 填 2）' : '数量必须大于 0'); return;
      }
      if (!isValidDateInput(date)) { alert('请输入有效的交易日期'); return; }
      if (!Number.isFinite(commission) || commission < 0 || !Number.isFinite(stampTax) || stampTax < 0) {
        alert('手续费和印花税不能为负数'); return;
      }
      let stockData;
      const searchEl = document.getElementById('posStockSearch');
      if (searchEl.dataset.stock) {
        try {
          const selected = JSON.parse(searchEl.dataset.stock);
          if (selected.fullCode === fullCode) stockData = selected;
        } catch (_) {
          delete searchEl.dataset.stock;
        }
      }
      const pos = state.portfolio.find(p => p.fullCode === fullCode);
      stockData = stockData || pos || { fullCode, code: fullCode.split(':')[1], name: '', market: fullCode.split(':')[0] };
      const button = event.currentTarget;
      button.disabled = true;
      try {
        state.portfolio = await Portfolio.addTrade({
          fullCode,
          code: stockData.code, name: stockData.name, market: stockData.market,
          account, direction, price, quantity, date,
          time: document.getElementById('posTime').value,
          commission, stampTax,
          note: document.getElementById('posNote').value
        });
      } catch (err) {
        alert(err.message || '交易保存失败');
        return;
      } finally {
        button.disabled = false;
      }
      closeAllModals();
      if (state.currentTab === 'portfolio') renderPortfolio();
      if (state.chartSource === 'portfolio') await rebuildChartChips();
    });

    // Settings
    document.getElementById('settingsBtn').addEventListener('click', () => {
      document.getElementById('refreshInterval').value = state.settings.refreshInterval;
      document.getElementById('themeSelect').value = state.settings.theme;
      // 主题色
      const accentVal = state.settings.accentColor || '#4fc3f7';
      const accentInput = document.getElementById('accentColor');
      const accentLabel = document.getElementById('accentColorLabel');
      if (accentInput) accentInput.value = accentVal;
      if (accentLabel) accentLabel.textContent = accentVal;
      document.getElementById('klineCount').value = state.settings.klineCount;
      document.getElementById('timezoneMode').value = state.settings.timezoneMode || 'exchange';
      document.getElementById('timezone').value = state.settings.timezone || 'Asia/Shanghai';
      syncTimezoneField();
      document.getElementById('portfolioBaseCurrency').value = state.settings.portfolioBaseCurrency || 'CNY';
      fillProviderDropdowns();
      document.getElementById('quoteProvider').value = state.settings.quoteProvider || 'tencent';
      document.getElementById('klineProvider').value = state.settings.klineProvider || 'eastmoney';
      document.getElementById('intlQuoteProvider').value = state.settings.intlQuoteProvider || '';
      document.getElementById('intlKlineProvider').value = state.settings.intlKlineProvider || '';
      document.getElementById('tushareToken').value = state.settings.tushareToken || '';
      document.getElementById('juheKey').value = state.settings.juheKey || '';
      document.getElementById('ocrProvider') && document.getElementById('ocrProvider');
      // OCR 引擎已统一为大模型视觉，状态由下方 LLM 字段决定
      refreshOCRAvailability();
      // LLM 字段
      const preset = LLM.getPreset(state.settings.llmProvider) || LLM.getPreset('openai');
      document.getElementById('llmProvider').value = state.settings.llmProvider || 'openai';
      document.getElementById('llmBaseUrl').value = state.settings.llmBaseUrl || preset.baseUrl;
      document.getElementById('llmApiKey').value = state.settings.llmApiKey || '';
      document.getElementById('llmModel').value = state.settings.llmModel || preset.model;
      document.getElementById('llmVisionModel').value = state.settings.llmVisionModel || preset.visionModel || '';
      document.getElementById('corsProxy').value = state.settings.corsProxy || '';
      document.getElementById('llmMaxTokens').value = state.settings.llmMaxTokens || 4096;
      // 大盘指数复选框
      renderMarketIndicesCheckboxes();
      // 记录当前模型值，用于判断视觉模型是否「还跟着对话模型走」
      state._previousLlmModel = state.settings.llmModel || '';
      const testStatus = document.getElementById('llmTestStatus');
      testStatus.textContent = ''; testStatus.className = 'llm-test-status';
      toggleProviderFields();
      openModal('settingsModal');
    });
    document.getElementById('refreshInterval').addEventListener('change', async (e) => {
      state.settings.refreshInterval = parseInt(e.target.value);
      await DB.set('settings', state.settings); startAutoRefresh(); startMarketRefresh();
    });
    document.getElementById('themeSelect').addEventListener('change', async (e) => {
      state.settings.theme = e.target.value;
      await DB.set('settings', state.settings); applyTheme(e.target.value);
    });
    // 主题色
    const accentInput = document.getElementById('accentColor');
    const accentLabel = document.getElementById('accentColorLabel');
    const accentResetBtn = document.getElementById('accentResetBtn');
    if (accentInput) {
      accentInput.addEventListener('input', (e) => {
        applyAccentColor(e.target.value);
        if (accentLabel) accentLabel.textContent = e.target.value;
      });
      accentInput.addEventListener('change', async (e) => {
        state.settings.accentColor = e.target.value;
        await DB.set('settings', state.settings);
      });
    }
    if (accentResetBtn) {
      accentResetBtn.addEventListener('click', async () => {
        const def = '#4fc3f7';
        applyAccentColor(def);
        if (accentInput) accentInput.value = def;
        if (accentLabel) accentLabel.textContent = def;
        state.settings.accentColor = def;
        await DB.set('settings', state.settings);
      });
    }
    document.getElementById('klineCount').addEventListener('change', async (e) => {
      state.settings.klineCount = parseInt(e.target.value);
      await DB.set('settings', state.settings);
      if (state.currentStock) loadChart();
    });
    document.getElementById('timezoneMode').addEventListener('change', async (e) => {
      state.settings.timezoneMode = e.target.value;
      syncTimezoneField();
      await DB.set('settings', state.settings);
      ChartManager.setTimeContext(state.currentStock && state.currentStock.market, state.settings);
      updateMarketTime();
      if (state.currentStock) loadChart();
    });
    document.getElementById('timezone').addEventListener('change', async (e) => {
      const value = e.target.value.trim();
      if (typeof TimeUtils !== 'undefined' && !TimeUtils.isValidTimeZone(value)) {
        alert('时区格式无效，例如：Asia/Shanghai、America/New_York');
        e.target.value = state.settings.timezone || 'Asia/Shanghai';
        return;
      }
      state.settings.timezone = value;
      state.settings.timezoneMode = 'custom';
      await DB.set('settings', state.settings);
      ChartManager.setTimeContext(state.currentStock && state.currentStock.market, state.settings);
      updateMarketTime();
      if (state.currentStock) loadChart();
    });
    document.getElementById('portfolioBaseCurrency').addEventListener('change', async (e) => {
      state.settings.portfolioBaseCurrency = String(e.target.value || 'CNY').toUpperCase();
      await DB.set('settings', state.settings);
      if (state.currentTab === 'portfolio') await renderPortfolio();
    });

    // 实时报价 / K线 源切换
    document.getElementById('quoteProvider').addEventListener('change', async (e) => {
      state.settings.quoteProvider = e.target.value;
      toggleProviderFields();
      await DB.set('settings', state.settings);
      StockAPI.init(state.settings);
      refreshAll();
    });
    document.getElementById('klineProvider').addEventListener('change', async (e) => {
      state.settings.klineProvider = e.target.value;
      toggleProviderFields();
      await DB.set('settings', state.settings);
      StockAPI.init(state.settings);
      // 切换 K 线源后清空缓存，强制重拉
      state._overlayKlineCache = {};
      state._klineCacheByPeriod = {};
      state._historyState = {};
      state._klineCache = {};
      if (state.currentStock) {
        loadChart();
      }
    });
    document.getElementById('intlQuoteProvider').addEventListener('change', async (e) => {
      state.settings.intlQuoteProvider = e.target.value;
      await DB.set('settings', state.settings);
      StockAPI.init(state.settings);
      refreshAll();
    });
    document.getElementById('intlKlineProvider').addEventListener('change', async (e) => {
      state.settings.intlKlineProvider = e.target.value;
      await DB.set('settings', state.settings);
      StockAPI.init(state.settings);
      state._overlayKlineCache = {};
      state._klineCacheByPeriod = {};
      state._historyState = {};
      state._klineCache = {};
      if (state.currentStock) {
        loadChart();
      }
    });
    document.getElementById('tushareToken').addEventListener('change', async (e) => {
      state.settings.tushareToken = e.target.value.trim();
      await DB.set('settings', state.settings);
      StockAPI.init(state.settings);
      refreshAll();
    });
    document.getElementById('juheKey').addEventListener('change', async (e) => {
      state.settings.juheKey = e.target.value.trim();
      await DB.set('settings', state.settings);
      StockAPI.init(state.settings);
      refreshAll();
    });

    // OCR 引擎切换（已废弃，仅作向后兼容保护）
    // 当前 OCR 统一使用大模型视觉，状态由下方 LLM 字段驱动
    const legacyOcrProvider = document.getElementById('ocrProvider');
    if (legacyOcrProvider) legacyOcrProvider.addEventListener('change', refreshOCRAvailability);

    // LLM 字段
    document.getElementById('llmProvider').addEventListener('change', async (e) => {
      const id = e.target.value;
      state.settings.llmProvider = id;
      const preset = LLM.getPreset(id);
      if (preset && id !== 'custom') {
        document.getElementById('llmBaseUrl').value = preset.baseUrl;
        document.getElementById('llmModel').value = preset.model;
        document.getElementById('llmVisionModel').value = preset.visionModel;
        state.settings.llmBaseUrl = preset.baseUrl;
        state.settings.llmModel = preset.model;
        state.settings.llmVisionModel = preset.visionModel;
      }
      await DB.set('settings', state.settings);
      LLM.init(state.settings);
      refreshOCRAvailability();
    });
    document.getElementById('llmBaseUrl').addEventListener('change', async (e) => {
      state.settings.llmBaseUrl = e.target.value.trim();
      await DB.set('settings', state.settings);
      LLM.init(state.settings);
      refreshOCRAvailability();
    });
    document.getElementById('llmApiKey').addEventListener('change', async (e) => {
      state.settings.llmApiKey = e.target.value.trim();
      await DB.set('settings', state.settings);
      LLM.init(state.settings);
      refreshOCRAvailability();
    });
    document.getElementById('llmModel').addEventListener('change', async (e) => {
      const newModel = e.target.value.trim();
      state.settings.llmModel = newModel;
      // 视觉模型跟随对话模型：仅当视觉模型输入框为空、或者还停留在上一个对话模型的值时才同步
      const visionInput = document.getElementById('llmVisionModel');
      const currentVision = state.settings.llmVisionModel || '';
      const previousModel = state._previousLlmModel || '';
      // 只有原先明确跟随对话模型时才同步；空视觉模型代表当前预设不支持 OCR。
      if (currentVision && currentVision === previousModel) {
        visionInput.value = newModel;
        state.settings.llmVisionModel = newModel;
      }
      state._previousLlmModel = newModel;
      await DB.set('settings', state.settings);
      LLM.init(state.settings);
      refreshOCRAvailability();
    });
    document.getElementById('llmVisionModel').addEventListener('change', async (e) => {
      state.settings.llmVisionModel = e.target.value.trim();
      // 用户主动改视觉模型后，标记为「已独立设置」，后续不再跟随对话模型自动同步
      state._visionModelCustomized = !!state.settings.llmVisionModel;
      state._previousLlmModel = state.settings.llmModel || '';
      await DB.set('settings', state.settings);
      LLM.init(state.settings);
      refreshOCRAvailability();
    });
    document.getElementById('corsProxy').addEventListener('change', async (e) => {
      state.settings.corsProxy = e.target.value.trim();
      await DB.set('settings', state.settings);
      LLM.init(state.settings);
    });
    document.getElementById('llmMaxTokens').addEventListener('change', async (e) => {
      const v = parseInt(e.target.value, 10);
      state.settings.llmMaxTokens = (v > 0) ? v : 4096;
      e.target.value = state.settings.llmMaxTokens;
      await DB.set('settings', state.settings);
      LLM.init(state.settings);
    });
    document.getElementById('llmTestBtn').addEventListener('click', testLLMConnection);
    const llmCopyBtn = document.getElementById('llmCopyBtn');
    if (llmCopyBtn) llmCopyBtn.addEventListener('click', copyLLMError);

    // 隐私脱敏模式 & 快捷键 Alt+P
    const privacyBtn = document.getElementById('privacyBtn');
    if (privacyBtn) privacyBtn.addEventListener('click', togglePrivacyMode);
    document.addEventListener('keydown', (e) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'p' || e.key === 'P')) {
        const tag = (document.activeElement && document.activeElement.tagName || '').toUpperCase();
        if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) return;
        e.preventDefault();
        togglePrivacyMode();
      }
    });

    // 插件内涨跌幅/价格预警
    const alertsBtn = document.getElementById('alertsBtn');
    if (alertsBtn) alertsBtn.addEventListener('click', () => openAlertsModal(state.currentStock));
    const alertSearch = document.getElementById('alertStockSearch');
    alertSearch.addEventListener('input', () => {
      document.getElementById('alertStockCode').value = '';
      document.getElementById('alertStockLabel').textContent = '';
      delete alertSearch.dataset.stock;
    });
    bindSearch(
      alertSearch,
      document.getElementById('alertSearchResults'),
      (stock) => {
        document.getElementById('alertStockCode').value = stock.fullCode;
        document.getElementById('alertStockLabel').textContent = `${stock.name} (${stock.code})`;
        document.getElementById('alertStockSearch').value = stock.name;
        document.getElementById('alertStockSearch').dataset.stock = JSON.stringify(stock);
      },
      async value => {
        const query = value.toLowerCase();
        const indices = MarketAPI.getChartStocks(MarketAPI.getAllIndices().map(index => index.secid))
          .filter(index => index.kind === 'index' &&
            [index.name, index.code, index.secid].some(field => field.toLowerCase().includes(query)));
        const stocks = await StockAPI.search(value).catch(err => {
          if (!indices.length) throw err;
          return [];
        });
        return [...indices, ...stocks];
      }
    );
    document.getElementById('addAlertBtn').addEventListener('click', addPriceAlert);
    document.getElementById('clearAlertLogsBtn').addEventListener('click', async () => {
      try {
        await writeAlertData(() => ({ alertLogs: [] }));
        state.unreadAlertCount = 0;
        updateAlertsBadge();
      } catch (err) { alert(err.message || '清空触发记录失败'); }
    });

    // AI 助手 / 弹窗 / Skills 按钮
    document.getElementById('aiBtn').addEventListener('click', openAIModal);
    document.getElementById('popoutBtn').addEventListener('click', openPopoutWindow);
    const chartAiBtn = document.getElementById('chartAiBtn');
    if (chartAiBtn) chartAiBtn.addEventListener('click', runChartAI);
    document.getElementById('aiRunBtn').addEventListener('click', runAISkill);
    document.getElementById('aiStopBtn').addEventListener('click', () => {
      if (state.aiStreamAbort) state.aiStreamAbort();
    });
    document.getElementById('aiFollowupBtn').addEventListener('click', sendAIFollowup);
    document.getElementById('aiFollowupInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendAIFollowup();
      }
    });
    document.getElementById('aiHistorySelect').addEventListener('change', (e) => {
      const id = e.target.value;
      if (!id) return;
      const found = state.aiHistory.find(h => h.id === id);
      if (found) {
        state.aiSession = { ...found, messages: found.messages.map(m => ({ ...m })) };
        renderAIChatThread();
      }
    });
    document.getElementById('aiClearHistoryBtn').addEventListener('click', async () => {
      const stock = state.currentStock;
      if (!stock) return;
      if (!confirm(`确定清空「${stock.name || stock.code}」的 AI 分析历史？`)) return;
      try {
        await updateAIHistory(history => history.filter(h => h.fullCode !== stock.fullCode));
        if (state.aiSession?.fullCode === stock.fullCode) resetAISession();
      } catch (err) { alert(err.message || '清空 AI 历史失败'); }
    });
    document.getElementById('aiManageSkillsBtn').addEventListener('click', () => {
      closeAllModals();
      openSkillsModal();
    });
    document.querySelectorAll('.skills-tab-btn').forEach(btn => {
      btn.addEventListener('click', () => switchSkillsTab(btn.dataset.skillsTab));
    });
    document.getElementById('saveSkillBtn').addEventListener('click', saveSkill);
    document.getElementById('clearSkillBtn').addEventListener('click', clearSkillForm);
    document.getElementById('importSkillBtn').addEventListener('click', importSkillFromMarkdown);
    document.getElementById('fillImportExampleBtn').addEventListener('click', fillImportExample);

    // Export/Import
    document.getElementById('exportDataBtn').addEventListener('click', async () => {
      const includeSecrets = confirm('备份默认不包含 API Key/Token。\n\n是否将本机 API Key/Token 一并写入备份？仅在你确认文件不会外泄时选择“确定”。');
      const json = await DB.exportAll({ includeSecrets });
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = 'stock-pulse-backup.json'; a.click();
      URL.revokeObjectURL(url);
      if (!includeSecrets) alert('备份已导出，API Key/Token 未包含在文件中。');
    });
    document.getElementById('importDataBtn').addEventListener('click', () => {
      document.getElementById('importFileInput').click();
    });
    document.getElementById('importFileInput').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      try {
        const data = await file.text();
        resetAISession();
        await DB.importAll(data);
        await reloadRuntimeFromStorage();
        alert('导入成功，行情源、AI 配置和当前页面已重新加载。');
      } catch (err) { alert('导入失败：' + err.message); }
    });
    document.getElementById('clearDataBtn').addEventListener('click', async () => {
      if (!confirm('将清空自选、持仓、预警、AI 历史和设置等本地数据，且无法撤销。确定继续？')) return;
      resetAISession();
      await DB.clearAll();
      location.reload();
    });

    // Close modals
    document.getElementById('modalOverlay').addEventListener('click', (e) => {
      if (e.target.id === 'modalOverlay') {
        const settingsWasOpen = document.getElementById('settingsModal') && document.getElementById('settingsModal').style.display === 'flex';
        closeAllModals();
        if (settingsWasOpen) refreshMarketBar();
      }
    });
    document.querySelectorAll('.modal-close').forEach(btn => {
      btn.addEventListener('click', () => {
        const settingsModal = document.getElementById('settingsModal');
        const settingsWasOpen = settingsModal && settingsModal.style.display === 'flex';
        closeAllModals();
        if (settingsWasOpen) refreshMarketBar();
      });
    });

    // Portfolio view toggle
    document.querySelectorAll('.toggle-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.toggle-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        const view = btn.dataset.view;
        state.portfolioView = view;
        document.getElementById('portfolioList').style.display = view === 'list' ? 'block' : 'none';
        const closedEl = document.getElementById('portfolioClosed');
        if (closedEl) closedEl.style.display = view === 'closed' ? 'block' : 'none';
        document.getElementById('portfolioOverlay').style.display = view === 'overlay' ? 'block' : 'none';
        if (view === 'overlay') renderOverlayChart();
      });
    });
    const overlayRefreshBtn = document.getElementById('overlayRefreshBtn');
    if (overlayRefreshBtn) overlayRefreshBtn.addEventListener('click', () => renderOverlayChart(true));
    const overlayMetric = document.getElementById('overlayMetric');
    if (overlayMetric) overlayMetric.addEventListener('change', () => {
      state.overlayMode = overlayMetric.value === 'price' ? 'price' : 'holding';
      syncOverlayMetricUI();
      renderOverlayChart();
    });
    const overlayBenchmark = document.getElementById('overlayBenchmark');
    if (overlayBenchmark) overlayBenchmark.addEventListener('change', () => {
      state.overlayBenchmark = overlayBenchmark.value || '';
      renderOverlayChart();
    });
    const overlayClearHighlight = document.getElementById('overlayClearHighlight');
    if (overlayClearHighlight) overlayClearHighlight.addEventListener('click', () => {
      ChartManager.clearOverlayHighlight();
      syncOverlayLegendState();
    });

    // OCR drop zone
    const dropZone = document.getElementById('ocrDropZone');
    const ocrInput = document.getElementById('ocrFileInput');
    const ocrModal = document.getElementById('ocrModal');

    dropZone.addEventListener('click', () => ocrInput.click());
    dropZone.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); ocrInput.click(); }
    });
    dropZone.addEventListener('dragover', (e) => { e.preventDefault(); dropZone.classList.add('dragover'); });
    dropZone.addEventListener('dragleave', () => dropZone.classList.remove('dragover'));
    dropZone.addEventListener('drop', (e) => {
      e.preventDefault(); dropZone.classList.remove('dragover');
      const file = e.dataTransfer.files[0];
      if (file && file.type.startsWith('image/')) {
        handleOCR(file, document.getElementById('ocrTarget').value);
      }
    });
    ocrInput.addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (file) handleOCR(file, document.getElementById('ocrTarget').value);
    });

    // 剪贴板粘贴：监听模态框内任意位置
    ocrModal.addEventListener('paste', handleClipboardPaste);

    document.getElementById('ocrSubmitBtn').addEventListener('click', handleOCRSubmit);

  }

  /**
   * 刷新 OCR 弹窗里的引擎状态文案（基于当前 LLM 配置）
   */
  function warmupOCR() {
    const statusEl = document.getElementById('ocrEngineStatus');
    if (!OCR.isEnabled()) {
      statusEl.textContent = 'OCR 不可用：' + OCR.getUnavailabilityReason() + '（请在设置 → AI / 大模型 中配置）';
      statusEl.classList.add('err');
      return;
    }
    statusEl.textContent = `引擎就绪（使用 ${state.settings.llmVisionModel || '视觉模型'}）`;
    statusEl.classList.remove('err');
  }

  function resetOCRModal() {
    document.getElementById('ocrPreview').style.display = 'none';
    document.getElementById('ocrProgress').style.display = 'none';
    document.getElementById('ocrProgressFill').style.width = '0%';
    document.getElementById('ocrProgressText').textContent = '识别中...';
    document.getElementById('ocrFileInput').value = '';
    const resultTextEl = document.getElementById('ocrResultText');
    resultTextEl.value = '';
    resultTextEl.disabled = false;
    resultTextEl.placeholder = '每行一个代码，例如：\n600519\n00700\n000858';
    const statusEl = document.getElementById('ocrEngineStatus');
    statusEl.classList.remove('err');
    statusEl.textContent = OCR.isEnabled()
      ? `引擎就绪（使用 ${state.settings.llmVisionModel || '视觉模型'}）`
      : 'OCR 不可用：' + OCR.getUnavailabilityReason();
  }

  // ===== Start =====
  init();
})();
