'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEngine } = require('../src/engine');
const { makeHarness, SOL_MINT, PEPE } = require('./helpers');
const W = require('../src/wallets');

function setup(opts) {
  const h = makeHarness(opts);
  const uid = String(h.userId);
  h.store.setWallet(uid, 'solana', W.generateSolanaWallet());
  h.store.setWallet(uid, 'evm', W.generateEvmWallet());
  const sent = [];
  let clock = 1_000_000;
  const engine = createEngine({ store: h.store, market: h.market, trading: h.trading, notify: async (u, text) => { sent.push({ u, text }); }, now: () => clock, log: { error() {} } });
  const setPrice = (addr, price, mcap) => {
    const p = h.pairs.find((x) => x.baseToken.address.toLowerCase() === addr.toLowerCase() && (!opts?.chain || x.chainId === opts.chain));
    p.priceUsd = String(price); if (mcap) { p.marketCap = mcap; p.fdv = mcap; }
  };
  return { h, uid, engine, sent, setPrice, advance: (ms) => { clock += ms; } };
}

test('limit buy fills when price falls to the target (simulated position, user notified)', async () => {
  const { h, uid, engine, sent, setPrice } = setup();
  h.store.addLimitOrder(uid, { chain: 'solana', token: SOL_MINT, symbol: 'MEME', side: 'buy', kind: 'price', target: 0.25, amount: 0.5 });
  assert.equal((await engine.tick()).limitFilled, 0);
  setPrice(SOL_MINT, 0.2);
  assert.equal((await engine.tick()).limitFilled, 1);
  assert.equal(h.store.listLimitOrders(uid, 'solana').length, 0);
  assert.equal(h.store.listLimitOrders(uid, 'solana', 'filled').length, 1);
  const [p] = h.store.listPositions(uid, 'solana');
  assert.equal(p.costNative, 0.5);
  assert.match(sent[0].text, /Limit buy filled/);
  // an already-filled order doesn't fire again
  assert.equal((await engine.tick()).limitFilled, 0);
});

test('limit sell on market cap sells the % of the position', async () => {
  const { h, uid, engine, sent, setPrice } = setup();
  h.store.addPosition(uid, { chain: 'solana', token: SOL_MINT, symbol: 'MEME', name: 'M', tokens: 1000, costNative: 1, costUsd: 100, entryPriceUsd: 0.1 });
  h.store.addLimitOrder(uid, { chain: 'solana', token: SOL_MINT, symbol: 'MEME', side: 'sell', kind: 'mcap', target: 8e6, amount: 40 });
  assert.equal((await engine.tick()).limitFilled, 0);
  setPrice(SOL_MINT, 0.8, 8_000_000);
  assert.equal((await engine.tick()).limitFilled, 1);
  assert.ok(Math.abs(h.store.listPositions(uid)[0].tokens - 600) < 1e-6);
  assert.match(sent[0].text, /Limit sell filled/);
});

test('limit sell without a position fails cleanly; EVM chain orders work too', async () => {
  const { h, uid, engine, sent, setPrice } = setup();
  h.store.addLimitOrder(uid, { chain: 'solana', token: SOL_MINT, symbol: 'MEME', side: 'sell', kind: 'price', target: 0.4, amount: 100 });
  await engine.tick();
  assert.equal(h.store.listLimitOrders(uid, 'solana', 'failed').length, 1);
  assert.match(sent.at(-1).text, /failed/);

  h.store.addLimitOrder(uid, { chain: 'ethereum', token: PEPE.toLowerCase(), symbol: 'PEPE', side: 'buy', kind: 'price', target: 0.000009, amount: 0.1 });
  h.pairs.find((p) => p.chainId === 'ethereum' && p.baseToken.symbol === 'PEPE').priceUsd = '0.000008';
  assert.equal((await engine.tick()).limitFilled, 1);
  assert.equal(h.store.listPositions(uid, 'ethereum').length, 1);
});

test('orders without a wallet fail instead of retrying forever', async () => {
  const { h, uid, engine, setPrice } = setup();
  h.store.clearWallet(uid, 'solana');
  h.store.addLimitOrder(uid, { chain: 'solana', token: SOL_MINT, symbol: 'MEME', side: 'buy', kind: 'price', target: 0.9, amount: 1 });
  await engine.tick();
  assert.equal(h.store.listLimitOrders(uid, 'solana', 'failed').length, 1);
});

test('DCA runs when due, repeats on its interval and completes after count buys', async () => {
  const { h, uid, engine, sent, advance } = setup();
  const d = h.store.addDca(uid, { chain: 'solana', token: SOL_MINT, symbol: 'MEME', amount: 0.1, intervalMs: 3_600_000, count: 2, nextRunAt: 1_000_000 });
  assert.equal((await engine.tick()).dcaRan, 1);
  assert.equal(h.store.listDca(uid, 'solana')[0].executed, 1);
  assert.equal((await engine.tick()).dcaRan, 0, 'not due yet');
  advance(3_600_000);
  assert.equal((await engine.tick()).dcaRan, 1);
  assert.equal(h.store.listDca(uid, 'solana').length, 0);
  assert.equal(h.store.listDca(uid, 'solana', 'completed')[0].executed, 2);
  assert.ok(Math.abs(h.store.listPositions(uid, 'solana')[0].costNative - 0.2) < 1e-9);
  assert.match(sent.at(-1).text, /DCA buy 2\/2[\s\S]*complete/);
  assert.ok(d);
});

test('DCA stops after repeated failures', async () => {
  const { h, uid, engine, advance } = setup();
  h.store.clearWallet(uid, 'solana');
  h.store.addDca(uid, { chain: 'solana', token: SOL_MINT, symbol: 'MEME', amount: 0.1, intervalMs: 60_000, count: 5, nextRunAt: 1_000_000 });
  await engine.tick();
  assert.equal(h.store.listDca(uid, 'solana', 'failed').length, 1);
});

test('overlapping ticks are skipped', async () => {
  const { engine, h, uid } = setup();
  h.store.addLimitOrder(uid, { chain: 'solana', token: SOL_MINT, symbol: 'MEME', side: 'buy', kind: 'price', target: 0.0001, amount: 1 });
  const [a, b] = await Promise.all([engine.tick(), engine.tick()]);
  assert.ok(a.skipped || b.skipped);
});
