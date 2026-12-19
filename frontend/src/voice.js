import { useEffect, useRef, useState } from 'react';
import { api } from './service.js';
import { send } from './socket.js';

const idle = { people: [], audio: [], joined: false, joining: false, resuming: false,
  mic: false, micPending: false, speaking: false, recovering: false, error: '' };
const mediaLost = 'دریافت صدای تماس قطع شده است.';
const errors = {
  voice_full: 'تماس صوتی پر است.',
  voice_other_tab: 'این حساب از تب دیگری در تماس است.',
  NotAllowedError: 'برای صحبت کردن به مرورگر اجازهٔ دسترسی به میکروفون بدهید.',
  NotFoundError: 'میکروفونی روی این دستگاه پیدا نشد.',
  NotReadableError: 'مرورگر نتوانست میکروفون را باز کند.'
};

function createVoice(socket, onState) {
  let state = idle;
  let alive = true;
  let session = null;
  let joining = null;
  let capture = null;
  let mic = null;
  let config;
  let resumeTimer;
  let resumeRetry;
  let audioTimer;
  let lastSpeech = -Infinity;
  let lastRepair = -Infinity;
  const peers = new Map();
  const audio = new Map();
  const update = (patch) => {
    state = { ...state, ...patch };
    if (alive) onState(state);
  };
  const report = (error, fallback) => update({ error: errors[error.name] ?? errors[error.message] ?? fallback });

  function closePeer(peer) {
    const record = peers.get(peer);
    if (!record) return;
    peers.delete(peer);
    clearTimeout(record.recoveryTimer);
    clearInterval(record.healthTimer);
    record.pc.close();
    if (audio.delete(peer)) {
      if (!audio.size) {
        clearInterval(audioTimer);
        audioTimer = null;
        lastSpeech = -Infinity;
      }
      update({ audio: [...audio], speaking: audio.size > 0 && state.speaking });
    }
    if (state.error === mediaLost) update({ error: '' });
    updateRecovery();
  }
  function current(record) {
    return session?.callId === record.localId && peers.get(record.peer) === record;
  }
  function signal(record, type, payload) {
    if (!current(record) || !socket.connected) return;
    socket.emit('voice:signal', { peer: record.peer, callId: record.localId, targetId: record.remoteId, type, payload });
  }
  function queue(record, task) {
    record.work = record.work.then(async () => {
      if (current(record)) await task();
    }).catch(() => {
      if (current(record)) update({ error: 'ارتباط صوتی با یکی از اعضا برقرار نشد. دوباره به تماس وصل شوید.' });
    });
  }
  async function offer(record, restart = false) {
    const { pc } = record;
    await record.sender.replaceTrack(mic);
    await pc.setLocalDescription(await pc.createOffer({ iceRestart: restart }));
    signal(record, 'offer', pc.localDescription.toJSON());
  }
  function updateRecovery() {
    const recovering = [...peers.values()].some((record) => record.recovering);
    if (recovering !== state.recovering) update({ recovering });
  }
  function reconnect() {
    if (!session || joining || !socket.connected || !alive) return;
    lastRepair = performance.now();
    socket.emit('voice:leave', null);
    prepareResume();
    void join(true);
  }
  function repair(record) {
    if (!current(record) || record.reported || joining || state.micPending) return;
    record.reported = true;
    // A one-to-one call can renegotiate both directions with fresh ICE
    // credentials. Do not disconnect unrelated peers in a group call.
    if (peers.size === 1 && performance.now() - lastRepair > 45_000) {
      reconnect();
    } else {
      update({ error: mediaLost });
    }
  }
  async function checkAudio(record) {
    if (!current(record) || record.checking) return;
    const person = state.people.find(({ peer }) => peer === record.peer);
    if (!person || person.muted || document.hidden) {
      record.lastPacketAt = performance.now();
      return;
    }
    const { pc, receiver } = record;
    if (pc.connectionState !== 'connected') {
      if (!record.recovering && performance.now() - record.lastPacketAt > 18_000) repair(record);
      return;
    }
    if (!receiver?.getStats) return;
    record.checking = true;
    try {
      const stats = await receiver.getStats();
      if (!current(record)) return;
      const inbound = [...stats.values()].find((entry) => entry.type === 'inbound-rtp');
      // Observe received packets, not sound level. Silence is a valid call.
      if ((inbound?.packetsReceived ?? 0) > record.packets) {
        record.packets = inbound.packetsReceived;
        record.lastPacketAt = performance.now();
        if (record.reported && state.error === mediaLost) update({ error: '' });
        record.reported = false;
      } else if (performance.now() - record.lastPacketAt > 8_000 &&
                 state.people.some((other) => other.peer === record.peer && !other.muted)) {
        repair(record);
      }
    } catch { /* Older browsers may restrict receiver statistics. */ }
    finally { record.checking = false; }
  }
  function sampleSpeech() {
    const now = performance.now();
    for (const record of peers.values()) {
      const { pc, receiver } = record;
      if (pc.connectionState !== 'connected' || !receiver?.getSynchronizationSources) continue;
      const [sample] = receiver.getSynchronizationSources();
      if (!sample || sample.timestamp === record.lastAudioSample) continue;
      record.lastAudioSample = sample.timestamp;
      if (sample.audioLevel > 0.016) lastSpeech = now;
    }
    const speaking = now - lastSpeech < 500;
    if (speaking !== state.speaking) update({ speaking });
  }
  async function limitVoiceBitrate(sender) {
    if (!sender?.getParameters || !sender.setParameters) return;
    const params = sender.getParameters();
    if (!params.encodings?.length) return;
    for (const encoding of params.encodings) encoding.maxBitrate = 32000;
    await sender.setParameters(params).catch(() => {});
  }
  function openPeer(person) {
    const initiates = socket.id < person.peer;
    const pc = new RTCPeerConnection(config);
    const record = {
      pc, peer: person.peer, localId: session.callId, remoteId: person.callId,
      sender: initiates ? pc.addTransceiver('audio', { direction: 'sendrecv' }).sender : null,
      candidates: [], work: Promise.resolve(), restarted: false, recovering: false,
      packets: 0, lastPacketAt: performance.now(), reported: false
    };
    peers.set(person.peer, record);
    record.healthTimer = setInterval(() => void checkAudio(record), 2000);
    pc.onicecandidate = ({ candidate }) => {
      if (candidate) signal(record, 'ice', candidate.toJSON());
    };
    pc.ontrack = ({ track, receiver }) => {
      if (!current(record) || track.kind !== 'audio') return;
      record.receiver = receiver;
      // Keep the browser's adaptive jitter buffer on congested connections.
      if (audio.get(person.peer)?.getAudioTracks()[0] === track) return;
      audio.set(person.peer, new MediaStream([track]));
      audioTimer ??= setInterval(sampleSpeech, 100);
      update({ audio: [...audio] });
    };
    pc.onconnectionstatechange = () => {
      if (!current(record)) return;
      if (pc.connectionState === 'connected') {
        clearTimeout(record.recoveryTimer);
        record.lastPacketAt = performance.now();
        record.restarted = false;
        record.recovering = false;
        record.recoveryTimer = null;
        updateRecovery();
        return;
      }
      if (!['disconnected', 'failed'].includes(pc.connectionState)) return;
      record.recovering = true;
      updateRecovery();
      record.recoveryTimer ??= setTimeout(() => {
        record.recoveryTimer = null;
        if (!current(record) || pc.connectionState === 'connected') return;
        if (initiates && !record.restarted) {
          record.restarted = true;
          queue(record, () => offer(record, true));
        }
        record.recoveryTimer = setTimeout(() => {
          if (!current(record) || pc.connectionState === 'connected') return;
          record.recovering = false;
          updateRecovery();
          repair(record);
        }, 12_000);
      }, pc.connectionState === 'failed' ? 0 : 2800);
    };
    if (initiates) queue(record, () => offer(record));
    return record;
  }
  function roster(people) {
    update({ people });
    if (!joining && !session) return;
    const own = people.find(({ peer }) => peer === socket.id);
    if (!own) {
      if (session) closeCall(false);
      return;
    }
    session = own;
    update({ joined: true });
    const others = people.filter(({ peer }) => peer !== socket.id);
    for (const [peer, record] of peers) {
      const other = others.find((person) => person.peer === peer);
      if (!other || other.callId !== record.remoteId) closePeer(peer);
    }
    for (const person of others) {
      if (!peers.has(person.peer)) openPeer(person);
    }
  }
  function incoming({ peer, callId, targetId, type, payload }) {
    const record = peers.get(peer);
    if (!record || record.localId !== targetId || record.remoteId !== callId) return;
    queue(record, async () => {
      const { pc } = record;
      if (type === 'ice') {
        if (pc.remoteDescription) await pc.addIceCandidate(payload).catch(() => {});
        else if (record.candidates.length < 64) record.candidates.push(payload);
        return;
      }
      await pc.setRemoteDescription(payload);
      for (const candidate of record.candidates.splice(0)) await pc.addIceCandidate(candidate).catch(() => {});
      if (type === 'offer') {
        const audio = pc.getTransceivers().find(({ receiver }) => receiver.track.kind === 'audio');
        if (!audio) throw new Error('missing_audio');
        audio.direction = 'sendrecv';
        record.sender = audio.sender;
        await record.sender.replaceTrack(mic);
        await pc.setLocalDescription(await pc.createAnswer());
        signal(record, 'answer', pc.localDescription.toJSON());
      }
      await limitVoiceBitrate(record.sender);
    });
  }
  function announceMute(muted) {
    if (session && socket.connected) socket.emit('voice:mute', muted);
  }
  function stopMic() {
    for (const track of capture?.stream?.getTracks() || []) track.stop();
    capture = null;
    if (mic) {
      mic.onended = null;
      mic.stop();
      mic = null;
      for (const { sender } of peers.values()) void sender?.replaceTrack(null).catch(() => {});
    }
    update({ mic: false, micPending: false });
  }
  function closeCall(notify = true) {
    const wasJoining = joining;
    joining?.abort();
    const wasInCall = session;
    joining = null;
    session = null;
    clearTimeout(resumeTimer);
    clearTimeout(resumeRetry);
    resumeTimer = null;
    if (notify && socket.connected && (wasInCall || wasJoining)) socket.emit('voice:leave', null);
    stopMic();
    for (const peer of peers.keys()) closePeer(peer);
    update({ joined: false, joining: false, resuming: false, audio: [], error: '' });
  }
  async function join(resume = false) {
    if (!alive || joining || session || !socket.connected) return;
    if (typeof RTCPeerConnection !== 'function') {
      update({ error: 'این مرورگر از تماس صوتی پشتیبانی نمی‌کند.' });
      return;
    }
    const attempt = new AbortController();
    joining = attempt;
    update({ joining: true, error: '' });
    try {
      const deadline = setTimeout(() => attempt.abort(), 7000);
      let ice;
      try { ice = await api('voice/ice', 'GET', undefined, attempt.signal); }
      finally { clearTimeout(deadline); }
      if (joining !== attempt) return;
      config = ice;
      const joined = await send(socket, 'voice:join', null);
      if (joining === attempt) {
        roster(joined.people);
        clearTimeout(resumeTimer);
        resumeTimer = null;
        if (mic) announceMute(false);
        update({ resuming: false });
      }
    } catch (error) {
      if (joining !== attempt) return;
      if (resume && ['network', 'voice_other_tab'].includes(error.message)) {
        clearTimeout(resumeRetry);
        resumeRetry = setTimeout(() => { if (state.resuming) void join(true); }, 1000);
        return;
      }
      closeCall();
      report(error, 'ورود به تماس انجام نشد. دوباره امتحان کنید.');
    } finally {
      if (joining === attempt) {
        joining = null;
        update({ joining: false });
      }
    }
  }
  async function toggleMic() {
    if (mic) {
      stopMic();
      announceMute(true);
      return;
    }
    if (!alive || !socket.connected || joining || capture || state.resuming) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      update({ error: 'دسترسی به میکروفون در این مرورگر در دسترس نیست.' });
      return;
    }
    const request = {};
    capture = request;
    update({ micPending: true, error: '' });
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: { ideal: 1 } }, video: false
      });
      if (capture !== request) {
        for (const item of stream.getTracks()) item.stop();
        return;
      }
      request.stream = stream;
      const [track] = stream.getAudioTracks();
      // A new virtual audio input can become the default when no real mic is connected.
      if (!track || /Cinema (App|System) Audio/.test(track.label)) throw new Error('missing_audio');
      if (!session) await join();
      if (capture !== request || !session) return;
      if (track.readyState !== 'live') throw new Error('missing_audio');
      request.stream = null;
      mic = track;
      track.onended = () => { stopMic(); announceMute(true); };
      for (const { sender } of peers.values()) void sender?.replaceTrack(track).catch(() => {});
      update({ mic: true });
      announceMute(false);
    } catch (error) {
      if (capture === request) report(error, 'میکروفون باز نشد.');
    } finally {
      if (capture === request) {
        for (const track of request.stream?.getTracks() || []) track.stop();
        capture = null;
        update({ micPending: false });
      }
    }
  }
  function disconnected(reason) {
    if (!(session || state.resuming) || !['transport close', 'transport error', 'ping timeout'].includes(reason)) {
      closeCall(false);
      update({ people: [] });
      return;
    }
    prepareResume();
  }
  function prepareResume() {
    joining?.abort();
    clearTimeout(resumeRetry);
    joining = null;
    session = null;
    for (const peer of peers.keys()) closePeer(peer);
    update({ joined: false, joining: false, resuming: true, people: [], error: '' });
    resumeTimer ??= setTimeout(() => {
      closeCall();
      update({ error: 'تماس قطع شد. برای اتصال دوباره روی میکروفون یا هدفون بزنید.' });
    }, 15_000);
  }
  function connected() { if (state.resuming) void join(true); }
  function pagehide() { closeCall(); }
  socket.on('voice:state', roster);
  socket.on('voice:signal', incoming);
  socket.on('disconnect', disconnected);
  socket.on('connect', connected);
  window.addEventListener('pagehide', pagehide);
  return {
    join, leave: closeCall, toggleMic, reconnect,
    dispose() {
      alive = false;
      closeCall();
      socket.off('voice:state', roster);
      socket.off('voice:signal', incoming);
      socket.off('disconnect', disconnected);
      socket.off('connect', connected);
      window.removeEventListener('pagehide', pagehide);
    }
  };
}

export function useVoice(socket) {
  const [state, setState] = useState(idle);
  const voice = useRef(null);
  useEffect(() => {
    const client = createVoice(socket, setState);
    voice.current = client;
    return () => { voice.current = null; client.dispose(); };
  }, [socket]);
  return {
    ...state,
    join: () => void voice.current?.join(),
    canReconnect: state.joined && state.error === mediaLost,
    reconnect: () => voice.current?.reconnect(),
    leave: () => voice.current?.leave(),
    toggleMic: () => void voice.current?.toggleMic()
  };
}
