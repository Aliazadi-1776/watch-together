// Compatibility is only a default. Explicit choices stay local to each viewer.
const hevc = /(?:^|[^a-z0-9])(?:hevc|[xh][ ._-]?265|hev1|hvc1)(?![a-z])/i;
function filename(url) {
  try { return decodeURIComponent(new URL(url).pathname.split('/').pop()); }
  catch { return ''; }
}
export function rankedSources(choices, origin) {
  const versions = [...new Map(choices.map(source => [source.url, source])).values()];
  function score(source) {
    const file = filename(source.url);
    const relay = source.url.startsWith(origin + '/watch/api/media/ccloud/');
    const hint = source.label + ' ' + (relay ? '' : file);
    if (hevc.test(hint)) return -2;
    if (/\.(mp4|m4v|m3u8)$/i.test(file)) return 3;
    if (relay || /(?:^|[^a-z0-9])(?:[xh][ ._-]?264|avc)\b/i.test(hint)) return 2;
    return 1;
  }
  return versions.sort((a,b) => score(b) - score(a));
}

export function needsConversion(source, canPlay, origin = globalThis.location?.origin) {
  if (source?.mode !== 'online' || source.format === 'm3u8') return false;
  const file = filename(source.url);
  // A relayed MKV forces every mobile browser to download the whole original
  // bitrate before learning whether it can demux that file. Reuse shared HLS.
  if (source.format === 'mkv' && source.url?.startsWith(origin + '/watch/api/media/ccloud/')) return true;
  if (slowMirror(source)) return true;
  // HEVC capability in MP4 does not guarantee HEVC support in MKV.
  if ((source.format === 'mkv' || /\.mkv$/i.test(file)) && hevc.test(source.title + ' ' + file)) return true;
  if ((source.format === 'mkv' || /\.mkv$/i.test(file)) &&
      !canPlay('video/x-matroska') && canPlay('application/vnd.apple.mpegurl') && !canPlay('video/webm; codecs="vp9"')) return true;
  return hevc.test(source.title + ' ' + file) && !canPlay('video/mp4; codecs="hvc1.1.6.L93.B0"');
}

export function slowMirror(source) {
  return source?.format==='mkv' && /^https:\/\/[a-z0-9.-]+\.abrtech\.top\//i.test(source.url);
}

export function startReserve(slow, elapsed) {
  // Two fragments arriving promptly cover the next encode. A slow cold
  // start gets one additional fragment of protection against origin jitter.
  if(slow && elapsed>=12000 && elapsed<18000)return 10;
  return elapsed<(slow ? 20500 : 9000) ? 6.2 : 2.3;
}
