'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const bs58 = require('bs58');
const { Keypair } = require('@solana/web3.js');
const { ethers } = require('ethers');
const H = require('./helpers');
const W = require('../src/wallets');

const { makeHarness, SOL_MINT, PEPE, hasButton } = H;
const withWallets = (h) => {
  h.store.setWallet(String(h.userId), 'solana', W.generateSolanaWallet());
  h.store.setWallet(String(h.userId), 'evm', W.generateEvmWallet());
  return h;
};
const uid = (h) => String(h.userId);

test('/start shows the dashboard: network badge, wallet state, Trojan keyboard', async () => {
  const h = makeHarness();
  const s = await h.text('/start');
  assert.match(s.text, /SolanaPro/);
  assert.match(s.text, /🟣 Solana/);
  assert.match(s.text, /tap 💼 Wallet/);
  assert.match(s.text, /Simulated execution/);
  assert.deepEqual(s.buttons.map((r) => r.map((b) => b.text)), [
    ['🟢 Buy', '🔴 Sell'], ['📊 Positions', '⏳ Limit Orders', '🔄 DCA Orders'], ['🎯 Copy Trade', '⭐ Watchlist'],
    ['🔥 Trending', '💼 Wallet'], ['🌐 Select Network', '⚙️ Settings'], ['↻ Refresh'],
  ]);
  assert.equal(s.buttons.flat().every((b) => b.data), true);
  assert.equal(s.method, 'sendMessage');
});

test('dashboard shows active wallet address + live native balance', async () => {
  const h = withWallets(makeHarness({ balance: 2.25 }));
  const s = await h.text('/start');
  assert.match(s.text, new RegExp(h.store.getWallet(uid(h), 'solana').address));
  assert.match(s.text, /2\.25 SOL/);
  assert.match(s.text, /≈ \$225/); // 2.25 SOL * $100
  h.store.setNetwork(uid(h), 'bsc');
  const b = await h.tap('refresh');
  assert.match(b.text, /🟡 BNB Smart Chain/);
  assert.match(b.text, new RegExp(h.store.getWallet(uid(h), 'evm').address));
  assert.match(b.text, /2\.25 BNB/);
  assert.equal(b.method, 'editMessageText');
});

test('unavailable RPC balance degrades gracefully', async () => {
  const h = withWallets(makeHarness());
  h.bot.deps.walletService.tryGetBalance = async () => ({ balance: null });
  assert.match((await h.text('/start')).text, /unavailable/);
});

test('Select Network: all four chains, switching updates active chain and confirms', async () => {
  const h = makeHarness();
  const menu = await h.tap('nets');
  assert.deepEqual(menu.buttons.flat().map((b) => b.data), ['net:solana', 'net:ethereum', 'net:base', 'net:bsc', 'home']);
  for (const [id, label] of [['ethereum', 'Ethereum'], ['base', 'Base'], ['bsc', 'BNB Smart Chain'], ['solana', 'Solana']]) {
    const s = await h.tap('net:' + id);
    assert.equal(h.store.getNetworkId(uid(h)), id);
    assert.match(s.text, new RegExp('✅ .*' + label + '.* selected'));
    for (const d of ['buy', 'sell', 'wal', 'pos', 'tr', 'nets', 'home']) assert.ok(hasButton(s, d), 'quick action ' + d);
  }
  const before = h.calls.length;
  await h.tap('net:dogecoin'); // ignored: not a network
  assert.equal(h.store.getNetworkId(uid(h)), 'solana');
  assert.ok(h.calls.length >= before);
});

test('wallet screen: generate Solana + EVM, keys are shown once and stored', async () => {
  const h = makeHarness();
  const w0 = await h.tap('wal');
  for (const d of ['wal:bal', 'wal:gen:solana', 'wal:imp:solana', 'wal:gen:evm', 'wal:imp:evm']) assert.ok(hasButton(w0, d), d);

  await h.tap('wal:gen:solana');
  const solW = h.store.getWallet(uid(h), 'solana');
  assert.ok(W.isSolanaAddress(solW.address));
  const keyMsg = h.texts().find((t) => t.includes('New Solana wallet created'));
  assert.ok(keyMsg.includes(solW.secret) && keyMsg.includes(solW.address));
  assert.equal(Keypair.fromSecretKey(bs58.decode(solW.secret)).publicKey.toBase58(), solW.address);

  await h.tap('wal:gen:evm');
  const evmW = h.store.getWallet(uid(h), 'evm');
  assert.ok(W.isEvmAddress(evmW.address));
  assert.equal(new ethers.Wallet(evmW.secret).address, evmW.address);
  const after = h.last();
  assert.match(after.text, new RegExp(solW.address)); assert.match(after.text, new RegExp(evmW.address));
  assert.ok(!after.text.includes(solW.secret), 'wallet overview never shows keys');
});

test('wallet: view balances across all four chains', async () => {
  const h = withWallets(makeHarness({ balance: 0.75 }));
  const s = await h.tap('wal:bal');
  assert.match(s.text, /Balance: <b>0\.75 SOL/);
  for (const n of ['Ethereum', 'Base', 'BNB Smart Chain']) assert.match(s.text, new RegExp(n + ': <b>0\\.75'));
});

test('wallet: generating over an existing wallet needs confirmation', async () => {
  const h = withWallets(makeHarness());
  const old = h.store.getWallet(uid(h), 'solana').address;
  const c = await h.tap('wal:gen:solana');
  assert.match(c.text, /Replace your Solana wallet/);
  assert.equal(h.store.getWallet(uid(h), 'solana').address, old);
  await h.tap('wal:genok:solana');
  assert.notEqual(h.store.getWallet(uid(h), 'solana').address, old);
});

test('wallet: export key warns first, then reveals; reset needs confirmation', async () => {
  const h = withWallets(makeHarness());
  const secret = h.store.getWallet(uid(h), 'evm').secret;
  const warn = await h.tap('wal:exp:evm');
  assert.match(warn.text, /Anyone who sees this key/);
  assert.ok(!h.texts().some((t) => t.includes(secret)));
  await h.tap('wal:expok:evm');
  assert.ok(h.texts().some((t) => t.includes(secret) && /private key/.test(t)));

  const confirm = await h.tap('wal:rst:solana');
  assert.match(confirm.text, /Reset Solana wallet/);
  assert.ok(h.store.getWallet(uid(h), 'solana'));
  await h.tap('wal:rstok:solana');
  assert.equal(h.store.getWallet(uid(h), 'solana'), null);
  assert.match((await h.tap('wal:exp:solana')).text, /No Solana wallet to export/);
});

test('wallet: import Solana + EVM private keys (message deleted), rejects bad keys', async () => {
  const h = makeHarness();
  await h.tap('wal:imp:solana');
  const bad = await h.text('not a key');
  assert.match(bad.text, /Invalid Solana private key/);
  assert.equal(h.store.getWallet(uid(h), 'solana'), null);
  const kp = Keypair.generate();
  const ok = await h.text(bs58.encode(kp.secretKey));
  assert.match(ok.text, /Solana wallet imported/);
  assert.equal(h.store.getWallet(uid(h), 'solana').address, kp.publicKey.toBase58());
  assert.ok(h.calls.some((c) => c.method === 'deleteMessage'), 'user key message is deleted');

  await h.tap('wal:imp:evm');
  assert.match((await h.text('0x1234')).text, /Invalid EVM private key/);
  const w = ethers.Wallet.createRandom();
  await h.text(w.privateKey);
  assert.equal(h.store.getWallet(uid(h), 'evm').address, w.address);
  // after a successful import the bot is no longer waiting for a key
  assert.match((await h.text('hello')).text, /Paste a token address/);
});

test('scan a pasted Solana address: price, 24h, liquidity, mcap, volume, dex, explorer', async () => {
  const h = makeHarness();
  const s = await h.text(SOL_MINT);
  assert.match(s.text, /\$MEME/);
  assert.match(s.text, /\$0\.50/);
  assert.match(s.text, /\+5\.00%/);
  assert.match(s.text, /Liq: <b>\$250\.00K/);
  assert.match(s.text, /MCap: <b>\$5\.00M/);
  assert.match(s.text, /Vol 24h: <b>\$900\.00K/);
  assert.match(s.text, /raydium/);
  assert.match(s.text, /https:\/\/solscan\.io\/token\/EPj/);
  for (const d of ['b:0.1:sol:' + SOL_MINT, 'bx:sol:' + SOL_MINT, 'wl:a:sol:' + SOL_MINT, 'lim:newt:sol:' + SOL_MINT, 'dca:newt:sol:' + SOL_MINT]) assert.ok(hasButton(s, d), d);
});

test('EVM address auto-detects the chain, prioritising the active network', async () => {
  const h = makeHarness();
  const auto = await h.text(PEPE);
  assert.match(auto.text, /🔷 Ethereum/); assert.match(auto.text, /also on Base/);
  assert.match(auto.text, /etherscan\.io\/token/);
  assert.ok(hasButton(auto, 'b:0.01:eth:' + PEPE.toLowerCase()));
  h.store.setNetwork(uid(h), 'base');
  const pref = await h.text(PEPE);
  assert.match(pref.text, /🔵 Base/); assert.match(pref.text, /basescan\.org/);
  assert.ok(!/Very low liquidity/.test(pref.text));
  h.pairs.push(H.pair({ chainId: 'bsc', address: '0x' + 'd'.repeat(40), symbol: 'RUG', liq: 900 }));
  assert.match((await h.text('0x' + 'd'.repeat(40))).text, /Very low liquidity/);
});

test('unknown token and garbage input', async () => {
  const h = makeHarness();
  assert.match((await h.text('0x' + '2'.repeat(40))).text, /No market found/);
  assert.match((await h.text('gm')).text, /Paste a token address/);
  const buy = await h.tap('buy');
  assert.match(buy.text, /Paste the token contract address/);
  assert.match((await h.text('nope')).text, /not a valid Solana or EVM address/);
});

test('buy: requires a wallet, then quote preview → confirm → tracked position (Solana)', async () => {
  const h = makeHarness();
  await h.text(SOL_MINT);
  const noWallet = await h.tap('b:0.5:sol:' + SOL_MINT);
  assert.match(noWallet.text, /No Solana wallet yet/);
  assert.ok(hasButton(noWallet, 'wal'));

  withWallets(h);
  const prev = await h.tap('b:0.5:sol:' + SOL_MINT);
  assert.match(prev.text, /Buy preview/);
  assert.match(prev.text, /Spend: <b>0\.5 SOL/);
  assert.match(prev.text, /Jupiter/);
  assert.match(prev.text, /Slippage: 10%/);
  assert.match(prev.text, /Simulated execution/);
  assert.deepEqual(prev.buttons.flat().map((b) => b.data), ['cf', 'cx']);
  assert.equal(h.store.listPositions(uid(h)).length, 0, 'preview alone does not trade');

  const done = await h.tap('cf');
  assert.match(done.text, /Bought \$MEME/);
  const [p] = h.store.listPositions(uid(h), 'solana');
  assert.equal(p.symbol, 'MEME'); assert.equal(p.costNative, 0.5); assert.equal(p.costUsd, 50);
  assert.ok(Math.abs(p.tokens - 99) < 0.01); // Jupiter fixture: 0.5 SOL → 99 tokens
  assert.equal(p.mode, 'paper');
  // confirming twice must not double-buy
  assert.match((await h.tap('cf')).text, /expired/);
  assert.equal(h.store.listPositions(uid(h)).length, 1);
});

test('buy cancel clears the pending trade', async () => {
  const h = withWallets(makeHarness());
  await h.tap('b:0.1:sol:' + SOL_MINT);
  await h.tap('cx');
  assert.match((await h.tap('cf')).text, /expired/);
  assert.equal(h.store.listPositions(uid(h)).length, 0);
});

test('quotes older than 2 minutes expire', async () => {
  let t = 1_000_000;
  const h = withWallets(makeHarness({ now: () => t }));
  await h.tap('b:0.1:sol:' + SOL_MINT);
  t += 3 * 60_000;
  assert.match((await h.tap('cf')).text, /expired/);
});

test('buy on Base / BSC / Ethereum records positions per chain with chain-native sizing', async () => {
  const h = withWallets(makeHarness());
  for (const [chain, ref, native] of [['base', 'base', 'ETH'], ['ethereum', 'eth', 'ETH']]) {
    h.store.setNetwork(uid(h), chain);
    await h.text(PEPE);
    const prev = await h.tap('b:0.05:' + ref + ':' + PEPE.toLowerCase());
    assert.match(prev.text, new RegExp('Spend: <b>0\\.05 ' + native));
    assert.match(prev.text, /DexScreener price/);
    await h.tap('cf');
    assert.equal(h.store.listPositions(uid(h), chain).length, 1, chain);
  }
  assert.equal(h.store.listPositions(uid(h), 'solana').length, 0);
  // BSC token
  const bscAddr = '0x' + 'b'.repeat(40);
  h.pairs.push(H.pair({ chainId: 'bsc', address: bscAddr, symbol: 'BNBMEME', priceUsd: 0.2, liq: 90000, quote: 'WBNB' }));
  h.store.setNetwork(uid(h), 'bsc');
  const card = await h.text(bscAddr);
  assert.match(card.text, /🟡 BNB Smart Chain/);
  assert.ok(hasButton(card, 'b:0.05:bsc:' + bscAddr));
  const prev = await h.tap('b:0.5:bsc:' + bscAddr);
  assert.match(prev.text, /Spend: <b>0\.5 BNB/);
  await h.tap('cf');
  const [p] = h.store.listPositions(uid(h), 'bsc');
  assert.equal(p.costUsd, 250); assert.equal(p.tokens, 1250); // 0.5 BNB * $500 / $0.2
});

test('custom buy amount via text input', async () => {
  const h = withWallets(makeHarness());
  await h.tap('bx:sol:' + SOL_MINT);
  assert.match((await h.text('abc')).text, /positive number/);
  const prev = await h.text('0.75');
  assert.match(prev.text, /Spend: <b>0\.75 SOL/);
  await h.tap('cf');
  assert.equal(h.store.listPositions(uid(h))[0].costNative, 0.75);
});

test('positions: live PnL, position detail, sell 25/50/100% with confirmation', async () => {
  const h = withWallets(makeHarness());
  await h.tap('b:1:sol:' + SOL_MINT); await h.tap('cf'); // 1 SOL=$100 → 198 tokens (jupiter fixture)
  const pos = h.store.listPositions(uid(h))[0];
  const tokens0 = pos.tokens;
  // price doubles
  h.pairs.find((p) => p.baseToken.address === SOL_MINT).priceUsd = '1.0';
  h.bot.deps.market.fetchJson; // (cache TTL is separate; build a fresh market view)
  const list = await h.tap('pos');
  assert.match(list.text, /Positions/); assert.match(list.text, /\$MEME/);
  assert.ok(hasButton(list, 'p:' + pos.id));
  const detail = await h.tap('p:' + pos.id);
  assert.match(detail.text, /Avg entry/);
  for (const d of ['s:25:' + pos.id, 's:50:' + pos.id, 's:100:' + pos.id]) assert.ok(hasButton(detail, d), d);

  const prev = await h.tap('s:50:' + pos.id);
  assert.match(prev.text, /Sell preview/); assert.match(prev.text, /Sell: <b>50%/);
  assert.equal(h.store.getPosition(uid(h), pos.id).tokens, tokens0, 'preview does not sell');
  const done = await h.tap('cf');
  assert.match(done.text, /Sold 50%/);
  assert.ok(Math.abs(h.store.getPosition(uid(h), pos.id).tokens - tokens0 / 2) < 1e-6);
  const closed = (await h.tap('s:100:' + pos.id), await h.tap('cf'));
  assert.match(closed.text, /Position closed/);
  assert.equal(h.store.listPositions(uid(h)).length, 0);
  assert.match((await h.tap('pos')).text, /No open positions/);
  assert.match((await h.tap('s:50:' + pos.id)).text, /Position not found/);
});

test('sell screen lists active-chain positions only', async () => {
  const h = withWallets(makeHarness());
  h.store.addPosition(uid(h), { chain: 'base', token: PEPE.toLowerCase(), symbol: 'PEPE', name: 'Pepe', tokens: 1e6, costNative: 0.1, costUsd: 200, entryPriceUsd: 0.0002 });
  h.store.setNetwork(uid(h), 'solana');
  assert.match((await h.tap('sell')).text, /No open positions on Solana/);
  h.store.setNetwork(uid(h), 'base');
  const s = await h.tap('sell');
  assert.match(s.text, /\$PEPE/); assert.match(s.text, /choose a position/);
});

test('limit orders: create price & mcap triggers per chain, validate, list, cancel', async () => {
  const h = withWallets(makeHarness());
  await h.tap('lim');
  await h.tap('lim:new');
  assert.match((await h.text('zzz')).text, /not a valid/);
  await h.text(SOL_MINT);
  await h.tap('lim:side:b');
  await h.tap('lim:kind:p');
  assert.match((await h.text('0.9')).text, /needs a target below/); // above current $0.50
  await h.text('0.25');
  const done = await h.text('0.5');
  assert.match(done.text, /Limit Orders/); assert.match(done.text, /Buy <b>\$MEME<\/b> @ Price \$0\.2500/);
  const [o] = h.store.listLimitOrders(uid(h), 'solana');
  assert.deepEqual([o.side, o.kind, o.target, o.amount], ['buy', 'price', 0.25, 0.5]);

  // market-cap sell order from a token card
  await h.text(SOL_MINT);
  await h.tap('lim:newt:sol:' + SOL_MINT);
  await h.tap('lim:side:s'); await h.tap('lim:kind:m');
  assert.match((await h.text('1m')).text, /needs a target above/);
  await h.text('10m');
  assert.match((await h.text('150')).text, /between 1 and 100/);
  await h.text('50');
  assert.equal(h.store.listLimitOrders(uid(h), 'solana').length, 2);
  const mc = h.store.listLimitOrders(uid(h), 'solana')[1];
  assert.deepEqual([mc.side, mc.kind, mc.target, mc.amount], ['sell', 'mcap', 10_000_000, 50]);

  // per chain: Base list is empty, Solana's cancel works
  h.store.setNetwork(uid(h), 'base');
  assert.match((await h.tap('lim')).text, /No active limit orders on Base/);
  h.store.setNetwork(uid(h), 'solana');
  const list = await h.tap('lim');
  assert.ok(hasButton(list, 'lim:x:' + o.id));
  await h.tap('lim:x:' + o.id);
  assert.equal(h.store.listLimitOrders(uid(h), 'solana').length, 1);
});

test('limit order needs a wallet', async () => {
  const h = makeHarness();
  await h.tap('lim:newt:sol:' + SOL_MINT);
  await h.tap('lim:side:b'); await h.tap('lim:kind:p');
  await h.text('0.1');
  const r = await h.text('1');
  assert.match(r.text, /No Solana wallet yet/);
  assert.equal(h.store.listLimitOrders(uid(h)).length, 0);
});

test('DCA orders: create (amount, interval, count), list per chain, cancel', async () => {
  const h = withWallets(makeHarness());
  h.store.setNetwork(uid(h), 'base');
  await h.tap('dca:new');
  await h.text(PEPE);
  assert.match((await h.text('x')).text, /positive amount/);
  const ask = await h.text('0.05');
  assert.ok(hasButton(ask, 'dca:int:3600000'));
  assert.match((await h.text('10s')).text, /at least 1 minute/);
  await h.tap('dca:int:3600000');
  assert.match((await h.text('500')).text, /between 1 and 100/);
  const done = await h.text('4');
  assert.match(done.text, /DCA Orders/); assert.match(done.text, /0\.05 ETH every 1h · 0\/4/);
  const [d] = h.store.listDca(uid(h), 'base');
  assert.deepEqual([d.amount, d.intervalMs, d.count, d.executed], [0.05, 3_600_000, 4, 0]);
  h.store.setNetwork(uid(h), 'solana');
  assert.match((await h.tap('dca')).text, /No active DCA orders on Solana/);
  h.store.setNetwork(uid(h), 'base');
  await h.tap('dca:x:' + d.id);
  assert.equal(h.store.listDca(uid(h), 'base').length, 0);
});

test('DCA via token card + typed interval', async () => {
  const h = withWallets(makeHarness());
  await h.tap('dca:newt:sol:' + SOL_MINT);
  await h.text('0.2');
  await h.text('30m');
  await h.text('3');
  assert.equal(h.store.listDca(uid(h), 'solana')[0].intervalMs, 1_800_000);
});

test('copy trade: validates Solana base58 vs EVM 0x per chain; add / toggle / remove', async () => {
  const h = makeHarness();
  const evmAddr = W.generateEvmWallet().address; const solAddr = W.generateSolanaWallet().address;
  await h.tap('cp');
  await h.tap('cp:add');
  assert.match((await h.text(evmAddr)).text, /needs a Solana \(base58\) one/);
  assert.match((await h.text('garbage')).text, /Not a valid wallet/);
  await h.text(solAddr);
  const added = await h.text('alpha');
  assert.match(added.text, /alpha/);
  const [t] = h.store.listCopyTargets(uid(h), 'solana');
  assert.deepEqual([t.address, t.label, t.enabled], [solAddr, 'alpha', true]);

  const off = await h.tap('cp:t:' + t.id);
  assert.equal(h.store.listCopyTargets(uid(h), 'solana')[0].enabled, false);
  assert.match(off.text, /⚪/);
  await h.tap('cp:t:' + t.id);
  assert.equal(h.store.listCopyTargets(uid(h), 'solana')[0].enabled, true);

  // EVM chain: base58 rejected, 0x accepted; lists are per chain
  h.store.setNetwork(uid(h), 'bsc');
  await h.tap('cp:add');
  assert.match((await h.text(solAddr)).text, /needs a EVM \(0x…\) one/);
  await h.text(evmAddr); await h.text('-');
  assert.equal(h.store.listCopyTargets(uid(h), 'bsc').length, 1);
  assert.equal(h.store.listCopyTargets(uid(h), 'solana').length, 1);
  await h.tap('cp:x:' + h.store.listCopyTargets(uid(h), 'bsc')[0].id);
  assert.equal(h.store.listCopyTargets(uid(h), 'bsc').length, 0);
  // duplicates are rejected
  await h.tap('cp:add'); await h.text(evmAddr); await h.text('a');
  await h.tap('cp:add'); await h.text(evmAddr);
  assert.match((await h.text('b')).text, /Copy Trade|already/);
  assert.equal(h.store.listCopyTargets(uid(h), 'bsc').length, 1);
});

test('watchlist: add by address, quick-add from token card, live prices, remove, clear', async () => {
  const h = makeHarness();
  await h.tap('wl');
  await h.tap('wl:add');
  assert.match((await h.text('nonsense')).text, /not a valid/);
  const list = await h.text(SOL_MINT);
  assert.match(list.text, /Watchlist/); assert.match(list.text, /\$MEME/); assert.match(list.text, /\$0\.50/); assert.match(list.text, /\+5\.00%/);
  assert.equal(h.store.listWatch(uid(h), 'solana').length, 1);

  // quick-add from a scan card (EVM, active chain base)
  h.store.setNetwork(uid(h), 'base');
  await h.text(PEPE);
  const card = await h.tap('wl:a:base:' + PEPE.toLowerCase());
  assert.ok(card.buttons.flat().some((b) => b.text === '⭐ Watching'));
  assert.equal(h.store.listWatch(uid(h), 'base').length, 1);
  assert.equal(h.store.listWatch(uid(h), 'solana').length, 1);
  const bl = await h.tap('wl');
  assert.match(bl.text, /\$PEPE/); assert.ok(!/MEME/.test(bl.text));

  const item = h.store.listWatch(uid(h), 'base')[0];
  await h.tap('wl:x:' + item.id);
  assert.equal(h.store.listWatch(uid(h), 'base').length, 0);
  h.store.setNetwork(uid(h), 'solana');
  assert.match((await h.tap('wl:clear')).text, /Clear your whole/);
  await h.tap('wl:clearok');
  assert.equal(h.store.listWatch(uid(h), 'solana').length, 0);
});

test('trending: live per-chain list with quick-open buttons', async () => {
  const addr = '0x' + 'c'.repeat(40);
  const pairs = [...H.makeFixtures(), H.pair({ chainId: 'base', address: addr, symbol: 'HOTBASE', vol: 7e6, liq: 400000 })];
  const h = makeHarness({ pairs, fetchOpts: { boosts: [{ chainId: 'base', tokenAddress: addr }, { chainId: 'solana', tokenAddress: SOL_MINT }] } });
  h.store.setNetwork(uid(h), 'base');
  const s = await h.tap('tr');
  assert.match(s.text, /Trending.*Base/); assert.match(s.text, /\$HOTBASE/); assert.ok(!/MEME/.test(s.text));
  assert.ok(hasButton(s, 'tok:base:' + addr));
  const open = await h.tap('tok:base:' + addr);
  assert.match(open.text, /\$HOTBASE/);
  h.store.setNetwork(uid(h), 'solana');
  assert.match((await h.tap('tr')).text, /\$MEME/);
});

test('trending degrades gracefully when DexScreener is down', async () => {
  const h = makeHarness();
  h.bot.deps.market.getTrending = async () => { throw new Error('HTTP 503'); };
  assert.match((await h.tap('tr')).text, /No trending data/);
});

test('settings: per-chain slippage, priority, auto-buy and MEV toggles', async () => {
  const h = makeHarness();
  assert.match((await h.tap('set')).text, /Slippage: <b>10%/);
  await h.tap('set:slip:3'); await h.tap('set:pri:turbo'); await h.tap('set:auto'); await h.tap('set:mev');
  assert.deepEqual(h.store.getSettings(uid(h), 'solana'), { slippage: 3, priority: 'turbo', autoBuy: true, mev: false });
  assert.deepEqual(h.store.getSettings(uid(h), 'base'), { slippage: 10, priority: 'fast', autoBuy: false, mev: true });
  h.store.setNetwork(uid(h), 'base');
  await h.tap('set:slip:1');
  assert.equal(h.store.getSettings(uid(h), 'base').slippage, 1);
  assert.equal(h.store.getSettings(uid(h), 'solana').slippage, 3);
  await h.tap('set:slipx');
  assert.match((await h.text('99')).text, /between 0\.1 and 50/);
  const s = await h.text('7.5');
  assert.match(s.text, /Slippage: <b>7\.5%/);
  assert.equal(h.store.getSettings(uid(h), 'base').slippage, 7.5);
  // slippage flows into previews
  withWallets(h);
  await h.text(PEPE);
  assert.match((await h.tap('b:0.05:base:' + PEPE.toLowerCase())).text, /Slippage: 7\.5%/);
});

test('auto-buy buys the first preset when an address is pasted', async () => {
  const h = withWallets(makeHarness());
  h.store.updateSettings(uid(h), 'solana', { autoBuy: true });
  const s = await h.text(SOL_MINT);
  assert.ok(h.texts().some((t) => /Auto-buy/.test(t) && /Bought \$MEME/.test(t)));
  assert.equal(h.store.listPositions(uid(h), 'solana')[0].costNative, 0.1);
  assert.match(s.text, /You hold/);
});

test('flows are cancelled by navigation and flow:cancel', async () => {
  const h = makeHarness();
  await h.tap('buy');
  await h.tap('home');
  assert.match((await h.text('hello')).text, /Paste a token address/);
  await h.tap('wal:imp:evm');
  const c = await h.tap('flow:cancel:wal');
  assert.match(c.text, /Wallets/);
  assert.match((await h.text('hello')).text, /Paste a token address/);
  await h.tap('wal:imp:evm');
  await h.text('/menu'); // a command also cancels the pending import
  assert.match((await h.text('0x' + '1'.repeat(64))).text, /Paste a token address/);
});

test('admin command: default admins + ADMIN_CHAT_IDS; others are refused', async () => {
  const a = makeHarness({ userId: 7689513854 });
  assert.match((await a.text('/admin')).text, /Admin/);
  const b = makeHarness({ userId: 6484892531 });
  assert.match((await b.text('/admin')).text, /Users: 1/);
  const c = makeHarness({ userId: 555 });
  assert.match((await c.text('/admin')).text, /Admins only/);
  const d = makeHarness({ userId: 555, env: { ADMIN_CHAT_IDS: '555' } });
  const { getAdminIds } = require('../src/networks');
  assert.ok(getAdminIds({ ADMIN_CHAT_IDS: '555' }).includes('555'));
  const e = require('../bot').createBot({ token: '1:T', env: { ADMIN_ID: '555' } });
  assert.deepEqual(e.deps.adminIds.sort(), ['555', '6484892531', '7689513854'].sort());
  assert.ok(d);
});

test('wallet commands refuse group chats (keys stay private)', async () => {
  const h = makeHarness();
  const calls = h.calls;
  await h.bot.handleUpdate({ update_id: 1, message: { message_id: 1, date: 0, chat: { id: -100, type: 'supergroup', title: 'g' }, from: { id: 5, is_bot: false, first_name: 'x' }, text: '/wallet', entities: [{ type: 'bot_command', offset: 0, length: 7 }] } });
  assert.ok(calls.some((c) => /private chat/.test(c.payload.text || '')));
  assert.ok(!calls.some((c) => /Wallets/.test(c.payload.text || '')));
});

test('slash commands open every module', async () => {
  const h = makeHarness();
  const cases = { '/menu': /SolanaPro/, '/wallet': /Wallets/, '/buy': /Paste the token contract/, '/sell': /Sell/, '/positions': /Positions/,
    '/limit': /Limit Orders/, '/dca': /DCA Orders/, '/copy': /Copy Trade/, '/watchlist': /Watchlist/, '/trending': /Trending/,
    '/network': /Select your network/, '/settings': /Settings/, '/help': /Help/ };
  for (const [cmd, re] of Object.entries(cases)) assert.match((await h.text(cmd)).text, re, cmd);
});

test('API failures show a friendly error instead of crashing', async () => {
  const h = makeHarness();
  h.bot.deps.market.getToken = async () => { throw new Error('HTTP 429 from api.dexscreener.com'); };
  const s = await h.text(SOL_MINT);
  assert.match(s.text, /Something went wrong/); assert.match(s.text, /429/);
  assert.ok(hasButton(s, 'home'));
});

test('multi-chain end to end: same EVM wallet serves Ethereum, Base and BSC', async () => {
  const h = makeHarness();
  await h.tap('wal:gen:evm');
  const addr = h.store.getWallet(uid(h), 'evm').address;
  for (const id of ['ethereum', 'base', 'bsc']) {
    await h.tap('net:' + id);
    assert.match((await h.text('/start')).text, new RegExp(addr), id);
  }
  await h.tap('net:solana');
  assert.match((await h.text('/start')).text, /none yet/);
});
