'use strict';

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createHandler } = require('../api')._test;

const localFetch = global.fetch;
let origin, handler, upstream;
const server = http.createServer((req, res) => handler(req, res));
before(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = 'http://127.0.0.1:' + server.address().port;
});
after(() => new Promise(resolve => server.close(resolve)));

beforeEach(t => {
  for (const name of Object.keys(process.env)) if (name.startsWith('TIDAL_')) delete process.env[name];
  process.env.TIDAL_ACCESS_KEY = 'test-addon-key';
  process.env.TIDAL_ACCESS_TOKEN = 'test-user-token';
  handler = createHandler();
  upstream = t.mock.method(global, 'fetch', async () => { throw new Error('Unexpected upstream call'); });
});
async function call(path, status = 200, headers = { 'X-Addon-Key': 'test-addon-key' }) {
  const response = await localFetch(origin + path, { headers });
  const raw = await response.text();
  assert.equal(response.status, status, path + ' ' + raw);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.doesNotMatch(raw, /test-addon-key|test-user-token|fake-refresh|new-token|hidden-data|private-secret/);
  return JSON.parse(raw);
}
const song = { type: 'tracks', id: '123', attributes: {
  title: 'Title', duration: 'PT3M09S', mediaTags: ['HIRES_LOSSLESS'],
}, relationships: {
  artists: { data: [{ id: '2', type: 'artists' }] },
  albums: { data: [{ id: '3', type: 'albums' }] },
} };
function catalogue() {
  return Response.json({ data: [{ type: 'searchResults', relationships: { tracks: { data: [
    null, { id: '123', type: 'tracks' }, { id: '123', type: 'tracks' },
  ] } } }], included: [
    song, { type: 'artists', id: '2', attributes: { name: 'Artist' } },
    { type: 'albums', id: '3', attributes: { title: 'Album' },
      relationships: { coverArt: { data: { type: 'artworks', id: '4' } } } },
    { type: 'artworks', id: '4', attributes: { files: [{ href: 'https://img.example/cover.jpg' }] } },
  ] });
}
function manifest(overrides) {
  return Response.json({ data: { type: 'trackManifests', id: '123', attributes: {
    trackPresentation: 'FULL', formats: ['FLAC_HIRES'], uri: 'data:application/dash+xml;base64,hidden-data',
    drmData: { example: 'hidden-data' }, ...overrides,
  } } });
}

test('health checks require no key, private routes require the configured key', async () => {
  assert.equal((await call('/health', 200, {})).configured, true);
  await call('/a/manifest.json', 401, {});
  await call('/tidal/a/bad/search?q=song', 401, {});
  const result = await call('/tidal/a/test-addon-key/manifest.json', 200, {});
  assert.equal(result.settings[0].default, 'HI_RES_LOSSLESS');
  assert.equal(result.allowDownloads, 0);
  delete process.env.TIDAL_ACCESS_KEY;
  await call('/a/search?q=song', 503);
  assert.equal(upstream.mock.callCount(), 0);
});

test('uses v2 filter and maps linked albums, cover art, duration and catalogue tags', async () => {
  process.env.TIDAL_COUNTRY_CODE = 'de';
  upstream.mock.mockImplementation(async () => catalogue());
  const query = 'ಸಂಗೀತ + A&B';
  const { tracks } = await call('/api', 200, { 'x-forwarded-uri':
    '/tidal/a/test-addon-key/search?query=' + encodeURIComponent(query) });
  assert.equal(tracks.length, 1);
  const [track] = tracks;
  assert.equal(track.duration, 189);
  assert.equal(track.artist, 'Artist');
  assert.equal(track.album, 'Album');
  assert.equal(track.artworkURL, 'https://img.example/cover.jpg');
  assert.equal(track.audioQuality, 'HI_RES_LOSSLESS');
  assert.equal(track.format, '');
  const [url, opts] = upstream.mock.calls[0].arguments;
  assert.equal(url.origin, 'https://openapi.tidal.com');
  assert.equal(url.pathname, '/v2/searchResults');
  assert.equal(url.searchParams.get('filter[query]'), query);
  assert.equal(url.searchParams.get('countryCode'), 'DE');
  assert.equal(opts.headers.Authorization, 'Bearer test-user-token');
  assert.equal(opts.redirect, 'error');
});

test('retries only the basic include when the extended search fields are rejected', async () => {
  upstream.mock.mockImplementation(async url => url.searchParams.get('include') === 'tracks' ?
    catalogue() : Response.json({}, { status: 400 }));
  await call('/a/search?q=title');
  assert.equal(upstream.mock.callCount(), 2);
});

test('empty results stay empty and malformed search documents produce an upstream error', async () => {
  upstream.mock.mockImplementation(async () => Response.json({ data: [{ relationships: { tracks: { data: [] } } }] }));
  assert.deepEqual(await call('/search?q=test'), { tracks: [] });
  upstream.mock.mockImplementation(async () => Response.json({ message: 'hidden-data' }));
  await call('/a/search?q=hi', 502);
});

test('rejects invalid input and lossy quality requests without upstream calls', async () => {
  await call('/a/search?q=%20', 400);
  await call('/api?action=stream&id=abc', 400);
  await call('/a/stream/123?quality=HIGH', 400);
  await call('/missing', 404);
  assert.equal(upstream.mock.callCount(), 0);
});

test('requests FLAC playback with all required v2 parameters, never sends raw credentials or media', async () => {
  upstream.mock.mockImplementation(async () => manifest());
  const info = await call('/api?addonPath=tidal%2Fa%2Fstream%2F123');
  const [url] = upstream.mock.calls[0].arguments;
  assert.equal(url.pathname, '/v2/trackManifests/123');
  assert.deepEqual(url.searchParams.getAll('formats'), ['FLAC_HIRES', 'FLAC']);
  for (const [name, value] of Object.entries({ adaptive: 'false', manifestType: 'MPEG_DASH',
    usage: 'PLAYBACK', uriScheme: 'DATA' })) assert.equal(url.searchParams.get(name), value);
  assert.equal(info.codec, 'flac');
  assert.equal(info.quality, 'HI_RES_LOSSLESS');
  assert.equal(info.mediaProduct.productId, '123');
  assert.equal(info.playback, 'tidal-sdk');
  assert.equal(info.url, undefined);
});

test('reports actual FLAC when Hi-Res is unavailable and supports a lossless-only request', async () => {
  upstream.mock.mockImplementation(async () => manifest({ formats: ['FLAC'] }));
  assert.equal((await call('/a/stream/123')).quality, 'LOSSLESS');
  await call('/a/stream/123?quality=lossless');
  assert.deepEqual(upstream.mock.calls[1].arguments[0].searchParams.getAll('formats'), ['FLAC']);
});

test('previews, compressed and malformed manifests are never returned as lossless', async () => {
  for (const [response, expected] of [
    [{ trackPresentation: 'PREVIEW', previewReason: 'FULL_REQUIRES_HIGHER_ACCESS_TIER' }, 403],
    [{ previewReason: 'FULL_REQUIRES_SUBSCRIPTION' }, 403],
    [{ trackPresentation: 'PREVIEW' }, 403],
    [{ formats: ['AACLC'] }, 406], [{ formats: [] }, 406], [{ uri: '' }, 502],
    [{ trackPresentation: undefined }, 502],
  ]) {
    upstream.mock.mockImplementation(async () => manifest(response));
    const info = await call('/a/stream/123', expected);
    assert.ok(info.error && !info.codec);
  }
  assert.equal(upstream.mock.callCount(), 7);
});

test('expired access token is replaced once and fresh credentials are reused', async () => {
  process.env.TIDAL_REFRESH_TOKEN = 'fake-refresh';
  handler = createHandler();
  upstream.mock.mockImplementation(async (url, init) => {
    if (typeof url === 'string') return Response.json({ access_token: 'new-token', expires_in: 3600 });
    if (init.headers.Authorization === 'Bearer test-user-token') return Response.json({}, { status: 401 });
    return catalogue();
  });
  await call('/a/search?q=one');
  await call('/a/search?q=two');
  assert.equal(upstream.mock.callCount(), 4);
  const refresh = upstream.mock.calls[1].arguments;
  assert.equal(refresh[0], 'https://auth.tidal.com/v1/oauth2/token');
  assert.equal(refresh[1].body.get('grant_type'), 'refresh_token');
  assert.equal(upstream.mock.calls[3].arguments[1].headers.Authorization, 'Bearer new-token');
});

test('concurrent requests share the same client credentials grant', async () => {
  delete process.env.TIDAL_ACCESS_TOKEN;
  process.env.TIDAL_CLIENT_ID = 'public-id';
  process.env.TIDAL_CLIENT_SECRET = 'private-secret';
  handler = createHandler();
  upstream.mock.mockImplementation(async url => {
    if (typeof url !== 'string') return catalogue();
    await new Promise(resolve => setTimeout(resolve, 25));
    return Response.json({ access_token: 'new-token', expires_in: 3600 });
  });
  await Promise.all([call('/search?q=test'), call('/search?q=again')]);
  assert.equal(upstream.mock.callCount(), 3);
  const options = upstream.mock.calls[0].arguments[1];
  assert.equal(options.body.get('grant_type'), 'client_credentials');
  assert.equal(options.headers.Authorization, 'Basic ' + Buffer.from('public-id:private-secret').toString('base64'));
});

test('handles provider denials, server errors, invalid JSON and timeouts without retries', async () => {
  for (const status of [401, 403, 404, 429, 500]) {
    upstream.mock.mockImplementation(async () => new Response('hidden-data', { status }));
    await call('/stream/123', status === 500 ? 502 : status);
  }
  upstream.mock.mockImplementation(async () => new Response('<html>hidden-data</html>'));
  await call('/stream/123', 502);
  upstream.mock.mockImplementation(async () => { throw new DOMException('test', 'TimeoutError'); });
  await call('/stream/123', 504);
  assert.equal(upstream.mock.callCount(), 7);
});

test('the web player checks actual quality, codec, track and full presentation', async () => {
  const { playbackProblem, qualityLabel } = await import('../public/lossless.mjs');
  const ok = { actualProductId: '123', actualAudioQuality: 'LOSSLESS', actualAssetPresentation: 'FULL',
    codec: 'flac', bitDepth: 16, sampleRate: 44100 };
  assert.equal(playbackProblem(ok, '123'), '');
  assert.equal(qualityLabel(ok), 'FLAC · 16-bit · 44.1 kHz');
  for (const item of [{ actualAssetPresentation: 'PREVIEW' }, { actualProductId: '456' }, { codec: 'aac' },
    { actualAudioQuality: 'HIGH' }, { codec: null }]) assert.ok(playbackProblem({ ...ok, ...item }, '123'));
});
