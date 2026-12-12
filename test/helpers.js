'use strict';

const { Telegram } = require('telegraf');
const { createBot } = require('../bot');
const { createStore } = require('../src/store');
const { createMarket } = require('../src/market');
const { createTrading } = require('../src/trading');
const { createWalletService } = require('../src/wallets');

const SOL_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const WSOL = 'So11111111111111111111111111111111111111112';
const PEPE = '0x6982508145454Ce325dDbE47a25d4ec3d2311933';
const WETH = '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2';
const WETH_BASE = '0x4200000000000000000000000000000000000006';
const WBNB = '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c';

function pair({ chainId, address, symbol = 'TKN', name = 'Token', priceUsd = '0.01', liq = 100000, mcap = 1000000, vol = 50000, change = 5, dex = 'raydium', quote = 'SOL' }) {
  return {
    chainId, dexId: dex, url: 'https://dexscreener.com/' + chainId + '/pair-' + symbol, pairAddress: 'pair-' + symbol + '-' + chainId,
    baseToken: { address, symbol, name }, quoteToken: { address: 'q', symbol: quote, name: quote },
    priceNative: '0.0001', priceUsd: String(priceUsd),
    txns: { h24: { buys: 120, sells: 80 } }, volume: { h24: vol },
    priceChange: { m5: 0.5, h1: 1.5, h6: 3, h24: change },
    liquidity: { usd: liq }, fdv: mcap, marketCap: mcap, pairCreatedAt: 1700000000000,
  };
}

/** Fixture universe of DexScreener pairs. Mutate prices via fixtures.set(...). */
function makeFixtures() {
  const pairs = [
    pair({ chainId: 'solana', address: WSOL, symbol: 'SOL', name: 'Wrapped SOL', priceUsd: 100, liq: 9e8, mcap: 5e10 }),
    pair({ chainId: 'ethereum', address: WETH, symbol: 'WETH', name: 'Wrapped Ether', priceUsd: 2000, liq: 9e8, mcap: 2e11 }),
    pair({ chainId: 'base', address: WETH_BASE, symbol: 'WETH', name: 'Wrapped Ether', priceUsd: 2000, liq: 9e8, mcap: 2e11 }),
    pair({ chainId: 'bsc', address: WBNB, symbol: 'WBNB', name: 'Wrapped BNB', priceUsd: 500, liq: 9e8, mcap: 7e10 }),
    pair({ chainId: 'solana', address: SOL_MINT, symbol: 'MEME', name: 'Meme Coin', priceUsd: 0.5, liq: 250000, mcap: 5000000, vol: 900000 }),
    pair({ chainId: 'ethereum', address: PEPE, symbol: 'PEPE', name: 'Pepe', priceUsd: 0.00001, liq: 8000000, mcap: 4e9, vol: 5e7, quote: 'WETH', dex: 'uniswap' }),
    pair({ chainId: 'base', address: PEPE, symbol: 'PEPE', name: 'Pepe', priceUsd: 0.000012, liq: 50000, mcap: 4.1e9, quote: 'WETH', dex: 'aerodrome' }),
  ];
  return pairs;
}

function makeFetch(pairs, { jupiter = true, boosts = [] } = {}) {
  const calls = [];
  const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
  const fn = async (url, init = {}) => {
    const u = String(url); calls.push({ url: u, init });
    if (u.includes('/latest/dex/tokens/')) {
      const addr = decodeURIComponent(u.split('/latest/dex/tokens/')[1]).toLowerCase();
      return json({ pairs: pairs.filter((p) => p.baseToken.address.toLowerCase() === addr) });
    }
    if (u.includes('/tokens/v1/')) {
      const [chain, csv] = u.split('/tokens/v1/')[1].split('/');
      const addrs = decodeURIComponent(csv).split(',').map((a) => a.toLowerCase());
      return json(pairs.filter((p) => p.chainId === chain && addrs.includes(p.baseToken.address.toLowerCase())));
    }
    if (u.includes('/token-boosts/')) return json(boosts);
    if (u.includes('/latest/dex/search')) return json({ pairs });
    if (u.startsWith('https://lite-api.jup.ag/swap/v1/quote')) {
      if (!jupiter) return json({ error: 'nope' }, 500);
      const q = new URL(u).searchParams;
      const buying = q.get('inputMint') === WSOL;
      // 100 USD/SOL, 0.5 USD/token, 6 decimals
      const out = buying ? Math.round((Number(q.get('amount')) / 1e9) * 100 / 0.5 * 0.99 * 1e6) : Math.round((Number(q.get('amount')) / 1e6) * 0.5 / 100 * 0.99 * 1e9);
      return json({ outAmount: String(out), priceImpactPct: '0.0123' });
    }
    if (init.method === 'POST' && init.body && JSON.parse(init.body).method === 'getTokenSupply') return json({ result: { value: { decimals: 6 } } });
    return json({ error: 'unrouted ' + u }, 404);
  };
  fn.calls = calls;
  return fn;
}

const fakeWalletService = (balance = 1.5) => ({
  getBalance: async (networkId, address) => ({ networkId, address, balance, symbol: networkId === 'solana' ? 'SOL' : networkId === 'bsc' ? 'BNB' : 'ETH' }),
  tryGetBalance: async (networkId, address) => ({ networkId, address, balance, symbol: networkId === 'solana' ? 'SOL' : networkId === 'bsc' ? 'BNB' : 'ETH' }),
});

// Telegraf builds a fresh Telegram client per update, so fake the transport on the prototype, keyed by bot token.
const transports = new Map();
Telegram.prototype.callApi = async function callApi(method, payload) {
  const handler = transports.get(this.token);
  if (!handler) throw new Error('No fake transport for token ' + this.token);
  return handler(method, payload);
};
let harnessCount = 0;

function makeHarness({ userId = 1001, pairs = makeFixtures(), fetchOpts = {}, env = {}, balance = 1.5, now } = {}) {
  const fetchImpl = makeFetch(pairs, fetchOpts);
  const store = createStore();
  const market = createMarket({ fetchImpl, env });
  const trading = createTrading({ store, market });
  const token = '123:TEST' + (++harnessCount);
  const bot = createBot({ token, env, store, market, walletService: fakeWalletService(balance), trading, secretTtlMs: 0, ...(now ? { now } : {}) });
  bot.botInfo = { id: 1, is_bot: true, first_name: 'T', username: 'test_bot' };
  const calls = []; let mid = 100;
  transports.set(token, async (method, payload) => {
    calls.push({ method, payload });
    if (method === 'sendMessage') return { message_id: ++mid, date: 0, chat: { id: userId, type: 'private' }, text: payload.text };
    if (method === 'editMessageText') return { message_id: mid, date: 0, chat: { id: userId, type: 'private' }, text: payload.text };
    return true;
  });
  let uid = 1;
  const from = { id: userId, is_bot: false, first_name: 'Tester' };
  const chat = { id: userId, type: 'private' };
  const h = {
    bot, store, market, trading, calls, fetchImpl, pairs, userId,
    async text(text) {
      const entities = text.startsWith('/') ? [{ type: 'bot_command', offset: 0, length: text.split(' ')[0].length }] : undefined;
      await bot.handleUpdate({ update_id: uid++, message: { message_id: ++mid, date: 0, chat, from, text, entities } });
      return h.last();
    },
    async tap(data) {
      await bot.handleUpdate({ update_id: uid++, callback_query: { id: String(uid), from, chat_instance: 'ci', data, message: { message_id: mid, date: 0, chat, text: 'x' } } });
      return h.last();
    },
    /** Last rendered screen: {text, buttons[][]} */
    last() {
      const c = [...calls].reverse().find((x) => x.method === 'sendMessage' || x.method === 'editMessageText');
      if (!c) return null;
      const rows = c.payload.reply_markup?.inline_keyboard || [];
      return { text: c.payload.text, buttons: rows.map((r) => r.map((b) => ({ text: b.text, data: b.callback_data }))), method: c.method };
    },
    texts: () => calls.filter((x) => x.method === 'sendMessage' || x.method === 'editMessageText').map((x) => x.payload.text),
    clear: () => { calls.length = 0; },
  };
  return h;
}

const flat = (screen) => screen.buttons.flat();
const hasButton = (screen, pred) => flat(screen).some((b) => (typeof pred === 'string' ? b.data === pred || b.text.includes(pred) : pred(b)));

module.exports = { SOL_MINT, WSOL, PEPE, WETH, WETH_BASE, WBNB, pair, makeFixtures, makeFetch, makeHarness, fakeWalletService, flat, hasButton };
