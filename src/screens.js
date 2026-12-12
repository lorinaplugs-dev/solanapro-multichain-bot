'use strict';

const { getNetwork, listNetworks, explorerAddressUrl, dexscreenerUrl, NETWORK_IDS } = require('./networks');
const { escapeHtml: h, shortAddr, fmtUsd, fmtPct, pctIcon, fmtAmount, fmtDuration, fmtCompact } = require('./format');

const MODE_BANNER = '🧪 <i>Simulated execution: quotes are live, but this build does not sign or broadcast on-chain transactions, so no funds move. Live broadcast needs a funded wallet + a reliable RPC.</i>';

const netLabel = (id) => { const n = getNetwork(id); return n.emoji + ' ' + n.name; };
const link = (label, url) => '<a href="' + h(url) + '">' + h(label) + '</a>';

function dashboardText({ networkId, wallet, balance, nativeUsd }) {
  const n = getNetwork(networkId);
  const lines = [
    '🚀 <b>SolanaPro</b> · multi-chain trading terminal',
    '',
    '🌐 Network: <b>' + netLabel(networkId) + '</b>',
  ];
  if (wallet) {
    lines.push('💼 Wallet: <code>' + h(wallet.address) + '</code>');
    const bal = balance == null ? 'unavailable (RPC)' : fmtAmount(balance, 5) + ' ' + n.native + (nativeUsd ? ' (≈ ' + fmtUsd(balance * nativeUsd) + ')' : '');
    lines.push('💰 Balance: <b>' + h(bal) + '</b>');
  } else {
    lines.push('💼 Wallet: <i>none yet, tap 💼 Wallet to generate or import one.</i>');
  }
  lines.push('', 'Supported: ' + listNetworks().map((x) => x.emoji + ' ' + x.name).join(' · '), '', 'Paste any token address to scan it instantly.', '', MODE_BANNER);
  return lines.join('\n');
}

function networkText(activeId) {
  return '🌐 <b>Select your network</b>\n\nActive: <b>' + netLabel(activeId) + '</b>\nYour wallet, positions, orders, watchlist and settings are kept separately per chain.\n🔷 Ethereum, 🔵 Base and 🟡 BSC share one EVM wallet.';
}

function networkSelectedText(networkId, { wallet, balance }) {
  const n = getNetwork(networkId);
  return '✅ <b>' + netLabel(networkId) + '</b> selected\n\n' +
    (wallet ? '💼 <code>' + h(wallet.address) + '</code>\n💰 ' + (balance == null ? 'balance unavailable' : fmtAmount(balance, 5) + ' ' + n.native) : '💼 No ' + (n.family === 'solana' ? 'Solana' : 'EVM') + ' wallet yet, open 💼 Wallet.') +
    '\n\nWhat would you like to do?';
}

function walletText({ wallets, balances, activeId }) {
  const lines = ['💼 <b>Wallets</b>', ''];
  const sol = wallets.solana; const evm = wallets.evm;
  lines.push('🟣 <b>Solana</b>' + (activeId === 'solana' ? ' (active)' : ''));
  lines.push(sol ? '<code>' + h(sol.address) + '</code>' : '<i>not set</i>');
  if (sol && balances) lines.push('Balance: ' + bal(balances.solana));
  lines.push('', '🔷🔵🟡 <b>EVM</b> (Ethereum · Base · BSC share this address)');
  lines.push(evm ? '<code>' + h(evm.address) + '</code>' : '<i>not set</i>');
  if (evm && balances) for (const id of ['ethereum', 'base', 'bsc']) lines.push(getNetwork(id).emoji + ' ' + getNetwork(id).name + ': ' + bal(balances[id]));
  lines.push('', '⚠️ Fund the address on the right chain before trading live. Keep private keys secret: anyone with the key controls the wallet.');
  return lines.join('\n');
}
function bal(b) { return b?.balance == null ? '<i>unavailable</i>' : '<b>' + fmtAmount(b.balance, 5) + ' ' + b.symbol + '</b>'; }

function generatedWalletText(w, family) {
  return '✅ <b>New ' + (family === 'solana' ? 'Solana' : 'EVM') + ' wallet created</b>\n\n📍 Address:\n<code>' + h(w.address) + '</code>\n\n🔑 Private key (save it now, this message is deleted soon):\n<code>' + h(w.secret) + '</code>\n\n⚠️ Never share this key. Anyone with it controls the funds.';
}

function exportWarningText(family) {
  return '🔑 <b>Export ' + (family === 'solana' ? 'Solana' : 'EVM') + ' private key</b>\n\n⚠️ Anyone who sees this key can take everything in the wallet. Make sure nobody is watching your screen. The key message is deleted automatically after 60 seconds.\n\nReveal it?';
}

function tokenCardText(t, { position } = {}) {
  const net = getNetwork(t.chain);
  const lines = [
    net.emoji + ' <b>$' + h(t.symbol) + '</b> · ' + h(t.name),
    '<code>' + h(t.address) + '</code>',
    'Network: ' + netLabel(t.chain) + (t.alsoOn?.length ? ' <i>(also on ' + t.alsoOn.map((c) => getNetwork(c).name).join(', ') + ')</i>' : ''),
    '',
    '💵 Price: <b>' + fmtUsd(t.priceUsd) + '</b>  ' + pctIcon(t.change24h) + ' 24h ' + fmtPct(t.change24h),
    '⏱ 5m ' + fmtPct(t.change5m) + ' · 1h ' + fmtPct(t.change1h) + ' · 6h ' + fmtPct(t.change6h),
    '📈 MCap: <b>' + fmtUsd(t.marketCap) + '</b> · 💧 Liq: <b>' + fmtUsd(t.liquidityUsd) + '</b>',
    '📊 Vol 24h: <b>' + fmtUsd(t.volume24h) + '</b>' + (t.buys24h != null ? ' · 🟢 ' + t.buys24h + ' buys / 🔴 ' + t.sells24h + ' sells' : ''),
    '🏦 DEX: ' + h(t.dex || 'n/a') + (t.quoteSymbol ? ' (' + h(t.quoteSymbol) + ' pair)' : ''),
    '🔗 ' + link(net.explorer.replace('https://', ''), t.explorerUrl) + ' · ' + link('DexScreener', t.pairUrl || dexscreenerUrl(t.chain, t.pairAddress || t.address)),
  ];
  if ((t.liquidityUsd ?? 0) < 5000) lines.push('', '⚠️ <b>Very low liquidity</b>: high risk of heavy slippage or an exit you cannot make.');
  if (position) lines.push('', '📦 You hold <b>' + fmtAmount(position.tokens) + '</b> $' + h(t.symbol) + ' (cost ' + fmtUsd(position.costUsd) + ')');
  return lines.join('\n');
}

function buyPreviewText({ token, quote, settings }) {
  const n = getNetwork(token.chain);
  return [
    '🟢 <b>Buy preview</b> · $' + h(token.symbol) + ' on ' + netLabel(token.chain),
    '',
    'Spend: <b>' + fmtAmount(quote.amountNative) + ' ' + n.native + '</b> (≈ ' + fmtUsd(quote.valueUsd) + ')',
    'Receive ≈ <b>' + fmtAmount(quote.tokensOut) + ' $' + h(token.symbol) + '</b>',
    'Min receive: ' + fmtAmount(quote.minTokensOut) + ' · Slippage: ' + settings.slippage + '%',
    'Price: ' + fmtUsd(token.priceUsd) + (quote.priceImpactPct != null ? ' · Impact: ' + quote.priceImpactPct.toFixed(2) + '%' : ''),
    'Quote source: ' + (quote.source === 'jupiter' ? 'Jupiter' : 'DexScreener price'),
    'Speed: ' + settings.priority + ' (' + n.priority[settings.priority] + ')' + ' · MEV protect: ' + (settings.mev ? 'on' : 'off'),
    '', MODE_BANNER,
  ].join('\n');
}

function sellPreviewText({ position, quote, pct, settings }) {
  const n = getNetwork(position.chain);
  const pnl = quote.valueUsd - position.costUsd * (pct / 100);
  return [
    '🔴 <b>Sell preview</b> · $' + h(position.symbol) + ' on ' + netLabel(position.chain),
    '',
    'Sell: <b>' + pct + '%</b> (' + fmtAmount(quote.tokens) + ' $' + h(position.symbol) + ')',
    'Receive ≈ <b>' + fmtAmount(quote.nativeOut) + ' ' + n.native + '</b> (≈ ' + fmtUsd(quote.valueUsd) + ')',
    'Min receive: ' + fmtAmount(quote.minNativeOut) + ' · Slippage: ' + settings.slippage + '%',
    'Est. PnL on this sale: ' + pctIcon(pnl) + ' ' + (pnl >= 0 ? '+' : '-') + fmtUsd(Math.abs(pnl)),
    'Quote source: ' + (quote.source === 'jupiter' ? 'Jupiter' : 'DexScreener price'),
    '', MODE_BANNER,
  ].join('\n');
}

function buyDoneText({ token, quote, position }) {
  const n = getNetwork(token.chain);
  return '✅ <b>Bought $' + h(token.symbol) + '</b> (simulated)\n\nSpent ' + fmtAmount(quote.amountNative) + ' ' + n.native + ' → ' + fmtAmount(quote.tokensOut) + ' $' + h(token.symbol) +
    '\nPosition: ' + fmtAmount(position.tokens) + ' tokens · avg entry ' + fmtUsd(position.entryPriceUsd) + '\n\nTracked under 📊 Positions. No on-chain transaction was sent.';
}

function sellDoneText({ position, remaining, trade, closed }) {
  const n = getNetwork(position.chain);
  return '✅ <b>Sold ' + trade.pct.toFixed(0) + '% of $' + h(position.symbol) + '</b> (simulated)\n\nReceived ' + fmtAmount(trade.native) + ' ' + n.native + ' (≈ ' + fmtUsd(trade.usd) + ')\nRealized PnL: ' + pctIcon(trade.pnlUsd) + ' ' + (trade.pnlUsd >= 0 ? '+' : '-') + fmtUsd(Math.abs(trade.pnlUsd)) +
    (closed ? '\n\n🔒 Position closed.' : '\n\nRemaining: ' + fmtAmount(remaining ? remaining.tokens : 0) + ' tokens');
}

function positionsText(networkId, data, { sellMode = false } = {}) {
  const n = getNetwork(networkId);
  const lines = [(sellMode ? '🔴 <b>Sell</b> · choose a position' : '📊 <b>Positions</b>') + ' · ' + netLabel(networkId), ''];
  if (!data.rows.length) {
    lines.push('<i>No open positions on ' + h(n.name) + '. Paste a token address or use 🔥 Trending to find one.</i>');
    return lines.join('\n');
  }
  data.rows.forEach((r, i) => {
    const p = r.position;
    lines.push((i + 1) + '. ' + pctIcon(r.pnlPct) + ' <b>$' + h(p.symbol) + '</b> · ' + fmtAmount(p.tokens) + ' tokens');
    lines.push('    Cost ' + fmtUsd(p.costUsd) + ' → Value ' + fmtUsd(r.valueUsd) + ' · <b>' + fmtPct(r.pnlPct) + '</b>' + (r.pnlUsd != null ? ' (' + (r.pnlUsd >= 0 ? '+' : '-') + fmtUsd(Math.abs(r.pnlUsd)) + ')' : ''));
  });
  const t = data.totals;
  lines.push('', 'Total: cost ' + fmtUsd(t.costUsd) + ' → ' + fmtUsd(t.valueUsd) + ' · ' + pctIcon(t.pnlUsd) + ' <b>' + fmtPct(t.pnlPct) + '</b>', '', '<i>Prices: DexScreener · simulated fills.</i>');
  return lines.join('\n');
}

function positionText(row) {
  const p = row.position; const n = getNetwork(p.chain);
  return [
    pctIcon(row.pnlPct) + ' <b>$' + h(p.symbol) + '</b> · ' + netLabel(p.chain),
    '<code>' + h(p.token) + '</code>',
    '',
    'Holding: <b>' + fmtAmount(p.tokens) + '</b>',
    'Avg entry: ' + fmtUsd(p.entryPriceUsd) + ' · Now: ' + fmtUsd(row.priceUsd),
    'Cost: ' + fmtUsd(p.costUsd) + ' (' + fmtAmount(p.costNative) + ' ' + n.native + ')',
    'Value: ' + fmtUsd(row.valueUsd) + (row.valueNative != null ? ' (' + fmtAmount(row.valueNative) + ' ' + n.native + ')' : ''),
    'PnL: <b>' + fmtPct(row.pnlPct) + '</b>' + (row.pnlUsd != null ? ' (' + (row.pnlUsd >= 0 ? '+' : '-') + fmtUsd(Math.abs(row.pnlUsd)) + ')' : ''),
    p.realizedUsd ? 'Realized: ' + (p.realizedUsd >= 0 ? '+' : '-') + fmtUsd(Math.abs(p.realizedUsd)) : '',
  ].filter((l) => l !== '').join('\n');
}

function limitText(networkId, orders) {
  const n = getNetwork(networkId);
  const lines = ['⏳ <b>Limit Orders</b> · ' + netLabel(networkId), ''];
  if (!orders.length) lines.push('<i>No active limit orders on ' + h(n.name) + '.</i>');
  for (const o of orders) lines.push(describeLimit(o, n));
  lines.push('', '🟢 Buy triggers when the value falls to/below your target; 🔴 Sell triggers when it rises to/above it. Checked every 30s. Fills are simulated.');
  return lines.join('\n');
}
function describeLimit(o, n) {
  const target = o.kind === 'mcap' ? 'MCap ' + fmtUsd(o.target) : 'Price ' + fmtUsd(o.target);
  const size = o.side === 'buy' ? fmtAmount(o.amount) + ' ' + n.native : o.amount + '% of position';
  return '#' + o.id + ' ' + (o.side === 'buy' ? '🟢 Buy' : '🔴 Sell') + ' <b>$' + h(o.symbol) + '</b> @ ' + target + ' · ' + size;
}

function dcaText(networkId, orders) {
  const n = getNetwork(networkId);
  const lines = ['🔄 <b>DCA Orders</b> · ' + netLabel(networkId), ''];
  if (!orders.length) lines.push('<i>No active DCA orders on ' + h(n.name) + '.</i>');
  for (const d of orders) {
    lines.push('#' + d.id + ' <b>$' + h(d.symbol) + '</b> · ' + fmtAmount(d.amount) + ' ' + n.native + ' every ' + fmtDuration(d.intervalMs) + ' · ' + d.executed + '/' + d.count + ' done');
  }
  lines.push('', 'The first buy runs within ~30s of creating the order. Fills are simulated.');
  return lines.join('\n');
}

function copyText(networkId, targets) {
  const n = getNetwork(networkId);
  const lines = ['🎯 <b>Copy Trade</b> · ' + netLabel(networkId), ''];
  if (!targets.length) lines.push('<i>No wallets tracked on ' + h(n.name) + '.</i>');
  targets.forEach((t, i) => {
    lines.push((i + 1) + '. ' + (t.enabled ? '🟢' : '⚪') + ' ' + h(t.label || shortAddr(t.address)) + ' · ' + link(shortAddr(t.address), explorerAddressUrl(networkId, t.address)));
    lines.push('    Copy size: ' + fmtAmount(t.amount) + ' ' + n.native + ' per trade');
  });
  lines.push('', n.family === 'solana' ? 'Add Solana (base58) wallet addresses.' : 'Add EVM (0x…) wallet addresses.',
    '<i>Targets are saved per chain with on/off switches and a per-trade size. Automatic mirroring of their swaps is not active in this build (wallet-activity feed not connected).</i>');
  return lines.join('\n');
}

function watchlistText(networkId, rows) {
  const lines = ['⭐ <b>Watchlist</b> · ' + netLabel(networkId), ''];
  if (!rows.length) lines.push('<i>Nothing watched on ' + h(getNetwork(networkId).name) + '. Add a token address or tap ⭐ Watch on any token card.</i>');
  rows.forEach(({ item, token }, i) => {
    lines.push((i + 1) + '. <b>$' + h(item.symbol) + '</b> · ' + (token ? fmtUsd(token.priceUsd) + ' ' + pctIcon(token.change24h) + ' ' + fmtPct(token.change24h) + ' · MC ' + fmtUsd(token.marketCap) : '<i>price unavailable</i>'));
  });
  return lines.join('\n');
}

function trendingText(networkId, tokens) {
  const lines = ['🔥 <b>Trending</b> · ' + netLabel(networkId), ''];
  if (!tokens.length) lines.push('<i>No trending data right now. Try again in a moment.</i>');
  tokens.forEach((t, i) => {
    lines.push((i + 1) + '. <b>$' + h(t.symbol) + '</b> ' + fmtUsd(t.priceUsd) + ' ' + pctIcon(t.change24h) + ' ' + fmtPct(t.change24h));
    lines.push('    MC ' + fmtUsd(t.marketCap) + ' · Liq ' + fmtUsd(t.liquidityUsd) + ' · Vol ' + fmtUsd(t.volume24h));
  });
  lines.push('', 'Tap a token to analyze or trade. Source: DexScreener.');
  return lines.join('\n');
}

function settingsText(networkId, s) {
  const n = getNetwork(networkId);
  return [
    '⚙️ <b>Settings</b> · ' + netLabel(networkId),
    '',
    '📉 Slippage: <b>' + s.slippage + '%</b>',
    '⛽ ' + (n.family === 'solana' ? 'Priority fee' : 'Gas') + ': <b>' + s.priority + '</b> (' + h(n.priority[s.priority]) + ')',
    '🤖 Auto-buy on pasted address: <b>' + (s.autoBuy ? 'ON' : 'OFF') + '</b> (buys ' + n.buyPresets[0] + ' ' + n.native + ' instantly)',
    '🛡 MEV protection: <b>' + (s.mev ? 'ON' : 'OFF') + '</b>',
    '',
    'Settings are saved separately for each network.',
  ].join('\n');
}

const HELP_TEXT = [
  '❓ <b>Help</b>',
  '',
  '• Paste any Solana or EVM token address to scan it',
  '• 🌐 Select Network: Solana, Ethereum, Base or BSC',
  '• 💼 Wallet: generate / import / export per chain family',
  '• 🟢 Buy / 🔴 Sell with live quotes and slippage',
  '• ⏳ Limit Orders and 🔄 DCA are checked every 30s',
  '• ⭐ Watchlist, 🔥 Trending, 🎯 Copy Trade targets',
  '',
  'Commands: /start /menu /wallet /buy /sell /positions /limit /dca /copy /watchlist /trending /network /settings /help',
  '',
  MODE_BANNER,
].join('\n');

module.exports = {
  MODE_BANNER, HELP_TEXT, netLabel, dashboardText, networkText, networkSelectedText, walletText, generatedWalletText, exportWarningText,
  tokenCardText, buyPreviewText, sellPreviewText, buyDoneText, sellDoneText, positionsText, positionText, limitText, describeLimit,
  dcaText, copyText, watchlistText, trendingText, settingsText, fmtCompact, NETWORK_IDS,
};
