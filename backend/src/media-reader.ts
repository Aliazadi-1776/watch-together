import { randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { Agent as HttpAgent, createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http';
import { Agent as HttpsAgent, request as httpsRequest } from 'node:https';
import { BlockList, isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';
import { once } from 'node:events';
import { origin, path } from './config.js';
import { ccloudMediaSource } from './ccloud-media.js';

// The subprocess gets only a short-lived, loopback-only read URL for one movie.
// Keep DNS, redirects, TLS verification and bounded byte ranges here.
const reserved = new BlockList();
for (const [prefix, bits] of [
  ['0.0.0.0',8], ['10.0.0.0',8], ['100.64.0.0',10], ['127.0.0.0',8], ['169.254.0.0',16],
  ['172.16.0.0',12], ['192.0.0.0',24], ['192.0.2.0',24], ['192.88.99.0',24], ['192.168.0.0',16],
  ['198.18.0.0',15], ['198.51.100.0',24], ['203.0.113.0',24], ['224.0.0.0',3]
] as const) reserved.addSubnet(prefix, bits, 'ipv4');
export function publicAddress(ip: string) {
  return isIPv4(ip) && !reserved.check(ip, 'ipv4');
}

export function videoOrigin(raw: string) {
  const internal = origin + path + '/api/media/ccloud/';
  const ticket = raw.startsWith(internal) ? ccloudMediaSource(raw.slice(internal.length)) : null;
  if (ticket) return ticket.url;
  const url = new URL(raw);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.origin === origin ||
      !/^[a-z0-9.-]+\.[a-z][a-z0-9-]*$/.test(url.hostname) || /(?:\.local|\.internal|\.localhost)\.?$/.test(url.hostname)) {
    throw new Error('ineligible_origin');
  }
  return url;
}

export type RangeBlock = { data: Buffer; size: number };
export type ReadRange = (start: number, end: number, signal: AbortSignal) => Promise<RangeBlock>;
// Restrict pooled sockets across movies. HTTPS keys include the server name.
const pool = {keepAlive:true, maxSockets:3, maxTotalSockets:6, maxFreeSockets:1, timeout:8000};
const httpsAgent = new HttpsAgent(pool);
const httpAgent = new HttpAgent(pool);
export function upstream(raw: string): ReadRange {
  const initial = videoOrigin(raw);
  for (const group of Object.values(networkInterfaces())) {
    for (const nic of group || []) {
      if (nic.family === 'IPv4' && publicAddress(nic.address)) reserved.addAddress(nic.address);
    }
  }
  // Only reuse a successfully validated redirect within this one playback.
  // DNS and address checks still run for every request. Discard stale links.
  let target: {url:URL; until:number}|undefined;
  const fetchBlock = async (start:number, end:number, signal:AbortSignal, url:URL):Promise<RangeBlock> => {
    for (let redirects = 0; redirects < 4; redirects++) {
      signal.throwIfAborted();
      const { address } = await lookup(url.hostname, { family: 4 });
      if (!publicAddress(address) || signal.aborted) throw new Error('origin_unavailable');
      const secure = url.protocol === 'https:';
      const response = await new Promise<IncomingMessage>((resolve, reject) => {
        const open = secure ? httpsRequest : httpRequest;
        const request = open({
          hostname: address, servername: url.hostname, path: url.pathname + url.search,
          headers: { Host: url.hostname, Range: 'bytes=' + start + '-' + end, 'Accept-Encoding': 'identity' },
          agent: secure ? httpsAgent : httpAgent, signal
        }, resolve);
        request.once('error', reject);
        request.end();
      });
      try {
        const h = response.headers;
        if ([301,302,303,307,308].includes(response.statusCode || 0) && h.location) {
          const next = new URL(h.location, url);
          if (next.protocol !== 'https:' || next.origin === origin) throw new Error('origin_redirect');
          url = videoOrigin(next.href);
          continue;
        }
        const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(h['content-range'] || '');
        const size = Number(range?.[3]);
        if (response.statusCode !== 206 || !range || !Number.isSafeInteger(size) || size <= start ||
            Number(range[1]) !== start || Number(range[2]) !== Math.min(size - 1, end) ||
            !/^(?:video\/|application\/(?:octet-stream|x-matroska|mp4)(?:;|$))/i.test(h['content-type'] || '') ||
            (h['content-encoding'] && h['content-encoding'] !== 'identity')) throw new Error('range_unsupported');
        const parts = [];
        const length = Number(range[2]) - start + 1;
        let n = 0;
        for await (const part of response) {
          n += part.length;
          if (n > length) throw new Error('origin_size');
          parts.push(part);
        }
        if (n !== length) throw new Error('origin_incomplete');
        if (url.href!==initial.href) target={url,until:Date.now()+45000};
        return { data: Buffer.concat(parts, n), size };
      } finally { response.destroy(); }
    }
    throw new Error('origin_redirect');
  };
  return async (start,end,stop)=>{
    const signal=AbortSignal.any([stop,AbortSignal.timeout(14000)]);
    const saved=target;
    if (saved && Date.now()<saved.until) {
      try { return await fetchBlock(start,end,signal,saved.url); }
      catch (error) {
        if (target===saved) target=undefined;
        if (signal.aborted || !(error instanceof Error) || error.message!=='range_unsupported') throw error;
      }
    }
    return fetchBlock(start,end,signal,initial);
  };
}

const chunkSize = 512 * 1024;
export class MediaReader {
  private cache = new Map<number, Promise<RangeBlock>>();
  private size?: number;
  private warming = 0;
  // Look ahead at most 1 MiB. Only a demand read may trigger this. Never
  // recursively download the movie when the encoder stops or changes source.
  private lookAhead(start:number, end:number) {
    for(let i=1;i<=2 && this.warming<2;i++){
      const offset=start+i*chunkSize;
      if (offset>end || this.cache.has(offset)) continue;
      this.warming++;
      void this.block(offset).catch(()=>{/* retry on demand */}).finally(()=>{this.warming--;});
    }
  }
  private token = '/' + randomBytes(24).toString('hex') + '/movie';
  private server = createServer((req, res) => {
    if (req.url !== this.token || !['HEAD', 'GET'].includes(req.method || '')) {
      res.writeHead(404).end();
      return;
    }
    void this.serve(req,res).catch(() => {
      if (!res.headersSent) res.writeHead(502).end();
      else res.destroy();
    });
  });
  private stop = new AbortController();
  private input?: Promise<string>;
  constructor(private read: ReadRange) {}

  open() {
    this.stop.signal.throwIfAborted();
    return this.input ??= new Promise<string>((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', () => {
        const a = this.server.address();
        if (!a || typeof a === 'string' || this.stop.signal.aborted) {
          this.server.close();
          return reject(new Error('input_closed'));
        }
        resolve('http://127.0.0.1:' + a.port + this.token);
      });
    });
  }

  private block(start: number) {
    this.stop.signal.throwIfAborted();
    let task = this.cache.get(start);
    if (task) this.cache.delete(start);
    else {
      task = this.read(start, start + chunkSize - 1, this.stop.signal).then(result => {
        if (this.size && this.size !== result.size) throw new Error('origin_changed');
        this.size = result.size;
        return result;
      }).catch(error => {
        if (this.cache.get(start) === task) this.cache.delete(start);
        throw error;
      });
    }
    this.cache.set(start,task);
    // Every new FFmpeg seek reopens the header and the MKV seek table.
    // Pin both ends so a slow remote index read never blocks each segment.
    // 40 blocks total = 20 MiB, including the 4 MiB probe and 1 MiB tail.
    if (this.cache.size > 40) {
      const last=Math.floor(((this.size ?? 1)-1)/chunkSize)*chunkSize;
      for(const key of this.cache.keys()) {
        if(key<8*chunkSize || key>=last-chunkSize) continue;
        this.cache.delete(key);
        break;
      }
    }
    return task;
  }

  private async serve(req: IncomingMessage, res: ServerResponse) {
    const range = req.headers.range;
    const match = range?.match(/^bytes=(\d+)-(\d*)$/);
    if (range && !match) { res.writeHead(416).end(); return; }
    let pos = Number(match?.[1] || 0);
    const size = this.size ?? (await this.block(0)).size;
    const end = match?.[2] ? Math.min(Number(match[2]),size-1) : size-1;
    if (pos > end) { res.writeHead(416).end(); return; }
    res.writeHead(range ? 206 : 200, {
      'Accept-Ranges':'bytes','Content-Type':'application/octet-stream','Content-Length':end-pos+1,
      ...(range ? {'Content-Range':'bytes '+pos+'-'+end+'/'+size} : {})
    });
    if (req.method === 'HEAD') { res.end(); return; }
    const disconnect = new AbortController();
    res.once('close', () => disconnect.abort());
    while (pos <= end && !res.destroyed) {
      const start = pos - pos % chunkSize;
      const block=this.block(start);
      this.lookAhead(start,end);
      const {data} = await block;
      if (res.destroyed) return;
      this.lookAhead(start,end);
      const bytes = data.subarray(pos-start, end-start+1);
      if (!bytes.length) throw new Error('empty_read');
      pos += bytes.length;
      if (!res.write(bytes)) await once(res,'drain',{signal:disconnect.signal});
    }
    res.end();
  }
  close() {
    this.stop.abort();
    this.cache.clear();
    this.server.close();
    this.server.closeAllConnections();
  }
}
