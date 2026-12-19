import React, { useEffect, useRef, useState } from 'react';
import { ArrowDownToLine, Captions, Keyboard, ChevronDown, Link2, Maximize, Maximize2, Minimize2, Pause, PictureInPicture2, Play, RotateCcw, RotateCw, ScreenShareOff, Search, Settings, Shrink, Volume2, VolumeX } from 'lucide-react';
import { aheadOf, localCorrection, downloadTrack, timelineAhead } from './sync-policy.js';
import { useQuality, QualityDialog, usePlaybackBuffer } from './quality.jsx';
import { useMediaPipeline } from './media-pipeline.js';
import { playerKey } from './player-keys.js';
import { SubtitleDialog, KeyDialog } from './subtitle-dialog.jsx';
import { SubtitleLayer, useCaptions } from './captions.jsx';
import { VoiceControls, VoiceStatus } from './voice-panel.jsx';
import { DisplayVideo } from './display.jsx';
import { number } from './service.js';

const speeds = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
const finiteDuration = (video) => Number.isFinite(video?.duration) && video.duration > 0 ? video.duration : 0;
const languageNames = new Intl.DisplayNames(['fa'], { type: 'language', fallback: 'none' });

function audioName(track, index) {
  const code = track.lang || track.language;
  try { return track.name || track.label || languageNames.of(code) || 'صدا ' + number.format(index + 1); }
  catch { return 'صدا ' + number.format(index + 1); }
}
const clock = (seconds) => {
  const total = Math.floor(seconds || 0);
  const part = (n) => String(n).padStart(2, '0');
  return (total >= 3600 ? part(Math.floor(total / 3600)) + ':' : '') + part(Math.floor(total / 60) % 60) + ':' + part(total % 60);
};
const roomTime = (offset) => offset === null ? Date.now() : performance.timeOrigin + performance.now() + offset;
export const estimate = (playback, offset) => playback
  ? playback.position + (playback.paused || playback.waiting ? 0 : Math.max(0, roomTime(offset) - playback.at) / 1000 * playback.rate) : 0;

export function Player({
  state, offset, online, socket, display, isHost, localURL, remote, streamStatus, retryStream, command, preview, video, setVideo, marquee,
  compact, indicators, mobileNav, mobileSheet, sourcePicker, voice, voiceOutput, catalog, openCatalog, immersive, onImmersive, syncRequest
}) {
  const panel = useRef(null);
  const remoteVideo = useRef(null);
  const sourceVideo = useRef(null);
  const appliedPlayback = useRef(null);
  const appliedSync = useRef(syncRequest);
  const pending = useRef(null);
  const [reload, setReload] = useState(0);
  const screenSource = state?.source;
  const playback = state?.playback;
  const intent = preview?.sourceId === screenSource?.id ? preview : null;
  const paused = intent?.paused ?? playback?.paused;
  const live = screenSource?.mode === 'screen';
  const guestStream = (live || screenSource?.mode === 'local') && !isHost;
  const [info, setInfo] = useState({ position: 0, duration: 0 });
  const [failed, setFailed] = useState(false);
  const [autoplay, setAutoplay] = useState(false);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [resolution, setResolution] = useState(0);
  const [openOptions, setOpenOptions] = useState('');
  const [levels, setLevels] = useState([]);
  const [selectedLevel, setSelectedLevel] = useState(-1);
  const [audioTracks, setAudioTracks] = useState([]);
  const [selectedAudio, setSelectedAudio] = useState(-1);
  const hlsController = useRef(null);
  const [expanded, setExpanded] = useState(false);
  const [fullscreenActive, setFullscreenActive] = useState(false);
  const [fillFrame, setFillFrame] = useState(false);
  const [scrub, setScrub] = useState(null);
  const [buffering, setBuffering] = useState(false);
  const timeline = useRef(null);

  const [controlsOpen, setControlsOpen] = useState(false);
  const hideTimer = useRef(null);
  const keyboard = useRef(false);
  const interacting = useRef(false);
  const [overlay, setOverlay] = useState('');
  const [feedback, setFeedback] = useState('');
  const feedbackTimer = useRef(null);
  const subtitleCache = useRef(new Map());
  useEffect(() => {
    setOverlay('');
    setFeedback('');
    return () => clearTimeout(feedbackTimer.current);
  }, [screenSource?.id]);
  function announce(text) {
    setFeedback(text);
    clearTimeout(feedbackTimer.current);
    feedbackTimer.current = setTimeout(() => setFeedback(''), 1350);
  }
  function openOverlay(name) {
    setOpenOptions('');
    setOverlay(name);
  }
  function closeOverlay(text) {
    setOverlay('');
    if (text) announce(text);
  }

  function hideControls() {
    clearTimeout(hideTimer.current);
    setControlsOpen(false);
    setOpenOptions('');
  }

  function showControls(hold = false) {
    clearTimeout(hideTimer.current);
    setControlsOpen(true);
    if (!hold && !keyboard.current && !interacting.current && !openOptions) {
      hideTimer.current = setTimeout(hideControls, 3200);
    }
  }

  useEffect(() => () => clearTimeout(hideTimer.current), []);
  useEffect(() => {
    if (controlsOpen && !openOptions && !keyboard.current && !interacting.current) {
      clearTimeout(hideTimer.current);
      hideTimer.current = setTimeout(hideControls, 3200);
    }
  }, [controlsOpen, openOptions]);
  useEffect(() => {
    if (!openOptions) return;
    function outside(event) {
      if (!panel.current?.contains(event.target)) hideControls();
    }
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [openOptions]);
  const playbackRef = useRef(playback);
  playbackRef.current = playback;
  const quality = useQuality(screenSource, state?.adaptiveMedia, announce);
  const [nativeOnly,setNativeOnly]=useState(false);
  const sourceURL = screenSource?.mode === 'online' ? (nativeOnly ? quality.nativeURL : quality.url) : !live && isHost ? localURL : null;
  const sourceFormat = screenSource?.format;
  const presentation = guestStream ? remoteVideo.current : video;
  const subtitles = useCaptions(presentation, sourceFormat === 'mkv' ? screenSource.url || sourceURL : null, screenSource?.id);

  const filmGain = voice.speaking && !voice.muted ? 0.55 : voice.mic ? 0.85 : 1;
  const {slot,switching}=useMediaPipeline({
    source:screenSource, sourceURL, quality, videoRef:sourceVideo, hlsRef:hlsController,
    reload, setVideo, nativeOnly, native:()=>setNativeOnly(true), playback, volume:volume*filmGain, muted,
    position:()=>estimate(playback,offset.current), fail:setFailed, buffering:setBuffering,
    levels:items=>setLevels(items.map(({height,bitrate},index)=>({height,bitrate,index}))),
    audio:(items,selected)=>{setAudioTracks(items.map(audioName));setSelectedAudio(selected);},
    selectedAudio:setSelectedAudio,
    reset:()=>{
      setResolution(0);
      setSelectedLevel(-1);
      setFailed(false);
      setAutoplay(false);
      setBuffering(false);
      pending.current=null;
      appliedPlayback.current=null;
    }
  });
  usePlaybackBuffer({video, playback, source:screenSource, quality, socket, online, blocked:autoplay,
    failed, hlsController, diagnostics:state?.playbackStats, offset, estimate, switching});
  useEffect(() => {
    setInfo({ position: 0, duration: 0 });
    setAutoplay(false);
    setFailed(false);
    setBuffering(false);
    setResolution(0);
    setScrub(null);
    setOpenOptions('');
    setControlsOpen(false);
    interacting.current = false;
  }, [screenSource?.id, reload]);

  // Native range inputs can lose a touch or focus without a change event.
  // A preview is local only and must never override the next room position.
  useEffect(() => {
    if (!interacting.current) setScrub(null);
  }, [playback?.version, video, online]);
  useEffect(() => {
    const slider = timeline.current;
    if (!slider) return;
    const commit = () => {
      const seconds = Number(slider.value);
      setScrub(null);
      if (slider === timeline.current && !slider.disabled) command('seek', seconds);
    };
    const cancel = () => { interacting.current = false; setScrub(null); };
    slider.addEventListener('change', commit);
    window.addEventListener('blur', cancel);
    document.addEventListener('visibilitychange', cancel);
    return () => {
      slider.removeEventListener('change', commit);
      window.removeEventListener('blur', cancel);
      document.removeEventListener('visibilitychange', cancel);
    };
  }, [screenSource?.id, online, reload]);

  function chooseAudio(index) {
    if (hlsController.current) hlsController.current.audioTrack = index;
    else {
      const tracks = Array.from(sourceVideo.current?.audioTracks ?? []);
      for (const [position, track] of tracks.entries()) track.enabled = position === index;
    }
    setSelectedAudio(index);
  }

  useEffect(() => {
    const element = remoteVideo.current;
    if (!element || !remote || !guestStream) return;
    element.muted = muted;
    element.volume = volume * filmGain;
    element.srcObject = remote;
    element.play().catch((error) => {
      if (element.srcObject === remote && error.name === 'NotAllowedError') setAutoplay(true);
    });
    return () => { element.srcObject = null; };
  }, [remote, guestStream]);

  useEffect(() => {
    const element = guestStream ? remoteVideo.current : video;
    if (!element) return;
    const updateResolution = () => setResolution(element.videoHeight || 0);
    element.addEventListener('loadedmetadata', updateResolution);
    element.addEventListener('resize', updateResolution);
    updateResolution();
    return () => {
      element.removeEventListener('loadedmetadata', updateResolution);
      element.removeEventListener('resize', updateResolution);
    };
  }, [guestStream, video, screenSource?.id]);

  useEffect(() => {
    const element = guestStream ? remoteVideo.current : video;
    if (!element) return;
    element.muted = muted;
    const target = volume * filmGain;
    // A replacement video should never start at full volume during a call.
    if (element.readyState < 2) {
      element.volume = target;
      return;
    }
    const from = element.volume;
    if (Math.abs(from - target) < .001) return;
    const start = performance.now();
    const duration = target < from ? 130 : 330;
    const timer = setInterval(() => {
      const progress = Math.min(1, (performance.now() - start) / duration);
      element.volume = from + (target - from) * progress;
      if (progress === 1) clearInterval(timer);
    }, 25);
    return () => clearInterval(timer);
  }, [guestStream, video, remote, muted, volume, filmGain, screenSource?.id]);

  useEffect(() => {
    if (!video || video !== sourceVideo.current || !sourceURL || guestStream) return;
    const changes=['timeupdate','durationchange','loadedmetadata','progress','seeking','seeked','emptied','bufferchange'];
    const tick = () => {
      const duration=finiteDuration(video);
      setInfo({position:video.currentTime, duration, media:video,
        download:downloadTrack(video,duration), ahead:timelineAhead(video,video.currentTime,duration)});
    };
    const playing = () => {
      if (!video.videoWidth) return;
      setFailed(false);
      setAutoplay(false);
      setBuffering(false);
    };
    const end = () => {
      const current = playbackRef.current;
      if (video === sourceVideo.current && video.ended && current && !current.paused && !current.waiting &&
          estimate(current, offset.current) >= finiteDuration(video) - 1) {
        void command('ended', finiteDuration(video));
      }
    };
    for (const name of changes) video.addEventListener(name, tick);
    video.addEventListener('playing', playing);
    video.addEventListener('ended', end);
    tick();
    return () => {
      for (const name of changes) video.removeEventListener(name, tick);
      video.removeEventListener('playing', playing);
      video.removeEventListener('ended', end);
    };
  }, [video, sourceURL, guestStream, online]);

  useEffect(() => {
    if (!video || video !== sourceVideo.current || !playback || !sourceURL || guestStream) return;
    let live = true;
    let startTimer;
    const clockDeadline = performance.now() + 1000;
    function synchronize() {
      if (!live || video !== sourceVideo.current || video.readyState < 1 || failed) return;
      if (video.dataset.audioOnly === 'true') {
        if (!video.paused) video.pause();
        return;
      }
      const current = playback;
      clearTimeout(startTimer);
      if (!current.paused && offset.current === null && performance.now() < clockDeadline) {
        startTimer = setTimeout(synchronize, 40);
        return;
      }
      const delay = current.paused || current.waiting ? 0 : current.at - roomTime(offset.current);
      if (delay > 0) startTimer = setTimeout(synchronize, Math.ceil(delay));
      const duration = finiteDuration(video);
      const goal = Math.min(duration || Infinity, estimate(current, offset.current));
      const drift = goal - video.currentTime;
      const end = duration && goal >= duration && video.ended;
      const previous = appliedPlayback.current;
      const commandChanged = previous?.video !== video || previous.version !== current.version;
      const manualSync = appliedSync.current !== syncRequest;
      const explicit = manualSync || commandChanged;
      const delta = Math.abs(drift);
      const canSeek = !video.seekable.length || goal >= video.seekable.start(0);
      const here = aheadOf(video);
      const canCorrect = !explicit && !current.paused && !current.waiting && delay<=0 &&
        !video.paused && !video.seeking && (video.readyState>=3 || delta>=6) && !autoplay;
      if (!explicit) {
        if (delta>=6) previous.lagSince ??= performance.now();
        else previous.lagSince=null;
        if (delta<0.45) previous.rescued=false;
      }
      const correction = canCorrect ? localCorrection({
        drift, buffer:here, targetBuffer:aheadOf(video,goal), rate:current.rate,
        nearEnd:duration>0 && duration-video.currentTime-here<0.35,
        lagFor:previous.lagSince==null ? 0 : performance.now()-previous.lagSince,
        rescued:previous.rescued || switching,
        sinceJump:performance.now()-(previous?.lastJump ?? -Infinity)
      }) : {seek:false,rate:current.rate};
      if (explicit && canSeek) {
        appliedPlayback.current = { video, version: current.version, lastJump: -Infinity };
        appliedSync.current = syncRequest;
      }
      const shouldSeek = explicit ? delta > 0.08 : correction.seek;
      if (canSeek && shouldSeek && (!video.seeking || explicit)) {
        if (correction.rebase) appliedPlayback.current.rescued=true;
        video.currentTime = goal;
        // On a fresh stream the metadata seek can finish seconds late.
        // Permit one immediate correction once the target frame is buffered.
        if (previous?.video === video) appliedPlayback.current.lastJump = performance.now();
      }
      const rate = correction.rate;
      if (video.playbackRate !== rate) video.playbackRate = rate;
      if (end && commandChanged && !current.waiting && !current.paused && canSeek) {
        command('ended', duration);
      }
      if (current.paused || current.waiting || delay > 0 || end) {
        if (!video.paused) video.pause();
        if (autoplay) setAutoplay(false);
      } else if (video.paused && !autoplay && pending.current !== video) {
        pending.current = video;
        video.play().catch((error) => {
          if (live && video === sourceVideo.current && error.name === 'NotAllowedError') setAutoplay(true);
        }).finally(() => { if (pending.current === video) pending.current = null; });
      }
    }
    function settled() {
      const current = appliedPlayback.current;
      if (current?.video === video) current.lastJump = performance.now();
    }
    video.addEventListener('seeked', settled);
    const events = ['loadedmetadata', 'canplay', 'playing', 'seeked'];
    for (const event of events) video.addEventListener(event, synchronize);
    synchronize();
    const timer = setInterval(synchronize, 650);
    return () => {
      live = false;
      clearTimeout(startTimer);
      clearInterval(timer);
      video.removeEventListener('seeked', settled);
      for (const event of events) video.removeEventListener(event, synchronize);
    };
  }, [video, playback, sourceURL, guestStream, autoplay, failed, offset, syncRequest, switching]);

  useEffect(() => {
    if (failed && appliedSync.current !== syncRequest && video === sourceVideo.current) {
      appliedSync.current = syncRequest;
      setReload((count) => count + 1);
    }
  }, [failed, syncRequest]);

  useEffect(() => {
    if (!guestStream || !playback || playback.paused) return;
    const timer = setInterval(() => setInfo({ position: estimate(playback, offset.current), duration: 0 }), 500);
    return () => clearInterval(timer);
  }, [guestStream, playback, offset]);

  useEffect(() => {
    if (!expanded) return;
    const exit = (event) => { if (event.key === 'Escape' && !document.querySelector('dialog[open]')) setExpanded(false); };
    document.addEventListener('keydown', exit);
    return () => document.removeEventListener('keydown', exit);
  }, [expanded]);
  useEffect(() => {
    const updateFullscreen = () => setFullscreenActive(document.fullscreenElement === panel.current);
    document.addEventListener('fullscreenchange', updateFullscreen);
    return () => document.removeEventListener('fullscreenchange', updateFullscreen);
  }, []);
  useEffect(() => { onImmersive(fullscreenActive || expanded); }, [fullscreenActive, expanded, onImmersive]);

  const length = guestStream ? screenSource.duration || 0 : info.duration;
  const position = guestStream ? estimate(playback, offset.current) : info.position;
  const canControl = Boolean(!live && online && screenSource && playback && !failed && (guestStream ? state.hostAvailable : video && (screenSource.mode !== 'local' || state.hostAvailable)));
  const displayPosition = (scrub != null && scrub<=length ? scrub : null) ?? intent?.position ?? position;
  const played = length ? Math.min(100, displayPosition / length * 100) : 0;
  const hasBuffer = screenSource?.mode==='online' && video && info.media===video && length>0 && !failed;
  const ahead = !hasBuffer ? null : displayPosition===info.position ? info.ahead :
    timelineAhead(video,displayPosition,length);
  const bufferLabel = ahead == null ? '' : (ahead>0 && ahead<1 ? 'کمتر از یک' :
    number.format(Math.floor(ahead)))+' ثانیه جلوتر آمادهٔ پخش است';
  const supportsPip = Boolean(presentation && (document.pictureInPictureEnabled && presentation.requestPictureInPicture
    || presentation.webkitSupportsPresentationMode?.('picture-in-picture')));
  const allowSound = () => {
    const element = guestStream ? remoteVideo.current : video;
    if (!element) return;
    if (!guestStream && playback && !playback.paused) {
      const goal = Math.min(length || Infinity, estimate(playback, offset.current));
      if (Math.abs(element.currentTime - goal) > 0.25) element.currentTime = goal;
    }
    element.play().then(() => {
      if (element === sourceVideo.current || element === remoteVideo.current) setAutoplay(false);
    }).catch((error) => {
      if (error.name === 'NotAllowedError' && (element === sourceVideo.current || element === remoteVideo.current)) setAutoplay(true);
    });
  };
  function toggle() {
    if (!canControl) return;
    if (autoplay && !playback.paused) return allowSound();
    if (paused && !guestStream && video?.paused) {
      void video.play().catch(() => {});
      video.pause();
    }
    const here = !paused && !guestStream && !playback.waiting && !intent &&
      video?.readyState >= 2 && !video.seeking ? video.currentTime : undefined;
    command('toggle', here, undefined, length);
  }
  async function fullscreen() {
    if (expanded) setExpanded(false);
    else if (fullscreenActive) await document.exitFullscreen();
    else if (panel.current.requestFullscreen && document.fullscreenEnabled) {
      try { await panel.current.requestFullscreen(); } catch { setExpanded(true); }
    } else setExpanded(true);
  }
  const fullscreenLabel = fullscreenActive || expanded ? 'خروج از تمام صفحه' : 'تمام صفحه';
  const FullscreenIcon = fullscreenActive || expanded ? Shrink : Maximize;
  async function pictureInPicture() {
    if (!presentation || presentation.readyState < 1) return;
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else if (document.pictureInPictureEnabled && presentation.requestPictureInPicture) await presentation.requestPictureInPicture();
      else presentation.webkitSetPresentationMode?.(presentation.webkitPresentationMode === 'picture-in-picture' ? 'inline' : 'picture-in-picture');
    } catch { /* The browser can block PiP while the video is changing. */ }
  }
  function seekBy(seconds) {
    if (!canControl) return;
    // During a stall the room clock can be many seconds ahead of the frame
    // the viewer actually sees. A deliberate skip starts from that frame.
    const here = !guestStream && video?.videoWidth && video.readyState >= 2 &&
      !video.seeking && !playback.waiting ? video.currentTime : estimate(playback, offset.current);
    command('step', here, seconds, length);
  }
  function toggleMute() {
    if (!volume) { setVolume(1); setMuted(false); }
    else setMuted(!muted);
  }

  useEffect(() => {
    if (!screenSource || overlay) return;
    function onKey(event) {
      const key = playerKey(event);
      if (!key || document.querySelector('dialog[open]')) return;
      if (live && key!=='F' && (isHost || !screenSource.audio || !['M','ArrowUp','ArrowDown'].includes(key))) return;
      event.preventDefault();
      if (key === 'S') return openOverlay('subtitles');
      if (key === '?') return openOverlay('keys');
      if (key === 'G' || key === 'H') {
        if (!subtitles.selected) return openOverlay('subtitles');
        const delay = subtitles.adjust(key === 'G' ? -0.5 : 0.5);
        return announce('زیرنویس ' + (delay ? number.format(Math.abs(delay)) + ' ثانیه ' + (delay > 0 ? 'دیرتر' : 'زودتر') : 'در زمان اصلی'));
      }
      if (key === 'C') {
        if (!subtitles.tracks.length) return openOverlay('subtitles');
        subtitles.toggle();
        return announce(subtitles.selected ? 'زیرنویس خاموش شد' : 'زیرنویس روشن شد');
      }
      if (key === 'F') return void fullscreen();
      if (key === 'M') {
        toggleMute();
        return announce(muted || !volume ? 'صدای فیلم وصل شد' : 'صدای فیلم قطع شد');
      }
      if (key === 'ArrowUp' || key === 'ArrowDown') {
        const next = Math.max(0, Math.min(100, Math.round((muted ? 0 : volume) * 100) + (key === 'ArrowUp' ? 5 : -5)));
        setMuted(false);
        setVolume(next / 100);
        return announce('صدای فیلم ' + number.format(next) + '٪');
      }
      if (!canControl) return;
      if (key === 'Space' || key === 'K') toggle();
      else if (key === 'ArrowLeft' || key === 'J') seekBy(-10);
      else if (key === 'ArrowRight' || key === 'L') seekBy(10);
      else if (length && /^\d$/.test(key)) command('seek', length * Number(key) / 10, undefined, length);
      showControls();
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  return <section
    className={'player' + (expanded ? ' expanded' : '')} ref={panel} id="watch-player"
    aria-label="پخش‌کنندهٔ مشترک" tabIndex={0} data-controls={controlsOpen ? 'visible' : 'hidden'} data-source={screenSource ? 'loaded' : 'empty'}
    data-live={live} data-fit={compact && fillFrame ? 'cover' : 'contain'} data-immersive={immersive}
    onPointerMove={(event) => {
      if (event.pointerType === 'mouse' && !event.target.closest('dialog')) showControls();
    }}
    onPointerLeave={(event) => {
      if (event.pointerType === 'mouse' && !keyboard.current && !interacting.current) hideControls();
    }}
    onPointerDown={(event) => {
      if (event.target.closest('dialog,.screen-empty')) return;
      keyboard.current = false;
      if (openOptions && !event.target.closest('.player-option')) setOpenOptions('');
      if (event.target.closest('.player-tools,.player-controls,.mobile-player-navigation')) {
        interacting.current = true;
        showControls(true);
      }
    }}
    onPointerUp={(event) => {
      interacting.current = false;
      if (controlsOpen && !event.target.closest('dialog')) showControls();
    }}
    onPointerCancel={() => { setScrub(null); interacting.current = false; if (controlsOpen) showControls(); }}
    onFocusCapture={(event) => {
      if (!event.target.closest('dialog') && event.target.matches(':focus-visible')) {
        keyboard.current = true;
        showControls(true);
      }
    }}
    onBlurCapture={(event) => {
      if (keyboard.current && !event.currentTarget.contains(event.relatedTarget)) {
        keyboard.current = false;
        interacting.current = false;
        hideControls();
      }
    }}
    onKeyDown={(event) => {
      if (event.target.closest('dialog,.screen-empty')) return;
      if (event.key === 'Escape' && controlsOpen) hideControls();
      if (event.target === panel.current && event.key === 'Enter') {
        event.preventDefault();
        if (controlsOpen && canControl) toggle();
        else showControls(true);
      }
    }}
  >
    <div className="viewport" onClick={(event) => {
      if (event.target.closest('button,a,input,select,textarea,summary,dialog,[role=button]')) return;
      if (controlsOpen) hideControls();
      else showControls();
    }}>
      <div ref={slot} style={{display:'contents'}}/>
      {live && display.stream && <DisplayVideo stream={display.stream} label="پیش‌نمایش اشتراک شما"/>}
      {guestStream && <video key={screenSource.id} ref={remoteVideo} playsInline autoPlay onPlaying={() => setAutoplay(false)} aria-label={live ? 'تصویر زندهٔ صفحه' : 'ویدئوی دستگاه فرستنده'}/>}
      {!screenSource && marquee}
      {guestStream && streamStatus && <div className="video-overlay" role="status">
        <p>{streamStatus}</p>
        {state.hostAvailable && !streamStatus.startsWith('در حال') && <button className="quiet" type="button" onClick={retryStream}>اتصال دوباره</button>}
      </div>}
      {isHost && streamStatus && <div className="video-notice" role="status">{streamStatus}</div>}
      {failed && <div className="video-overlay" role="status">
        <p>{failed === 'timeout' ? 'بارگیری فیلم طول کشیده. می‌توانید دوباره امتحان کنید یا نسخهٔ دیگری را انتخاب کنید.'
          : failed === 'decode' ? 'مرورگر نتوانست این نسخه را پخش کند. در صورت امکان نسخهٔ MP4 را انتخاب کنید.'
          : 'این نسخه باز نشد. دوباره امتحان کنید یا نسخهٔ دیگری را انتخاب کنید.'}</p>
        <div className="video-recovery">
          {quality.available && <button className="primary" type="button" onClick={()=>{
            quality.choose(quality.light ? 'original' : '360');
            setReload(count=>count+1);
          }}>{quality.light ? 'پخش فایل اصلی' : 'پخش سازگار ۳۶۰'}</button>}
          <button className="quiet" type="button" onClick={() => setReload((count) => count + 1)}>تلاش دوباره</button>
          <button className="quiet" type="button" onClick={() => openCatalog(true)}>انتخاب نسخهٔ دیگر</button>
        </div>
      </div>}
      {playback?.waiting && !autoplay && !failed && <div className="buffer-hold" dir="rtl">
        <span role="status">در حال آماده‌سازی پخش…</span>
        {canControl && <button type="button" onClick={() => command('continue')}>ادامه بدون انتظار</button>}
      </div>}
      {!playback?.waiting && (buffering || switching) && !autoplay && !failed && <span className="buffering-status" role="status">
        {switching ? 'در حال آماده‌سازی کیفیت جدید…' : 'در حال بارگیری ویدئو…'}
      </span>}
      {autoplay && !failed && <div className="video-overlay" role="status">
        <button className="primary" type="button" onClick={allowSound}>فعال کردن پخش روی این دستگاه</button>
      </div>}
      {presentation && subtitles.selected && !failed && <SubtitleLayer track={subtitles.selected} video={presentation} delay={subtitles.delay}
        roomClock={guestStream ? () => estimate(playbackRef.current, offset.current) : null}/>}{feedback &&
        <span role="status" className="player-feedback" dir="rtl">{feedback}</span>}
    </div>
    {live && <div className="player-controls live-controls" dir="ltr">
      <div className="controls-line">
        {!isHost && screenSource.audio && <>
          <button type="button" className="icon" aria-label={muted || !volume ? 'وصل صدای اشتراک' : 'قطع صدای اشتراک'} onClick={toggleMute}>
            {muted || !volume ? <VolumeX/> : <Volume2/>}
          </button>
          {!compact && <input className="volume-range" type="range" min="0" max="1" step=".01" aria-label="بلندی صدای اشتراک"
            value={muted ? 0 : volume} onChange={event => {setVolume(Number(event.target.value));setMuted(false);}}/>}
        </>}
        <span className="live-tag" dir="rtl">زنده</span>
        <span className="live-sender" dir="auto">{screenSource.senderName}</span>
        {!screenSource.audio && <span className="live-silent" dir="rtl">بدون صدا</span>}
        <span className="grow"/>
        {isHost && <button className="display-trigger is-sharing" type="button" onClick={display.stop} aria-label="توقف پخش زنده">
          <ScreenShareOff size={17}/> پایان اشتراک</button>}
        {!compact && <button className="icon" type="button" onClick={fullscreen} aria-label={fullscreenLabel} title={fullscreenLabel + ' (F)'}><FullscreenIcon/></button>}
      </div>
    </div>}
    {screenSource && !live && <div className="player-controls" dir="ltr">
      <div className="timeline-line">
        <span className="timeline-rail" aria-hidden="true" data-buffer={hasBuffer ? 'true' : 'false'}
          style={{'--range-fill':played+'%', '--download-track':hasBuffer ? info.download : undefined}}/>
        <input key={screenSource.id} ref={timeline} className="seek" type="range" min="0" max={length || 1} step=".05" aria-label="زمان پخش"
          disabled={!canControl || !length} value={Math.min(displayPosition, length || 1)}
          data-ahead={ahead == null ? undefined : Math.floor(ahead)}
          aria-valuetext={length ? clock(displayPosition)+' از '+clock(length)+(bufferLabel ? '، '+bufferLabel : '') : undefined}
          onInput={(event) => setScrub(Number(event.currentTarget.value))}
          onBlur={() => setScrub(null)}/>
      </div>
      <div className="controls-line">
        <button className="icon play" type="button" disabled={!canControl} onClick={toggle} aria-label={!paused ? 'مکث' : 'پخش'}>{!paused ? <Pause /> : <Play />}</button>
        {compact && <button className="icon step back" type="button" disabled={!canControl} onClick={() => seekBy(-10)} aria-label="۱۰ ثانیه عقب"><RotateCcw/><span>10</span></button>}
        {compact && <button className="icon step forward" type="button" disabled={!canControl} onClick={() => seekBy(10)} aria-label="۱۰ ثانیه جلو"><RotateCw/><span>10</span></button>}
        <button className="icon volume-toggle" type="button" disabled={!presentation && !remote} onClick={toggleMute}
          aria-label={muted || !volume ? 'وصل صدای فیلم' : 'قطع صدای فیلم'}>{muted || !volume ? <VolumeX/> : <Volume2/>}</button>
        {!compact && <input className="volume-range" type="range" min="0" max="1" step=".01" aria-label="میزان صدای فیلم" disabled={!presentation}
          value={muted ? 0 : volume} style={{ '--range-fill': (muted ? 0 : volume * 100) + '%' }}
          onChange={(event) => { setVolume(Number(event.currentTarget.value)); setMuted(false); }}/>}
        <span className="timecode">{clock(displayPosition)}{length ? ' / ' + clock(length) : ''}</span>
        {ahead != null && <span className="timeline-ahead" dir="ltr" title={bufferLabel} aria-hidden="true">
          <ArrowDownToLine size={14}/><bdi>{ahead>0 && ahead<1 ? '<1s' : clock(ahead)}</bdi>
        </span>}
        <span className="grow"/>
        <button className="icon captions" type="button" data-active={Boolean(subtitles.selected)} aria-haspopup="dialog"
          aria-expanded={overlay === 'subtitles'} aria-label="زیرنویس" aria-keyshortcuts="S" title="انتخاب زیرنویس (S)"
          onClick={() => openOverlay('subtitles')}><Captions/></button>
        <div className="player-option">
          <button className="icon" type="button" aria-label="تنظیمات پخش" aria-expanded={openOptions === 'settings'} onClick={() => {
            const opening = openOptions !== 'settings';
            setOpenOptions(opening ? 'settings' : '');
            if (opening) showControls(true);
          }}><Settings/></button>
          {openOptions === 'settings' && <div className="player-option-menu">
            <label>سرعت پخش <select className="speed" aria-label="سرعت پخش مشترک" value={playback?.rate || 1}
              disabled={!canControl} onChange={(event) => void command('rate', undefined, Number(event.currentTarget.value))}>
              {speeds.map((item) => <option value={item} key={item}>{item}×</option>)}
            </select></label>
            {audioTracks.length > 1 && <label>زبان صدا <select aria-label="زبان صدا" value={selectedAudio}
              onChange={(event) => chooseAudio(Number(event.currentTarget.value))}>
              {selectedAudio < 0 && <option value={-1} disabled>خودکار</option>}
              {audioTracks.map((name, index) => <option value={index} key={index}>{name}</option>)}
            </select></label>}
            {!compact && <>
              <button type="button" className="quiet" disabled={!canControl} onClick={() => seekBy(-10)}>۱۰ ثانیه عقب <RotateCcw size={15}/></button>
              <button type="button" className="quiet" disabled={!canControl} onClick={() => seekBy(10)}>۱۰ ثانیه جلو <RotateCw size={15}/></button>
            </>}
            <button type="button" className="quiet" aria-haspopup="dialog" onClick={() => openOverlay('keys')}>
              میانبرهای پخش <Keyboard size={17}/>
            </button>
          </div>}
        </div>
        {!compact && supportsPip && <button type="button" className="icon" aria-label="تصویر در تصویر" title="تصویر در تصویر"
          onClick={pictureInPicture}><PictureInPicture2/></button>}
        {!compact && <button className="icon" type="button" onClick={fullscreen} aria-label={fullscreenLabel} title={fullscreenLabel + ' (F)'} aria-keyshortcuts="F" ><FullscreenIcon/></button>}
      </div>
    </div>}
    <div className="player-tools" dir="ltr" aria-label="ابزارهای اتاق">
      {indicators}
      {!compact && screenSource && (!online || failed || buffering) && <span className="sync-badge connection" role="status">
        <Link2/>{!online ? 'اتصال دوباره' : failed ? 'خطای پخش' : 'در حال بارگیری'}</span>}
      {compact && screenSource && <div className="video-title">
        <strong dir="auto">{screenSource.title}</strong>
        <small>{live ? screenSource.senderName : screenSource.mode === 'local' ? 'فایل • ' + screenSource.senderName : 'لینک مستقیم'}</small>
      </div>}
      <div className="player-tool-buttons">
        <div className="player-voice-actions" role="group" aria-label="کنترل‌های تماس روی فیلم">
          <VoiceControls voice={voice} online={online}/>
        </div>
        {compact && screenSource && <button type="button" className="icon"
          title={fillFrame ? 'نمایش کامل تصویر' : 'پر کردن قاب'} aria-label={fillFrame ? 'نمایش کامل تصویر' : 'پر کردن قاب'}
          onClick={() => setFillFrame(!fillFrame)}>{fillFrame ? <Minimize2 size={18}/> : <Maximize2 size={18}/>}</button>}
        {immersive && <button type="button" className="icon" title="جست‌وجو در سینما" aria-label="جست‌وجو در سینما" onClick={openCatalog}><Search size={19}/></button>}
        {screenSource && !live && (quality.available || (quality.nativeHls && levels.length > 1)
          ? <button type="button" className="quality bitrate-trigger" aria-label="کیفیت تصویر"
            aria-haspopup="dialog" title="کیفیت تصویر این دستگاه" data-mode={quality.light ? 'light' : 'direct'}
            onClick={() => openOverlay('quality')}>
            {resolution ? resolution + 'p' : 'Auto'}<ChevronDown size={16}/>
          </button>
          : !compact && <span className="quality">{resolution ? resolution + 'p' : screenSource.format.toUpperCase()}</span>)}
        {compact && screenSource && <button className="icon" type="button" onClick={fullscreen} aria-label={fullscreenLabel} title={fullscreenLabel + ' (F)'} aria-keyshortcuts="F" ><FullscreenIcon/></button>}
      </div>
      <VoiceStatus voice={voice} className="player-voice-status"/>
    </div>
    {mobileNav && <div className="mobile-player-navigation">{mobileNav}</div>}
    {mobileSheet}
    {display.modal}
    {sourcePicker}
    {catalog}
    {screenSource && overlay === 'subtitles' && <SubtitleDialog key={screenSource.id} source={screenSource}
      subtitles={subtitles} available={Boolean(presentation)} cache={subtitleCache.current} close={closeOverlay}/>}
    {screenSource && overlay === 'quality' && <QualityDialog switching={switching} ahead={Math.floor(info.ahead ?? 0)} quality={quality} levels={levels}
      height={resolution} selectedLevel={selectedLevel} close={closeOverlay} changeLevel={index => {
        if (hlsController.current) hlsController.current.nextLevel = index;
        setSelectedLevel(index);
      }}/>}
    {screenSource && overlay === 'keys' && <KeyDialog close={closeOverlay}/>}
    {voiceOutput}
  </section>;
}
