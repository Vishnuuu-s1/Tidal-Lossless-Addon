'use strict';

const { RequestError, env } = require('./tidal');
const isTrackId = id => /^[1-9]\d{0,18}$/.test(id);
const list = value => Array.isArray(value) ? value : value ? [value] : [];
const text = value => typeof value === 'string' ? value.trim() : '';

function duration(value) {
  if (typeof value === 'number') return Math.max(0, value);
  const units = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/.exec(value);
  if (!units) return 0;
  return Math.round((+units[1] || 0) * 3600 + (+units[2] || 0) * 60 + (+units[3] || 0));
}

function mapTrack(track, included = []) {
  const attr = track.attributes || {};
  function related(resource, name) {
    return list(resource?.relationships?.[name]?.data).filter(Boolean).map(link =>
      included.find(item => item?.type === link.type && String(item.id) === String(link.id)) || link);
  }
  const album = related(track, 'albums')[0];
  const artists = related(track, 'artists').map(a => text(a.attributes?.name)).filter(Boolean);
  const cover = related(album, 'coverArt')[0];
  const files = list(cover?.attributes?.files)
    .filter(f => /^https:\/\//.test(f?.href))
    .sort((a, b) => Math.abs((a.meta?.width || 0) - 640) - Math.abs((b.meta?.width || 0) - 640));
  const tags = list(attr.mediaTags);
  const hires = tags.includes('HIRES_LOSSLESS') || tags.includes('HI_RES_LOSSLESS');
  return {
    id: String(track.id), title: text(attr.title) || text(attr.name),
    artist: artists.join(', ') || text(attr.artistName) || 'Unknown Artist',
    album: text(album?.attributes?.title), duration: duration(attr.duration),
    artworkURL: files[0]?.href || null, isrc: text(attr.isrc),
    audioQuality: hires ? 'HI_RES_LOSSLESS' : tags.includes('LOSSLESS') ? 'LOSSLESS' : '',
    format: '', tidal: true, externalUrl: 'https://tidal.com/browse/track/' + track.id,
  };
}

async function search(get, query, limit) {
  const options = { 'filter[query]': query, countryCode: env('TIDAL_COUNTRY_CODE').toUpperCase() };
  if (options.countryCode && !/^[A-Z]{2}$/.test(options.countryCode)) {
    throw new RequestError(503, 'COUNTRY', 'Use a two-letter account country code or leave it unset.');
  }
  let doc;
  try {
    doc = await get('/searchResults', { ...options, include: 'tracks,tracks.artists,tracks.albums,tracks.albums.coverArt' });
  } catch (error) {
    if (error.code !== 'BAD_REQUEST') throw error;
    doc = await get('/searchResults', { ...options, include: 'tracks' });
  }
  if (Array.isArray(doc.data) && !doc.data.length) return [];
  const primary = list(doc.data);
  const included = list(doc.included).filter(Boolean);
  const links = primary.flatMap(row => row?.type === 'tracks' ? [row] : list(row?.relationships?.tracks?.data));
  const linked = primary.some(row => Array.isArray(row?.relationships?.tracks?.data));
  if (!links.length && !linked) throw new RequestError(502, 'CATALOG', 'Unexpected TIDAL search response.');
  const byId = new Map(included.filter(item => item.type === 'tracks').map(item => [String(item.id), item]));
  const seen = new Set();
  const tracks = [];
  for (const link of links) {
    if (!isTrackId(link?.id) || seen.has(String(link.id))) continue;
    const song = mapTrack(byId.get(String(link.id)) || link, included);
    if (!song.title) continue;
    tracks.push(song);
    seen.add(song.id);
    if (tracks.length >= limit) break;
  }
  if (links.length && !tracks.length) throw new RequestError(502, 'CATALOG', 'TIDAL omitted the track details.');
  return tracks;
}

const previews = {
  FULL_REQUIRES_HIGHER_ACCESS_TIER: 'This TIDAL app only has preview access. Full playback requires a higher app access tier.',
  FULL_REQUIRES_SUBSCRIPTION: 'TIDAL requires a subscription for full playback.',
  FULL_REQUIRES_PURCHASE: 'TIDAL requires a purchase for this track.',
};

async function stream(get, id, quality) {
  if (!isTrackId(id)) throw new RequestError(400, 'TRACK_ID', 'Use a numeric TIDAL track ID.');
  if (!['LOSSLESS', 'HI_RES_LOSSLESS'].includes(quality)) {
    throw new RequestError(400, 'QUALITY', 'Choose LOSSLESS or HI_RES_LOSSLESS.');
  }
  const formats = quality === 'HI_RES_LOSSLESS' ? ['FLAC_HIRES', 'FLAC'] : ['FLAC'];
  const result = await get('/trackManifests/' + id, {
    adaptive: false, formats, manifestType: 'MPEG_DASH', uriScheme: 'DATA', usage: 'PLAYBACK',
  });
  const data = result.data;
  const attr = data?.attributes;
  if (data?.type !== 'trackManifests' || String(data.id) !== id || !attr) {
    throw new RequestError(502, 'MANIFEST', 'TIDAL returned an invalid playback manifest.');
  }
  if (attr.trackPresentation === 'PREVIEW' || attr.previewReason) {
    const reason = attr.previewReason;
    if (typeof reason === 'string' && Object.hasOwn(previews, reason)) {
      throw new RequestError(403, reason, previews[reason]);
    }
    throw new RequestError(403, 'PREVIEW', 'TIDAL only provided a preview. Full playback is unavailable.');
  }
  if (attr.trackPresentation !== 'FULL' || !Array.isArray(attr.formats) || !text(attr.uri)) {
    throw new RequestError(502, 'MANIFEST', 'TIDAL did not confirm a complete playback manifest.');
  }
  const selected = formats.find(value => attr.formats.includes(value));
  if (!selected) throw new RequestError(406, 'NO_FLAC', 'TIDAL did not offer FLAC for this track.');
  const available = selected === 'FLAC_HIRES' ? 'HI_RES_LOSSLESS' : 'LOSSLESS';
  // The official player acquires its own session-bound media. Keep the server's
  // signed URI and protection data out of client responses.
  return {
    provider: 'TIDAL', id, requestedQuality: quality, quality: available,
    codec: 'flac', format: 'flac', playback: 'tidal-sdk', presentation: 'FULL',
    mediaProduct: { productId: id, productType: 'track', sourceType: 'search', sourceId: 'soundfean' },
    playerUrl: '/player.html?track=' + id + '&quality=' + available,
    externalUrl: 'https://tidal.com/browse/track/' + id,
  };
}

module.exports = { search, stream, mapTrack };
