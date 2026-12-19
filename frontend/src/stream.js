import { useEffect, useState } from 'react';
import { api } from './service.js';
import { send } from './socket.js';

async function limitVideoBitrate(connection) {
  const sender = connection.getSenders().find(({ track }) => track?.kind === 'video');
  if (!sender?.setParameters) return;
  const params = sender.getParameters();
  if (params.encodings?.length) {
    for (const encoding of params.encodings) encoding.maxBitrate = 2_500_000;
    await sender.setParameters(params).catch(() => {});
  }
}

export function useStream(socket, source, available, host, video, online, display) {
  const live = source?.mode === 'screen';
  const localID = live || source?.mode === 'local' ? source.id : null;
  const [remote, setRemote] = useState(null);
  const [streamStatus, setStreamStatus] = useState('');
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    setRemote(null);
    setStreamStatus('');
    if (!localID || !online) return;
    if (!host && !available) {
      setStreamStatus(live ? 'در حال آماده‌سازی اشتراک صفحه…' : 'ارتباط با دستگاه فرستنده قطع است.');
      return;
    }
    if (host && !video && !display) return;
    const peers = new Map();
    const waiting = new Map();
    const signalEvents = [];
    let active = true;
    let capture;
    let config;
    let timeout;

    function watch(event, callback) {
      socket.on(event, callback);
      signalEvents.push([event, callback]);
    }
    function signal(peer, type, payload) {
      if (active && socket.connected) socket.emit('stream:signal', { sourceId: localID, peer, type, payload }, () => {});
    }
    function close(peer) {
      const connection = peers.get(peer);
      if (connection) {
        connection.onconnectionstatechange = null;
        connection.ontrack = connection.onicecandidate = null;
        connection.close();
        peers.delete(peer);
      }
    }
    async function getPeer(peer, reset = false) {
      if (reset) close(peer);
      if (!config) config = api(live ? 'voice/ice' : 'ice');
      let ice;
      try { ice = await config; } catch (issue) { config = null; throw issue; }
      if (!active) return null;
      if (peers.has(peer)) return peers.get(peer);
      const connection = new RTCPeerConnection(ice);
      peers.set(peer, connection);
      connection.onicecandidate = ({ candidate }) => {
        if (candidate && peers.get(peer) === connection) signal(peer, 'ice', candidate.toJSON());
      };
      connection.onconnectionstatechange = () => {
        if (!active || host) return;
        if (connection.connectionState === 'connected') {
          clearTimeout(timeout);
          setStreamStatus('');
        } else if (['failed', 'disconnected'].includes(connection.connectionState)) {
          setStreamStatus('ارتباط ویدئو قطع شد. دوباره وصل شوید.');
          clearTimeout(timeout);
          timeout = setTimeout(() => { if (active) setRetry((value) => value + 1); }, 4500);
        }
      };
      if (host) {
        for (const track of capture.getTracks()) connection.addTrack(track, capture);
      } else {
        const stream = new MediaStream();
        connection.ontrack = ({ track }) => {
          stream.addTrack(track);
          if (active && peers.get(peer) === connection) setRemote(stream);
        };
      }
      return connection;
    }
    async function flush(peer, connection) {
      const queue = waiting.get(peer) || [];
      waiting.delete(peer);
      for (const candidate of queue) await connection.addIceCandidate(candidate).catch(() => {});
    }
    function matches(value) { return active && value.sourceId === localID; }

    watch('stream:ice', ({ peer, sourceId, payload }) => {
      if (!matches({ sourceId })) return;
      const connection = peers.get(peer);
      if (connection?.remoteDescription) {
        void connection.addIceCandidate(payload).catch(() => {});
      } else {
        const queue = waiting.get(peer) || [];
        if (queue.length < 60 && (waiting.has(peer) || waiting.size < 48)) {
          queue.push(payload);
          waiting.set(peer, queue);
        }
      }
    });

    if (host) {
      const requests = new Set();
      async function offer(peer) {
        try {
          const connection = await getPeer(peer, true);
          if (!connection) return;
          const offer = await connection.createOffer();
          await connection.setLocalDescription(offer);
          signal(peer, 'offer', connection.localDescription.toJSON());
        } catch { close(peer); }
      }
      const start = () => {
        if (!active || capture) return;
        const take = video?.captureStream || video?.mozCaptureStream;
        try {
          if (!display && !take) throw new Error('unsupported capture');
          capture = display || take.call(video);
          if (!display) capture.addEventListener('addtrack', ({ track }) => {
            for (const connection of peers.values()) {
              if (connection.getSenders().some((sender) => sender.track?.kind === track.kind)) {
                const sender = connection.getSenders().find((item) => item.track?.kind === track.kind);
                void sender.replaceTrack(track).catch(() => {});
              }
            }
          });
          if (!capture.getVideoTracks().length) throw new Error('missing video track');
          void send(socket, 'stream:resume', localID).then(() => {
            if (!display && active && Number.isFinite(video.duration) && video.duration > 0) {
              return send(socket, 'stream:metadata', { sourceId: localID, duration: video.duration });
            }
          }).catch(() => {
            if (display && active) {
              setStreamStatus('اشتراک وصل نشد. دوباره تلاش کنید.');
              if (socket.connected) socket.emit('stream:stop',localID,()=>{});
            }
          });
          for (const peer of requests) void offer(peer);
          requests.clear();
        } catch {
          setStreamStatus('این مرورگر نمی‌تواند تصویر فایل را بفرستد. آخرین Chrome یا Edge را امتحان کنید.');
          void send(socket, 'stream:stop', localID).catch(() => {});
        }
      };
      if (display || video.readyState >= 2) start();
      else video.addEventListener('loadeddata', start);
      watch('stream:request', ({ peer, sourceId }) => {
        if (!matches({ sourceId })) return;
        if (capture?.getVideoTracks().length) void offer(peer);
        else requests.add(peer);
      });
      watch('stream:peer-left', (peer) => {
        requests.delete(peer);
        waiting.delete(peer);
        close(peer);
      });
      watch('stream:answer', async ({ peer, sourceId, payload }) => {
        if (!matches({ sourceId })) return;
        const connection = peers.get(peer);
        if (!connection) return;
        try {
          await connection.setRemoteDescription(payload);
          await limitVideoBitrate(connection);
          await flush(peer, connection);
        } catch { close(peer); }
      });
      if (!display) signalEvents.push(['video-loaded', start]);
    } else {
      setStreamStatus('در حال وصل شدن به دستگاه فرستنده…');
      watch('stream:offer', async ({ peer, sourceId, payload }) => {
        if (!matches({ sourceId })) return;
        try {
          const connection = await getPeer(peer, true);
          if (!connection) return;
          await connection.setRemoteDescription(payload);
          await flush(peer, connection);
          await connection.setLocalDescription(await connection.createAnswer());
          signal(peer, 'answer', connection.localDescription.toJSON());
        } catch {
          if (active) setStreamStatus('پخش مستقیم وصل نشد. دوباره وصل شوید.');
          close(peer);
        }
      });
      void send(socket, 'stream:request', localID).catch(() => {
        if (active) setStreamStatus('پخش مستقیم وصل نشد. دوباره وصل شوید.');
      });
      timeout = setTimeout(() => {
        if (active) setStreamStatus('پخش مستقیم وصل نشد. دوباره وصل شوید.');
      }, 12000);
    }

    return () => {
      active = false;
      clearTimeout(timeout);
      for (const [event, callback] of signalEvents) {
        if (event === 'video-loaded') video.removeEventListener('loadeddata', callback);
        else socket.off(event, callback);
      }
      for (const peer of peers.keys()) close(peer);
      if (!display) for (const track of capture?.getTracks() || []) track.stop();
    };
  }, [socket, localID, host ? true : available, host, host ? video : null, online, retry, display, live]);

  return { remote, streamStatus, retryStream: () => setRetry((value) => value + 1) };
}
