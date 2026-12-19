// These are picker preferences. Only the returned tracks describe what the user allowed.
export function displayOptions(preferred = 'browser', systemForWindow = false) {
  const displaySurface = ['browser','window','monitor'].includes(preferred) ? preferred : 'browser';
  return {
    video: {
      displaySurface, frameRate:{ideal:30,max:30},
      width:{ideal:1920,max:1920}, height:{ideal:1080,max:1080}
    },
    audio: {echoCancellation:false, noiseSuppression:false, autoGainControl:false, suppressLocalAudioPlayback:false},
    selfBrowserSurface:'exclude', surfaceSwitching:'exclude', systemAudio:'include',
    windowAudio:systemForWindow ? 'system' : 'window'
  };
}

export function inspectCapture(stream) {
  const video=stream.getVideoTracks().find(t=>t.readyState==='live');
  const audio=stream.getAudioTracks().find(t=>t.readyState==='live');
  const surface=video?.getSettings?.().displaySurface;
  return {video,audio,surface:['browser','window','monitor'].includes(surface) ? surface : 'unknown'};
}

export function cinemaInput(devices) {
  const sources=devices.filter(d=>d.kind==='audioinput' && d.deviceId && !['default','communications'].includes(d.deviceId)
    && /^Cinema (App|System) Audio$/.test(d.label));
  return sources.length===1 ? sources[0] : null;
}

// User-initiated only. A permission probe is stopped before we open the exact virtual input.
// Never use the default device for screen audio, even if the virtual input disappears.
export async function connectCinema(devices, active) {
  if (!devices?.enumerateDevices || !devices.getUserMedia) throw Error('unavailable');
  let list=await devices.enumerateDevices();
  if (!active()) return null;
  if (!list.some(d=>d.kind==='audioinput' && d.label)) {
    const permission=await devices.getUserMedia({video:false,audio:true});
    permission.getTracks().forEach(t=>t.stop());
    if (!active()) return null;
    list=await devices.enumerateDevices();
  }
  const input=cinemaInput(list);
  if (!active()) return null;
  if (!input) throw Error('no_cinema');
  const stream=await devices.getUserMedia({video:false,audio:{
    deviceId:{exact:input.deviceId},echoCancellation:false,noiseSuppression:false,
    autoGainControl:false,channelCount:{ideal:2},sampleRate:{ideal:48000}
  }});
  const [track]=stream.getAudioTracks();
  if (!active() || stream.getTracks().length!==1 || track?.readyState!=='live' ||
      track.label!==input.label || track.getSettings().deviceId!==input.deviceId) {
    stream.getTracks().forEach(t=>t.stop());
    if (!active()) return null;
    throw Error('no_cinema');
  }
  return {track, deviceId:input.deviceId, kind:input.label==='Cinema App Audio'?'app':'system'};
}
