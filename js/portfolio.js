/**
 * portfolio.js - 持仓管理
 */
const Portfolio = {
  COLORS: [
    '#4fc3f7', '#e040fb', '#f0b90b', '#26a69a', '#ef5350',
    '#ff7043', '#66bb6a', '#ab47bc', '#29b6f6', '#ffa726'
  ],

  /**
   * 添加交易记录
   */
  async addTrade(trade) {
    const result = await this.addTrades([trade]);
    return result.portfolio;
  },

  /**
   * 批量添加交易。先在内存中完成全部校验，再一次性写入，避免导入到一半失败。
   */
  async addTrades(trades) {
    if (!Array.isArray(trades) || !trades.length) {
      return { portfolio: await DB.get('portfolio', []), added: 0, duplicates: 0 };
    }
    const stored = await DB.get('portfolio', []);
    const portfolio = (Array.isArray(stored) ? stored : []).map(pos => ({
      ...pos,
      trades: Array.isArray(pos.trades) ? pos.trades.map(t => ({ ...t })) : []
    }));
    let added = 0;
    let duplicates = 0;
    const changed = new Set();

    for (let index = 0; index < trades.length; index++) {
      const input = trades[index] || {};
      const rawCode = String(input.fullCode || '').trim();
      const fullCode = rawCode.startsWith('CRYPTO:ADDR_') ? rawCode : rawCode.toUpperCase();
      const [marketFromCode, codeFromCode] = fullCode.split(':');
      const direction = String(input.direction || '').toLowerCase();
      const normalized = {
        ...input,
        fullCode,
        code: String(input.code || codeFromCode || '').trim(),
        market: String(input.market || marketFromCode || '').trim().toUpperCase(),
        account: String(input.account || '').trim(),
        direction,
        price: direction === 'split' ? (Number(input.price) > 0 ? Number(input.price) : 1) : Number(input.price),
        quantity: direction === 'dividend' ? (Number(input.quantity) > 0 ? Number(input.quantity) : 1) : Number(input.quantity),
        date: String(input.date || '').trim(),
        time: String(input.time || '').trim(),
        commission: Number(input.commission || 0),
        stampTax: Number(input.stampTax || 0),
        note: String(input.note || '')
      };
      let pos = portfolio.find(p => p.fullCode === normalized.fullCode);

      if (normalized.dedupeKey && pos && pos.trades.some(t =>
        t.dedupeKey === normalized.dedupeKey || (!t.dedupeKey && this._sameTrade(t, normalized)))) {
        duplicates++;
        continue;
      }

      const validationError = this.validateTrade(normalized);
      if (validationError) {
        throw new Error(`第 ${input.sourceLine || index + 1} 条交易无效：${validationError}`);
      }

      if (!pos) {
        pos = {
          fullCode: normalized.fullCode,
          code: normalized.code,
          name: normalized.name || normalized.code,
          market: normalized.market,
          account: normalized.account || '',
          trades: [],
          colorIndex: portfolio.length % this.COLORS.length
        };
        portfolio.push(pos);
      } else {
        if (!pos.name && normalized.name) pos.name = normalized.name;
        if (!pos.code && normalized.code) pos.code = normalized.code;
        if (!pos.market && normalized.market) pos.market = normalized.market;
        if (normalized.account) pos.account = normalized.account;
      }

      pos.trades.push({
        id: `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}_${index}`,
        direction: normalized.direction,
        price: normalized.price,
        quantity: normalized.quantity,
        date: normalized.date,
        time: normalized.time,
        commission: normalized.commission,
        stampTax: normalized.stampTax,
        note: normalized.note,
        ...(normalized.dedupeKey ? { dedupeKey: String(normalized.dedupeKey) } : {}),
        timestamp: Number.isFinite(Number(normalized.timestamp)) ? Number(normalized.timestamp) : Date.now()
      });
      changed.add(pos);
      added++;
    }

    for (const pos of changed) this._validateTradeSequence(pos);
    if (added > 0) await DB.set('portfolio', portfolio);
    return { portfolio, added, duplicates };
  },

  validateTrade(trade) {
    if (!trade.fullCode || !/^[A-Z][A-Z0-9_]*:[^:]+$/.test(trade.fullCode)) return '缺少有效标的';
    if (!['buy', 'sell', 'dividend', 'split'].includes(trade.direction)) return '方向必须是买入、卖出、分红或拆股';
    if (trade.direction === 'dividend') {
      if (!Number.isFinite(trade.price) || trade.price <= 0) return '分红金额必须大于 0';
      if (!Number.isFinite(trade.quantity) || trade.quantity <= 0) return '分红数量基数必须大于 0';
    } else if (trade.direction === 'split') {
      if (!Number.isFinite(trade.quantity) || trade.quantity <= 0) return '拆股比例必须大于 0（如 1拆2 填 2）';
    } else {
      if (!Number.isFinite(trade.price) || trade.price <= 0) return '价格必须大于 0';
      if (!Number.isFinite(trade.quantity) || trade.quantity <= 0) return '数量必须大于 0';
    }
    if (!this._isValidDate(trade.date)) return '日期无效';
    if (!Number.isFinite(trade.commission) || trade.commission < 0) return '手续费不能为负数';
    if (!Number.isFinite(trade.stampTax) || trade.stampTax < 0) return '印花税不能为负数';
    return '';
  },

  _orderedTrades(trades) {
    return Array.isArray(trades) ? [...trades].sort((a, b) =>
      String(a.date || '').localeCompare(String(b.date || '')) ||
      String(a.time || '').localeCompare(String(b.time || '')) ||
      (Number(a.timestamp) || 0) - (Number(b.timestamp) || 0)
    ) : [];
  },

  _validateTradeSequence(pos) {
    let quantity = 0;
    for (const trade of this._orderedTrades(pos.trades)) {
      const amount = Number(trade.quantity);
      if (trade.direction === 'buy') quantity += amount;
      if (trade.direction === 'sell') {
        if (amount > quantity + 1e-9) {
          throw new Error(`${pos.code} ${trade.date} 卖出数量超过当前持仓（可卖 ${quantity}）`);
        }
        quantity = Math.max(0, quantity - amount);
      }
      if (trade.direction === 'split') {
        if (quantity <= 1e-9) throw new Error(`${pos.code} ${trade.date} 没有持仓，无法记录拆股/送转`);
        quantity *= amount;
      }
    }
  },

  _sameTrade(left, right) {
    return String(left.direction || '') === right.direction &&
      Number(left.price) === right.price && Number(left.quantity) === right.quantity &&
      String(left.date || '') === right.date && String(left.time || '') === right.time &&
      Number(left.commission || 0) === right.commission &&
      Number(left.stampTax || 0) === right.stampTax &&
      String(left.note || '') === right.note;
  },

  _isValidDate(value) {
    const text = String(value || '').trim();
    const match = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return false;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (year < 1900 || year > 2200 || month < 1 || month > 12 || day < 1) return false;
    return day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
  },

  /**
   * 删除交易记录
   */
  async deleteTrade(fullCode, tradeId) {
    const portfolio = await DB.get('portfolio', []);
    const pos = portfolio.find(p => p.fullCode === fullCode);
    if (!pos) return portfolio;
    const remaining = { ...pos, trades: pos.trades.filter(t => t.id !== tradeId) };
    this._validateTradeSequence(remaining);
    const updated = remaining.trades.length
      ? portfolio.map(p => p === pos ? remaining : p)
      : portfolio.filter(p => p !== pos);
    await DB.set('portfolio', updated);
    return updated;
  },

  /**
   * 删除整个持仓
   */
  async deletePosition(fullCode) {
    let portfolio = await DB.get('portfolio', []);
    portfolio = portfolio.filter(p => p.fullCode !== fullCode);
    await DB.set('portfolio', portfolio);
    return portfolio;
  },

  /**
   * 修改持仓的账户标签
   */
  async setAccount(fullCode, account) {
    const portfolio = await DB.get('portfolio', []);
    const pos = portfolio.find(p => p.fullCode === fullCode);
    if (pos) {
      pos.account = String(account || '').trim();
      await DB.set('portfolio', portfolio);
    }
    return portfolio;
  },

  /**
   * 计算持仓汇总（支持买入、卖出、分红、拆股/送转）
   */
  calcPosition(pos, currentPrice) {
    let totalBuyQty = 0, totalSellQty = 0;
    let holdingQty = 0;
    let costValue = 0;
    let totalBuyCost = 0, totalSellRevenue = 0;
    let totalDividend = 0;
    let totalCommission = 0, totalStampTax = 0;
    let splitCount = 0;

    const trades = this._orderedTrades(pos?.trades);

    for (const t of trades) {
      const price = Number(t.price) || 0;
      const quantity = Number(t.quantity) || 0;
      const comm = Number(t.commission) || 0;
      const tax = Number(t.stampTax) || 0;
      if (t.direction === 'buy') {
        totalBuyQty += quantity;
        holdingQty += quantity;
        const buyCost = price * quantity + comm;
        totalBuyCost += buyCost;
        costValue += buyCost;
      } else if (t.direction === 'sell') {
        totalSellQty += quantity;
        if (holdingQty > 0) costValue *= Math.max(0, holdingQty - quantity) / holdingQty;
        holdingQty -= quantity;
        totalSellRevenue += price * quantity - comm - tax;
      } else if (t.direction === 'dividend') {
        totalDividend += price * (quantity > 0 ? quantity : 1) - comm - tax;
      } else if (t.direction === 'split') {
        const ratio = quantity > 0 ? quantity : 1;
        holdingQty *= ratio;
        splitCount++;
      }
      totalCommission += comm;
      totalStampTax += tax;
    }

    if (Math.abs(holdingQty) < 1e-9) holdingQty = 0;
    if (holdingQty <= 0) costValue = 0;
    const avgCost = holdingQty > 0 ? costValue / holdingQty : 0;
    const marketValue = holdingQty * currentPrice;
    const pnl = marketValue + totalSellRevenue + totalDividend - totalBuyCost;
    const unrealizedPnl = marketValue - costValue;
    const realizedPnl = pnl - unrealizedPnl;
    const unrealizedPnlPercent = costValue > 0 ? (unrealizedPnl / costValue * 100) : 0;
    // 持仓收益率采用累计买入成本作为投入基数，包含已实现收益、分红和交易费用。
    const pnlPercent = totalBuyCost > 0 ? (pnl / totalBuyCost * 100) : 0;
    const isClosed = totalBuyQty > 0 && holdingQty === 0;

    return {
      holdingQty,
      avgCost,
      marketValue,
      costValue,
      pnl,
      pnlPercent,
      realizedPnl,
      unrealizedPnl,
      unrealizedPnlPercent,
      totalBuyQty,
      totalSellQty,
      totalBuyCost,
      totalSellRevenue,
      totalDividend,
      totalCommission,
      totalStampTax,
      splitCount,
      isClosed,
      firstTradeDate: trades[0]?.date || '',
      lastTradeDate: trades[trades.length - 1]?.date || ''
    };
  },

  /**
   * 汇总已清仓标的的复盘指标
   */
  summarizeClosed(positions) {
    const closed = [];
    for (const pos of Array.isArray(positions) ? positions : []) {
      const calc = this.calcPosition(pos, 0);
      if (calc.isClosed) {
        closed.push({ pos, calc });
      }
    }
    if (!closed.length) {
      return { count: 0, wins: 0, losses: 0, winRate: 0, avgReturnPct: 0, best: null, worst: null, items: [] };
    }
    let wins = 0;
    let losses = 0;
    let sumReturn = 0;
    let best = closed[0];
    let worst = closed[0];
    for (const item of closed) {
      if (item.calc.pnl > 0) wins++;
      else if (item.calc.pnl < 0) losses++;
      sumReturn += item.calc.pnlPercent;
      if (item.calc.pnlPercent > best.calc.pnlPercent) best = item;
      if (item.calc.pnlPercent < worst.calc.pnlPercent) worst = item;
    }
    return {
      count: closed.length,
      wins,
      losses,
      winRate: (wins / closed.length) * 100,
      avgReturnPct: sumReturn / closed.length,
      best,
      worst,
      items: closed
    };
  },

  getColor(index) {
    return this.COLORS[index % this.COLORS.length];
  }
};
