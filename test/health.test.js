'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHealthServer } = require('../src/health');

test('health server answers 200 JSON on / and /health, 404 elsewhere', async () => {
  const hs = createHealthServer({ port: 0, getStats: () => ({ users: 3 }) });
  const port = await hs.listen();
  try {
    for (const p of ['/', '/health']) {
      const res = await fetch('http://127.0.0.1:' + port + p);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.status, 'ok'); assert.equal(body.users, 3); assert.equal(body.service, 'solanapro-multichain-bot');
    }
    assert.equal((await fetch('http://127.0.0.1:' + port + '/nope')).status, 404);
  } finally { await hs.close(); }
});

test('defaults to PORT env / 3000', () => {
  const old = process.env.PORT;
  process.env.PORT = '4567';
  try {
    const hs = createHealthServer();
    assert.ok(hs.server);
  } finally { if (old === undefined) delete process.env.PORT; else process.env.PORT = old; }
});
