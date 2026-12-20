import * as auth from './sdk/auth/index.js';
import * as events from './sdk/event-producer/index.js';
import * as player from './sdk/player/index.js';
import { playbackProblem, qualityLabel } from './lossless.mjs';

const $ = id => document.getElementById(id);
const redirectUri = location.origin + '/player.html';
const params = new URLSearchParams(location.search);
const loginState = 'soundfean.tidal.login';
let signedIn = false;
let selected;
let busy = false;
let loaded = false;
let blockReason = '';

function message(id, value, warning = false) {
  $(id).textContent = value;
  $(id).classList.toggle('warn', warning);
}
function el(tag, value, className = '') {
  const node = document.createElement(tag);
  if (value) node.textContent = value;
  node.className = className;
  return node;
}
for (let i = 0; i < 35; i++) {
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  const y = 54 + 4 * i;
  path.setAttribute('d', 'M-5 ' + y + ' C68 ' + (y + 105) + ' 91 ' + (y - 105) +
    ' 150 ' + (176 - i * 3) + ' S226 ' + (y - 38) + ' 265 ' + (y - 75));
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'hsl(' + (149 + i * 1.65) + ' 78% 69%)');
  path.setAttribute('stroke-width', '1.4');
  $('waves').append(path);
}

function syncControls() {
  $('connect').textContent = signedIn ? 'Sign out' : 'Sign in to TIDAL';
  $('play').disabled = busy || !selected || !signedIn;
  $('quality').disabled = busy;
  $('play').textContent = busy ? 'Loading…' :
    player.getPlaybackState() === 'PLAYING' ? 'Pause' : 'Play';
}

function stop() {
  loaded = false;
  player.reset().catch(() => message('status', 'Please reload the player.', true));
  $('label').textContent = 'LOSSLESS PLAYER';
  syncControls();
}

function selectTrack(track) {
  if (busy) return;
  stop();
  selected = track;
  $('title').textContent = track.title;
  $('artist').textContent = [track.artist, track.album].filter(Boolean).join(' · ') || 'TIDAL';
  $('external').href = 'https://tidal.com/browse/track/' + track.id;
  $('external').hidden = false;
  $('art').querySelector('img')?.remove();
  if (track.artworkURL) $('art').append(artwork(track));
  for (const button of $('tracks').querySelectorAll('button')) {
    button.setAttribute('aria-current', String(button.dataset.id === track.id));
  }
  message('status', signedIn ? 'Ready to check full-track FLAC availability.' :
    'Sign in to play here, or open this track in TIDAL.');
  syncControls();
}
function artwork(track) {
  const img = el('img');
  img.alt = '';
  img.referrerPolicy = 'no-referrer';
  img.addEventListener('error', () => img.remove());
  img.src = track.artworkURL;
  return img;
}
function resultRow(track) {
  const row = el('li');
  const button = el('button', '', 'result');
  button.dataset.id = track.id;
  const names = el('span', '', 'names');
  names.append(el('strong', track.title), el('span', [track.artist, track.album].filter(Boolean).join(' · '), 'small'));
  const time = track.duration ? Math.floor(track.duration / 60) + ':' + String(track.duration % 60).padStart(2, '0') : '';
  const tag = track.audioQuality === 'HI_RES_LOSSLESS' ? 'Hi-Res' : track.audioQuality ? 'Lossless' : '';
  button.append(track.artworkURL ? artwork(track) : el('span', '♫', 'tile'), names,
    el('span', tag, 'small tag'), el('span', time, 'small'));
  button.addEventListener('click', () => {
    selectTrack(track);
    $('title').scrollIntoView({ block: 'nearest' });
  });
  row.append(button);
  return row;
}
$('search').addEventListener('submit', async event => {
  event.preventDefault();
  $('submit').disabled = true;
  $('tracks').replaceChildren();
  message('feedback', 'Searching TIDAL…');
  try {
    const response = await fetch('/a/search?q=' + encodeURIComponent($('query').value.trim()), {
      headers: { 'X-Addon-Key': $('key').value.trim() }, signal: AbortSignal.timeout(25000),
    });
    const data = await response.json();
    if (!response.ok) return message('feedback', data.error || 'Search failed.', true);
    $('tracks').replaceChildren(...data.tracks.map(resultRow));
    message('feedback', data.tracks.length ?
      'Choose a track. Quality tags come from the catalogue. Playback is checked separately.' : 'No matches found.');
    if (data.tracks.length && !selected) selectTrack(data.tracks[0]);
  } catch {
    message('feedback', 'Could not reach the add-on. Check /health and try again.', true);
  } finally {
    $('submit').disabled = false;
  }
});

async function init() {
  const callback = params.has('code') || params.has('error');
  if (callback) history.replaceState({}, '', '/player.html');
  let target = params.get('track');
  let preference = params.get('quality');
  const { clientId } = await (await fetch('/config.json', { cache: 'no-store' })).json();
  if (!clientId) {
    message('status', 'Set TIDAL_CLIENT_ID and rebuild to enable browser sign-in.', true);
    return;
  }
  await auth.init({ clientId, credentialsStorageKey: 'soundfean.tidal.' + clientId, scopes: ['playback', 'r_usr'] });
  player.setCredentialsProvider(auth.credentialsProvider);
  await events.init({
    appInfo: { appName: 'SoundFean', appVersion: '1.2.0' },
    credentialsProvider: auth.credentialsProvider,
    blockedConsentCategories: { NECESSARY: false, PERFORMANCE: true, TARGETING: true },
    platform: { browserName: 'Web', browserVersion: navigator.appVersion, osName: navigator.platform },
    tlConsumerUri: 'https://ec.tidal.com/api/event-batch',
    tlPublicConsumerUri: 'https://ec.tidal.com/api/public/event-batch',
  });
  player.setEventSender(events);
  $('connect').disabled = false;
  if (callback) {
    const saved = JSON.parse(sessionStorage.getItem(loginState) || 'null');
    sessionStorage.removeItem(loginState);
    if (!saved || !saved.state || saved.state !== params.get('state') || params.has('error')) {
      message('status', 'Sign-in was cancelled or expired. Sign in again.', true);
      return;
    }
    await auth.finalizeLogin(params.toString());
    target = saved.track;
    preference = saved.quality;
  }
  signedIn = Boolean((await auth.credentialsProvider.getCredentials()).token);
  if (preference === 'LOSSLESS') $('quality').value = preference;
  if (/^[1-9]\d{0,18}$/.test(target)) selectTrack({ id: target, title: 'Track ' + target });
  else if (signedIn) message('status', 'Signed in. Search for a song below.');
  syncControls();
}

$('connect').addEventListener('click', async () => {
  if (busy) return;
  if (signedIn) {
    stop();
    busy = true;
    $('connect').disabled = true;
    syncControls();
    await events.flush({ discardUnsent: true }).catch(() => {});
    busy = false;
    $('connect').disabled = false;
    auth.logout();
    $('key').value = '';
    signedIn = false;
    syncControls();
    return message('status', 'Signed out of TIDAL.');
  }
  try {
    const state = crypto.randomUUID();
    sessionStorage.setItem(loginState, JSON.stringify({ state, track: selected?.id, quality: $('quality').value }));
    const url = await auth.initializeLogin({ redirectUri, loginConfig: { state } });
    location.assign(url);
  } catch {
    message('status', 'Could not start sign-in. Check HTTPS and the registered redirect URL.', true);
  }
});

function check(context) {
  const problem = playbackProblem(context, selected?.id);
  if (problem) {
    blockReason = problem;
    stop();
    message('status', problem, true);
    return false;
  }
  $('label').textContent = qualityLabel(context);
  return true;
}
$('quality').addEventListener('change', () => {
  stop();
  if (selected) message('status', 'Press Play to use this quality.');
});
$('play').addEventListener('click', async () => {
  if (!signedIn || !selected || busy) return;
  if (player.getPlaybackState() === 'PLAYING') {
    await player.pause();
    message('status', 'Paused');
    return syncControls();
  }
  busy = true;
  blockReason = '';
  syncControls();
  try {
    if (!loaded) {
      message('status', 'Checking full-track FLAC access…');
      player.setAudioAdaptiveBitrateStreaming(false);
      player.setStreamingWifiAudioQuality($('quality').value);
      await player.load({ productType: 'track', productId: selected.id, sourceType: 'search', sourceId: 'soundfean' });
    }
    if (!check(player.getPlaybackContext())) return;
    loaded = true;
    await player.play();
    if (!blockReason) message('status', 'Playing through the TIDAL SDK');
  } catch {
    stop();
    message('status', blockReason || 'Playback unavailable. Check app access, browser support and your TIDAL subscription.', true);
  } finally {
    busy = false;
    syncControls();
  }
});
player.events.addEventListener('playback-quality-changed', event => {
  if (loaded) check(event.detail.playbackContext);
});
player.events.addEventListener('playback-state-change', syncControls);
player.events.addEventListener('ended', () => {
  if (loaded && !busy) {
    loaded = false;
    message('status', 'Track ended');
    syncControls();
  }
});
player.events.addEventListener('error', () => {
  if (loaded && !busy) {
    stop();
    message('status', 'TIDAL playback was interrupted. Press Play to retry.', true);
  }
});
init().catch(() => message('status', 'Sign-in failed. Check the TIDAL app settings and try signing in again.', true));
