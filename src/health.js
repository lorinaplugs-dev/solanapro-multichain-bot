'use strict';

const http = require('node:http');

/** Tiny health-check server (Render / any cloud host). GET / or /health → 200 JSON. */
function createHealthServer({ port = Number(process.env.PORT) || 3000, getStats = () => ({}), startedAt = Date.now() } = {}) {
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (req.url === '/' || req.url.startsWith('/health')) {
        const body = JSON.stringify({ status: 'ok', service: 'solanapro-multichain-bot', uptimeSec: Math.round((Date.now() - startedAt) / 1000), ...getStats() });
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(req.method === 'HEAD' ? undefined : body);
      }
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end('{"error":"not found"}');
  });
  return {
    server,
    listen: () => new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '0.0.0.0', () => resolve(server.address().port)); }),
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

module.exports = { createHealthServer };
