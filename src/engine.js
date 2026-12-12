'use strict';

const { getNetwork } = require('./networks');
const { escapeHtml: h, fmtAmount, fmtUsd } = require('./format');
const { describeLimit } = require('./screens');

const MAX_ATTEMPTS = 3;

/**
 * Background worker: evaluates active limit orders and due DCA orders against live DexScreener data.
 * Fills use the same (simulated) trading layer as manual trades.
 */
function createEngine({ store, market, trading, notify = async () => {}, now = () => Date.now(), log = console }) {
  let running = false;
  let timer = null;

  async function tick() {
    if (running) return { skipped: true };
    running = true;
    const result = { limitFilled: 0, dcaRan: 0, failed: 0 };
    try {
      const limits = []; const dcas = [];
      for (const uid of store.allUserIds()) {
        for (const o of store.listLimitOrders(uid, null, 'active')) limits.push({ uid, o });
        for (const d of store.listDca(uid, null, 'active')) if (d.nextRunAt <= now()) dcas.push({ uid, d });
      }
      const wanted = new Map();
      for (const { o } of limits) { (wanted.get(o.chain) || wanted.set(o.chain, new Set()).get(o.chain)).add(o.token); }
      for (const { d } of dcas) { (wanted.get(d.chain) || wanted.set(d.chain, new Set()).get(d.chain)).add(d.token); }
      const prices = new Map();
      for (const [chain, set] of wanted) prices.set(chain, await market.getTokens(chain, [...set]).catch(() => new Map()));

      for (const { uid, o } of limits) {
        const t = prices.get(o.chain)?.get(o.token);
        if (!t) continue;
        const value = o.kind === 'mcap' ? t.marketCap : t.priceUsd;
        if (value == null) continue;
        const hit = o.side === 'buy' ? value <= o.target : value >= o.target;
        if (!hit) continue;
        try {
          if (o.side === 'buy') {
            const r = await trading.executeBuy(uid, t, o.amount, { source: 'limit' });
            await notify(uid, '⏳✅ <b>Limit buy filled</b> (simulated)\n' + describeLimit(o, getNetwork(o.chain)) + '\nBought ' + fmtAmount(r.quote.tokensOut) + ' $' + h(t.symbol) + ' at ' + fmtUsd(t.priceUsd));
          } else {
            const pos = store.findPosition(uid, o.chain, o.token);
            if (!pos) throw Object.assign(new Error('no open position to sell'), { fatal: true });
            const r = await trading.executeSell(uid, pos.id, o.amount);
            await notify(uid, '⏳✅ <b>Limit sell filled</b> (simulated)\n' + describeLimit(o, getNetwork(o.chain)) + '\nReceived ' + fmtAmount(r.trade.native) + ' ' + getNetwork(o.chain).native + ' (' + fmtUsd(r.trade.usd) + ')');
          }
          store.updateLimitOrder(uid, o.id, { status: 'filled', closedAt: now(), filledPrice: t.priceUsd });
          result.limitFilled++;
        } catch (err) {
          const attempts = (o.attempts || 0) + 1;
          const fatal = err.fatal || err.code === 'NO_WALLET' || attempts >= MAX_ATTEMPTS;
          store.updateLimitOrder(uid, o.id, { attempts, lastError: err.message, ...(fatal ? { status: 'failed', closedAt: now() } : {}) });
          result.failed++;
          if (fatal) await notify(uid, '⏳⚠️ <b>Limit order #' + o.id + ' failed</b>: ' + h(err.message));
          log.error?.('limit order', o.id, err.message);
        }
      }

      for (const { uid, d } of dcas) {
        const t = prices.get(d.chain)?.get(d.token);
        try {
          if (!t) throw new Error('no live price');
          const r = await trading.executeBuy(uid, t, d.amount, { source: 'dca' });
          const executed = d.executed + 1;
          const done = executed >= d.count;
          store.updateDca(uid, d.id, { executed, failures: 0, nextRunAt: now() + d.intervalMs, ...(done ? { status: 'completed', closedAt: now() } : {}) });
          result.dcaRan++;
          await notify(uid, '🔄✅ <b>DCA buy ' + executed + '/' + d.count + '</b> (simulated)\nBought ' + fmtAmount(r.quote.tokensOut) + ' $' + h(d.symbol) + ' for ' + fmtAmount(d.amount) + ' ' + getNetwork(d.chain).native + (done ? '\n🏁 DCA complete.' : ''));
        } catch (err) {
          const failures = (d.failures || 0) + 1;
          const fatal = err.code === 'NO_WALLET' || failures >= MAX_ATTEMPTS;
          store.updateDca(uid, d.id, { failures, lastError: err.message, nextRunAt: now() + Math.min(d.intervalMs, 60_000), ...(fatal ? { status: 'failed', closedAt: now() } : {}) });
          result.failed++;
          if (fatal) await notify(uid, '🔄⚠️ <b>DCA #' + d.id + ' stopped</b>: ' + h(err.message));
          log.error?.('dca', d.id, err.message);
        }
      }
    } finally { running = false; }
    return result;
  }

  function start(intervalMs = 30_000) {
    if (timer) return;
    timer = setInterval(() => { tick().catch((e) => log.error?.('engine tick failed:', e.message)); }, intervalMs);
    timer.unref?.();
  }
  function stop() { clearInterval(timer); timer = null; }

  return { tick, start, stop };
}

module.exports = { createEngine };
