'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { NETWORK_IDS, getNetwork } = require('./networks');

const MAX_HISTORY = 100;
const DEFAULT_CHAIN_SETTINGS = Object.freeze({ slippage: 10, priority: 'fast', autoBuy: false, mev: true });

function defaultUser(id) {
  return {
    id: String(id), network: 'solana', createdAt: Date.now(),
    wallets: { solana: null, evm: null },
    settings: Object.fromEntries(NETWORK_IDS.map((n) => [n, { ...DEFAULT_CHAIN_SETTINGS }])),
    positions: [], history: [], limitOrders: [], dca: [], copy: [], watchlist: [],
  };
}

/* ---- at-rest encryption for wallet secrets (AES-256-GCM, key from WALLET_ENCRYPTION_KEY) ---- */
function deriveKey(secret) { return crypto.scryptSync(String(secret), 'solanapro-multichain-bot', 32); }
function encryptSecret(plain, key) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return 'enc:' + [iv, c.getAuthTag(), enc].map((b) => b.toString('base64')).join('.');
}
function decryptSecret(blob, key) {
  const [iv, tag, enc] = blob.slice(4).split('.').map((b) => Buffer.from(b, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
}

/**
 * In-memory store with optional JSON persistence.
 * Wallet secrets are only persisted when encryptionKey is set; otherwise they live in memory only.
 */
function createStore({ filePath = null, encryptionKey = null, now = () => Date.now(), saveDelayMs = 500 } = {}) {
  const key = encryptionKey ? deriveKey(encryptionKey) : null;
  let users = new Map();
  let nextId = 1;
  let timer = null;

  function load() {
    if (!filePath || !fs.existsSync(filePath)) return;
    const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    nextId = data.nextId || 1;
    for (const u of Object.values(data.users || {})) {
      const merged = { ...defaultUser(u.id), ...u };
      merged.settings = { ...defaultUser(u.id).settings, ...(u.settings || {}) };
      for (const fam of ['solana', 'evm']) {
        const w = merged.wallets?.[fam];
        if (!w) { merged.wallets[fam] = null; continue; }
        if (typeof w.secret === 'string' && w.secret.startsWith('enc:')) {
          try { w.secret = key ? decryptSecret(w.secret, key) : null; } catch { w.secret = null; }
        }
        if (!w.secret) merged.wallets[fam] = null;
      }
      users.set(merged.id, merged);
    }
  }

  function serialize() {
    const out = { nextId, users: {} };
    for (const [id, u] of users) {
      const copy = structuredClone(u);
      for (const fam of ['solana', 'evm']) {
        const w = copy.wallets[fam];
        if (!w) continue;
        if (key) w.secret = encryptSecret(w.secret, key);
        else copy.wallets[fam] = null; // never write plaintext keys to disk
      }
      out.users[id] = copy;
    }
    return out;
  }

  function flush() {
    if (!filePath) return;
    clearTimeout(timer); timer = null;
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = filePath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(serialize()), { mode: 0o600 });
    fs.renameSync(tmp, filePath);
  }
  function touch() {
    if (!filePath || timer) return;
    timer = setTimeout(() => { timer = null; try { flush(); } catch (e) { console.error('Store save failed:', e.message); } }, saveDelayMs);
    timer.unref?.();
  }

  const newId = () => nextId++;
  function user(id) {
    const k = String(id);
    if (!users.has(k)) { users.set(k, defaultUser(k)); touch(); }
    return users.get(k);
  }
  const mut = (fn) => (...args) => { const r = fn(...args); touch(); return r; };

  /* ---- network / wallets ---- */
  const getNetworkId = (uid) => user(uid).network;
  const setNetwork = mut((uid, networkId) => { getNetwork(networkId); user(uid).network = networkId; return networkId; });
  const getWallet = (uid, family) => user(uid).wallets[family] || null;
  const walletForNetwork = (uid, networkId) => getWallet(uid, getNetwork(networkId).family);
  const setWallet = mut((uid, family, w) => {
    if (!['solana', 'evm'].includes(family)) throw new Error('Unknown wallet family');
    user(uid).wallets[family] = { address: w.address, secret: w.secret, createdAt: now() };
  });
  const clearWallet = mut((uid, family) => { user(uid).wallets[family] = null; });

  /* ---- settings (per chain) ---- */
  const getSettings = (uid, networkId) => user(uid).settings[networkId] || { ...DEFAULT_CHAIN_SETTINGS };
  const updateSettings = mut((uid, networkId, patch) => {
    getNetwork(networkId);
    const u = user(uid);
    u.settings[networkId] = { ...DEFAULT_CHAIN_SETTINGS, ...u.settings[networkId], ...patch };
    return u.settings[networkId];
  });

  /* ---- positions ---- */
  const listPositions = (uid, networkId) => user(uid).positions.filter((p) => !networkId || p.chain === networkId);
  const getPosition = (uid, posId) => user(uid).positions.find((p) => p.id === Number(posId)) || null;
  const findPosition = (uid, chain, token) => user(uid).positions.find((p) => p.chain === chain && p.token === token) || null;

  /** Adds to an existing position for the same token or opens a new one. */
  const addPosition = mut((uid, pos) => {
    const u = user(uid);
    const existing = findPosition(uid, pos.chain, pos.token);
    if (existing) {
      const totalCostUsd = existing.costUsd + pos.costUsd;
      existing.tokens += pos.tokens;
      existing.costNative += pos.costNative;
      existing.costUsd = totalCostUsd;
      existing.entryPriceUsd = existing.tokens > 0 ? totalCostUsd / existing.tokens : existing.entryPriceUsd;
      existing.updatedAt = now();
      return existing;
    }
    const p = { id: newId(), openedAt: now(), updatedAt: now(), realizedUsd: 0, mode: 'paper', ...pos };
    u.positions.push(p);
    return p;
  });

  /**
   * Sell pct (1-100) of a position at the given prices. Returns the trade record.
   * Closes (removes) the position at 100% or when dust remains.
   */
  const reducePosition = mut((uid, posId, pct, { priceUsd, nativeUsd }) => {
    const u = user(uid);
    const idx = u.positions.findIndex((p) => p.id === Number(posId));
    if (idx < 0) throw new Error('Position not found');
    const p = u.positions[idx];
    const frac = Math.min(1, Math.max(0, pct / 100));
    if (!(frac > 0)) throw new Error('Invalid sell percentage');
    const soldTokens = p.tokens * frac;
    const proceedsUsd = soldTokens * priceUsd;
    const proceedsNative = nativeUsd > 0 ? proceedsUsd / nativeUsd : 0;
    const costPortionUsd = p.costUsd * frac;
    const costPortionNative = p.costNative * frac;
    const trade = {
      id: newId(), side: 'sell', chain: p.chain, token: p.token, symbol: p.symbol, tokens: soldTokens, priceUsd,
      native: proceedsNative, usd: proceedsUsd, pnlUsd: proceedsUsd - costPortionUsd, pct: frac * 100, at: now(), mode: p.mode,
    };
    p.tokens -= soldTokens; p.costUsd -= costPortionUsd; p.costNative -= costPortionNative;
    p.realizedUsd += trade.pnlUsd; p.updatedAt = now();
    const closed = frac >= 0.9999 || p.tokens <= 0;
    if (closed) u.positions.splice(idx, 1);
    u.history.unshift(trade);
    u.history.length = Math.min(u.history.length, MAX_HISTORY);
    return { trade, closed, position: closed ? null : p };
  });

  const recordTrade = mut((uid, trade) => {
    const u = user(uid);
    const t = { id: newId(), at: now(), ...trade };
    u.history.unshift(t);
    u.history.length = Math.min(u.history.length, MAX_HISTORY);
    return t;
  });
  const listHistory = (uid, networkId, limit = 10) => user(uid).history.filter((t) => !networkId || t.chain === networkId).slice(0, limit);

  /* ---- limit orders ---- */
  const addLimitOrder = mut((uid, o) => {
    const order = { id: newId(), status: 'active', createdAt: now(), ...o };
    user(uid).limitOrders.push(order);
    return order;
  });
  const listLimitOrders = (uid, networkId, status = 'active') =>
    user(uid).limitOrders.filter((o) => (!networkId || o.chain === networkId) && (!status || o.status === status));
  const cancelLimitOrder = mut((uid, id) => {
    const o = user(uid).limitOrders.find((x) => x.id === Number(id) && x.status === 'active');
    if (!o) return false;
    o.status = 'cancelled'; o.closedAt = now();
    return true;
  });
  const updateLimitOrder = mut((uid, id, patch) => {
    const o = user(uid).limitOrders.find((x) => x.id === Number(id));
    if (!o) return null;
    Object.assign(o, patch);
    return o;
  });

  /* ---- DCA ---- */
  const addDca = mut((uid, d) => {
    const order = { id: newId(), status: 'active', createdAt: now(), executed: 0, nextRunAt: now(), ...d };
    user(uid).dca.push(order);
    return order;
  });
  const listDca = (uid, networkId, status = 'active') =>
    user(uid).dca.filter((d) => (!networkId || d.chain === networkId) && (!status || d.status === status));
  const cancelDca = mut((uid, id) => {
    const d = user(uid).dca.find((x) => x.id === Number(id) && x.status === 'active');
    if (!d) return false;
    d.status = 'cancelled'; d.closedAt = now();
    return true;
  });
  const updateDca = mut((uid, id, patch) => {
    const d = user(uid).dca.find((x) => x.id === Number(id));
    if (!d) return null;
    Object.assign(d, patch);
    return d;
  });

  /* ---- copy trade ---- */
  const addCopyTarget = mut((uid, c) => {
    const u = user(uid);
    if (u.copy.some((x) => x.chain === c.chain && x.address === c.address)) throw new Error('Wallet is already in your copy list');
    const t = { id: newId(), enabled: true, createdAt: now(), ...c };
    u.copy.push(t);
    return t;
  });
  const listCopyTargets = (uid, networkId) => user(uid).copy.filter((c) => !networkId || c.chain === networkId);
  const toggleCopyTarget = mut((uid, id) => {
    const t = user(uid).copy.find((x) => x.id === Number(id));
    if (!t) return null;
    t.enabled = !t.enabled;
    return t;
  });
  const removeCopyTarget = mut((uid, id) => {
    const u = user(uid);
    const before = u.copy.length;
    u.copy = u.copy.filter((x) => x.id !== Number(id));
    return u.copy.length < before;
  });

  /* ---- watchlist ---- */
  const addWatch = mut((uid, w) => {
    const u = user(uid);
    const existing = u.watchlist.find((x) => x.chain === w.chain && x.token === w.token);
    if (existing) return { item: existing, added: false };
    const item = { id: newId(), addedAt: now(), ...w };
    u.watchlist.push(item);
    return { item, added: true };
  });
  const listWatch = (uid, networkId) => user(uid).watchlist.filter((w) => !networkId || w.chain === networkId);
  const isWatched = (uid, chain, token) => user(uid).watchlist.some((w) => w.chain === chain && w.token === token);
  const removeWatch = mut((uid, id) => {
    const u = user(uid);
    const before = u.watchlist.length;
    u.watchlist = u.watchlist.filter((x) => x.id !== Number(id));
    return u.watchlist.length < before;
  });
  const clearWatch = mut((uid, networkId) => {
    const u = user(uid);
    const before = u.watchlist.length;
    u.watchlist = u.watchlist.filter((x) => x.chain !== networkId);
    return before - u.watchlist.length;
  });

  /* ---- misc ---- */
  const allUserIds = () => [...users.keys()];
  const stats = () => {
    const all = [...users.values()];
    const sum = (f) => all.reduce((n, u) => n + f(u), 0);
    return {
      users: all.length,
      wallets: sum((u) => Object.values(u.wallets).filter(Boolean).length),
      positions: sum((u) => u.positions.length),
      limitOrders: sum((u) => u.limitOrders.filter((o) => o.status === 'active').length),
      dca: sum((u) => u.dca.filter((d) => d.status === 'active').length),
      copyTargets: sum((u) => u.copy.length),
      watchlist: sum((u) => u.watchlist.length),
    };
  };

  load();

  return {
    user, flush, allUserIds, stats,
    getNetworkId, setNetwork, getWallet, walletForNetwork, setWallet, clearWallet,
    getSettings, updateSettings,
    listPositions, getPosition, findPosition, addPosition, reducePosition, recordTrade, listHistory,
    addLimitOrder, listLimitOrders, cancelLimitOrder, updateLimitOrder,
    addDca, listDca, cancelDca, updateDca,
    addCopyTarget, listCopyTargets, toggleCopyTarget, removeCopyTarget,
    addWatch, listWatch, isWatched, removeWatch, clearWatch,
  };
}

module.exports = { createStore, DEFAULT_CHAIN_SETTINGS, defaultUser };
