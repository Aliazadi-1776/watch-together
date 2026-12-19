import { createHash } from 'node:crypto';
import { readFileSync, accessSync, constants } from 'node:fs';
import { rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { origin, path } from './config.js';
import { ccloudMediaAddress, ccloudMediaLink, ccloudMediaSource } from './ccloud-media.js';
import type { OnlineSource } from './room.js';

type Video = Pick<OnlineSource,'mode'|'format'|'title'|'details'|'url'>;
type Entry = { id:string; video:Video; relay:boolean; duration:number; position:number; at:number };
const limit=40;
const prefix=ccloudMediaAddress('');
const position=z.number().finite().min(0).max(86400);
const sample=z.object({sourceId:z.uuid(),version:z.number().int().nonnegative(),duration:position.positive(),
  position,ended:z.boolean()}).strict();
const item=z.string().regex(/^[a-f0-9]{64}$/);
export const historyAction=z.discriminatedUnion('action',[
  z.object({action:z.literal('list')}).strict(),
  z.object({action:z.literal('remove'),id:item}).strict(),
  z.object({action:z.literal('resume'),id:item,current:z.uuid().nullable(),restart:z.boolean()}).strict()
]);

// One private, bounded list for this one-room installation. The public list
// never includes a URL or ticket. Only currently playing media can be saved.
export class RoomHistory {
  private entries:Entry[]=[];
  private removed?:string;
  private pending: Promise<void>=Promise.resolve();
  private file?:string;
  private generation='';
  private high=0;
  private failed=false;
  constructor(directory=process.env.WATCH_HISTORY_DIR) {
    if (!directory) return;
    accessSync(directory,constants.W_OK);
    this.file=join(directory,'room.json');
    try {
      const data=JSON.parse(readFileSync(this.file,'utf8'));
      if (!Array.isArray(data) || data.some(entry=>!item.safeParse(entry.id).success ||
          !entry.video?.url || !position.safeParse(entry.position).success ||
          !position.positive().safeParse(entry.duration).success)) throw Error('invalid_history');
      this.entries=data.slice(0,limit);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code!=='ENOENT') throw e;
    }
  }

  private persist() {
    const file=this.file;
    if (!file) return;
    const data=JSON.stringify(this.entries);
    this.pending=this.pending.then(async()=>{
      await writeFile(file+'.tmp',data,{mode:0o600});
      await rename(file+'.tmp',file);
      this.failed=false;
    }).catch(()=>{this.failed=true;console.warn('watch_history_write_failed');});
  }
  async flush() { await this.pending; return !this.failed; }
  list() {
    return this.entries.map(({id,video,position,duration,at})=>({
      id,title:video.title,poster:video.details?.poster,position,duration,at
    }));
  }
  private normalize(source: OnlineSource) {
    const {mode,format,title,details}=source;
    const relay=source.url.startsWith(prefix);
    const url=relay ? ccloudMediaSource(source.url.slice(prefix.length))?.url.href : source.url;
    if (!url || (!relay && url.startsWith(origin+path+'/api/'))) return;
    const video={mode,format,title,details,url};
    // Different encodes of the same catalog episode share its history entry.
    const name=details?.subtitleTitle;
    const identity=name && (details?.year || details?.episode) ?
      JSON.stringify([name.toLowerCase(),details.year,details.episode?.season,details.episode?.episode]) : url;
    return {id:createHash('sha256').update(identity).digest('hex'),relay,video};
  }
  mark(source:OnlineSource, version:number, clock:number, data:unknown) {
    const parsed=sample.safeParse(data);
    if (!parsed.success || this.removed===source.id) return false;
    const event=parsed.data;
    if (event.sourceId!==source.id || event.version!==version ||
        event.position>clock+2 || event.position>event.duration+1 ||
        (event.ended && event.duration-event.position>2)) return false;
    const current=this.normalize(source);
    if (!current) return false;
    const generation=source.id+':'+version;
    // Slow or buffered clients must not rewind the list. An intentional seek
    // has a new version, and can legitimately move the checkpoint backwards.
    if (generation!==this.generation) { this.generation=generation;this.high=0; }
    if (event.position<this.high) return false;
    const done=event.ended || event.duration-event.position<Math.min(8,event.duration*0.02);
    this.high=done ? Infinity : event.position;
    const at=Date.now();
    const row={...current,position:done?0:Math.min(event.duration,event.position),
      duration:event.duration,at};
    this.entries=[row,...this.entries.filter(entry=>entry.id!==row.id)].slice(0,limit);
    this.persist();
    return true;
  }
  remove(id:string, playing?: OnlineSource) {
    if (playing && this.normalize(playing)?.id===id) this.removed=playing.id;
    this.entries=this.entries.filter(row=>row.id!==id);
    this.persist();
  }
  get(id:string) {
    const row=this.entries.find(entry=>entry.id===id);
    if (!row) return;
    // The signing key changes at restart. Re-issue only previously verified
    // relay sources through the original allowlist and normal playback checks.
    const url=row.relay ? ccloudMediaLink(row.video.url) : row.video.url;
    if (!url) return;
    return {video:{...row.video,url,autoplay:true},position:row.position};
  }
}
