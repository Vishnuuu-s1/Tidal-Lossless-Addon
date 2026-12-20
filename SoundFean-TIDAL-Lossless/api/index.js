'use strict';

const { timingSafeEqual } = require('node:crypto');
const { version } = require('../package.json');
const { createClient, credentialsConfigured, env, RequestError } = require('../lib/tidal');
const { search, stream, mapTrack } = require('../lib/music');

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Accept, Content-Type, X-Addon-Key');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  return res.end(body === undefined ? undefined : JSON.stringify(body));
}

// A host can rewrite the public URL to /api while keeping the original
// path and query in request metadata. Read both from the same candidates.
function requestUrls(req) {
  const urls = [];
  for (const value of [
    req.url,
    req.originalUrl,
    req.headers?.['x-vercel-original-path'],
    req.headers?.['x-original-uri'],
    req.headers?.['x-forwarded-uri'],
    req.headers?.['x-rewrite-url'],
  ]) {
    if (typeof value !== 'string' || !value.startsWith('/')) continue;
    try {
      urls.push(new URL(value, 'https://local.invalid'));
    } catch {
      // Ignore malformed paths.
    }
  }
  return urls;
}

function param(req, urls, name) {
  if (typeof req.query?.[name] === 'string') return req.query[name];
  for (const url of urls) {
    const value = url.searchParams.get(name);
    if (value !== null) return value;
  }
  return '';
}

function route(req, urls = requestUrls(req)) {
  const paths = urls.map(url => url.pathname);
  const rewritten = param(req, urls, 'addonPath');
  if (rewritten) paths.push('/' + rewritten);

  for (const path of paths) {
    const relative = path.replace(/^\/(?:api\/)?(?:tidal\/)?(?:api\/)?/, '')
      .replace(/\/+$/, '');
    if (relative === 'health') return { action: 'health' };

    // Direct routes and keyless /a/... routes must take precedence over
    // /a/<key> so that "search" is never parsed as a manifest key.
    const direct = relative.match(/^(?:a\/)?(manifest\.json|search|stream\/([0-9]{1,19}))$/);
    if (direct) {
      if (direct[2]) return { action: 'stream', id: direct[2] };
      return { action: direct[1] === 'search' ? 'search' : 'manifest' };
    }

    const keyed = relative.match(/^a\/([^/]+)(?:\/(manifest\.json|search|stream\/([0-9]{1,19})))?$/);
    if (!keyed) continue;
    try {
      return {
        action: keyed[3] ? 'stream' : keyed[2] === 'search' ? 'search' : 'manifest',
        key: decodeURIComponent(keyed[1]),
        id: keyed[3] || '',
      };
    } catch {
      // Ignore malformed URL encoding.
    }
  }
  return {};
}

function validKey(given, expected) {
  if (typeof given !== 'string' || !given || !expected) return false;
  const a = Buffer.from(given), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function manifest() {
  return {
    id: 'in.soundfean.tidal.heisenberg',
    name: 'TIDAL [Heisenberg]',
    version, resources: ['search', 'stream'], allowDownloads: 0,
    playback: 'tidal-sdk', playerUrl: '/player.html',
    settings: [{
      key: 'quality', default: 'HI_RES_LOSSLESS',
      options: [{ value: 'HI_RES_LOSSLESS' }, { value: 'LOSSLESS' }],
    }],
  };
}

function createHandler(get = createClient()) {
  return async function handler(req, res) {
    if (req.method === 'OPTIONS') return send(res, 204);
    if (!['HEAD', 'GET'].includes(req.method)) return send(res, 405, { error: 'Method not allowed.' });
    const urls = requestUrls(req);
    const read = name => param(req, urls, name).trim();
    const matched = route(req, urls);
    const action = matched.action || read('action');
    const key = env('TIDAL_ACCESS_KEY');
    if (action === 'health' || (!action && urls[0]?.pathname === '/')) {
      return send(res, 200, {
        status: 'online', version, configured: Boolean(key) && credentialsConfigured(),
        protected: Boolean(key), searchConfigured: credentialsConfigured(),
        webPlayerConfigured: Boolean(env('TIDAL_CLIENT_ID')), playback: 'tidal-sdk',
        playerUrl: '/player.html',
      });
    }
    if (!['manifest', 'stream', 'search'].includes(action)) return send(res, 404, { error: 'Unknown endpoint.' });
    if (!key) return send(res, 503, { error: 'Configure TIDAL_ACCESS_KEY on the server.' });
    if (!validKey(matched.key || req.headers?.['x-addon-key'] || read('key'), key)) {
      return send(res, 401, { code: 'ADDON_KEY', error: 'Enter the correct add-on key.' });
    }
    if (action === 'manifest') {
      return send(res, 200, manifest());
    }
    if (req.method === 'HEAD') return send(res, 405);
    try {
      if (action === 'search') {
        const query = read('q') || read('query');
        if (!query || query.length > 256) return send(res, 400, { error: 'Search must contain 1–256 characters.' });
        const limit = Math.min(20, Math.max(1, parseInt(read('limit'), 10) || 12));
        return send(res, 200, { tracks: await search(get, query, limit) });
      }
      const id = matched.id || read('id');
      const quality = read('quality').toUpperCase() || 'HI_RES_LOSSLESS';
      const descriptor = await stream(get, id, quality);
      return send(res, 200, descriptor);
    } catch (error) {
      if (error instanceof RequestError) {
        return send(res, error.status, { code: error.code, error: error.message });
      }
      return send(res, 500, { error: 'TIDAL add-on error.' });
    }
  };
}

module.exports = createHandler();
module.exports._test = { validKey, route, manifest, mapTrack, createHandler };
