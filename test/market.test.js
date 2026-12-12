'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createMarket, normalizePair } = require('../src/market');
const H = require('./helpers');

const mk = (opts = {}, fetchOpts = {}) => {
  const pairs = opts.pairs || H.makeFixtures();
  const fetchImpl = H.makeFetch(pairs, fetchOpts);
  return { market: createMarket({ fetchImpl, env: {} }), fetchImpl, pairs };
};

test('normalizePair maps DexScreener fields', () => {
  const t = normalizePair(H.pair({ chainId: 'base', address: H.PEPE, symbol: 'PEPE', priceUsd: '0.5', liq: 1234, mcap: 99, vol: 77, change: -3 }));
  assert.equal(t.chain, 'base'); assert.equal(t.address, H.PEPE.toLowerCase());
  assert.equal(t.priceUsd, 0.5); assert.equal(t.liquidityUsd, 1234); assert.equal(t.marketCap, 99);
  assert.equal(t.volume24h, 77); assert.equal(t.change24h, -3); assert.equal(t.dex, 'raydium');
  assert.equal(t.explorerUrl, 'https://basescan.org/token/' + H.PEPE.toLowerCase());
  assert.equal(normalizePair({ chainId: 'tron', baseToken: { address: 'T' } }), null);
});

test('Solana token lookup returns price, change, liquidity, mcap, volume, dex and explorer', async () => {
  const { market, fetchImpl } = mk();
  const t = await market.getToken(H.SOL_MINT);
  assert.equal(t.chain, 'solana'); assert.equal(t.symbol, 'MEME'); assert.equal(t.priceUsd, 0.5);
  assert.equal(t.change24h, 5); assert.equal(t.liquidityUsd, 250000); assert.equal(t.marketCap, 5000000);
  assert.equal(t.volume24h, 900000); assert.equal(t.dex, 'raydium');
  assert.equal(t.explorerUrl, 'https://solscan.io/token/' + H.SOL_MINT);
  assert.ok(fetchImpl.calls[0].url.startsWith('https://api.dexscreener.com/latest/dex/tokens/'));
});

test('EVM token lookup auto-detects the most liquid chain, or prefers the active network', async () => {
  const { market } = mk();
  const auto = await market.getToken(H.PEPE);
  assert.equal(auto.chain, 'ethereum'); assert.deepEqual(auto.alsoOn, ['base']);
  const pref = await market.getToken(H.PEPE, { preferChain: 'base' });
  assert.equal(pref.chain, 'base'); assert.deepEqual(pref.alsoOn, ['ethereum']);
  // preferring a chain that has no pair falls back to the best one
  assert.equal((await market.getToken(H.PEPE, { preferChain: 'bsc' })).chain, 'ethereum');
});

test('unknown / invalid addresses return null', async () => {
  const { market } = mk();
  assert.equal(await market.getToken('not-an-address'), null);
  assert.equal(await market.getToken('0x' + '1'.repeat(40)), null);
  assert.equal(await market.getToken(H.WSOL.replace('S', 'T')), null);
});

test('a Solana address is never matched to an EVM chain and vice versa', async () => {
  const pairs = [H.pair({ chainId: 'solana', address: H.SOL_MINT, symbol: 'A' })];
  const { market } = mk({ pairs });
  assert.equal((await market.getToken(H.SOL_MINT, { preferChain: 'base' })).chain, 'solana');
});

test('getTokens batches per chain; native USD prices come from wrapped native tokens', async () => {
  const { market } = mk();
  const m = await market.getTokens('solana', [H.SOL_MINT, H.WSOL]);
  assert.equal(m.size, 2);
  assert.equal(await market.getNativeUsd('solana'), 100);
  assert.equal(await market.getNativeUsd('ethereum'), 2000);
  assert.equal(await market.getNativeUsd('base'), 2000);
  assert.equal(await market.getNativeUsd('bsc'), 500);
});

test('trending is per-chain, from boosts, sorted by volume', async () => {
  const pairs = [
    H.pair({ chainId: 'base', address: '0x' + '1'.repeat(40), symbol: 'LOW', vol: 10, liq: 5000 }),
    H.pair({ chainId: 'base', address: '0x' + '2'.repeat(40), symbol: 'HIGH', vol: 999, liq: 5000 }),
    H.pair({ chainId: 'solana', address: H.SOL_MINT, symbol: 'SOLONLY', vol: 5000 }),
  ];
  const boosts = [
    { chainId: 'base', tokenAddress: '0x' + '1'.repeat(40) }, { chainId: 'base', tokenAddress: '0x' + '2'.repeat(40) },
    { chainId: 'solana', tokenAddress: H.SOL_MINT },
  ];
  const { market } = mk({ pairs }, { boosts });
  const base = await market.getTrending('base');
  assert.deepEqual(base.map((t) => t.symbol), ['HIGH', 'LOW']);
  const sol = await market.getTrending('solana');
  assert.deepEqual(sol.map((t) => t.symbol), ['SOLONLY']);
  assert.equal((await market.getTrending('bsc', 5)).every((t) => t.chain === 'bsc'), true);
});

test('Solana buy quote uses Jupiter (with price impact) and falls back to DexScreener', async () => {
  const { market, fetchImpl } = mk();
  const token = await market.getToken(H.SOL_MINT);
  const q = await market.quoteBuy('solana', token, 1, 10);
  assert.equal(q.source, 'jupiter');
  assert.ok(Math.abs(q.tokensOut - 198) < 0.01); // 1 SOL=$100 / $0.5 * 0.99
  assert.ok(Math.abs(q.priceImpactPct - 1.23) < 1e-9);
  assert.ok(Math.abs(q.minTokensOut - q.tokensOut * 0.9) < 1e-9);
  const jup = fetchImpl.calls.find((c) => c.url.startsWith('https://lite-api.jup.ag/swap/v1/quote'));
  const p = new URL(jup.url).searchParams;
  assert.equal(p.get('inputMint'), H.WSOL); assert.equal(p.get('outputMint'), H.SOL_MINT);
  assert.equal(p.get('amount'), '1000000000'); assert.equal(p.get('slippageBps'), '1000');

  const f = mk({}, { jupiter: false });
  const t2 = await f.market.getToken(H.SOL_MINT);
  const q2 = await f.market.quoteBuy('solana', t2, 1, 10);
  assert.equal(q2.source, 'dexscreener'); assert.equal(q2.tokensOut, 200);
});

test('EVM buy/sell quotes use DexScreener prices and the chain native price', async () => {
  const { market } = mk();
  const base = await market.getToken(H.PEPE, { preferChain: 'base' });
  const q = await market.quoteBuy('base', base, 0.5, 5); // 0.5 ETH = $1000 / $0.000012
  assert.equal(q.source, 'dexscreener'); assert.equal(q.nativeUsd, 2000);
  assert.ok(Math.abs(q.tokensOut - 1000 / 0.000012) < 1);
  const s = await market.quoteSell('base', base, q.tokensOut);
  assert.ok(Math.abs(s.nativeOut - 0.5) < 1e-9);
  await assert.rejects(() => market.quoteBuy('base', { ...base, priceUsd: null }, 1), /No live price/);
});

test('HTTP errors surface as errors', async () => {
  const market = createMarket({ fetchImpl: async () => ({ ok: false, status: 429, json: async () => ({}) }) });
  await assert.rejects(() => market.getToken(H.SOL_MINT), /HTTP 429/);
});
