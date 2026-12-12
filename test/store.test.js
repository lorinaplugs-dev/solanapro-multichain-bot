'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStore } = require('../src/store');
const W = require('../src/wallets');

const U = '42';
const pos = (o = {}) => ({ chain: 'solana', token: 'MINT1', symbol: 'AAA', name: 'Aaa', tokens: 1000, costNative: 1, costUsd: 100, entryPriceUsd: 0.1, ...o });

test('defaults: solana active, per-chain settings', () => {
  const s = createStore();
  assert.equal(s.getNetworkId(U), 'solana');
  for (const n of ['solana', 'ethereum', 'base', 'bsc']) {
    assert.deepEqual(s.getSettings(U, n), { slippage: 10, priority: 'fast', autoBuy: false, mev: true });
  }
});

test('network switching is stored per user and validated', () => {
  const s = createStore();
  s.setNetwork(U, 'base');
  assert.equal(s.getNetworkId(U), 'base');
  assert.equal(s.getNetworkId('other'), 'solana');
  assert.throws(() => s.setNetwork(U, 'tron'), /Unknown network/);
});

test('wallets: one per family, EVM shared by all EVM chains', () => {
  const s = createStore();
  const sol = W.generateSolanaWallet(); const evm = W.generateEvmWallet();
  s.setWallet(U, 'solana', sol); s.setWallet(U, 'evm', evm);
  assert.equal(s.walletForNetwork(U, 'solana').address, sol.address);
  for (const n of ['ethereum', 'base', 'bsc']) assert.equal(s.walletForNetwork(U, n).address, evm.address);
  s.clearWallet(U, 'evm');
  assert.equal(s.walletForNetwork(U, 'base'), null);
  assert.ok(s.walletForNetwork(U, 'solana'));
  assert.throws(() => s.setWallet(U, 'btc', sol), /Unknown wallet family/);
});

test('settings are per chain', () => {
  const s = createStore();
  s.updateSettings(U, 'base', { slippage: 3, priority: 'turbo', autoBuy: true });
  s.updateSettings(U, 'bsc', { mev: false });
  assert.equal(s.getSettings(U, 'base').slippage, 3);
  assert.equal(s.getSettings(U, 'base').priority, 'turbo');
  assert.equal(s.getSettings(U, 'solana').slippage, 10);
  assert.equal(s.getSettings(U, 'bsc').mev, false);
  assert.equal(s.getSettings(U, 'base').mev, true);
});

test('positions: per chain, merge on repeat buy, partial and full sells', () => {
  const s = createStore();
  const a = s.addPosition(U, pos());
  s.addPosition(U, pos({ chain: 'base', token: '0xabc', symbol: 'BBB' }));
  assert.equal(s.listPositions(U).length, 2);
  assert.equal(s.listPositions(U, 'solana').length, 1);
  assert.equal(s.listPositions(U, 'bsc').length, 0);
  // repeat buy merges
  const merged = s.addPosition(U, pos({ tokens: 1000, costNative: 3, costUsd: 300 }));
  assert.equal(merged.id, a.id);
  assert.equal(merged.tokens, 2000); assert.equal(merged.costUsd, 400); assert.equal(merged.entryPriceUsd, 0.2);
  // sell 25% at 2x the entry
  const r1 = s.reducePosition(U, a.id, 25, { priceUsd: 0.4, nativeUsd: 100 });
  assert.equal(r1.closed, false);
  assert.equal(r1.trade.tokens, 500); assert.equal(r1.trade.usd, 200); assert.equal(r1.trade.native, 2);
  assert.equal(r1.trade.pnlUsd, 100); // 200 proceeds - 100 cost portion
  assert.equal(r1.position.tokens, 1500); assert.equal(r1.position.costUsd, 300);
  // sell the rest
  const r2 = s.reducePosition(U, a.id, 100, { priceUsd: 0.1, nativeUsd: 100 });
  assert.equal(r2.closed, true);
  assert.equal(s.getPosition(U, a.id), null);
  assert.equal(s.listPositions(U, 'solana').length, 0);
  assert.equal(s.listHistory(U, 'solana').length, 2);
  assert.throws(() => s.reducePosition(U, 9999, 50, { priceUsd: 1, nativeUsd: 1 }), /Position not found/);
  assert.throws(() => s.reducePosition(U, merged.id, 0, { priceUsd: 1, nativeUsd: 1 }), /Position not found|Invalid/);
});

test('limit orders: create, list per chain, cancel', () => {
  const s = createStore();
  const o = s.addLimitOrder(U, { chain: 'solana', token: 'M', symbol: 'A', side: 'buy', kind: 'price', target: 0.1, amount: 1 });
  s.addLimitOrder(U, { chain: 'bsc', token: '0x1', symbol: 'B', side: 'sell', kind: 'mcap', target: 5e6, amount: 50 });
  assert.equal(o.status, 'active');
  assert.equal(s.listLimitOrders(U).length, 2);
  assert.equal(s.listLimitOrders(U, 'solana').length, 1);
  assert.equal(s.cancelLimitOrder(U, o.id), true);
  assert.equal(s.cancelLimitOrder(U, o.id), false);
  assert.equal(s.listLimitOrders(U, 'solana').length, 0);
  assert.equal(s.listLimitOrders(U, 'solana', 'cancelled').length, 1);
});

test('DCA orders: create, list per chain, cancel', () => {
  const s = createStore({ now: () => 1000 });
  const d = s.addDca(U, { chain: 'base', token: '0x1', symbol: 'A', amount: 0.05, intervalMs: 3600000, count: 5 });
  assert.equal(d.executed, 0); assert.equal(d.nextRunAt, 1000);
  assert.equal(s.listDca(U, 'base').length, 1);
  assert.equal(s.listDca(U, 'solana').length, 0);
  s.updateDca(U, d.id, { executed: 2 });
  assert.equal(s.listDca(U, 'base')[0].executed, 2);
  assert.equal(s.cancelDca(U, d.id), true);
  assert.equal(s.listDca(U, 'base').length, 0);
});

test('copy trade: add / toggle / remove / duplicates per chain', () => {
  const s = createStore();
  const t = s.addCopyTarget(U, { chain: 'ethereum', address: '0xabc', label: 'whale', amount: 0.1 });
  assert.equal(t.enabled, true);
  assert.throws(() => s.addCopyTarget(U, { chain: 'ethereum', address: '0xabc' }), /already/);
  s.addCopyTarget(U, { chain: 'base', address: '0xabc', amount: 0.1 }); // same address, different chain is fine
  assert.equal(s.listCopyTargets(U, 'ethereum').length, 1);
  assert.equal(s.toggleCopyTarget(U, t.id).enabled, false);
  assert.equal(s.toggleCopyTarget(U, t.id).enabled, true);
  assert.equal(s.toggleCopyTarget(U, 99999), null);
  assert.equal(s.removeCopyTarget(U, t.id), true);
  assert.equal(s.removeCopyTarget(U, t.id), false);
  assert.equal(s.listCopyTargets(U).length, 1);
});

test('watchlist: add (no dupes), per chain, remove, clear', () => {
  const s = createStore();
  const r = s.addWatch(U, { chain: 'solana', token: 'M1', symbol: 'A' });
  assert.equal(r.added, true);
  assert.equal(s.addWatch(U, { chain: 'solana', token: 'M1', symbol: 'A' }).added, false);
  s.addWatch(U, { chain: 'solana', token: 'M2', symbol: 'B' });
  s.addWatch(U, { chain: 'base', token: '0x1', symbol: 'C' });
  assert.equal(s.listWatch(U, 'solana').length, 2);
  assert.equal(s.isWatched(U, 'base', '0x1'), true);
  assert.equal(s.removeWatch(U, r.item.id), true);
  assert.equal(s.clearWatch(U, 'solana'), 1);
  assert.equal(s.listWatch(U, 'solana').length, 0);
  assert.equal(s.listWatch(U, 'base').length, 1);
});

test('persistence: state survives restarts; wallet secrets only on disk when encrypted', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-store-'));
  const file = path.join(dir, 'store.json');
  try {
    const evm = W.generateEvmWallet();
    const a = createStore({ filePath: file, encryptionKey: 'hunter2-hunter2' });
    a.setNetwork(U, 'bsc'); a.setWallet(U, 'evm', evm); a.addWatch(U, { chain: 'bsc', token: '0x1', symbol: 'A' });
    a.flush();
    const raw = fs.readFileSync(file, 'utf8');
    assert.ok(!raw.includes(evm.secret), 'plaintext key must not be on disk');
    const b = createStore({ filePath: file, encryptionKey: 'hunter2-hunter2' });
    assert.equal(b.getNetworkId(U), 'bsc');
    assert.equal(b.getWallet(U, 'evm').secret, evm.secret);
    assert.equal(b.listWatch(U, 'bsc').length, 1);
    // wrong / missing key: data survives, wallet is dropped (never exposes garbage)
    assert.equal(createStore({ filePath: file, encryptionKey: 'wrong' }).getWallet(U, 'evm'), null);
    assert.equal(createStore({ filePath: file }).getWallet(U, 'evm'), null);
    // no key at all: secrets are never written
    const file2 = path.join(dir, 'plain.json');
    const c = createStore({ filePath: file2 });
    c.setWallet(U, 'evm', evm); c.flush();
    assert.ok(!fs.readFileSync(file2, 'utf8').includes(evm.secret));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('stats aggregate across users', () => {
  const s = createStore();
  s.setNetwork('1', 'base'); s.setNetwork('2', 'bsc');
  s.addLimitOrder('1', { chain: 'base', token: 'x', symbol: 'X', side: 'buy', kind: 'price', target: 1, amount: 1 });
  assert.deepEqual([s.stats().users, s.stats().limitOrders], [2, 1]);
});
