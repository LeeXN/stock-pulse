/**
 * alerts.js - 插件内价格与涨跌幅预警引擎（无需 chrome.notifications 权限）
 *
 * 预警类型：
 *   change_up   - 日内涨幅达到或超过 +threshold%
 *   change_down - 日内跌幅达到或超过 -threshold%
 *   price_above - 最新价达到或高于 threshold
 *   price_below - 最新价达到或低于 threshold
 */
const AlertsEngine = {
  TYPES: {
    change_up: { label: '涨幅 ≥', unit: '%', prefix: '+' },
    change_down: { label: '跌幅 ≥', unit: '%', prefix: '-' },
    price_above: { label: '价格 ≥', unit: '', prefix: '' },
    price_below: { label: '价格 ≤', unit: '', prefix: '' }
  },

  normalizeAlert(input = {}) {
    const type = Object.prototype.hasOwnProperty.call(this.TYPES, input.type) ? input.type : 'change_up';
    const rawThreshold = Number(input.threshold);
    const threshold = (type === 'change_up' || type === 'change_down')
      ? Math.abs(rawThreshold)
      : rawThreshold;
    const rawCode = String(input.fullCode || '').trim();
    const fullCode = rawCode.startsWith('CRYPTO:ADDR_') ? rawCode : rawCode.toUpperCase();
    const [marketFromCode, codeFromCode] = fullCode.split(':');
    return {
      id: String(input.id || ('alt_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6))),
      fullCode,
      code: String(input.code || codeFromCode || '').trim(),
      name: String(input.name || codeFromCode || fullCode).trim(),
      market: String(input.market || marketFromCode || '').trim().toUpperCase(),
      type,
      threshold,
      repeat: input.repeat === 'once' ? 'once' : 'daily',
      enabled: input.enabled !== false,
      sound: !!input.sound,
      lastTriggeredDate: String(input.lastTriggeredDate || ''),
      lastTriggeredAt: Number(input.lastTriggeredAt) || 0,
      lastTriggeredValue: input.lastTriggeredValue != null ? Number(input.lastTriggeredValue) : null
    };
  },

  validateAlert(input = {}) {
    const alert = this.normalizeAlert(input);
    if (!/^[A-Z][A-Z0-9_]*:[^:]+$/.test(alert.fullCode)) return '请选择有效的监控标的';
    if (!Number.isFinite(alert.threshold) || alert.threshold <= 0) return '预警阈值必须大于 0';
    return '';
  },

  formatCondition(alert) {
    const meta = this.TYPES[alert.type] || this.TYPES.change_up;
    const val = Number(alert.threshold);
    const valStr = Number.isFinite(val)
      ? (meta.unit === '%' ? val.toFixed(2).replace(/\.?0+$/, '') : String(val))
      : '--';
    return `${meta.label} ${meta.prefix}${valStr}${meta.unit}`;
  },

  /**
   * 针对最新行情评估所有预警规则（纯函数，便于测试）
   * @param {Array} alerts
   * @param {Object} quotes - { [fullCode]: { price, changePercent, name, ... } }
   * @param {string|Function} dateForMarket - YYYY-MM-DD 或按市场返回日期的函数
   * @param {number} [nowMs]
   * @returns {{ triggered: Array, updatedAlerts: Array, changed: boolean }}
   */
  evaluate(alerts, quotes, dateForMarket, nowMs = Date.now()) {
    const list = Array.isArray(alerts) ? alerts : [];
    const quoteMap = quotes && typeof quotes === 'object' ? quotes : {};
    const triggered = [];
    let changed = false;

    const updatedAlerts = list.map(raw => {
      const rule = { ...raw };
      if (!rule.enabled) return rule;
      const q = quoteMap[rule.fullCode];
      const price = Number(q?.price);
      if (!Number.isFinite(price) || price <= 0) return rule;

      const todayStr = typeof dateForMarket === 'function' ? dateForMarket(rule.market) : dateForMarket;
      if (rule.repeat === 'daily' && rule.lastTriggeredDate === todayStr) return rule;
      if (rule.repeat === 'once' && rule.lastTriggeredAt > 0) return rule;

      const changePct = q.changePercent == null || q.changePercent === '' ? NaN : Number(q.changePercent);
      const threshold = Number(rule.threshold);
      if (!Number.isFinite(threshold) || threshold <= 0) return rule;

      let matched = false;
      let currentValue = null;

      if (rule.type === 'change_up' && Number.isFinite(changePct)) {
        matched = changePct >= Math.abs(threshold);
        currentValue = changePct;
      } else if (rule.type === 'change_down' && Number.isFinite(changePct)) {
        matched = changePct <= -Math.abs(threshold);
        currentValue = changePct;
      } else if (rule.type === 'price_above') {
        matched = price >= threshold;
        currentValue = price;
      } else if (rule.type === 'price_below') {
        matched = price <= threshold;
        currentValue = price;
      }

      if (!matched) return rule;

      changed = true;
      rule.lastTriggeredDate = todayStr;
      rule.lastTriggeredAt = nowMs;
      rule.lastTriggeredValue = currentValue;
      if (rule.repeat === 'once') rule.enabled = false;
      if (q.name && !rule.name) rule.name = q.name;

      triggered.push({
        id: 'log_' + nowMs.toString(36) + '_' + Math.random().toString(36).slice(2, 6),
        alertId: rule.id,
        fullCode: rule.fullCode,
        code: rule.code,
        name: q.name || rule.name || rule.code,
        market: rule.market,
        type: rule.type,
        threshold: rule.threshold,
        conditionText: this.formatCondition(rule),
        price,
        changePercent: Number.isFinite(changePct) ? changePct : null,
        sound: !!rule.sound,
        triggeredAt: nowMs,
        date: todayStr
      });
      return rule;
    });

    return { triggered, updatedAlerts, changed };
  },

  /**
   * 使用 Web Audio API 播放轻提示音（无需外部音频文件与权限）
   */
  playChime() {
    try {
      const Ctx = typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext);
      if (!Ctx) return;
      const ctx = new Ctx();
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, now);
      osc.frequency.exponentialRampToValueAtTime(1174.66, now + 0.12);
      gain.gain.setValueAtTime(0.08, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.3);
      setTimeout(() => { try { ctx.close(); } catch (_) {} }, 400);
    } catch (_) {}
  }
};
