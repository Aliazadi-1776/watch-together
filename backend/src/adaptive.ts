import { Controller, Get, HttpException, Injectable, OnApplicationShutdown, Param, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { spawn } from 'node:child_process';
import { Auth } from './auth.js';
import { path, transcodeEnabled } from './config.js';
import { MediaReader, upstream, type ReadRange } from './media-reader.js';
import { Room } from './room.js';

const seconds = 4;
const maximum = 36 * 1024 * 1024;
const ladder = [
  {height:144, video:82, audio:32, peak:205},
  {height:240, video:172, audio:40, peak:320},
  {height:360, video:385, audio:56, peak:565},
  {height:480, video:710, audio:80, peak:990},
  {height:720, video:1370, audio:96, peak:1790}
];
type Profile = typeof ladder[number];
type Info = { duration:number; width:number; height:number; profiles:Profile[] };
const flags = ['-hide_banner','-loglevel','error','-protocol_whitelist','http,tcp',
  '-format_whitelist','mov,mp4,m4a,3gp,3g2,mj2,matroska,webm'];
const normalProbe = [...flags,'-probesize','4000000','-analyzeduration','3500000'];
const quickProbe = [...flags,'-probesize','786432','-analyzeduration','500000'];

function run(tool: 'ffmpeg' | 'ffprobe', args: string[], signal: AbortSignal, max: number) {
  return new Promise<Buffer>((resolve,reject) => {
    signal.throwIfAborted();
    // Never pass credentials, the media URL, or user text to the subprocess.
    const child = spawn(tool, args, { stdio:['ignore','pipe','ignore'], env:{ PATH:process.env.PATH, LC_ALL:'C' } });
    const chunks: Buffer[] = [];
    let size = 0;
    const terminate = () => { child.kill('SIGKILL'); };
    const timer = setTimeout(terminate, tool === 'ffprobe' ? 16000 : 22000);
    signal.addEventListener('abort', terminate,{once:true});
    child.stdout.on('data', (data:Buffer) => {
      size += data.length;
      if (size > max) terminate();
      else chunks.push(data);
    });
    child.once('error', () => reject(new Error('worker_missing')));
    child.once('close',code => {
      clearTimeout(timer);
      signal.removeEventListener('abort',terminate);
      if (signal.aborted || code !== 0 || !size || size > max) reject(new Error('worker_failed'));
      else resolve(Buffer.concat(chunks,size));
    });
  });
}

type EncodeJob = {
  result:Promise<Buffer>;
  controller:AbortController;
  speculative:boolean;
  consumers:number;
};

export class Renditions {
  private stop = new AbortController();
  private reader: MediaReader;
  private info?: Promise<Info>;
  private jobs = new Map<string,EncodeJob>();
  private cache = new Map<string,Buffer>();
  private bytes = 0;
  private tail: Promise<unknown> = Promise.resolve();

  private probeFlags:string[];
  constructor(read:ReadRange, compact=false) {
    this.reader=new MediaReader(read);
    this.probeFlags=compact ? quickProbe : normalProbe;
  }

  private async probe():Promise<Info> {
    const input = await this.reader.open();
    const meta = await run('ffprobe',[...this.probeFlags,'-threads','1','-select_streams','V:0','-show_entries',
      'format=duration:stream=width,height','-of','json',input],this.stop.signal,65536);
    const parsed = JSON.parse(meta.toString('utf8'));
    const duration = Number(parsed.format?.duration);
    const { width, height } = parsed.streams?.[0] ?? {};
    if (!Number.isFinite(duration) || duration < 1 || duration > 86400 ||
      !Number.isInteger(width) || !Number.isInteger(height) || width<2 || height<2 ||
      width>8192 || height>8192 || width*height>10000000) throw new Error('unsupported_media');
    return {duration,width,height,profiles:ladder.filter(p=>p.height<=height || p===ladder[0])};
  }

  private details() {
    this.stop.signal.throwIfAborted();
    return this.info ??= this.probe().catch(error=>{
      if (this.probeFlags!==quickProbe || this.stop.signal.aborted) throw error;
      this.probeFlags=normalProbe;
      return this.probe();
    }).catch(error=>{this.info=undefined;throw error;});
  }
  async master() {
    const {profiles, width, height} = await this.details();
    const resolution = (p:Profile) => {
      const ratio = Math.min(1, p.height/height, Math.ceil(p.height*16/9)/width);
      return [width,height].map(value=>2*Math.floor(Math.round(value*ratio)/2)).join('x');
    };
    return ['#EXTM3U','#EXT-X-VERSION:3','#EXT-X-INDEPENDENT-SEGMENTS',...profiles.flatMap(p => [
      '#EXT-X-STREAM-INF:BANDWIDTH='+p.peak*1000+',RESOLUTION='+resolution(p)+',NAME="'+p.height+'p"',p.height+'/list.m3u8'
    ]),''].join('\n');
  }
  private async select(variant:string) {
    const {profiles,duration} = await this.details();
    const requested = ladder.find(p=>String(p.height)===variant);
    const profile = requested && profiles.findLast(p=>p.height<=requested.height);
    if (!profile) throw new HttpException({error:'invalid_quality'},404);
    // Container/audio rounding often adds a few milliseconds. Never make
    // FFmpeg seek beyond the last video frame for a separate, empty fragment.
    const count=Math.max(1,Math.ceil((duration-0.25)/seconds));
    return {profile,duration,count};
  }
  async playlist(variant:string) {
    const {count,duration} = await this.select(variant);
    const entries = ['#EXTM3U','#EXT-X-VERSION:3','#EXT-X-PLAYLIST-TYPE:VOD',
      '#EXT-X-INDEPENDENT-SEGMENTS','#EXT-X-TARGETDURATION:'+seconds,'#EXT-X-MEDIA-SEQUENCE:0'];
    for(let i=0;i<count;i++) entries.push('#EXTINF:'+(i===count-1 ? duration-i*seconds : seconds).toFixed(6)+',',i+'.ts');
    return [...entries,'#EXT-X-ENDLIST',''].join('\n');
  }
  // Overlap encoding with the current download only for lower qualities.
  // Never chain speculative requests. A real request can take over or preempt it.
  warmNext(variant:string, index:number) {
    if (Number(variant)>360 || this.jobs.size || this.stop.signal.aborted) return;
    void this.segment(variant,index+1,undefined,true).catch(()=>{ /* The player retries on demand. */ });
  }

  // Each response owns one subscription, even if the request shares a job
  // with another viewer. A cancelled download releases its queue slot immediately.
  private subscribe(key:string, job:EncodeJob, signal?:AbortSignal) {
    job.speculative=false;
    job.consumers++;
    if (!signal) return job.result;
    return new Promise<Buffer>((resolve,reject)=>{
      const cancel=()=>{
        if (--job.consumers===0 && this.jobs.get(key)===job) {
          this.jobs.delete(key);
          job.controller.abort();
        }
        reject(new Error('abandoned_segment'));
      };
      signal.addEventListener('abort',cancel,{once:true});
      job.result.then(value=>{
        signal.removeEventListener('abort',cancel);
        resolve(value);
      },error=>{
        signal.removeEventListener('abort',cancel);
        reject(error);
      });
    });
  }

  async segment(variant:string, index:number, signal?:AbortSignal, speculative=false) {
    const {profile,count,duration} = await this.select(variant);
    if (!Number.isSafeInteger(index) || index<0 || index>=count) throw new HttpException({error:'invalid_segment'},404);
    signal?.throwIfAborted();
    this.stop.signal.throwIfAborted();
    const key = profile.height+'/'+index;
    const cached = this.cache.get(key);
    if (cached) {
      this.cache.delete(key);
      this.cache.set(key,cached);
      return cached;
    }
    if (speculative && this.jobs.size) throw new Error('encoder_in_use');
    const same=this.jobs.get(key);
    if (same) return this.subscribe(key,same,signal);
    for (const [otherKey,other] of this.jobs) {
      if (other.speculative) {
        this.jobs.delete(otherKey);
        other.controller.abort();
      }
    }
    if (this.jobs.size>=6) throw new HttpException({error:'encoder_busy'},503);
    // Keep the worker serialized, including while a cancelled process is exiting.
    const controller=new AbortController();
    const stop=AbortSignal.any([controller.signal,this.stop.signal]);
    const pending:Promise<Buffer> = this.tail.then(async()=>{
      stop.throwIfAborted();
      const data = await this.encode(profile,index,index===count-1 ? duration-index*seconds : seconds,stop);
      stop.throwIfAborted();
      while(this.bytes+data.length>maximum && this.cache.size) {
        const oldest=this.cache.keys().next().value!;
        this.bytes-=this.cache.get(oldest)!.length;
        this.cache.delete(oldest);
      }
      this.cache.set(key,data);
      this.bytes+=data.length;
      return data;
    }).finally(()=>{
      if (this.jobs.get(key)?.controller===controller) this.jobs.delete(key);
    });
    const job={result:pending,controller,speculative,consumers:0};
    this.jobs.set(key,job);
    this.tail=pending.then(()=>{},()=>{});
    return speculative ? pending : this.subscribe(key,job,signal);
  }
  private async encode(p:Profile, index:number, length:number, signal:AbortSignal) {
    const input = await this.reader.open();
    const at = String(index*seconds);
    const filters = "scale=w='min(iw,"+Math.ceil(p.height*16/9)+")':h='min(ih,"+p.height+")':force_original_aspect_ratio=decrease:force_divisible_by=2:flags=fast_bilinear,setsar=1,fps=24,format=yuv420p";
    // Each chunk starts at a keyframe on the original timeline. No re-encoding
    // of preceding segments is needed after a long seek.
    // At zero, a seek would make this mirror traverse the MKV index before
    // delivering the first frame. Preserve precise input seeks everywhere else.
    const seek=index===0 && this.probeFlags===quickProbe ? [] : ['-ss',at];
    return run('ffmpeg',['-nostdin',...this.probeFlags,'-threads','1',...seek,'-i',input,
      '-t',length.toFixed(6),'-map','0:V:0','-map','0:a:0?','-map_metadata','-1','-map_chapters','-1',
      '-sn','-dn','-filter_threads','1','-vf',filters,'-c:v','libx264','-threads:v','1',
      '-preset',p.height>=480?'superfast':'ultrafast','-tune','zerolatency','-g','96','-sc_threshold','0',
      '-b:v',p.video+'k','-maxrate',Math.round(p.video*1.08)+'k','-bufsize',p.video*2+'k',
      '-c:a','aac','-threads:a','1','-ac',p.height===144 ? '1' : '2','-ar','48000','-b:a',p.audio+'k',
      '-output_ts_offset',at,'-muxdelay','0','-muxpreload','0','-f','mpegts','pipe:1'
    ],signal,3*1024*1024);
  }
  close() {
    this.stop.abort();
    this.reader.close();
    this.jobs.clear();
    this.cache.clear();
    this.bytes=0;
  }
}

@Injectable()
export class AdaptiveMedia implements OnApplicationShutdown {
  private current?: {id:string; movie:Renditions};
  private idle?:NodeJS.Timeout;
  constructor(private room:Room) {
    room.onMediaReset=()=>this.clear();
  }
  protected input(url:string) { return upstream(url); }
  get(id:string) {
    const src=this.room.source;
    if (!transcodeEnabled || src?.mode!=='online' || src.id!==id || src.format==='m3u8')
      throw new HttpException({error:'invalid_source'},404);
    if (this.current?.id!==id) {
      this.clear();
      const compact=src.format==='mkv' && new URL(src.url).hostname.endsWith('.abrtech.top');
      this.current={id,movie:new Renditions(this.input(src.url),compact)};
    }
    clearTimeout(this.idle);
    this.idle=setTimeout(()=>this.clear(),150000);
    this.idle.unref();
    return this.current.movie;
  }
  owns(id:string, movie:Renditions) {
    return this.room.source?.id===id && this.current?.movie===movie;
  }
  clear() {
    clearTimeout(this.idle);
    this.current?.movie.close();
    this.current=undefined;
  }
  onApplicationShutdown() { this.clear(); }
}

@Controller(path+'/api/quality')
export class QualityController {
  constructor(private auth:Auth,private media:AdaptiveMedia) {}
  @Get(':source/:level/:part')
  async fragment(@Req() req:Request,@Res() res:Response,@Param('source') id:string,
    @Param('level') level:string,@Param('part') part:string) {
    return this.serve(req,res,id,level,part);
  }
  @Get(':source/index.m3u8')
  async master(@Req() req:Request,@Res() res:Response,@Param('source') id:string) {
    return this.serve(req,res,id);
  }
  private async serve(req:Request,res:Response,id:string,level?:string,part?:string) {
    const session=this.auth.byCookie(req.headers.cookie);
    if (!session) throw new HttpException({error:'sign_in'},401);
    if (!this.auth.permit('adaptive:'+session.user.id,120,60000)) throw new HttpException({error:'try_later'},429);
    const segment=part?.match(/^(\d{1,5})\.ts$/);
    if (level && (!ladder.some(profile=>String(profile.height)===level) || (!segment && part!=='list.m3u8')))
      throw new HttpException({error:'unknown_segment'},404);
    const request=new AbortController();
    const cancel=()=>request.abort();
    res.once('close',cancel);
    let movie:Renditions|undefined;
    try {
      movie=this.media.get(id);
      const data=level ? segment ? await movie.segment(level,Number(segment[1]),request.signal)
        : await movie.playlist(level) : await movie.master();
      if (res.destroyed) return;
      if (!this.media.owns(id,movie)) throw new HttpException({error:'stale_playback'},410);
      res.set('Cache-Control','private, no-store').type(segment?'video/mp2t':'application/vnd.apple.mpegurl').send(data);
      if (segment && level && !request.signal.aborted) movie.warmNext(level,Number(segment[1]));
    } catch (error) {
      if (res.destroyed) return;
      if (movie && !this.media.owns(id,movie)) throw new HttpException({error:'stale_playback'},410);
      if (error instanceof HttpException) throw error;
      throw new HttpException({error:'quality_unavailable'},502);
    } finally {res.off('close',cancel);}
  }
}
