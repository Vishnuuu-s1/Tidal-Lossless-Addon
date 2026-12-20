'use strict';

const API = 'https://openapi.tidal.com/v2';
const AUTH = 'https://auth.tidal.com/v1/oauth2/token';
const env = name => (process.env[name] || '').trim();

class RequestError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function credentialsConfigured() {
  return Boolean(env('TIDAL_ACCESS_TOKEN') || env('TIDAL_REFRESH_TOKEN') ||
    (env('TIDAL_CLIENT_ID') && env('TIDAL_CLIENT_SECRET')));
}

const denials = {
  CLIENT_NOT_ENTITLED: 'This TIDAL application lacks access to this content.',
  CONCURRENT_PLAYBACK: 'The account is already playing on another device.',
  GEO_RESTRICTED: 'This track is unavailable in the account region.',
  PREREQUISITE_MISSING: 'The TIDAL account or application lacks a playback requirement.',
  PURCHASE_REQUIRED: 'TIDAL requires a purchase for this track.',
};

async function json(url, options) {
  const signal = AbortSignal.timeout(10000);
  let res, data;
  try {
    res = await fetch(url, { ...options, signal, redirect: 'error' });
    data = await res.json();
  } catch (err) {
    if (signal.aborted || err.name === 'TimeoutError') {
      throw new RequestError(504, 'TIMEOUT', 'TIDAL timed out. Try again later.');
    }
    if (!res || res.ok) {
      throw new RequestError(502, 'UPSTREAM', res ? 'TIDAL returned invalid JSON.' : 'Could not reach TIDAL.');
    }
    // Preserve the HTTP status of non-JSON error responses.
  }
  if (res.ok && data && !data.errors?.length && !data.error) return data;
  const status = res.ok ? Number(data?.errors?.[0]?.status) : res.status;
  if (status === 429) throw new RequestError(429, 'RATE_LIMIT', 'TIDAL rate limit reached. Try later.');
  if (url === AUTH && [400, 401, 403].includes(status)) {
    throw new RequestError(401, 'OAUTH', 'TIDAL authorization failed. Check the configured credentials.');
  }
  if (status === 401) throw new RequestError(401, 'EXPIRED', 'TIDAL rejected the token. Sign in again.');
  if (status === 403) {
    const code = data?.errors?.[0]?.code;
    if (typeof code === 'string' && Object.hasOwn(denials, code)) {
      throw new RequestError(403, code, denials[code]);
    }
    throw new RequestError(403, 'DENIED', 'TIDAL denied access. Check the app and account permissions.');
  }
  if (status === 404) throw new RequestError(404, 'NOT_FOUND', 'TIDAL could not find this resource.');
  if (status === 400) throw new RequestError(400, 'BAD_REQUEST', 'TIDAL rejected the request parameters.');
  throw new RequestError(502, 'UPSTREAM', 'TIDAL could not complete the request.');
}

// A client instance owns one server credential set. A 401 can replace a stale
// configured access token. Never reuse it after a successful refresh.
function createClient() {
  let token = env('TIDAL_ACCESS_TOKEN');
  let expires = Infinity;
  let pending;
  let refresh = env('TIDAL_REFRESH_TOKEN');
  const id = env('TIDAL_CLIENT_ID');
  const secret = env('TIDAL_CLIENT_SECRET');
  const clientCredentials = !token && !refresh && id && secret;

  async function renew() {
    const headers = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' };
    const body = new URLSearchParams();
    if (refresh) {
      body.set('grant_type', 'refresh_token');
      body.set('refresh_token', refresh);
    } else if (clientCredentials) {
      headers.Authorization = 'Basic ' + Buffer.from(id + ':' + secret).toString('base64');
      body.set('grant_type', 'client_credentials');
    } else {
      throw new RequestError(503, 'CONFIG', 'Configure TIDAL application credentials or an authorized user token.');
    }
    const data = await json(AUTH, { method: 'POST', headers, body });
    if (typeof data.access_token !== 'string' || !data.access_token.trim()) {
      throw new RequestError(502, 'OAUTH_RESPONSE', 'TIDAL returned no access token.');
    }
    if (refresh && typeof data.refresh_token === 'string' && data.refresh_token) refresh = data.refresh_token;
    token = data.access_token;
    const lifetime = Number(data.expires_in) || 3600;
    expires = Date.now() + Math.max(1, lifetime - Math.min(60, lifetime * 0.1)) * 1000;
    return token;
  }

  function currentToken() {
    if (pending) return pending;
    if (token && Date.now() < expires) return token;
    pending = renew().finally(() => { pending = undefined; });
    return pending;
  }

  return async function get(path, params) {
    const url = new URL(API + path);
    for (const [key, value] of Object.entries(params)) {
      for (const item of [value].flat()) {
        if (item !== undefined && item !== '') url.searchParams.append(key, String(item));
      }
    }
    const load = bearer => json(url, {
      headers: { Authorization: 'Bearer ' + bearer, Accept: 'application/vnd.api+json' },
    });
    const used = await currentToken();
    try {
      return await load(used);
    } catch (error) {
      if (error.code !== 'EXPIRED' || !(refresh || clientCredentials)) throw error;
      if (used === token) expires = 0;
      return load(await currentToken());
    }
  };
}

module.exports = { createClient, credentialsConfigured, RequestError, env };
