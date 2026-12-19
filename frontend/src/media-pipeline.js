import {registerHls, segmentLoaded} from './metrics.js';
import {useEffect, useRef, useState} from 'react';
import {aheadOf, handoffReady, manualBoundary, nextRendition} from './sync-policy.js';

// A movie owns one visible player and at most one muted, detached replacement.
// Replacing a route never changes the playback clock or the room's source.
export function useMediaPipeline(options) {
  const latest=useRef(options);
  latest.current=options;
  const slot=useRef(null);
  const pipeline=useRef(null);
  const [switching,setSwitching]=useState(false);
  const {source,sourceURL,quality,videoRef,hlsRef,reload,setVideo}=options;
  const id=source?.id;
  useEffect(()=>{
    if (!id || !slot.current) return;
    const container=slot.current;
    let active=null, next=null, disposed=false;
    const live=s=>!disposed && !s.closed && latest.current.source?.id===id;
    const position=()=>Math.max(0,latest.current.position());
    const playing=()=>!latest.current.playback?.paused && !latest.current.playback?.waiting;

    function drop(s) {
      if (!s || s.closed) return;
      s.closed=true;
      clearTimeout(s.retryTimer);
      s.events.abort();
      s.video.pause();
      s.controller?.destroy();
      s.video.removeAttribute('src');
      s.video.load();
      s.video.remove();
    }
    function audio(s) {
      if (!live(s) || active!==s) return;
      const tracks=Array.from(s.controller?.audioTracks ?? s.video.audioTracks ?? []);
      latest.current.audio(tracks,s.controller?.audioTrack ?? tracks.findIndex(track=>track.enabled));
    }
    function show(s) {
      const old=active;
      next=null;
      active=s;
      const v=s.video;
      if (old) {
        v.volume=old.video.volume;
        v.muted=old.video.muted;
        old.video.pause();
      } else {
        v.volume=latest.current.volume;
        v.muted=latest.current.muted;
      }
      container.replaceChildren(v);
      videoRef.current=v;
      hlsRef.current=s.controller;
      setSwitching(false);
      latest.current.reset();
      latest.current.levels(s.controller?.levels ?? []);
      audio(s);
      setVideo(id,v);
      drop(old);
    }

    function fail(s,reason) {
      if (!live(s) || s.broken) return;
      const q=latest.current.quality;
      s.broken=true;
      if (next===s) {
        drop(s);
        next=null;
        setSwitching(false);
        if (s.light && !active.light) q.restore();
        else if (!active.broken) q.retain(active.preference);
        else if (s.light) q.restore();
        if (active.broken && (!s.light || !active.light)) latest.current.fail(reason);
        return;
      }
      if (next || active!==s) return;
      if (s.light && s.attempt>0) return q.restore();
      if (!s.light && q.automatic && !q.fallback) return q.reduce();
      if (s.attempt>0 || !s.online || (!s.light && reason==='decode')) return latest.current.fail(reason);
      // Rebuild a broken HLS connection once before trying the original file.
      // Keep any already playable frames available during the retry.
      s.retryTimer=setTimeout(()=>{
        if (!live(s) || active!==s || next || latest.current.sourceURL!==s.url) return;
        start(s.url,1);
      },600);
    }

    function applyChoice(s) {
      const hls=s.controller, q=latest.current.quality;
      if (!s.light || !hls?.levels.length) return;
      s.preference=q.preference;
      // Own quality choices for the server-generated ladder only. With
      // stock ABR, a slow first byte aborts a live FFmpeg job on the server.
      // Original third-party HLS playlists keep their own ABR controller.
      if (q.automatic && s.parsed) { s.samples=[]; return; }
      const index=q.automatic ? Math.min(hls.levels.length-1, s.initial) :
        Math.max(0,hls.levels.findLastIndex(level =>
          (parseInt(level.name,10) || level.height)<=Number(q.preference)));
      if (!s.parsed) {
        s.parsed=true;
        hls.startLevel=index;
        hls.loadLevel=index;
      } else if (hls.manualLevel!==index) {
        // A fast switch can abort a nearly complete download. With little
        // buffer left let that request finish and use the new level next.
        hls.autoLevelCapping=-1;
        if (s===active && playing() && aheadOf(s.video)<5) hls.loadLevel=index;
        else hls.nextLevel=index;
      }
    }

    function start(url,attempt=0) {
      const cfg=latest.current;
      const q=cfg.quality;
      const v=document.createElement('video');
      v.playsInline=true;
      v.preload='auto';
      v.muted=true;
      v.setAttribute('aria-label',cfg.source.title);
      const s={video:v,controller:null,events:new AbortController(),url,attempt,
        preference:q.preference,light:q.light,online:cfg.source.mode==='online',started:performance.now(),
        lastTime:-1,stalled:0,lastSeek:-Infinity,version:null};
      if (!active) show(s);
      else {
        next=s;
        setSwitching(true);
      }
      const listen=(target,type,fn)=>target?.addEventListener(type,fn,{signal:s.events.signal});
      listen(v,'error',()=>{if(v.error) fail(s,[3,4].includes(v.error.code)?'decode':'network');});
      // Some demuxers accept the audio track and silently discard the video.
      // Never promote such a replacement or acknowledge it as ready.
      listen(v,'loadeddata',()=>{
        if (s.online && !s.light && !q.nativeHls && !v.videoWidth) {
          v.dataset.audioOnly='true';
          v.pause();
          fail(s,'decode');
        }
      });
      listen(v,'loadedmetadata',()=>{audio(s);prepare(s);});
      listen(v,'canplay',()=>{if(live(s) && active===s) latest.current.buffering(false);prepare(s);});
      listen(v,'seeked',()=>prepare(s));
      for (const type of ['addtrack','removetrack','change']) listen(v.audioTracks,type,()=>audio(s));
      if (!(s.light || q.nativeHls) || cfg.nativeOnly) {
        v.src=url;
        v.load();
        return;
      }
      void import('hls.js').then(({default:Hls})=>{
        if (!live(s)) return;
        if (!Hls.isSupported()) throw Error('unsupported HLS');
        const saver=navigator.connection?.saveData;
        const windowConfig={maxBufferLength:saver?18:45,maxMaxBufferLength:saver?24:60,
          maxBufferSize:4*1024*1024,backBufferLength:10,preserveManualLevelOnError:true};
        const moving=playing();
        // On a draining connection start near the frame we'll need after
        // fetching the first chunk, not a fragment that's already ending.
        const rescuing=moving && q.automatic && s!==active && !active.light;
        const start=position();
        const lead=rescuing && active.video.duration-start>8 ? 2 : 0;
        if (moving && s.light && !q.automatic && s!==active && !active.light && !active.broken) {
          s.boundary=manualBoundary(active.video,start,latest.current.playback.rate);
          s.plannedVersion=latest.current.playback.version;
        }
        s.initial=!moving && !attempt ? 1 : 0;
        s.samples=[];
        const controller=s.controller=new Hls(s.light ? {
          ...windowConfig,capLevelToPlayerSize:false,
          startLevel:s.initial,
          startPosition:s.boundary ?? start+lead,manifestLoadingMaxRetry:1,levelLoadingMaxRetry:1,
          // A cold encoder may take up to 22s. Aborting at the HLS default
          // of 10s cancels its job and makes every retry start from scratch.
          fragLoadPolicy:{ default:{
            maxTimeToFirstByteMs:23000,maxLoadTimeMs:45000,
            timeoutRetry:{maxNumRetry:1,retryDelayMs:0,maxRetryDelayMs:0},
            errorRetry:{maxNumRetry:2,retryDelayMs:800,maxRetryDelayMs:3200}
          }}
        } : {...windowConfig,capLevelToPlayerSize:true});
        registerHls(v);
        listen(v,'seeking',()=>{s.samples=[];});
        function adapt(frag) {
          const index=frag.level;
          if (!s.light || !latest.current.quality.automatic || frag.type!=='main' ||
              !Number.isInteger(frag.sn) || index!==controller.manualLevel || !controller.levels.length) return;
          // A cold probe and the first keyframe can dominate fragment zero.
          // Keep the startup rendition until a subsequent sample arrives.
          if (frag.sn===0 && !playing()) return;
          const {start,end}=frag.stats.loading;
          if (!Number.isFinite(end-start) || end<=start || frag.duration<1) return;
          const rate=latest.current.playback?.rate || 1;
          s.samples.push((end-start)*rate/(1000*frag.duration));
          if (s.samples.length>4) s.samples.shift();
          const target=Math.min(controller.levels.length-1,nextRendition(index,aheadOf(v)/rate,s.samples));
          if (target!==index) {
            s.samples=[];
            controller.loadLevel=target;
          }
        }
        // The stream controller starts its next request synchronously in
        // FRAG_BUFFERED, before our listeners there. Select the level at
        // completed download, using only the already playable reserve.
        controller.on(Hls.Events.FRAG_LOADED,(_,data)=>{
          if (!live(s)) return;
          segmentLoaded(v,data);
          adapt(data.frag);
        });
        if (active===s) hlsRef.current=controller;
        controller.on(Hls.Events.ERROR,(_,error)=>{
          if (live(s) && error.fatal) fail(s,error.type===Hls.ErrorTypes.NETWORK_ERROR?'network':'decode');
        });
        controller.on(Hls.Events.MANIFEST_PARSED,()=>{
          if (!live(s)) return;
          applyChoice(s);
          if (active===s) latest.current.levels(controller.levels);
        });
        controller.on(Hls.Events.FRAG_BUFFERED,(_,data)=>{
          if (!live(s)) return;
          if (active===s) v.dispatchEvent(new Event('bufferchange'));
          else prepare(s);
        });
        controller.on(Hls.Events.AUDIO_TRACKS_UPDATED,()=>audio(s));
        controller.on(Hls.Events.AUDIO_TRACK_SWITCHING,(_,data)=>{
          if (live(s) && active===s) latest.current.selectedAudio(data.id);
        });
        controller.loadSource(url);
        controller.attachMedia(v);
      }).catch(()=>{
        if (!live(s)) return;
        if (!s.controller && v.canPlayType('application/vnd.apple.mpegurl')) {
          latest.current.native();
          if (q.nativeURL===url) {v.src=url;v.load();}
        } else fail(s,'decode');
      });
    }
    function prepare(s) {
      if (!live(s) || next!==s || s.broken || !latest.current.playback) return;
      const v=s.video;
      if (v.readyState<1 || !v.videoWidth) return;
      const now=performance.now(), clock=latest.current.playback;
      const goal=Math.min(Number.isFinite(v.duration)?v.duration:Infinity,position());
      const gap=Math.abs(v.currentTime-goal);
      const moving=playing();
      // Do not immediately seek back into the previous fragment. An explicit
      // pause or seek supersedes a planned switch, even during preparation.
      if (s.boundary!=null) {
        if (clock.version===s.plannedVersion && moving && goal<s.boundary) return;
        s.boundary=null;
      }
      // A stalled original can consume half the available bandwidth forever.
      // Once the first replacement fragment exists and the old player cannot
      // advance, release the competing HTTP request. The active clock handler
      // positions this new stream, without changing the other viewer's clock.
      if (s.light && !active.light && moving && !active.video.seeking &&
          (active.broken || (active.stalled && now-active.stalled>950)) &&
          v.buffered.length && v.buffered.end(0)-v.buffered.start(0)>0.4) {
        show(s);
        return;
      }
      const changed=s.version!==clock.version;
      const covered=aheadOf(v,goal);
      if (!changed && moving && s.frame>goal+0.07) return;
      // Seek once on metadata / intentional moves. Wait for continuous data
      // before fine alignment so an old seek can never win the handoff.
      if (changed || (!v.seeking && gap>0.14 &&
          (covered>=Math.min(1.3*clock.rate,v.duration-goal)-0.06 || !moving || (gap>8 && now-s.lastSeek>6500)))) {
        s.version=clock.version;
        if (gap>0.08) {
          s.lastSeek=now;
          // Leave time for decoding. A slow seek to a moving clock can
          // otherwise trigger another seek before a single frame is shown.
          const lead=moving && covered>=1.8*clock.rate ? 0.36*clock.rate : 0;
          s.frame=goal+lead;
          v.currentTime=s.frame;
          return;
        }
      }
      if (handoffReady(v,goal,moving,clock.rate)) show(s);
    }
    const timer=setInterval(()=>{
      if (next) {
        if (performance.now()-next.started>25000) fail(next,'timeout');
        else prepare(next);
      }
      const s=active;
      if (!s || !s.online || s.broken || !live(s)) return;
      const v=s.video;
      const waiting=v.readyState<2 || !v.videoWidth || v.seeking || (!v.paused && playing() && v.readyState<3);
      if (!waiting || (v.videoWidth && v.currentTime!==s.lastTime) || v.ended) {
        s.lastTime=v.currentTime;
        s.stalled=0;
        if (!waiting) latest.current.buffering(false);
        return;
      }
      const now=performance.now();
      if (!s.stalled) s.stalled=now;
      if (now-s.stalled>700) latest.current.buffering(true);
      if (!next && now-s.stalled>(s.light?23000:14000)) fail(s,'timeout');
    },200);

    pipeline.current=(url,explicit)=>{
      if (!url) return;
      if (next && (next.url!==url || (explicit && next.attempt))) {
        drop(next);
        next=null;
        setSwitching(false);
      }
      if (next) return applyChoice(next);
      if (active?.url===url) {
        if (!active.light) active.preference=latest.current.quality.preference;
        if (active.broken && explicit) start(url);
        else applyChoice(active);
        return;
      }
      start(url);
    };
    return ()=>{
      disposed=true;
      pipeline.current=null;
      clearInterval(timer);
      drop(next);
      drop(active);
      videoRef.current=null;
      hlsRef.current=null;
      setVideo(id,null);
      setSwitching(false);
    };
  },[id,reload,setVideo,videoRef,hlsRef,Boolean(sourceURL)]);
  const lastChoice=useRef(quality.selection);
  useEffect(()=>{
    const explicit=lastChoice.current!==quality.selection;
    lastChoice.current=quality.selection;
    pipeline.current?.(sourceURL,explicit);
  },[sourceURL,id,reload,quality.preference,quality.selection,options.nativeOnly]);
  return {slot,switching};
}
