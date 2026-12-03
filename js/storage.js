/**
 * storage.js - Chrome storage wrapper with localStorage fallback
 */
const LLMCredentials = {
  scope(settings) {
    const { llmProvider, llmBaseUrl, corsProxy } = settings;
    if (typeof llmBaseUrl !== 'string' || !llmBaseUrl.trim()) return null;
    const route = [llmProvider ?? '', llmBaseUrl, corsProxy ?? ''];
    if (route.some(value => typeof value !== 'string')) return null;
    return JSON.stringify(route.map(value => value.trim()));
  },

  keyFor(settings) {
    if (typeof settings.llmApiKey !== 'string' || !settings.llmApiKey.trim()) return '';
    const scope = this.scope(settings);
    return scope && settings.llmApiKeyScope === scope ? settings.llmApiKey : '';
  },

  clearUnbound(settings) {
    settings.llmApiKey = this.keyFor(settings);
    if (!settings.llmApiKey) delete settings.llmApiKeyScope;
    return settings;
  }
};

const DB = {
  _useChrome: typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local,

  async get(key, defaultVal) {
    if (this._useChrome) {
      return new Promise(resolve => {
        chrome.storage.local.get(key, result => {
          resolve(result[key] !== undefined ? result[key] : defaultVal);
        });
      });
    }
    const raw = localStorage.getItem('sp_' + key);
    if (raw === null) return defaultVal;
    try {
      return JSON.parse(raw);
    } catch (e) {
      console.warn('[DB] parse failed for', key, e);
      return defaultVal;
    }
  },

  async set(key, value) {
    await this.setMany({ [key]: value });
  },

  async setMany(values) {
    if (this._useChrome) {
      await chrome.storage.local.set(values);
      return;
    }
    for (const [key, value] of Object.entries(values)) {
      localStorage.setItem('sp_' + key, JSON.stringify(value));
    }
  },

  async getAll() {
    const watchlist = await this.get('watchlist', []);
    const portfolio = await this.get('portfolio', []);
    const settings = await this.get('settings', {
      refreshInterval: 10,
      theme: 'dark',
      klineCount: 120,
      timezoneMode: 'exchange',
      timezone: 'Asia/Shanghai',
      quoteProvider: 'tencent',
      klineProvider: 'eastmoney',
      intlQuoteProvider: '',
      intlKlineProvider: '',
      tushareToken: '',
      juheKey: '',
      llmProvider: 'openai',
      llmBaseUrl: 'https://api.openai.com/v1',
      llmApiKey: '',
      llmModel: 'gpt-4o-mini',
      llmVisionModel: 'gpt-4o-mini',
      llmMaxTokens: 4096,
      corsProxy: '',
      accentColor: '#4fc3f7',
      portfolioBaseCurrency: 'CNY',
      privacyMode: false,
      marketIndices: MarketAPI ? MarketAPI.DEFAULT_SELECTED : ['1.000001','0.399001','0.399006','100.HSI']
    });
    // 清理掉废弃字段（ocrProvider / baiduApiKey / baiduSecretKey）
    if (settings.ocrProvider) delete settings.ocrProvider;
    if (settings.baiduApiKey) delete settings.baiduApiKey;
    if (settings.baiduSecretKey) delete settings.baiduSecretKey;
    LLMCredentials.clearUnbound(settings);
    const currentStock = await this.get('currentStock', null);
    const stockGroups = await this.get('stockGroups', []);
    const chartLayout = await this.get('chartLayout', {});
    const priceAlerts = await this.get('priceAlerts', []);
    const alertLogs = await this.get('alertLogs', []);
    const aiHistory = await this.get('aiHistory', []);
    return { watchlist, portfolio, settings, currentStock, stockGroups, chartLayout, priceAlerts, alertLogs, aiHistory };
  },

  async exportAll(options = {}) {
    const data = await this.getAll();
    const userSkills = await this.get('userSkills', []);
    const settings = { ...(data.settings || {}) };
    const sensitiveKeys = ['llmApiKey', 'llmApiKeyScope', 'tushareToken', 'juheKey', 'baiduApiKey', 'baiduSecretKey'];
    if (!options.includeSecrets) {
      for (const key of sensitiveKeys) delete settings[key];
    }
    return JSON.stringify({ ...data, settings, userSkills }, null, 2);
  },

  async importAll(jsonStr) {
    const data = JSON.parse(jsonStr);
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('备份文件格式无效');
    const updates = {};
    for (const key of ['watchlist', 'portfolio', 'userSkills', 'stockGroups', 'priceAlerts', 'alertLogs', 'aiHistory']) {
      if (!Object.prototype.hasOwnProperty.call(data, key)) continue;
      if (!Array.isArray(data[key]) || data[key].some(item => !item || typeof item !== 'object' || Array.isArray(item))) {
        throw new Error(`${key} 必须是对象数组`);
      }
      updates[key] = data[key];
    }
    if (updates.aiHistory?.some(session => !Array.isArray(session.messages) ||
      session.messages.some(msg => !msg || typeof msg.content !== 'string' || !['system', 'user', 'assistant'].includes(msg.role)))) {
      throw new Error('AI 历史对话格式无效');
    }
    if (Object.prototype.hasOwnProperty.call(data, 'settings')) {
      if (!data.settings || typeof data.settings !== 'object' || Array.isArray(data.settings)) {
        throw new Error('settings 格式无效');
      }
      const currentSettings = await this.get('settings', {});
      const merged = { ...currentSettings, ...data.settings };
      // 密钥和绑定必须来自同一份配置，且与合并后的请求路径相符。
      const credentials = Object.hasOwn(data.settings, 'llmApiKey') ? data.settings : currentSettings;
      merged.llmApiKey = LLMCredentials.keyFor(credentials);
      merged.llmApiKeyScope = credentials.llmApiKeyScope;
      updates.settings = LLMCredentials.clearUnbound(merged);
    }
    if (Object.prototype.hasOwnProperty.call(data, 'currentStock')) updates.currentStock = data.currentStock || null;
    if (data.chartLayout && typeof data.chartLayout === 'object' && !Array.isArray(data.chartLayout)) {
      updates.chartLayout = data.chartLayout;
    }
    await this.setMany(updates);
  },

  async clearAll() {
    if (this._useChrome) {
      return new Promise(resolve => chrome.storage.local.clear(resolve));
    }
    const keys = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith('sp_')) keys.push(key);
    }
    keys.forEach(key => localStorage.removeItem(key));
  },
};
