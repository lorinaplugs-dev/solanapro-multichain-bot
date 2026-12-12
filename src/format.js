'use strict';

function escapeHtml(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function shortAddr(a, head = 4, tail = 4) {
  const s = String(a || '');
  return s.length <= head + tail + 1 ? s : s.slice(0, head) + '…' + s.slice(-tail);
}

function isNum(v) { return typeof v === 'number' && Number.isFinite(v); }

function fmtCompact(v) {
  if (!isNum(v)) return 'n/a';
  const abs = Math.abs(v);
  if (abs >= 1e9) return (v / 1e9).toFixed(2) + 'B';
  if (abs >= 1e6) return (v / 1e6).toFixed(2) + 'M';
  if (abs >= 1e3) return (v / 1e3).toFixed(2) + 'K';
  return v.toFixed(2);
}

function fmtUsd(v) {
  if (!isNum(v)) return 'n/a';
  if (v === 0) return '$0';
  const abs = Math.abs(v);
  if (abs >= 1000) return '$' + fmtCompact(v);
  if (abs >= 1) return '$' + v.toFixed(2);
  const decimals = Math.min(12, Math.max(4, 3 - Math.floor(Math.log10(abs))));
  return '$' + v.toFixed(decimals);
}

function fmtPct(v) {
  if (!isNum(v)) return 'n/a';
  return (v > 0 ? '+' : '') + v.toFixed(2) + '%';
}

function pctIcon(v) { return !isNum(v) ? '⚪' : v >= 0 ? '🟢' : '🔴'; }

function fmtAmount(v, max = 6) {
  if (!isNum(v)) return 'n/a';
  if (v === 0) return '0';
  const abs = Math.abs(v);
  if (abs >= 1000) return fmtCompact(v);
  if (abs >= 1) return String(Number(v.toFixed(max)));
  return String(Number(v.toPrecision(4)));
}

/** Parse "0.5", "1.5k", "250K", "3m", "2b" into a number (null when invalid). */
function parseAmount(input) {
  const m = String(input ?? '').trim().replace(/[$,\s]/g, '').toLowerCase().match(/^(\d*\.?\d+(?:e-?\d+)?)([kmb])?$/);
  if (!m) return null;
  const mult = { k: 1e3, m: 1e6, b: 1e9 }[m[2]] || 1;
  const v = Number(m[1]) * mult;
  return Number.isFinite(v) ? v : null;
}

/** Parse "30s", "15m", "2h", "1d" into milliseconds (null when invalid). */
function parseDuration(input) {
  const m = String(input ?? '').trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*(s|m|h|d)$/);
  if (!m) return null;
  const unit = { s: 1e3, m: 6e4, h: 36e5, d: 864e5 }[m[2]];
  const ms = Math.round(Number(m[1]) * unit);
  return ms > 0 ? ms : null;
}

function fmtDuration(ms) {
  if (!isNum(ms)) return 'n/a';
  if (ms % 864e5 === 0) return ms / 864e5 + 'd';
  if (ms % 36e5 === 0) return ms / 36e5 + 'h';
  if (ms % 6e4 === 0) return ms / 6e4 + 'm';
  return Math.round(ms / 1e3) + 's';
}

module.exports = { escapeHtml, shortAddr, fmtCompact, fmtUsd, fmtPct, pctIcon, fmtAmount, parseAmount, parseDuration, fmtDuration, isNum };
