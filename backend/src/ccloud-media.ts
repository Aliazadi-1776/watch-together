import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { request, type IncomingMessage } from 'node:http';
import { BlockList } from 'node:net';
import { pipeline } from 'node:stream/promises';
import type { Request, Response } from 'express';
import { origin, path } from './config.js';

const signingKey = randomBytes(32);
const mediaTypes = {
  mkv: 'video/x-matroska', mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime'
};
type MediaExtension = keyof typeof mediaTypes;

const prohibitedAddresses = new BlockList();
for (const [network, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3]
] as const) prohibitedAddresses.addSubnet(network, bits, 'ipv4');

function relaySource(value: string) {
  if (value.length > 1000) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' || !/^[a-z0-9.-]+\.dlserver(?:1010|9090)\.info$/.test(url.hostname)
        || url.port || url.username || url.password || url.search || url.hash) return null;
    const extension = url.pathname.split('.').at(-1)?.toLowerCase();
    return extension && Object.hasOwn(mediaTypes, extension) ? { url, extension: extension as MediaExtension } : null;
  } catch { return null; }
}

function sign(payload: string) {
  return createHmac('sha256', signingKey).update(payload).digest();
}

export function ccloudMediaAddress(ticket: string) {
  return origin + path + '/api/media/ccloud/' + ticket;
}

export function ccloudMediaLink(value: string) {
  const source = relaySource(value);
  if (!source) return null;
  const encoded = Buffer.from(source.url.href).toString('base64url');
  return ccloudMediaAddress(encoded + '.' + sign(encoded).toString('base64url') + '.' + source.extension);
}

export function ccloudMediaSource(ticket: string) {
  const match = /^([\w-]{1,1400})\.([\w-]{43})\.(mkv|mp4|m4v|webm|mov)$/.exec(ticket);
  if (!match) return null;
  const [, encoded, signature, extension] = match;
  const expected = sign(encoded);
  const supplied = Buffer.from(signature, 'base64url');
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return null;
  const source = relaySource(Buffer.from(encoded, 'base64url').toString('utf8'));
  return source?.extension === extension ? source : null;
}

function validRange(value: string) {
  const match = /^bytes=(\d{0,16})-(\d{0,16})$/.exec(value);
  if (!match) return false;
  const [, start, end] = match;
  if (!start) return !!end && Number(end) > 0 && Number.isSafeInteger(Number(end));
  return Number.isSafeInteger(Number(start)) && (!end || Number.isSafeInteger(Number(end)) && Number(end) >= Number(start));
}

export async function relayCCloud(source: { url: URL; extension: MediaExtension }, req: Request, res: Response) {
  const range = req.get('range');
  if (range && !validRange(range)) {
    res.status(416).end();
    return;
  }
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const deadline = setTimeout(cancel, 15_000);
  res.once('close', cancel);
  try {
    const { address } = await lookup(source.url.hostname, { family: 4 });
    if (prohibitedAddresses.check(address, 'ipv4') || controller.signal.aborted) throw new Error('ccloud_upstream');
    const upstream = await new Promise<IncomingMessage>((resolve, reject) => {
      // Use the address just checked so a later DNS answer cannot change the destination.
      const outgoing = request({
        hostname: address, method: req.method === 'HEAD' ? 'HEAD' : 'GET', path: source.url.pathname,
        headers: { Host: source.url.hostname, 'Accept-Encoding': 'identity', ...(range && { Range: range }) },
        agent: false, signal: controller.signal
      }, resolve);
      outgoing.once('error', reject);
      outgoing.setTimeout(30_000, () => outgoing.destroy(new Error('ccloud_timeout')));
      outgoing.end();
    });
    clearTimeout(deadline);
    const status = upstream.statusCode;
    const contentRange = upstream.headers['content-range'];
    const partial = typeof contentRange === 'string' && /^bytes \d+-\d+\/\d+$/.test(contentRange);
    const unsatisfied = typeof contentRange === 'string' && /^bytes \*\/\d+$/.test(contentRange);
    const contentType = upstream.headers['content-type'] ?? '';
    if (status === 416) {
      upstream.destroy();
      if (unsatisfied) res.set('Content-Range', contentRange);
      res.status(416).end();
      return;
    }
    if (!(status === 200 && !range || status === 206 && partial) ||
        !/^(?:video\/[^;\s]+|application\/octet-stream)(?:\s*;|$)/i.test(contentType) ||
        upstream.headers['content-encoding'] && upstream.headers['content-encoding'] !== 'identity') {
      upstream.destroy();
      throw new Error('ccloud_upstream');
    }
    res.status(status).set({ 'Content-Type': mediaTypes[source.extension], 'X-Accel-Buffering': 'no' });
    if (upstream.headers['accept-ranges'] === 'bytes' || partial) res.set('Accept-Ranges', 'bytes');
    if (partial) res.set('Content-Range', contentRange);
    const length = upstream.headers['content-length'];
    if (typeof length === 'string' && /^\d+$/.test(length)) res.set('Content-Length', length);
    if (req.method === 'HEAD') {
      upstream.resume();
      res.end();
    } else await pipeline(upstream, res);
  } catch {
    if (!res.headersSent && !res.destroyed) res.status(502).end();
    else if (!res.destroyed) res.destroy();
  } finally {
    clearTimeout(deadline);
    res.off('close', cancel);
  }
}
