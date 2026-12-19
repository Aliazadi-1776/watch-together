const id = {
  ebml: 0x1a45dfa3, segment: 0x18538067, seekHead: 0x114d9b74, seek: 0x4dbb, seekId: 0x53ab, seekPosition: 0x53ac,
  info: 0x1549a966, timestampScale: 0x2ad7b1, tracks: 0x1654ae6b, track: 0xae, number: 0xd7, type: 0x83,
  codec: 0x86, language: 0x22b59c, languageBcp47: 0x22b59d, name: 0x536e, isDefault: 0x88, encodings: 0x6d80,
  cues: 0x1c53bb6b, point: 0xbb, cueTime: 0xb3, cuePosition: 0xb7, cueTrack: 0xf7, cueCluster: 0xf1,
  cueRelative: 0xf0, cueLength: 0xb2, cluster: 0x1f43b675, timestamp: 0xe7, group: 0xa0, block: 0xa1,
  simpleBlock: 0xa3, blockLength: 0x9b
};

const decoder = new TextDecoder();
const textCodecs = new Set(['S_TEXT/UTF8', 'S_TEXT/ASS', 'S_TEXT/SSA', 'S_TEXT/WEBVTT']);
const maxIndexBytes = 4 * 1024 * 1024;
const maxBlockBytes = 32 * 1024;
const invalid = () => new Error('invalid_mkv');

function vint(bytes, offset, identity = false) {
  const first = bytes[offset];
  if (!first) return null;
  let marker = 128;
  let length = 1;
  while (!(first & marker)) { marker >>= 1; length++; }
  if (offset + length > bytes.length || identity && length > 4) return null;
  let value = identity ? first : first & (marker - 1);
  let unknown = !identity && value === marker - 1;
  for (let index = offset + 1; index < offset + length; index++) {
    value = value * 256 + bytes[index];
    unknown &&= bytes[index] === 255;
  }
  if (!unknown && !Number.isSafeInteger(value)) throw invalid();
  return { value: unknown ? null : value, length };
}

function element(bytes, offset = 0) {
  const type = vint(bytes, offset, true);
  const size = type && vint(bytes, offset + type.length);
  if (!size) return null;
  const start = offset + type.length + size.length;
  return { id: type.value, start, end: size.value === null ? null : start + size.value };
}

function* children(bytes, start = 0, end = bytes.length) {
  for (let offset = start; offset < end;) {
    const item = element(bytes, offset);
    if (!item || item.end === null || item.end > end) break;
    yield item;
    offset = item.end;
  }
}

function fields(bytes, start = 0, end = bytes.length) {
  const map = new Map();
  for (const item of children(bytes, start, end)) map.set(item.id, bytes.subarray(item.start, item.end));
  return map;
}

function integer(bytes) {
  if (!bytes?.length || bytes.length > 8) return undefined;
  let result = 0;
  for (const byte of bytes) result = result * 256 + byte;
  return Number.isSafeInteger(result) ? result : undefined;
}

function rangeReader(url, signal) {
  let prefix;
  return async (start, count) => {
    if (!Number.isSafeInteger(start) || start < 0 || count < 1 || count > maxIndexBytes) throw invalid();
    if (prefix && start + count <= prefix.length) return prefix.subarray(start, start + count);
    const requestSignal = AbortSignal.any && AbortSignal.timeout
      ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : signal;
    const response = await fetch(url, {
      headers: { Range: 'bytes=' + start + '-' + (start + count - 1) }, credentials: 'same-origin', signal: requestSignal
    });
    if (response.status !== 206 || !response.body) {
      await response.body?.cancel().catch(() => {});
      throw new Error('mkv_range');
    }
    const range = response.headers.get('content-range');
    if (range && Number(/^bytes (\d+)-/.exec(range)?.[1]) !== start) {
      await response.body.cancel();
      throw new Error('mkv_range');
    }
    const stream = response.body.getReader();
    const output = new Uint8Array(count);
    let length = 0;
    try {
      for (;;) {
        const { done, value } = await stream.read();
        if (done) break;
        if (length + value.length > count) throw new Error('mkv_range');
        output.set(value, length);
        length += value.length;
      }
    } finally {
      await stream.cancel().catch(() => {});
    }
    const body = output.subarray(0, length);
    if (start === 0) prefix = body;
    return body;
  };
}

async function readElement(read, offset, limit = maxIndexBytes, first = 12) {
  const data = await read(offset, first);
  const head = element(data);
  if (!head || head.end === null || head.end - head.start > limit) throw invalid();
  return {
    head,
    body: head.end <= data.length ? data.subarray(head.start, head.end) : await read(offset + head.start, head.end - head.start)
  };
}

function readTracks(bytes) {
  const tracks = [];
  let pictureTracks = 0;
  for (const entry of children(bytes)) {
    if (entry.id !== id.track) continue;
    const values = fields(bytes, entry.start, entry.end);
    if (integer(values.get(id.type)) !== 17) continue;
    const codec = decoder.decode(values.get(id.codec));
    const number = integer(values.get(id.number));
    if (!textCodecs.has(codec) || values.has(id.encodings)) { pictureTracks++; continue; }
    if (!number) continue;
    const language = decoder.decode(values.get(id.languageBcp47) ?? values.get(id.language));
    const name = decoder.decode(values.get(id.name));
    const persian = /^(?:fa|fas|per)(?:-|$)/i.test(language) || /persian|farsi|فارسی/i.test(name);
    tracks.push({ number, codec, language, name, persian, default: integer(values.get(id.isDefault)) !== 0, points: [] });
  }
  return { tracks, pictureTracks };
}

function indexTracks(bytes, tracks, secondsPerTick) {
  const byNumber = new Map(tracks.map((track) => [track.number, track]));
  for (const point of children(bytes)) {
    if (point.id !== id.point) continue;
    const values = [...children(bytes, point.start, point.end)];
    const time = values.find((entry) => entry.id === id.cueTime);
    const ticks = time && integer(bytes.subarray(time.start, time.end));
    if (ticks === undefined) continue;
    for (const entry of values) {
      if (entry.id !== id.cuePosition) continue;
      const position = fields(bytes, entry.start, entry.end);
      const track = byNumber.get(integer(position.get(id.cueTrack)));
      const cluster = integer(position.get(id.cueCluster));
      if (!track || cluster === undefined) continue;
      const length = integer(position.get(id.cueLength));
      track.points.push({
        start: ticks * secondsPerTick, cluster, relative: integer(position.get(id.cueRelative)),
        duration: length === undefined ? undefined : length * secondsPerTick
      });
    }
  }
  for (const track of tracks) track.points.sort((a, b) => a.start - b.start);
}

function decodeBlock(body, track) {
  const number = vint(body, 0);
  if (!number || number.value !== track.number || body.length < number.length + 3 || body[number.length + 2] & 6) return null;
  let text = decoder.decode(body.subarray(number.length + 3));
  if (track.codec === 'S_TEXT/ASS' || track.codec === 'S_TEXT/SSA') {
    const parts = text.split(',');
    text = parts.slice(8).join(',').replace(/\{[^{}]*\}/g, '').replace(/\\[Nn]/g, '\n').replace(/\\h/g, ' ');
  }
  return text.replace(/\u0000/g, '').trim();
}

export async function openMatroska(url, signal) {
  const read = rangeReader(url, signal);
  const prefix = await read(0, 64 * 1024);
  const header = element(prefix);
  if (!header || header.id !== id.ebml || header.end === null) throw invalid();
  let segment = element(prefix, header.end);
  if (segment?.id !== id.segment) {
    let offset = header.end;
    while (segment && segment.id !== id.segment && segment.end !== null) {
      offset = segment.end;
      segment = element(prefix, offset);
    }
  }
  if (segment?.id !== id.segment) throw invalid();
  const positions = new Map();
  for (let offset = segment.start, count = 0; count < 24; count++) {
    const covered = offset + 12 <= prefix.length;
    const head = covered ? element(prefix, offset) : element(await read(offset, 12));
    if (!head || head.id === id.cluster || head.end === null) break;
    if (!positions.has(head.id)) positions.set(head.id, offset);
    if (head.id === id.seekHead) {
      const { body } = await readElement(read, offset, 128 * 1024);
      for (const entry of children(body)) {
        if (entry.id !== id.seek) continue;
        const values = fields(body, entry.start, entry.end);
        const target = integer(values.get(id.seekId));
        const location = integer(values.get(id.seekPosition));
        if (target && location !== undefined && !positions.has(target)) positions.set(target, segment.start + location);
      }
    }
    if (positions.has(id.tracks) && positions.has(id.cues) && positions.has(id.info)) break;
    offset = covered ? head.end : offset + head.end;
  }
  async function section(type) {
    if (!positions.has(type)) return null;
    const { head, body } = await readElement(read, positions.get(type));
    if (head.id !== type) throw invalid();
    return body;
  }
  const trackData = await section(id.tracks);
  if (!trackData) throw invalid();
  const { tracks, pictureTracks } = readTracks(trackData);
  if (!tracks.length) return { tracks, issue: pictureTracks ? 'image' : 'none' };
  const [timing, cues] = await Promise.all([section(id.info), section(id.cues)]);
  if (!cues) return { tracks: [], issue: 'index' };
  const secondsPerTick = (timing && integer(fields(timing).get(id.timestampScale)) || 1_000_000) / 1_000_000_000;
  indexTracks(cues, tracks, secondsPerTick);
  const indexed = tracks.filter((track) => track.points.length);
  if (!indexed.length) return { tracks: [], issue: 'index' };

  const clusterHeaders = new Map();
  async function readPoint(track, point) {
    const offset = segment.start + point.cluster;
    if (!clusterHeaders.has(offset)) {
      clusterHeaders.set(offset, read(offset, 12).then((bytes) => {
        const head = element(bytes);
        if (!head || head.id !== id.cluster) throw invalid();
        return head;
      }).catch((error) => {
        clusterHeaders.delete(offset);
        throw error;
      }));
    }
    const cluster = await clusterHeaders.get(offset);
    if (point.relative !== undefined) {
      const position = cluster.start + point.relative;
      if (cluster.end !== null && position >= cluster.end) return null;
      const { head, body } = await readElement(read, offset + position, maxBlockBytes, 1024);
      return subtitle(head.id, body, track, point);
    }
    // Without a relative position, the index points to the first block in the cluster.
    for (let position = cluster.start, count = 0; count < 12 && (cluster.end === null || position < cluster.end); count++) {
      const header = element(await read(offset + position, 12));
      if (!header || header.end === null) break;
      if (header.id === id.simpleBlock || header.id === id.group) {
        if (header.end - header.start > maxBlockBytes) return null;
        const body = await read(offset + position + header.start, header.end - header.start);
        return subtitle(header.id, body, track, point);
      }
      position += header.end;
    }
    return null;
  }

  function subtitle(kind, data, track, point) {
    const group = kind === id.group && fields(data);
    const body = group ? group.get(id.block) : kind === id.simpleBlock || kind === id.block ? data : null;
    if (!body) return null;
    const text = decodeBlock(body, track);
    if (!text) return null;
    const duration = group && integer(group.get(id.blockLength));
    const seconds = duration ? duration * secondsPerTick : point.duration || 3;
    return { start: point.start, end: point.start + seconds, text };
  }

  return { tracks: indexed, readPoint };
}
