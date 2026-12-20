export function playbackProblem(context, id) {
  if (context?.actualAssetPresentation === 'PREVIEW' || context?.previewReason) {
    switch (context.previewReason) {
      case 'FULL_REQUIRES_HIGHER_ACCESS_TIER': return 'This app has preview access only. Open the track in TIDAL.';
      case 'FULL_REQUIRES_SUBSCRIPTION': return 'A TIDAL subscription is required for this track.';
      case 'FULL_REQUIRES_PURCHASE': return 'TIDAL requires a purchase for this track.';
      default: return 'TIDAL offered only a preview. Playback stopped.';
    }
  }
  if (context?.actualAssetPresentation !== 'FULL' || String(context.actualProductId) !== id) {
    return 'The player could not confirm the full track.';
  }
  if (!['LOSSLESS', 'HI_RES_LOSSLESS'].includes(context.actualAudioQuality) ||
      context.codec?.toLowerCase() !== 'flac') {
    return 'The player could not confirm FLAC. Playback stopped.';
  }
  return '';
}

export function qualityLabel(context) {
  const parts = [context.actualAudioQuality === 'HI_RES_LOSSLESS' ? 'Hi-Res FLAC' : 'FLAC'];
  if (context.bitDepth > 0) parts.push(context.bitDepth + '-bit');
  if (context.sampleRate > 0) parts.push((context.sampleRate / 1000) + ' kHz');
  return parts.join(' · ');
}
