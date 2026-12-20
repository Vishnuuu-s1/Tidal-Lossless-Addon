'use strict';

const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const handler = require('./api/index.js');

const types = {
  '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.json': 'application/json', '.html': 'text/html',
};
const asset = /^\/(?:player\.html|player\.css|app\.mjs|lossless\.mjs|config\.json|sdk\/(?:auth|player|event-producer)\/[A-Za-z0-9_.-]+\.js)$/;

async function serve(req, res) {
  const pathname = new URL(req.url, 'http://local.invalid').pathname;
  const file = pathname === '/player' ? '/player.html' : pathname;
  if (!asset.test(file) || !['HEAD', 'GET'].includes(req.method)) return handler(req, res);
  const body = await fs.readFile(path.join(__dirname, 'public', file));
  res.writeHead(200, {
    'Content-Type': types[path.extname(file)] + '; charset=utf-8',
    'Cache-Control': 'no-cache', 'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY',
  });
  res.end(body);
}

const server = http.createServer((req, res) => {
  serve(req, res).catch(() => {
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
    if (!res.writableEnded) res.end(JSON.stringify({ error: 'Could not serve this request.' }));
  });
});

const port = Number(process.env.PORT) || 3000;
server.listen(port, '0.0.0.0', () => console.log('SoundFean TIDAL ready on port', port));
