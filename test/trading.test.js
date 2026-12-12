'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { TradeError } = require('../src/trading');
const { makeHarness, SOL_MINT, PEPE } = require('./helpers');
const W = require('../src/wallets');

test('simulated execution never touches the network beyond quotes; positions carry mode=paper', async () => {
  const h = makeHarness();
  const uid = String(h.userId);
  h.store.setWallet(uid, 'solana', W.generateSolanaWallet());
  const token = await h.market.getToken(SOL_MINT);
  const r = await h.trading.executeBuy(uid, token, 1);
  assert.equal(r.position.mode, 'paper');
  assert.ok(h.fetchImpl.calls.every((c) => /dexscreener|jup\.ag|publicnode|mainnet-beta/.test(c.url)));
  assert.equal(h.fetchImpl.calls.some((c) => c.init?.method === 'POST' && /sendTransaction/.test(c.init.body || '')), false);
});

test('buy requires a wallet of the right family and a positive amount', async () => {
  const h = makeHarness();
  const uid = String(h.userId);
  h.store.setWallet(uid, 'solana', W.generateSolanaWallet());
  const evmToken = await h.market.getToken(PEPE);
  await assert.rejects(() => h.trading.executeBuy(uid, evmToken, 0.1), (e) => e instanceof TradeError && e.code === 'NO_WALLET');
  const sol = await h.market.getToken(SOL_MINT);
  await assert.rejects(() => h.trading.executeBuy(uid, sol, 0), (e) => e.code === 'BAD_AMOUNT');
});

test('positionsWithPnl computes value and PnL from live prices', async () => {
  const h = makeHarness();
  const uid = String(h.userId);
  h.store.addPosition(uid, { chain: 'solana', token: SOL_MINT, symbol: 'MEME', name: 'M', tokens: 400, costNative: 1, costUsd: 100, entryPriceUsd: 0.25 });
  const d = await h.trading.positionsWithPnl(uid, 'solana');
  assert.equal(d.rows[0].valueUsd, 200); // 400 * $0.50
  assert.equal(d.rows[0].pnlPct, 100);
  assert.equal(d.totals.pnlUsd, 100);
  assert.deepEqual((await h.trading.positionsWithPnl(uid, 'base')).rows, []);
});

test('sell percentage is validated', async () => {
  const h = makeHarness();
  const uid = String(h.userId);
  h.store.setWallet(uid, 'solana', W.generateSolanaWallet());
  const p = h.store.addPosition(uid, { chain: 'solana', token: SOL_MINT, symbol: 'MEME', name: 'M', tokens: 400, costNative: 1, costUsd: 100, entryPriceUsd: 0.25 });
  await assert.rejects(() => h.trading.previewSell(uid, p.id, 0), (e) => e.code === 'BAD_PCT');
  await assert.rejects(() => h.trading.previewSell(uid, p.id, 101), (e) => e.code === 'BAD_PCT');
  const r = await h.trading.executeSell(uid, p.id, 100);
  assert.equal(r.closed, true); assert.equal(r.remaining, null);
});
