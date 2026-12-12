'use strict';

const { getNetwork } = require('./networks');

class TradeError extends Error {
  constructor(message, code) { super(message); this.name = 'TradeError'; this.code = code; }
}

/**
 * Trade execution layer.
 *
 * This build runs in SIMULATED (tracking) mode: it quotes live (Jupiter / DexScreener), records the
 * fill against the user's wallet + per-chain settings and keeps positions, PnL, limit orders and DCA
 * in sync. It never signs or broadcasts an on-chain transaction, so no funds can move.
 */
function createTrading({ store, market }) {
  function requireWallet(uid, chain) {
    const w = store.walletForNetwork(uid, chain);
    if (!w) {
      const net = getNetwork(chain);
      throw new TradeError('No ' + (net.family === 'solana' ? 'Solana' : 'EVM') + ' wallet yet. Open 💼 Wallet to generate or import one.', 'NO_WALLET');
    }
    return w;
  }

  async function previewBuy(uid, token, amountNative) {
    if (!(amountNative > 0)) throw new TradeError('Enter an amount greater than 0.', 'BAD_AMOUNT');
    const chain = token.chain;
    requireWallet(uid, chain);
    const s = store.getSettings(uid, chain);
    const quote = await market.quoteBuy(chain, token, amountNative, s.slippage);
    return { side: 'buy', chain, token, quote, settings: s };
  }

  async function executeBuy(uid, token, amountNative, { source = 'manual' } = {}) {
    const preview = await previewBuy(uid, token, amountNative);
    const { quote } = preview;
    const costUsd = amountNative * quote.nativeUsd;
    const position = store.addPosition(uid, {
      chain: token.chain, token: token.address, symbol: token.symbol, name: token.name,
      tokens: quote.tokensOut, costNative: amountNative, costUsd, entryPriceUsd: costUsd / quote.tokensOut,
      mode: 'paper',
    });
    const trade = store.recordTrade(uid, {
      side: 'buy', chain: token.chain, token: token.address, symbol: token.symbol, tokens: quote.tokensOut,
      priceUsd: costUsd / quote.tokensOut, native: amountNative, usd: costUsd, mode: 'paper', source,
    });
    return { ...preview, position, trade };
  }

  async function currentToken(position) {
    const m = await market.getTokens(position.chain, [position.token]);
    return m.get(position.token) || null;
  }

  async function previewSell(uid, posId, pct) {
    const position = store.getPosition(uid, posId);
    if (!position) throw new TradeError('Position not found (already closed?).', 'NO_POSITION');
    if (!(pct > 0 && pct <= 100)) throw new TradeError('Sell percentage must be between 1 and 100.', 'BAD_PCT');
    requireWallet(uid, position.chain);
    const token = await currentToken(position);
    if (!token) throw new TradeError('Could not fetch a live price for ' + position.symbol + '.', 'NO_PRICE');
    const s = store.getSettings(uid, position.chain);
    const quote = await market.quoteSell(position.chain, token, position.tokens * (pct / 100), s.slippage);
    return { side: 'sell', chain: position.chain, position, token, quote, pct, settings: s };
  }

  async function executeSell(uid, posId, pct) {
    const preview = await previewSell(uid, posId, pct);
    const { quote, position } = preview;
    const priceUsd = quote.valueUsd / quote.tokens;
    const res = store.reducePosition(uid, position.id, pct, { priceUsd, nativeUsd: quote.nativeUsd });
    return { ...preview, trade: res.trade, closed: res.closed, remaining: res.position };
  }

  /** Live value + PnL for open positions of one chain. */
  async function positionsWithPnl(uid, chain) {
    const positions = store.listPositions(uid, chain);
    if (!positions.length) return { rows: [], totals: { costUsd: 0, valueUsd: 0, pnlUsd: 0, pnlPct: null }, nativeUsd: null };
    const [prices, nativeUsd] = await Promise.all([
      market.getTokens(chain, positions.map((p) => p.token)).catch(() => new Map()),
      market.getNativeUsd(chain).catch(() => null),
    ]);
    let costUsd = 0; let valueUsd = 0;
    const rows = positions.map((p) => {
      const t = prices.get(p.token) || null;
      const price = t?.priceUsd ?? null;
      const value = price != null ? p.tokens * price : null;
      const pnlUsd = value != null ? value - p.costUsd : null;
      const pnlPct = pnlUsd != null && p.costUsd > 0 ? (pnlUsd / p.costUsd) * 100 : null;
      costUsd += p.costUsd; valueUsd += value ?? p.costUsd;
      return { position: p, token: t, priceUsd: price, valueUsd: value, pnlUsd, pnlPct,
        valueNative: value != null && nativeUsd ? value / nativeUsd : null };
    });
    const pnlUsd = valueUsd - costUsd;
    return { rows, totals: { costUsd, valueUsd, pnlUsd, pnlPct: costUsd > 0 ? (pnlUsd / costUsd) * 100 : null }, nativeUsd };
  }

  return { requireWallet, previewBuy, executeBuy, previewSell, executeSell, positionsWithPnl, currentToken };
}

module.exports = { createTrading, TradeError };
