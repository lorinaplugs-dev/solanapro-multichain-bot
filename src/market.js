'use strict';

const { getNetwork, getNetworkByDexChain, getRpcUrl, explorerTokenUrl, NETWORK_IDS } = require('./networks');
const { detectAddressType, normalizeAddress } = require('./wallets');

const DEXSCREENER = 'https://api.dexscreener.com';
const JUPITER_QUOTE = 'https://lite-api.jup.ag/swap/v1/quote';
const EVM_CHAIN_IDS = ['ethereum', 'base', 'bsc'];

const num = (v) => { const n = typeof v === 'string' ? parseFloat(v) : v; return Number.isFinite(n) ? n : null; };

/** Turn a raw DexScreener pair into the flat token record used across the bot. */
function normalizePair(pair) {
  const net = getNetworkByDexChain(pair?.chainId);
  if (!net || !pair?.baseToken?.address) return null;
  const address = normalizeAddress(pair.baseToken.address);
  return {
    chain: net.id,
    address,
    symbol: pair.baseToken.symbol || '?',
    name: pair.baseToken.name || pair.baseToken.symbol || '?',
    priceUsd: num(pair.priceUsd),
    priceNative: num(pair.priceNative),
    change5m: num(pair.priceChange?.m5), change1h: num(pair.priceChange?.h1),
    change6h: num(pair.priceChange?.h6), change24h: num(pair.priceChange?.h24),
    liquidityUsd: num(pair.liquidity?.usd),
    marketCap: num(pair.marketCap) ?? num(pair.fdv),
    fdv: num(pair.fdv),
    volume24h: num(pair.volume?.h24),
    buys24h: num(pair.txns?.h24?.buys), sells24h: num(pair.txns?.h24?.sells),
    dex: pair.dexId || null,
    pairAddress: pair.pairAddress || null,
    quoteSymbol: pair.quoteToken?.symbol || null,
    pairUrl: pair.url || null,
    explorerUrl: explorerTokenUrl(net.id, address),
    createdAt: num(pair.pairCreatedAt),
    image: pair.info?.imageUrl || null,
  };
}

/** Best pair per base token (highest liquidity), optionally restricted to one chain. */
function bestPairs(pairs, { chain } = {}) {
  const best = new Map();
  for (const raw of pairs || []) {
    const p = normalizePair(raw);
    if (!p || (chain && p.chain !== chain)) continue;
    const k = p.chain + ':' + p.address;
    const cur = best.get(k);
    if (!cur || (p.liquidityUsd || 0) > (cur.liquidityUsd || 0)) best.set(k, p);
  }
  return [...best.values()];
}

function createMarket({ fetchImpl = globalThis.fetch, env = process.env, now = () => Date.now(), timeoutMs = 8000, dexBase = DEXSCREENER, jupiterUrl = JUPITER_QUOTE } = {}) {
  const cache = new Map();

  async function fetchJson(url, init) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, { ...init, signal: ctrl.signal, headers: { accept: 'application/json', ...(init?.headers || {}) } });
      if (!res.ok) throw new Error('HTTP ' + res.status + ' from ' + new URL(url).host);
      return await res.json();
    } catch (err) {
      if (err.name === 'AbortError') throw new Error('Request to ' + new URL(url).host + ' timed out');
      throw err;
    } finally { clearTimeout(t); }
  }
  async function cached(key, ttl, fn) {
    const hit = cache.get(key);
    if (hit && now() - hit.at < ttl) return hit.value;
    const value = await fn();
    cache.set(key, { at: now(), value });
    if (cache.size > 500) cache.delete(cache.keys().next().value);
    return value;
  }

  /**
   * Look up a pasted token address. Solana (base58) is searched on Solana; EVM (0x...) prefers
   * preferChain when it has liquidity there, otherwise the most liquid of Ethereum / Base / BSC.
   * @returns {Promise<(object & {alsoOn: string[]})|null>}
   */
  async function getToken(address, { preferChain } = {}) {
    const type = detectAddressType(address);
    if (!type) return null;
    const addr = String(address).trim();
    const data = await cached('tok:' + addr.toLowerCase(), 10_000, () => fetchJson(dexBase + '/latest/dex/tokens/' + encodeURIComponent(addr)));
    const allowed = type === 'solana' ? ['solana'] : EVM_CHAIN_IDS;
    const norm = normalizeAddress(addr);
    let cands = bestPairs(data?.pairs).filter((p) => allowed.includes(p.chain) && p.address === norm);
    if (!cands.length) return null;
    cands.sort((a, b) => (b.liquidityUsd || 0) - (a.liquidityUsd || 0));
    const preferred = preferChain && cands.find((p) => p.chain === preferChain);
    const pick = preferred || cands[0];
    return { ...pick, alsoOn: cands.filter((p) => p !== pick).map((p) => p.chain) };
  }

  /** Batch price lookup for many tokens of one chain. @returns {Promise<Map<string, object>>} */
  async function getTokens(chain, addresses) {
    const net = getNetwork(chain);
    const out = new Map();
    const uniq = [...new Set(addresses.filter(Boolean))];
    for (let i = 0; i < uniq.length; i += 30) {
      const chunk = uniq.slice(i, i + 30);
      const data = await fetchJson(dexBase + '/tokens/v1/' + net.dexChainId + '/' + chunk.map(encodeURIComponent).join(','));
      for (const p of bestPairs(Array.isArray(data) ? data : data?.pairs, { chain })) out.set(p.address, p);
    }
    return out;
  }

  async function getNativeUsd(chain) {
    const net = getNetwork(chain);
    return cached('native:' + chain, 60_000, async () => {
      const m = await getTokens(chain, [net.wrappedNative]);
      const t = m.get(normalizeAddress(net.wrappedNative));
      if (!t?.priceUsd) throw new Error('Could not fetch ' + net.native + ' price');
      return t.priceUsd;
    });
  }

  /** Live trending tokens for one network (DexScreener boosts, topped up with search by volume). */
  async function getTrending(chain, limit = 8) {
    const net = getNetwork(chain);
    return cached('trend:' + chain + ':' + limit, 60_000, async () => {
      const addrs = [];
      for (const ep of ['/token-boosts/top/v1', '/token-boosts/latest/v1']) {
        try {
          const list = await fetchJson(dexBase + ep);
          for (const b of Array.isArray(list) ? list : []) {
            if (b.chainId === net.dexChainId && b.tokenAddress && !addrs.includes(b.tokenAddress)) addrs.push(b.tokenAddress);
          }
        } catch { /* try the next source */ }
      }
      let tokens = addrs.length ? [...(await getTokens(chain, addrs.slice(0, 30))).values()] : [];
      tokens = tokens.filter((t) => (t.liquidityUsd || 0) >= 1000);
      if (tokens.length < limit) {
        try {
          const s = await fetchJson(dexBase + '/latest/dex/search?q=' + encodeURIComponent(net.native + ' ' + net.name));
          const extra = bestPairs(s?.pairs, { chain }).filter((t) => (t.liquidityUsd || 0) >= 10_000 && !tokens.some((x) => x.address === t.address));
          tokens = tokens.concat(extra);
        } catch { /* keep what we have */ }
      }
      return tokens.sort((a, b) => (b.volume24h || 0) - (a.volume24h || 0)).slice(0, limit);
    });
  }

  async function solanaDecimals(mint) {
    return cached('dec:' + mint, 3_600_000, async () => {
      const res = await fetchJson(getRpcUrl('solana', env), {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTokenSupply', params: [mint] }),
      });
      const d = res?.result?.value?.decimals;
      if (!Number.isInteger(d)) throw new Error('decimals unavailable');
      return d;
    });
  }

  /**
   * Buy quote: how many tokens amountNative buys. Solana uses the Jupiter quote API; every chain
   * (and Solana as fallback) uses live DexScreener prices.
   */
  async function quoteBuy(chain, token, amountNative, slippagePct = 10) {
    const net = getNetwork(chain);
    const nativeUsd = await getNativeUsd(chain);
    if (!token?.priceUsd) throw new Error('No live price for this token yet');
    const valueUsd = amountNative * nativeUsd;
    let tokensOut = valueUsd / token.priceUsd;
    let source = 'dexscreener';
    let priceImpactPct = null;
    if (net.family === 'solana') {
      try {
        const dec = await solanaDecimals(token.address);
        const lamports = Math.round(amountNative * 10 ** net.nativeDecimals);
        const q = await fetchJson(jupiterUrl + '?' + new URLSearchParams({
          inputMint: net.wrappedNative, outputMint: token.address, amount: String(lamports),
          slippageBps: String(Math.round(slippagePct * 100)), restrictIntermediateTokens: 'true',
        }));
        const out = Number(q.outAmount) / 10 ** dec;
        if (Number.isFinite(out) && out > 0) {
          tokensOut = out; source = 'jupiter';
          priceImpactPct = Number.isFinite(Number(q.priceImpactPct)) ? Number(q.priceImpactPct) * 100 : null;
        }
      } catch { /* fall back to DexScreener estimate */ }
    }
    return {
      chain, source, amountNative, nativeUsd, valueUsd, priceUsd: token.priceUsd,
      tokensOut, minTokensOut: tokensOut * (1 - slippagePct / 100), slippagePct, priceImpactPct,
    };
  }

  /** Sell quote: native proceeds for selling tokens. */
  async function quoteSell(chain, token, tokens, slippagePct = 10) {
    const net = getNetwork(chain);
    const nativeUsd = await getNativeUsd(chain);
    if (!token?.priceUsd) throw new Error('No live price for this token yet');
    const valueUsd = tokens * token.priceUsd;
    let nativeOut = valueUsd / nativeUsd;
    let source = 'dexscreener';
    let priceImpactPct = null;
    if (net.family === 'solana') {
      try {
        const dec = await solanaDecimals(token.address);
        const q = await fetchJson(jupiterUrl + '?' + new URLSearchParams({
          inputMint: token.address, outputMint: net.wrappedNative, amount: String(Math.floor(tokens * 10 ** dec)),
          slippageBps: String(Math.round(slippagePct * 100)), restrictIntermediateTokens: 'true',
        }));
        const out = Number(q.outAmount) / 10 ** net.nativeDecimals;
        if (Number.isFinite(out) && out > 0) {
          nativeOut = out; source = 'jupiter';
          priceImpactPct = Number.isFinite(Number(q.priceImpactPct)) ? Number(q.priceImpactPct) * 100 : null;
        }
      } catch { /* fall back */ }
    }
    return {
      chain, source, tokens, nativeUsd, priceUsd: token.priceUsd, nativeOut, valueUsd: nativeOut * nativeUsd,
      minNativeOut: nativeOut * (1 - slippagePct / 100), slippagePct, priceImpactPct,
    };
  }

  return { getToken, getTokens, getNativeUsd, getTrending, quoteBuy, quoteSell, fetchJson };
}

module.exports = { createMarket, normalizePair, bestPairs, DEXSCREENER, JUPITER_QUOTE, EVM_CHAIN_IDS, NETWORK_IDS };
