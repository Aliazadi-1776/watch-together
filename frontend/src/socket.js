import { useEffect, useRef, useState } from 'react';
import { createPlaybackCommands } from './playback.js';
import { createHeartbeat, heartbeatTimeout, readout } from './metrics.js';
import { io } from 'socket.io-client';
import { base, makeTab, message } from './service.js';

const departureKey = 'watch:departed-tab';
const departurePath = base + 'api/room/leave';

const makeSocket = (tab) => io({
  autoConnect: false, path: base + 'socket.io',
  auth: (done) => {
    let departure;
    try {
      const saved = localStorage.getItem(departureKey);
      if (saved) {
        localStorage.removeItem(departureKey);
        const { at, ...payload } = JSON.parse(saved);
        if (Date.now() - at < 30_000) departure = payload;
      }
    } catch { /* The normal socket and beacon paths still cover leaving. */ }
    done({ tab, departure, scheduledPlayback: true, bufferSync: true });
  },
  transports: ['polling', 'websocket'], timeout: 8000, reconnectionDelayMax: 3500
});
export function send(socket, event, data) {
  return new Promise((resolve, reject) => {
    if (!socket.connected) return reject(new Error('network'));
    socket.timeout(7000).emit(event, data, (error, value) => {
      if (error || !value) return reject(new Error('network'));
      if (value.error) return reject(Object.assign(new Error(value.error), { state: value.state }));
      resolve(value);
    });
  });
}

export function useRoomSocket(onSettings, onSessionLost) {
  const [tab] = useState(makeTab);
  const [socket] = useState(() => makeSocket(tab));
  const [online, setOnline] = useState(false);
  const [connection, setConnection] = useState('در حال اتصال');
  const [state, setState] = useState(null);
  const [people, setPeople] = useState([]);
  const [chat, setChat] = useState([]);
  const offset = useRef(null);
  const [ping] = useState(() => readout());
  const [preview, setPreview] = useState(null);
  const [playbackError, setPlaybackError] = useState('');
  const [commands] = useState(() => createPlaybackCommands(
    (payload) => send(socket, 'playback:command', payload),
    ({ sourceId, playback }) => setState((old) =>
      old?.source?.id === sourceId && old.playback.version < playback.version ? { ...old, playback } : old),
    setPreview, (issue) => setPlaybackError(issue ? message(issue) : '')
  ));
  const callbacks = useRef({});
  callbacks.current = { onSettings, onSessionLost };
  useEffect(() => {
    let timer;
    let alive = true;
    let connectedId;
    const apply = (value) => {
      commands.observe(value.source?.id, value.playback);
      setState(value);
      if (value.settings) callbacks.current.onSettings(value.settings);
    };
    const monitor = createHeartbeat(offset, ping.set);
    function heartbeat() {
      if (!socket.connected) return;
      const reply = document.hidden ? () => {} : monitor.start();
      socket.timeout(heartbeatTimeout).emit('room:heartbeat', null, reply);
    }
    function schedule() {
      clearInterval(timer);
      heartbeat();
      timer = setInterval(heartbeat, 5000);
    }
    function visibility() {
      monitor.reset(false);
      if (!document.hidden && socket.connected) schedule();
    }
    function connected() {
      monitor.reset();
      connectedId = socket.id;
      setOnline(true);
      setConnection('متصل');
      schedule();
    }
    function disconnected(reason) {
      monitor.reset();
      commands.reset();
      setOnline(false);
      setConnection('در حال اتصال دوباره');
      clearInterval(timer);
      if (reason === 'io server disconnect') {
        void callbacks.current.onSessionLost();
        setTimeout(() => { if (alive && !socket.connected) socket.connect(); }, 1200);
      }
    }
    function failed(error) {
      setOnline(false);
      setConnection(error.message === 'room_full' ? message(error) : 'در حال اتصال دوباره');
      if (error.message === 'sign_in') void callbacks.current.onSessionLost();
      else if (!socket.active) setTimeout(() => { if (alive) socket.connect(); }, 5000);
    }
    function notifyDeparture() {
      if (!connectedId) return;
      const departure = { tab, socketId: connectedId };
      connectedId = undefined;
      try { localStorage.setItem(departureKey, JSON.stringify({ ...departure, at: Date.now() })); }
      catch { /* Storage is optional for notifying the server. */ }
      const body = JSON.stringify(departure);
      if (!navigator.sendBeacon?.(departurePath, new Blob([body], { type: 'application/json' }))) {
        void fetch(departurePath, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true
        }).catch(() => {});
      }
    }
    function pageHidden() {
      notifyDeparture();
      socket.disconnect();
      setPeople([]);
      setChat([]);
      setState(null);
    }
    function pageRestored(event) {
      if (event.persisted && alive && !socket.active) socket.connect();
    }
    socket.on('connect', connected);
    socket.on('disconnect', disconnected);
    socket.on('connect_error', failed);
    socket.on('playback:state', apply);
    socket.on('playback:updated', ({ sourceId, playback }) => {
      commands.update(sourceId, playback);
      setState((old) => old?.source?.id === sourceId && old.playback.version < playback.version ? { ...old, playback } : old);
    });
    socket.on('room:presence', setPeople);
    socket.on('chat:history', setChat);
    socket.on('chat:message', (row) => setChat((old) => [...old.slice(-149), row]));
    socket.on('room:reset', (value) => { apply(value); setChat([]); });
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', pageHidden);
    window.addEventListener('pageshow', pageRestored);
    socket.connect();
    return () => {
      alive = false;
      monitor.reset();
      document.removeEventListener('visibilitychange', visibility);
      commands.reset();
      notifyDeparture();
      clearInterval(timer);
      window.removeEventListener('pagehide', pageHidden);
      window.removeEventListener('pageshow', pageRestored);
      socket.removeAllListeners();
      socket.disconnect();
    };
  }, [socket, tab, commands, ping]);
  return { socket, online, ping, connection, state, people, chat, offset, commands, preview, playbackError };
}
