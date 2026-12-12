'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const K = require('../src/keyboards');
const { listNetworks } = require('../src/networks');
const { SOL_MINT, PEPE } = require('./helpers');

const rows = (kb) => kb.reply_markup.inline_keyboard.map((r) => r.map((b) => b.text));
const datas = (kb) => kb.reply_markup.inline_keyboard.flat().map((b) => b.callback_data);

test('dashboard is the Trojan-style layout', () => {
  assert.deepEqual(rows(K.dashboardKeyboard()), [
    ['🟢 Buy', '🔴 Sell'],
    ['📊 Positions', '⏳ Limit Orders', '🔄 DCA Orders'],
    ['🎯 Copy Trade', '⭐ Watchlist'],
    ['🔥 Trending', '💼 Wallet'],
    ['🌐 Select Network', '⚙️ Settings'],
    ['↻ Refresh'],
  ]);
});

test('network keyboard lists all four chains and marks the active one', () => {
  for (const id of ['solana', 'ethereum', 'base', 'bsc']) {
    const kb = K.networkKeyboard(id);
    assert.deepEqual(datas(kb), ['net:solana', 'net:ethereum', 'net:base', 'net:bsc', 'home']);
    const marked = kb.reply_markup.inline_keyboard.flat().filter((b) => b.text.startsWith('✅'));
    assert.equal(marked.length, 1); assert.equal(marked[0].callback_data, 'net:' + id);
  }
  assert.deepEqual(rows(K.networkKeyboard('bsc')).slice(0, 2), [['🟣 Solana', '🔷 Ethereum'], ['🔵 Base', '✅ 🟡 BSC']]);
});

test('token refs round-trip for every chain', () => {
  for (const n of listNetworks()) {
    const addr = n.family === 'solana' ? SOL_MINT : PEPE;
    assert.deepEqual(K.parseRef(K.tokenRef(n.id, addr)), { chain: n.id, address: addr });
  }
  assert.equal(K.parseRef('nope'), null);
  assert.equal(K.parseRef('xyz:0x1'), null);
});

test('buy presets are chain-specific (SOL / ETH / BNB)', () => {
  const label = (chain, addr) => rows(K.tokenKeyboard({ chain, address: addr, symbol: 'T' })).flat().filter((t) => /^Buy [\d.]+ /.test(t));
  assert.deepEqual(label('solana', SOL_MINT), ['Buy 0.1 SOL', 'Buy 0.25 SOL', 'Buy 0.5 SOL', 'Buy 1 SOL', 'Buy 2 SOL']);
  assert.deepEqual(label('base', PEPE).slice(0, 2), ['Buy 0.01 ETH', 'Buy 0.05 ETH']);
  assert.ok(label('bsc', PEPE).every((t) => t.endsWith('BNB')));
});

test('token keyboard shows sell buttons only for held tokens, watch state, and fits callback limits', () => {
  const t = { chain: 'ethereum', address: PEPE, symbol: 'PEPE' };
  assert.ok(!rows(K.tokenKeyboard(t)).flat().some((x) => x.startsWith('Sell')));
  assert.deepEqual(rows(K.tokenKeyboard(t, { positionId: 7 })).flat().filter((x) => x.startsWith('Sell')), ['Sell 25%', 'Sell 50%', 'Sell 100%']);
  assert.ok(rows(K.tokenKeyboard(t, { watched: true })).flat().includes('⭐ Watching'));
});

test('every callback_data stays within Telegram’s 64-byte limit', () => {
  const all = [];
  for (const n of listNetworks()) {
    const addr = n.family === 'solana' ? SOL_MINT : PEPE;
    const t = { chain: n.id, address: addr, symbol: 'T' };
    all.push(...datas(K.tokenKeyboard(t, { positionId: 123456 })), ...datas(K.trendingKeyboard([t])),
      ...datas(K.watchlistKeyboard([{ id: 99999, chain: n.id, token: addr, symbol: 'T' }])));
  }
  all.push(...datas(K.walletKeyboard({ solana: {}, evm: {} })), ...datas(K.settingsKeyboard('base', { slippage: 10, priority: 'fast', autoBuy: false, mev: true })),
    ...datas(K.dcaIntervalKeyboard()), ...datas(K.limitKeyboard([{ id: 1, side: 'buy', symbol: 'A' }])));
  assert.ok(all.length > 40);
  for (const d of all) assert.ok(Buffer.byteLength(d) <= 64, d + ' is too long');
});

test('wallet keyboard offers generate/import/export/reset for Solana and EVM', () => {
  const none = datas(K.walletKeyboard({ solana: null, evm: null }));
  assert.deepEqual(none.filter((d) => d.startsWith('wal:')), ['wal:bal', 'wal:gen:solana', 'wal:imp:solana', 'wal:gen:evm', 'wal:imp:evm']);
  const both = datas(K.walletKeyboard({ solana: {}, evm: {} }));
  for (const d of ['wal:exp:solana', 'wal:rst:solana', 'wal:exp:evm', 'wal:rst:evm']) assert.ok(both.includes(d), d);
});

test('settings keyboard reflects slippage, speed and toggles', () => {
  const kb = K.settingsKeyboard('solana', { slippage: 5, priority: 'turbo', autoBuy: true, mev: false });
  const flat = kb.reply_markup.inline_keyboard.flat();
  assert.ok(flat.find((b) => b.callback_data === 'set:slip:5').text.startsWith('✅'));
  assert.ok(flat.find((b) => b.callback_data === 'set:pri:turbo').text.startsWith('✅'));
  assert.ok(flat.find((b) => b.callback_data === 'set:auto').text.includes('ON'));
  assert.ok(flat.find((b) => b.callback_data === 'set:mev').text.includes('OFF'));
});
