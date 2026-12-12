'use strict';

const { Markup } = require('telegraf');
const { getNetwork, listNetworks, PRIORITY_LEVELS } = require('./networks');
const { fmtAmount, fmtPct, fmtUsd, shortAddr, fmtDuration } = require('./format');

const btn = Markup.button.callback;
const kb = (rows) => Markup.inlineKeyboard(rows.filter((r) => r.length));
const dashBtn = () => btn('⬅️ Dashboard', 'home');

/** Callback-safe token reference: "<netcode>:<address>" (e.g. "base:0xabc…"). */
const tokenRef = (chain, address) => getNetwork(chain).code + ':' + address;
function parseRef(ref) {
  const i = String(ref).indexOf(':');
  if (i < 1) return null;
  const code = ref.slice(0, i);
  const net = listNetworks().find((n) => n.code === code);
  return net ? { chain: net.id, address: ref.slice(i + 1) } : null;
}

function dashboardKeyboard() {
  return kb([
    [btn('🟢 Buy', 'buy'), btn('🔴 Sell', 'sell')],
    [btn('📊 Positions', 'pos'), btn('⏳ Limit Orders', 'lim'), btn('🔄 DCA Orders', 'dca')],
    [btn('🎯 Copy Trade', 'cp'), btn('⭐ Watchlist', 'wl')],
    [btn('🔥 Trending', 'tr'), btn('💼 Wallet', 'wal')],
    [btn('🌐 Select Network', 'nets'), btn('⚙️ Settings', 'set')],
    [btn('↻ Refresh', 'refresh')],
  ]);
}

function networkKeyboard(activeId) {
  const b = (n) => btn((n.id === activeId ? '✅ ' : '') + n.emoji + ' ' + (n.id === 'bsc' ? 'BSC' : n.name), 'net:' + n.id);
  const [sol, eth, base, bsc] = listNetworks();
  return kb([[b(sol), b(eth)], [b(base), b(bsc)], [dashBtn()]]);
}

function networkSelectedKeyboard() {
  return kb([
    [btn('🟢 Buy', 'buy'), btn('🔴 Sell', 'sell')],
    [btn('💼 Wallet', 'wal'), btn('📊 Positions', 'pos')],
    [btn('🔥 Trending', 'tr'), btn('🌐 Switch Network', 'nets')],
    [dashBtn()],
  ]);
}

function walletKeyboard({ solana, evm }) {
  const rows = [[btn('💰 View Balances', 'wal:bal')]];
  rows.push([btn(solana ? '🟣 Replace SOL (new)' : '🟣 Generate SOL', 'wal:gen:solana'), btn('🟣 Import SOL Key', 'wal:imp:solana')]);
  if (solana) rows.push([btn('🔑 Export SOL Key', 'wal:exp:solana'), btn('♻️ Reset SOL', 'wal:rst:solana')]);
  rows.push([btn(evm ? '🔷 Replace EVM (new)' : '🔷 Generate EVM', 'wal:gen:evm'), btn('🔷 Import EVM Key', 'wal:imp:evm')]);
  if (evm) rows.push([btn('🔑 Export EVM Key', 'wal:exp:evm'), btn('♻️ Reset EVM', 'wal:rst:evm')]);
  rows.push([dashBtn()]);
  return kb(rows);
}

const confirmKeyboard = (yes, no = 'wal', yesLabel = '✅ Confirm', noLabel = '❌ Cancel') => kb([[btn(yesLabel, yes), btn(noLabel, no)]]);

function tokenKeyboard(token, { positionId = null, watched = false } = {}) {
  const net = getNetwork(token.chain);
  const ref = tokenRef(token.chain, token.address);
  const rows = [];
  const presets = net.buyPresets.map((a) => btn('Buy ' + a + ' ' + net.native, 'b:' + a + ':' + ref));
  rows.push(presets.slice(0, 3), presets.slice(3));
  rows.push([btn('✍️ Buy X ' + net.native, 'bx:' + ref)]);
  if (positionId) rows.push([25, 50, 100].map((p) => btn('Sell ' + p + '%', 's:' + p + ':' + positionId)));
  rows.push([
    btn(watched ? '⭐ Watching' : '⭐ Watch', 'wl:a:' + ref),
    btn('⏳ Limit', 'lim:newt:' + ref),
    btn('🔄 DCA', 'dca:newt:' + ref),
  ]);
  rows.push([btn('↻ Refresh', 'tok:' + ref), dashBtn()]);
  return kb(rows);
}

const previewKeyboard = () => kb([[btn('✅ Confirm', 'cf'), btn('❌ Cancel', 'cx')]]);

function positionsKeyboard(rows, { sellMode = false } = {}) {
  const out = rows.map((r) => [btn((r.pnlPct == null ? '⚪' : r.pnlPct >= 0 ? '🟢' : '🔴') + ' $' + r.position.symbol + ' ' + fmtPct(r.pnlPct), 'p:' + r.position.id)]);
  out.push([btn('↻ Refresh', sellMode ? 'sell' : 'pos'), dashBtn()]);
  return kb(out);
}

function positionKeyboard(position) {
  const ref = tokenRef(position.chain, position.token);
  return kb([
    [25, 50, 100].map((p) => btn('Sell ' + p + '%', 's:' + p + ':' + position.id)),
    [btn('🟢 Buy more', 'tok:' + ref), btn('↻ Refresh', 'p:' + position.id)],
    [btn('📊 Positions', 'pos'), dashBtn()],
  ]);
}

function limitKeyboard(orders) {
  const rows = orders.map((o) => [btn('❌ Cancel #' + o.id + ' ' + (o.side === 'buy' ? '🟢' : '🔴') + ' $' + o.symbol, 'lim:x:' + o.id)]);
  rows.push([btn('➕ New Limit Order', 'lim:new')]);
  rows.push([btn('↻ Refresh', 'lim'), dashBtn()]);
  return kb(rows);
}

function dcaKeyboard(orders) {
  const rows = orders.map((d) => [btn('❌ Cancel #' + d.id + ' $' + d.symbol, 'dca:x:' + d.id)]);
  rows.push([btn('➕ New DCA Order', 'dca:new')]);
  rows.push([btn('↻ Refresh', 'dca'), dashBtn()]);
  return kb(rows);
}

function copyKeyboard(targets) {
  const rows = targets.map((t) => [
    btn((t.enabled ? '🟢 ON ' : '⚪ OFF ') + (t.label || shortAddr(t.address)), 'cp:t:' + t.id),
    btn('🗑 Remove', 'cp:x:' + t.id),
  ]);
  rows.push([btn('➕ Add Wallet', 'cp:add')]);
  rows.push([btn('↻ Refresh', 'cp'), dashBtn()]);
  return kb(rows);
}

function watchlistKeyboard(items) {
  const rows = items.map((w) => [
    btn('🔍 $' + w.symbol, 'tok:' + tokenRef(w.chain, w.token)),
    btn('🗑', 'wl:x:' + w.id),
  ]);
  rows.push([btn('➕ Add Token', 'wl:add')]);
  if (items.length) rows.push([btn('🧹 Clear All', 'wl:clear')]);
  rows.push([btn('↻ Refresh', 'wl'), dashBtn()]);
  return kb(rows);
}

function trendingKeyboard(tokens) {
  const rows = [];
  for (let i = 0; i < tokens.length; i += 2) {
    rows.push(tokens.slice(i, i + 2).map((t, j) => btn((i + j + 1) + '. $' + t.symbol, 'tok:' + tokenRef(t.chain, t.address))));
  }
  rows.push([btn('↻ Refresh', 'tr'), btn('🌐 Network', 'nets')]);
  rows.push([dashBtn()]);
  return kb(rows);
}

function settingsKeyboard(chain, s) {
  const net = getNetwork(chain);
  const slip = [1, 3, 5, 10, 15].map((v) => btn((s.slippage === v ? '✅ ' : '') + v + '%', 'set:slip:' + v));
  return kb([
    slip,
    [btn('✍️ Custom slippage' + ([1, 3, 5, 10, 15].includes(s.slippage) ? '' : ' (' + s.slippage + '%)'), 'set:slipx')],
    PRIORITY_LEVELS.map((p) => btn((s.priority === p ? '✅ ' : '') + p[0].toUpperCase() + p.slice(1), 'set:pri:' + p)),
    [btn('🤖 Auto-buy: ' + (s.autoBuy ? 'ON ✅' : 'OFF'), 'set:auto'), btn('🛡 MEV protect: ' + (s.mev ? 'ON ✅' : 'OFF'), 'set:mev')],
    [btn(net.emoji + ' ' + net.name + ' • Switch', 'nets'), btn('💼 Wallet', 'wal')],
    [dashBtn()],
  ]);
}

const cancelFlowKeyboard = (back = 'home') => kb([[btn('✖️ Cancel', 'flow:cancel:' + back)]]);
const backKeyboard = (back = 'home', label = '⬅️ Back') => kb([[btn(label, back)]]);

function limitSideKeyboard() {
  return kb([[btn('🟢 Limit Buy (≤ target)', 'lim:side:b'), btn('🔴 Limit Sell (≥ target)', 'lim:side:s')], [btn('✖️ Cancel', 'flow:cancel:lim')]]);
}
function limitKindKeyboard() {
  return kb([[btn('💵 Price (USD)', 'lim:kind:p'), btn('📈 Market Cap', 'lim:kind:m')], [btn('✖️ Cancel', 'flow:cancel:lim')]]);
}
function dcaIntervalKeyboard() {
  const opts = [5 * 6e4, 15 * 6e4, 36e5, 4 * 36e5, 12 * 36e5, 864e5];
  const b = opts.map((ms) => btn(fmtDuration(ms), 'dca:int:' + ms));
  return kb([b.slice(0, 3), b.slice(3), [btn('✖️ Cancel', 'flow:cancel:dca')]]);
}

module.exports = {
  tokenRef, parseRef, dashboardKeyboard, networkKeyboard, networkSelectedKeyboard, walletKeyboard, confirmKeyboard,
  tokenKeyboard, previewKeyboard, positionsKeyboard, positionKeyboard, limitKeyboard, dcaKeyboard, copyKeyboard,
  watchlistKeyboard, trendingKeyboard, settingsKeyboard, cancelFlowKeyboard, backKeyboard, limitSideKeyboard,
  limitKindKeyboard, dcaIntervalKeyboard, fmtAmount, fmtUsd,
};
