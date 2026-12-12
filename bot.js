'use strict';

const path = require('node:path');
const { Telegraf } = require('telegraf');

const { getNetwork, isNetworkId, getAdminIds } = require('./src/networks');
const wallets = require('./src/wallets');
const { createMarket } = require('./src/market');
const { createStore } = require('./src/store');
const { createTrading, TradeError } = require('./src/trading');
const { createEngine } = require('./src/engine');
const { createHealthServer } = require('./src/health');
const kbs = require('./src/keyboards');
const sc = require('./src/screens');
const { escapeHtml: h, parseAmount, parseDuration, fmtUsd, fmtAmount } = require('./src/format');

const PENDING_TTL_MS = 2 * 60_000;
const FLOW_CALLBACK = /^(lim:(side|kind):|dca:int:)/;

/**
 * Builds the Telegraf bot. Every dependency can be injected (tests pass fakes for market / wallet RPC).
 */
function createBot({
  token, env = process.env, store, market, walletService, trading, secretTtlMs = 60_000,
  now = () => Date.now(), adminIds = getAdminIds(env),
} = {}) {
  store = store || createStore();
  market = market || createMarket({ env });
  walletService = walletService || wallets.createWalletService({ env });
  trading = trading || createTrading({ store, market });

  const bot = new Telegraf(token || 'missing-token');
  const sessions = new Map();
  const session = (uid) => { if (!sessions.has(uid)) sessions.set(uid, { awaiting: null, pending: null, flow: null }); return sessions.get(uid); };
  const uidOf = (ctx) => String(ctx.from.id);
  const active = (uid) => store.getNetworkId(uid);

  /* ---------- rendering helpers ---------- */
  const htmlOpts = (kb) => ({ parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...(kb || {}) });
  async function render(ctx, text, kb) {
    if (ctx.callbackQuery) {
      try { return await ctx.editMessageText(text, htmlOpts(kb)); }
      catch (err) {
        if (/message is not modified/i.test(err.message)) return null;
        /* message too old / deleted → fall through to a fresh message */
      }
    }
    return ctx.reply(text, htmlOpts(kb));
  }
  const send = (ctx, text, kb) => ctx.reply(text, htmlOpts(kb));
  const answer = async (ctx, text, alert = false) => { try { await ctx.answerCbQuery(text, { show_alert: alert }); } catch { /* stale query */ } };
  function scheduleDelete(ctx, chatId, messageId) {
    if (!secretTtlMs || !messageId) return;
    const t = setTimeout(() => { ctx.telegram.deleteMessage(chatId, messageId).catch(() => {}); }, secretTtlMs);
    t.unref?.();
  }

  /** Wrap handlers so one failing RPC / API never crashes the bot. */
  const safe = (fn) => async (ctx, next) => {
    try { return await fn(ctx, next); }
    catch (err) {
      if (!(err instanceof TradeError)) console.error('Handler error:', err);
      const msg = err instanceof TradeError ? '⚠️ ' + h(err.message) : '⚠️ Something went wrong: ' + h(err.message || 'unknown error') + '\nPlease try again.';
      await answer(ctx);
      try {
        await send(ctx, msg, err.code === 'NO_WALLET' ? kbs.backKeyboard('wal', '💼 Open Wallet') : kbs.backKeyboard('home', '⬅️ Dashboard'));
      } catch { /* ignore */ }
    }
  };
  const action = (pattern, fn) => bot.action(pattern, safe(async (ctx) => { await answer(ctx); return fn(ctx); }));
  const command = (name, fn) => bot.command(name, safe(async (ctx) => fn(ctx)));

  /* ---------- middleware: private chats only, reset pending input on navigation ---------- */
  bot.use(async (ctx, next) => {
    if (!ctx.from) return next();
    if (ctx.chat && ctx.chat.type !== 'private') {
      if (ctx.message?.text?.startsWith('/')) await ctx.reply('🔒 For your safety, wallets and keys only work in a private chat with me. Open a DM and send /start.').catch(() => {});
      return;
    }
    store.user(uidOf(ctx)); // register on first contact
    const s = session(uidOf(ctx));
    const data = ctx.callbackQuery?.data;
    const text = ctx.message?.text;
    if ((data && !FLOW_CALLBACK.test(data)) || (text && text.startsWith('/'))) s.awaiting = null;
    return next();
  });

  /* ---------- data helpers ---------- */
  async function resolveToken(uid, address, chain) {
    return market.getToken(address, { preferChain: chain || active(uid) });
  }
  async function nativeUsdSafe(chain) { try { return await market.getNativeUsd(chain); } catch { return null; } }

  /* ---------- screens ---------- */
  async function showDashboard(ctx) {
    const uid = uidOf(ctx); const netId = active(uid); const net = getNetwork(netId);
    const wallet = store.walletForNetwork(uid, netId);
    const [b, nativeUsd] = wallet ? await Promise.all([walletService.tryGetBalance(netId, wallet.address), nativeUsdSafe(netId)]) : [null, null];
    return render(ctx, sc.dashboardText({ networkId: netId, wallet, balance: b?.balance ?? null, nativeUsd }), kbs.dashboardKeyboard());
  }
  const showNetworks = (ctx) => render(ctx, sc.networkText(active(uidOf(ctx))), kbs.networkKeyboard(active(uidOf(ctx))));
  const showWallet = (ctx, balances = null) => {
    const uid = uidOf(ctx);
    const w = { solana: store.getWallet(uid, 'solana'), evm: store.getWallet(uid, 'evm') };
    return render(ctx, sc.walletText({ wallets: w, balances, activeId: active(uid) }), kbs.walletKeyboard(w));
  };
  async function showWalletBalances(ctx) {
    const uid = uidOf(ctx);
    const balances = {};
    await Promise.all(['solana', 'ethereum', 'base', 'bsc'].map(async (id) => {
      const w = store.walletForNetwork(uid, id);
      if (w) balances[id] = await walletService.tryGetBalance(id, w.address);
    }));
    return showWallet(ctx, balances);
  }
  async function showPositions(ctx, { sellMode = false } = {}) {
    const uid = uidOf(ctx); const netId = active(uid);
    const data = await trading.positionsWithPnl(uid, netId);
    return render(ctx, sc.positionsText(netId, data, { sellMode }), kbs.positionsKeyboard(data.rows, { sellMode }));
  }
  const showLimits = (ctx) => { const uid = uidOf(ctx); const n = active(uid); return render(ctx, sc.limitText(n, store.listLimitOrders(uid, n)), kbs.limitKeyboard(store.listLimitOrders(uid, n))); };
  const showDca = (ctx) => { const uid = uidOf(ctx); const n = active(uid); return render(ctx, sc.dcaText(n, store.listDca(uid, n)), kbs.dcaKeyboard(store.listDca(uid, n))); };
  const showCopy = (ctx) => { const uid = uidOf(ctx); const n = active(uid); const t = store.listCopyTargets(uid, n); return render(ctx, sc.copyText(n, t), kbs.copyKeyboard(t)); };
  async function showWatchlist(ctx) {
    const uid = uidOf(ctx); const n = active(uid);
    const items = store.listWatch(uid, n);
    const prices = items.length ? await market.getTokens(n, items.map((i) => i.token)).catch(() => new Map()) : new Map();
    return render(ctx, sc.watchlistText(n, items.map((item) => ({ item, token: prices.get(item.token) || null }))), kbs.watchlistKeyboard(items));
  }
  async function showTrending(ctx) {
    const n = active(uidOf(ctx));
    let tokens = [];
    try { tokens = await market.getTrending(n); } catch (err) { console.error('trending failed:', err.message); }
    return render(ctx, sc.trendingText(n, tokens), kbs.trendingKeyboard(tokens));
  }
  const showSettings = (ctx) => { const uid = uidOf(ctx); const n = active(uid); return render(ctx, sc.settingsText(n, store.getSettings(uid, n)), kbs.settingsKeyboard(n, store.getSettings(uid, n))); };
  const showHelp = (ctx) => render(ctx, sc.HELP_TEXT, kbs.backKeyboard('home', '⬅️ Dashboard'));
  function showBuyPrompt(ctx) {
    const uid = uidOf(ctx); const n = getNetwork(active(uid));
    session(uid).awaiting = { type: 'scan' };
    return render(ctx, '🟢 <b>Buy</b> · ' + sc.netLabel(n.id) + '\n\nPaste the token contract address (' + (n.family === 'solana' ? 'Solana base58' : 'EVM 0x…') + ') to scan it and pick a buy size.\nEVM addresses are auto-detected across Ethereum, Base and BSC.',
      kbs.cancelFlowKeyboard('home'));
  }

  async function showToken(ctx, token) {
    const uid = uidOf(ctx);
    const position = store.findPosition(uid, token.chain, token.address);
    const watched = store.isWatched(uid, token.chain, token.address);
    return render(ctx, sc.tokenCardText(token, { position }), kbs.tokenKeyboard(token, { positionId: position?.id, watched }));
  }

  async function scanAddress(ctx, address) {
    const uid = uidOf(ctx);
    const token = await resolveToken(uid, address);
    if (!token) {
      return send(ctx, '🔍 No market found for <code>' + h(address) + '</code>.\nCheck the address, or the token may have no DEX pair yet.', kbs.backKeyboard('home', '⬅️ Dashboard'));
    }
    const s = store.getSettings(uid, token.chain);
    if (s.autoBuy && store.walletForNetwork(uid, token.chain) && token.priceUsd) {
      const amount = getNetwork(token.chain).buyPresets[0];
      try {
        const r = await trading.executeBuy(uid, token, amount, { source: 'auto' });
        await send(ctx, '🤖 <b>Auto-buy</b>\n' + sc.buyDoneText(r));
      } catch (err) { await send(ctx, '🤖 Auto-buy skipped: ' + h(err.message)); }
    }
    return showToken(ctx, token); // sends as new message when triggered by text
  }

  async function startBuyPreview(ctx, token, amount) {
    const uid = uidOf(ctx);
    const preview = await trading.previewBuy(uid, token, amount);
    session(uid).pending = { kind: 'buy', token, amount, at: now() };
    return render(ctx, sc.buyPreviewText({ token, quote: preview.quote, settings: preview.settings }), kbs.previewKeyboard());
  }
  async function startSellPreview(ctx, posId, pct) {
    const uid = uidOf(ctx);
    const preview = await trading.previewSell(uid, posId, pct);
    session(uid).pending = { kind: 'sell', posId: Number(posId), pct, at: now() };
    return render(ctx, sc.sellPreviewText(preview), kbs.previewKeyboard());
  }

  /* ---------- commands ---------- */
  command('start', showDashboard);
  command('menu', showDashboard);
  command('wallet', showWallet);
  command('buy', showBuyPrompt);
  command('sell', (ctx) => showPositions(ctx, { sellMode: true }));
  command('positions', showPositions);
  command('limit', showLimits);
  command('dca', showDca);
  command('copy', showCopy);
  command('watchlist', showWatchlist);
  command('trending', showTrending);
  command('network', showNetworks);
  command('settings', showSettings);
  command('help', showHelp);
  command('admin', async (ctx) => {
    if (!adminIds.includes(uidOf(ctx))) return send(ctx, '⛔ Admins only.');
    const st = store.stats();
    return send(ctx, '🛠 <b>Admin</b>\n\nUsers: ' + st.users + '\nWallets: ' + st.wallets + '\nOpen positions: ' + st.positions + '\nActive limit orders: ' + st.limitOrders + '\nActive DCA: ' + st.dca + '\nCopy targets: ' + st.copyTargets + '\nWatchlist items: ' + st.watchlist);
  });

  /* ---------- navigation ---------- */
  action('home', showDashboard);
  bot.action('refresh', safe(async (ctx) => { await answer(ctx, 'Refreshed'); return showDashboard(ctx); }));
  action('nets', showNetworks);
  action(/^net:(\w+)$/, async (ctx) => {
    const id = ctx.match[1];
    if (!isNetworkId(id)) return;
    const uid = uidOf(ctx);
    store.setNetwork(uid, id);
    const wallet = store.walletForNetwork(uid, id);
    const b = wallet ? await walletService.tryGetBalance(id, wallet.address) : null;
    return render(ctx, sc.networkSelectedText(id, { wallet, balance: b?.balance ?? null }), kbs.networkSelectedKeyboard());
  });
  action('buy', showBuyPrompt);
  action('sell', (ctx) => showPositions(ctx, { sellMode: true }));
  action('pos', showPositions);
  action('lim', showLimits);
  action('dca', showDca);
  action('cp', showCopy);
  action('wl', showWatchlist);
  action('tr', showTrending);
  action('set', showSettings);
  action('help', showHelp);
  action(/^flow:cancel:(\w+)$/, async (ctx) => {
    const uid = uidOf(ctx); const s = session(uid);
    s.awaiting = null; s.flow = null;
    const back = ctx.match[1];
    return ({ lim: showLimits, dca: showDca, wal: showWallet, set: showSettings, wl: showWatchlist, cp: showCopy }[back] || showDashboard)(ctx);
  });

  /* ---------- tokens, buy & sell ---------- */
  action(/^tok:(.+)$/, async (ctx) => {
    const ref = kbs.parseRef(ctx.match[1]);
    if (!ref) return;
    const token = await market.getToken(ref.address, { preferChain: ref.chain });
    if (!token) return render(ctx, '🔍 No market data for that token right now.', kbs.backKeyboard('home', '⬅️ Dashboard'));
    return showToken(ctx, token);
  });
  action(/^b:([\d.]+):(.+)$/, async (ctx) => {
    const ref = kbs.parseRef(ctx.match[2]); const amount = Number(ctx.match[1]);
    if (!ref || !(amount > 0)) return;
    const token = await market.getToken(ref.address, { preferChain: ref.chain });
    if (!token) return render(ctx, '🔍 Token not found.', kbs.backKeyboard('home', '⬅️ Dashboard'));
    return startBuyPreview(ctx, token, amount);
  });
  action(/^bx:(.+)$/, async (ctx) => {
    const ref = kbs.parseRef(ctx.match[1]);
    if (!ref) return;
    const n = getNetwork(ref.chain);
    session(uidOf(ctx)).awaiting = { type: 'custom_buy', ref: ctx.match[1] };
    return send(ctx, '✍️ Send the amount of <b>' + n.native + '</b> to spend (e.g. <code>' + n.buyPresets[1] + '</code>).', kbs.cancelFlowKeyboard('home'));
  });
  action(/^s:(\d+):(\d+)$/, (ctx) => startSellPreview(ctx, ctx.match[2], Number(ctx.match[1])));
  action(/^p:(\d+)$/, async (ctx) => {
    const uid = uidOf(ctx);
    const p = store.getPosition(uid, ctx.match[1]);
    if (!p) return render(ctx, '🔒 Position closed or not found.', kbs.backKeyboard('pos', '📊 Positions'));
    const data = await trading.positionsWithPnl(uid, p.chain);
    const row = data.rows.find((r) => r.position.id === p.id);
    return render(ctx, sc.positionText(row), kbs.positionKeyboard(p));
  });
  action('cx', async (ctx) => { session(uidOf(ctx)).pending = null; return showDashboard(ctx); });
  action('cf', async (ctx) => {
    const uid = uidOf(ctx); const s = session(uid);
    const p = s.pending; s.pending = null;
    if (!p || now() - p.at > PENDING_TTL_MS) return render(ctx, '⌛ That quote expired. Start the trade again to get a fresh quote.', kbs.backKeyboard('home', '⬅️ Dashboard'));
    if (p.kind === 'buy') {
      const fresh = (await market.getToken(p.token.address, { preferChain: p.token.chain })) || p.token;
      const r = await trading.executeBuy(uid, fresh, p.amount);
      return render(ctx, sc.buyDoneText(r), kbs.backKeyboard('pos', '📊 Positions'));
    }
    const r = await trading.executeSell(uid, p.posId, p.pct);
    return render(ctx, sc.sellDoneText(r), kbs.backKeyboard('pos', '📊 Positions'));
  });

  /* ---------- wallets ---------- */
  action('wal', (ctx) => showWallet(ctx));
  action('wal:bal', showWalletBalances);
  action(/^wal:(gen|imp|exp|rst)(ok)?:(solana|evm)$/, async (ctx) => {
    const [, op, ok, family] = ctx.match;
    const uid = uidOf(ctx);
    const existing = store.getWallet(uid, family);
    const label = family === 'solana' ? 'Solana' : 'EVM';
    const confirmed = Boolean(ok);

    if (op === 'gen' || op === 'imp') {
      if (existing && !confirmed) {
        return render(ctx, '⚠️ <b>Replace your ' + label + ' wallet?</b>\n\nCurrent: <code>' + h(existing.address) + '</code>\nThe old private key is NOT recoverable unless you exported it first.', kbs.confirmKeyboard('wal:' + op + 'ok:' + family, 'wal', '⚠️ Yes, replace'));
      }
      if (op === 'imp') {
        session(uid).awaiting = { type: 'import_wallet', family };
        return render(ctx, '📥 <b>Import ' + label + ' private key</b>\n\nSend the ' + (family === 'solana' ? 'base58 secret key (or JSON byte array)' : '64-hex private key') + ' in your next message. I delete your message right after reading it.\n\n⚠️ Only import keys for wallets you are comfortable using with a bot.', kbs.cancelFlowKeyboard('wal'));
      }
      const w = wallets.generateWallet(family);
      store.setWallet(uid, family, w);
      const sent = await send(ctx, sc.generatedWalletText(w, family));
      scheduleDelete(ctx, ctx.chat.id, sent?.message_id);
      return showWallet(ctx);
    }
    if (!existing) return render(ctx, 'No ' + label + ' wallet to ' + (op === 'exp' ? 'export' : 'reset') + '.', kbs.backKeyboard('wal', '💼 Wallet'));
    if (op === 'exp') {
      if (!confirmed) return render(ctx, sc.exportWarningText(family), kbs.confirmKeyboard('wal:expok:' + family, 'wal', '🔑 Reveal key'));
      const sent = await send(ctx, '🔑 <b>' + label + ' private key</b>\n<code>' + h(existing.secret) + '</code>\n\n⚠️ Deleting in ' + Math.round(secretTtlMs / 1000) + 's. Store it somewhere safe and never share it.');
      scheduleDelete(ctx, ctx.chat.id, sent?.message_id);
      return showWallet(ctx);
    }
    // reset
    if (!confirmed) return render(ctx, '♻️ <b>Reset ' + label + ' wallet?</b>\n\n<code>' + h(existing.address) + '</code> will be removed from the bot. Export the key first if you still need it.', kbs.confirmKeyboard('wal:rstok:' + family, 'wal', '♻️ Yes, reset'));
    store.clearWallet(uid, family);
    return showWallet(ctx);
  });

  /* ---------- limit orders ---------- */
  action('lim:new', async (ctx) => {
    session(uidOf(ctx)).awaiting = { type: 'limit_token' };
    return render(ctx, '⏳ <b>New limit order</b>\n\nPaste the token address.', kbs.cancelFlowKeyboard('lim'));
  });
  action(/^lim:newt:(.+)$/, async (ctx) => {
    const ref = kbs.parseRef(ctx.match[1]);
    const token = ref && (await market.getToken(ref.address, { preferChain: ref.chain }));
    if (!token) return render(ctx, '🔍 Token not found.', kbs.backKeyboard('lim', '⏳ Limit Orders'));
    session(uidOf(ctx)).flow = { type: 'limit', token };
    return render(ctx, '⏳ <b>Limit order</b> · $' + h(token.symbol) + ' (' + fmtUsd(token.priceUsd) + ', MC ' + fmtUsd(token.marketCap) + ')\n\nBuy the dip or sell the pump?', kbs.limitSideKeyboard());
  });
  action(/^lim:side:(b|s)$/, async (ctx) => {
    const s = session(uidOf(ctx));
    if (s.flow?.type !== 'limit') return showLimits(ctx);
    s.flow.side = ctx.match[1] === 'b' ? 'buy' : 'sell';
    return render(ctx, 'Trigger on <b>price</b> or <b>market cap</b>?', kbs.limitKindKeyboard());
  });
  action(/^lim:kind:(p|m)$/, async (ctx) => {
    const s = session(uidOf(ctx));
    if (s.flow?.type !== 'limit') return showLimits(ctx);
    s.flow.kind = ctx.match[1] === 'p' ? 'price' : 'mcap';
    s.awaiting = { type: 'limit_target' };
    const t = s.flow.token;
    const cur = s.flow.kind === 'price' ? fmtUsd(t.priceUsd) : fmtUsd(t.marketCap);
    return render(ctx, 'Send the target ' + (s.flow.kind === 'price' ? '<b>price in USD</b> (e.g. <code>0.00042</code>)' : '<b>market cap in USD</b> (e.g. <code>2.5m</code>)') + '.\nCurrent: ' + cur + ' · ' + (s.flow.side === 'buy' ? 'must be below current' : 'must be above current'), kbs.cancelFlowKeyboard('lim'));
  });
  action(/^lim:x:(\d+)$/, async (ctx) => {
    const ok = store.cancelLimitOrder(uidOf(ctx), ctx.match[1]);
    await answer(ctx, ok ? 'Order cancelled' : 'Order not found');
    return showLimits(ctx);
  });

  /* ---------- DCA ---------- */
  action('dca:new', async (ctx) => {
    session(uidOf(ctx)).awaiting = { type: 'dca_token' };
    return render(ctx, '🔄 <b>New DCA order</b>\n\nPaste the token address.', kbs.cancelFlowKeyboard('dca'));
  });
  action(/^dca:newt:(.+)$/, async (ctx) => {
    const ref = kbs.parseRef(ctx.match[1]);
    const token = ref && (await market.getToken(ref.address, { preferChain: ref.chain }));
    if (!token) return render(ctx, '🔍 Token not found.', kbs.backKeyboard('dca', '🔄 DCA Orders'));
    const s = session(uidOf(ctx));
    s.flow = { type: 'dca', token };
    s.awaiting = { type: 'dca_amount' };
    return render(ctx, '🔄 <b>DCA</b> · $' + h(token.symbol) + '\n\nHow much <b>' + getNetwork(token.chain).native + '</b> per buy? (e.g. <code>' + getNetwork(token.chain).buyPresets[0] + '</code>)', kbs.cancelFlowKeyboard('dca'));
  });
  action(/^dca:int:(\d+)$/, async (ctx) => {
    const s = session(uidOf(ctx));
    if (s.flow?.type !== 'dca' || !s.flow.amount) return showDca(ctx);
    s.flow.intervalMs = Number(ctx.match[1]);
    s.awaiting = { type: 'dca_count' };
    return render(ctx, 'How many buys in total? (1–100)', kbs.cancelFlowKeyboard('dca'));
  });
  action(/^dca:x:(\d+)$/, async (ctx) => {
    const ok = store.cancelDca(uidOf(ctx), ctx.match[1]);
    await answer(ctx, ok ? 'DCA cancelled' : 'Order not found');
    return showDca(ctx);
  });

  /* ---------- copy trade ---------- */
  action('cp:add', async (ctx) => {
    const n = getNetwork(active(uidOf(ctx)));
    session(uidOf(ctx)).awaiting = { type: 'copy_address' };
    return render(ctx, '🎯 <b>Add copy-trade wallet</b> · ' + sc.netLabel(n.id) + '\n\nSend the ' + (n.family === 'solana' ? 'Solana (base58)' : 'EVM (0x…)') + ' wallet address to follow.', kbs.cancelFlowKeyboard('cp'));
  });
  action(/^cp:t:(\d+)$/, async (ctx) => { store.toggleCopyTarget(uidOf(ctx), ctx.match[1]); return showCopy(ctx); });
  action(/^cp:x:(\d+)$/, async (ctx) => { store.removeCopyTarget(uidOf(ctx), ctx.match[1]); return showCopy(ctx); });

  /* ---------- watchlist ---------- */
  action('wl:add', async (ctx) => {
    session(uidOf(ctx)).awaiting = { type: 'watch_add' };
    return render(ctx, '⭐ <b>Add to watchlist</b>\n\nPaste the token address.', kbs.cancelFlowKeyboard('wl'));
  });
  action(/^wl:a:(.+)$/, async (ctx) => {
    const ref = kbs.parseRef(ctx.match[1]);
    const token = ref && (await market.getToken(ref.address, { preferChain: ref.chain }));
    if (!token) return;
    const { added } = store.addWatch(uidOf(ctx), { chain: token.chain, token: token.address, symbol: token.symbol, name: token.name });
    await answer(ctx, added ? '⭐ Added to watchlist' : 'Already on your watchlist');
    return showToken(ctx, token);
  });
  action(/^wl:x:(\d+)$/, async (ctx) => { store.removeWatch(uidOf(ctx), ctx.match[1]); return showWatchlist(ctx); });
  action('wl:clear', async (ctx) => render(ctx, '🧹 Clear your whole ' + sc.netLabel(active(uidOf(ctx))) + ' watchlist?', kbs.confirmKeyboard('wl:clearok', 'wl', '🧹 Yes, clear')));
  action('wl:clearok', async (ctx) => { store.clearWatch(uidOf(ctx), active(uidOf(ctx))); return showWatchlist(ctx); });

  /* ---------- settings ---------- */
  action(/^set:slip:(\d+)$/, async (ctx) => { store.updateSettings(uidOf(ctx), active(uidOf(ctx)), { slippage: Number(ctx.match[1]) }); return showSettings(ctx); });
  action('set:slipx', async (ctx) => {
    session(uidOf(ctx)).awaiting = { type: 'slippage' };
    return render(ctx, '✍️ Send your slippage % (0.1 – 50).', kbs.cancelFlowKeyboard('set'));
  });
  action(/^set:pri:(standard|fast|turbo)$/, async (ctx) => { store.updateSettings(uidOf(ctx), active(uidOf(ctx)), { priority: ctx.match[1] }); return showSettings(ctx); });
  action('set:auto', async (ctx) => { const uid = uidOf(ctx); const n = active(uid); store.updateSettings(uid, n, { autoBuy: !store.getSettings(uid, n).autoBuy }); return showSettings(ctx); });
  action('set:mev', async (ctx) => { const uid = uidOf(ctx); const n = active(uid); store.updateSettings(uid, n, { mev: !store.getSettings(uid, n).mev }); return showSettings(ctx); });

  /* ---------- free-text input ---------- */
  const askAgain = (ctx, msg, back = 'home') => send(ctx, '⚠️ ' + msg, kbs.cancelFlowKeyboard(back));

  async function handleAwaiting(ctx, s, text) {
    const uid = uidOf(ctx); const a = s.awaiting;
    const addressToken = async (back) => {
      if (!wallets.detectAddressType(text)) { await askAgain(ctx, 'That is not a valid Solana or EVM address. Try again.', back); return null; }
      const t = await resolveToken(uid, text);
      if (!t) { await askAgain(ctx, 'No market found for that address. Try another one.', back); return null; }
      return t;
    };

    switch (a.type) {
      case 'scan': {
        if (!wallets.detectAddressType(text)) return askAgain(ctx, 'That is not a valid Solana or EVM address. Paste the token contract address.');
        s.awaiting = null;
        return scanAddress(ctx, text);
      }

      case 'import_wallet': {
        try { await ctx.deleteMessage(); } catch { /* may lack permission */ }
        let w;
        try { w = wallets.importWallet(a.family, text); } catch (err) { return askAgain(ctx, err.message, 'wal'); }
        s.awaiting = null;
        store.setWallet(uid, a.family, w);
        await send(ctx, '✅ <b>' + (a.family === 'solana' ? 'Solana' : 'EVM') + ' wallet imported</b>\n<code>' + h(w.address) + '</code>\n\nYour message with the key was deleted.', kbs.backKeyboard('wal', '💼 Wallet'));
        return;
      }

      case 'custom_buy': {
        const amount = parseAmount(text);
        if (!amount || amount <= 0) return askAgain(ctx, 'Send a positive number, e.g. 0.5');
        const ref = kbs.parseRef(a.ref);
        const token = ref && (await market.getToken(ref.address, { preferChain: ref.chain }));
        s.awaiting = null;
        if (!token) return send(ctx, '🔍 Token not found.', kbs.backKeyboard('home', '⬅️ Dashboard'));
        return startBuyPreview(ctx, token, amount);
      }

      case 'slippage': {
        const v = Number(text.replace('%', ''));
        if (!(v >= 0.1 && v <= 50)) return askAgain(ctx, 'Slippage must be between 0.1 and 50.', 'set');
        s.awaiting = null;
        store.updateSettings(uid, active(uid), { slippage: v });
        return showSettings(ctx);
      }

      case 'limit_token': {
        const t = await addressToken('lim'); if (!t) return;
        s.awaiting = null; s.flow = { type: 'limit', token: t };
        return send(ctx, '⏳ <b>Limit order</b> · $' + h(t.symbol) + ' (' + fmtUsd(t.priceUsd) + ', MC ' + fmtUsd(t.marketCap) + ')\n\nBuy the dip or sell the pump?', kbs.limitSideKeyboard());
      }
      case 'limit_target': {
        const f = s.flow; const v = parseAmount(text);
        if (!f || !v || v <= 0) return askAgain(ctx, 'Send a positive number (e.g. 0.00042 or 2.5m).', 'lim');
        const cur = f.kind === 'price' ? f.token.priceUsd : f.token.marketCap;
        if (cur != null && ((f.side === 'buy' && v >= cur) || (f.side === 'sell' && v <= cur))) {
          return askAgain(ctx, 'A limit ' + f.side + ' needs a target ' + (f.side === 'buy' ? 'below' : 'above') + ' the current value (' + fmtUsd(cur) + '). Use Buy/Sell for an instant order.', 'lim');
        }
        f.target = v; s.awaiting = { type: 'limit_amount' };
        const n = getNetwork(f.token.chain);
        return send(ctx, f.side === 'buy' ? 'How much <b>' + n.native + '</b> should it spend? (e.g. <code>' + n.buyPresets[1] + '</code>)' : 'What <b>% of your position</b> should it sell? (1–100)', kbs.cancelFlowKeyboard('lim'));
      }
      case 'limit_amount': {
        const f = s.flow; const v = parseAmount(text);
        if (!f || !v || v <= 0 || (f.side === 'sell' && v > 100)) return askAgain(ctx, f?.side === 'sell' ? 'Send a percentage between 1 and 100.' : 'Send a positive amount.', 'lim');
        trading.requireWallet(uid, f.token.chain);
        const order = store.addLimitOrder(uid, { chain: f.token.chain, token: f.token.address, symbol: f.token.symbol, side: f.side, kind: f.kind, target: f.target, amount: v });
        s.awaiting = null; s.flow = null;
        await send(ctx, '✅ Limit order #' + order.id + ' created.\n' + sc.describeLimit(order, getNetwork(order.chain)));
        return showLimits(ctx);
      }

      case 'dca_token': {
        const t = await addressToken('dca'); if (!t) return;
        s.flow = { type: 'dca', token: t }; s.awaiting = { type: 'dca_amount' };
        return send(ctx, '🔄 <b>DCA</b> · $' + h(t.symbol) + '\n\nHow much <b>' + getNetwork(t.chain).native + '</b> per buy?', kbs.cancelFlowKeyboard('dca'));
      }
      case 'dca_amount': {
        const v = parseAmount(text);
        if (!s.flow || !v || v <= 0) return askAgain(ctx, 'Send a positive amount.', 'dca');
        s.flow.amount = v; s.awaiting = { type: 'dca_interval' };
        return send(ctx, 'How often? Pick one or type e.g. <code>30m</code>, <code>2h</code>, <code>1d</code>.', kbs.dcaIntervalKeyboard());
      }
      case 'dca_interval': {
        const ms = parseDuration(text);
        if (!s.flow || !ms || ms < 60_000) return askAgain(ctx, 'Use a duration of at least 1 minute, e.g. 30m, 2h, 1d.', 'dca');
        s.flow.intervalMs = ms; s.awaiting = { type: 'dca_count' };
        return send(ctx, 'How many buys in total? (1–100)', kbs.cancelFlowKeyboard('dca'));
      }
      case 'dca_count': {
        const n = Number(text);
        const f = s.flow;
        if (!f || !Number.isInteger(n) || n < 1 || n > 100) return askAgain(ctx, 'Send a whole number between 1 and 100.', 'dca');
        trading.requireWallet(uid, f.token.chain);
        const order = store.addDca(uid, { chain: f.token.chain, token: f.token.address, symbol: f.token.symbol, amount: f.amount, intervalMs: f.intervalMs, count: n, nextRunAt: now() });
        s.awaiting = null; s.flow = null;
        await send(ctx, '✅ DCA #' + order.id + ' created: ' + n + ' buys of ' + fmtAmount(order.amount) + ' ' + getNetwork(order.chain).native + ' into $' + h(order.symbol) + '.');
        return showDca(ctx);
      }

      case 'copy_address': {
        const netId = active(uid);
        const type = wallets.detectAddressType(text);
        const fam = getNetwork(netId).family;
        if (!type) return askAgain(ctx, 'Not a valid wallet address.', 'cp');
        if (type !== fam) return askAgain(ctx, 'That is a ' + (type === 'evm' ? 'EVM (0x…)' : 'Solana (base58)') + ' address, but ' + sc.netLabel(netId) + ' needs a ' + (fam === 'evm' ? 'EVM (0x…)' : 'Solana (base58)') + ' one. Switch network first or send the right address.', 'cp');
        s.awaiting = { type: 'copy_label', address: wallets.normalizeAddress(text) };
        return send(ctx, 'Give it a label (e.g. <code>whale1</code>) or send <code>-</code> to skip.', kbs.cancelFlowKeyboard('cp'));
      }
      case 'copy_label': {
        const netId = active(uid);
        const label = text === '-' ? '' : text.slice(0, 24);
        try {
          store.addCopyTarget(uid, { chain: netId, address: a.address, label, amount: getNetwork(netId).buyPresets[0] });
        } catch (err) { s.awaiting = null; await send(ctx, '⚠️ ' + h(err.message)); return showCopy(ctx); }
        s.awaiting = null;
        return showCopy(ctx);
      }

      case 'watch_add': {
        const t = await addressToken('wl'); if (!t) return;
        s.awaiting = null;
        store.addWatch(uid, { chain: t.chain, token: t.address, symbol: t.symbol, name: t.name });
        return showWatchlist(ctx);
      }
      default:
        s.awaiting = null;
    }
  }

  bot.on('text', safe(async (ctx) => {
    const text = ctx.message.text.trim();
    if (text.startsWith('/')) return; // unknown command
    const s = session(uidOf(ctx));
    if (s.awaiting) return handleAwaiting(ctx, s, text);
    if (wallets.detectAddressType(text)) return scanAddress(ctx, text);
    return send(ctx, 'Paste a token address to scan it, or use the menu 👇', kbs.dashboardKeyboard());
  }));

  bot.catch((err) => console.error('Bot error:', err));

  bot.sessions = sessions;
  bot.deps = { store, market, walletService, trading, adminIds };
  return bot;
}

const COMMANDS = [
  ['start', 'Open the dashboard'], ['wallet', 'Wallets'], ['buy', 'Scan & buy a token'], ['sell', 'Sell a position'],
  ['positions', 'Open positions'], ['limit', 'Limit orders'], ['dca', 'DCA orders'], ['copy', 'Copy trade'],
  ['watchlist', 'Watchlist'], ['trending', 'Trending tokens'], ['network', 'Select network'], ['settings', 'Settings'], ['help', 'Help'],
];

async function main() {
  require('dotenv').config();
  const token = process.env.BOT_TOKEN;
  if (!token) {
    console.error('BOT_TOKEN is missing. Create a bot with @BotFather and set BOT_TOKEN (see .env.example).');
    process.exit(1);
  }
  const dataFile = process.env.DATA_FILE || path.join(process.cwd(), 'data', 'store.json');
  const store = createStore({ filePath: dataFile, encryptionKey: process.env.WALLET_ENCRYPTION_KEY || null });
  if (!process.env.WALLET_ENCRYPTION_KEY) console.warn('WALLET_ENCRYPTION_KEY not set: wallet keys are kept in memory only and are lost on restart.');
  const bot = createBot({ token, env: process.env, store });

  const engine = createEngine({
    store, market: bot.deps.market, trading: bot.deps.trading,
    notify: (uid, text) => bot.telegram.sendMessage(uid, text, { parse_mode: 'HTML', link_preview_options: { is_disabled: true } }).catch((e) => console.error('notify failed:', e.message)),
  });
  const health = createHealthServer({ getStats: () => store.stats() });
  const port = await health.listen();
  console.log('Health check listening on :' + port);

  const shutdown = (sig) => { engine.stop(); try { store.flush(); } catch { /* ignore */ } health.close(); bot.stop(sig); };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));

  await bot.telegram.setMyCommands(COMMANDS.map(([command, description]) => ({ command, description }))).catch((e) => console.error('setMyCommands failed:', e.message));
  engine.start();
  bot.launch({ dropPendingUpdates: true }, () => console.log('SolanaPro multi-chain bot is running!')).catch((err) => { console.error('Startup error:', err); process.exit(1); });
}

if (require.main === module) main();

module.exports = { createBot, main, COMMANDS };
