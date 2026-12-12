'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const f = require('../src/format');

test('parseAmount handles suffixes and rejects junk', () => {
  assert.equal(f.parseAmount('0.5'), 0.5);
  assert.equal(f.parseAmount('2.5m'), 2_500_000);
  assert.equal(f.parseAmount('$250k'), 250_000);
  assert.equal(f.parseAmount('1,000'), 1000);
  assert.equal(f.parseAmount('abc'), null);
  assert.equal(f.parseAmount('-1'), null);
  assert.equal(f.parseAmount(''), null);
});
test('parseDuration / fmtDuration', () => {
  assert.equal(f.parseDuration('30m'), 1_800_000);
  assert.equal(f.parseDuration('2h'), 7_200_000);
  assert.equal(f.parseDuration('1d'), 86_400_000);
  assert.equal(f.parseDuration('0m'), null);
  assert.equal(f.parseDuration('soon'), null);
  assert.equal(f.fmtDuration(3_600_000), '1h');
  assert.equal(f.fmtDuration(300_000), '5m');
});
test('number formatting', () => {
  assert.equal(f.fmtUsd(1234567), '$1.23M');
  assert.equal(f.fmtUsd(12.345), '$12.35');
  assert.equal(f.fmtUsd(0.00001234), '$0.00001234');
  assert.equal(f.fmtUsd(null), 'n/a');
  assert.equal(f.fmtPct(5.5), '+5.50%');
  assert.equal(f.fmtPct(-2), '-2.00%');
  assert.equal(f.escapeHtml('<a&b>'), '&lt;a&amp;b&gt;');
  assert.equal(f.shortAddr('abcdefghijklmnop'), 'abcd…mnop');
});
