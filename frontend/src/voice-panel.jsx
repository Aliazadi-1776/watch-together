import React, { useEffect, useRef } from 'react';
import { Headphones, Mic, MicOff, VolumeX } from 'lucide-react';
import { number } from './service.js';

function VoiceTrack({ stream, muted, blocked }) {
  const element = useRef(null);
  useEffect(() => {
    const audio = element.current;
    const track = stream.getAudioTracks()[0];
    let active = true;
    let starting = false;
    let retry;
    async function resume() {
      if (!active || starting || !audio.paused || track?.readyState === 'ended') return;
      starting = true;
      try {
        await audio.play();
      } catch (issue) {
        if (active && issue.name !== 'AbortError') blocked(true);
      } finally {
        starting = false;
      }
    }
    function interrupted() {
      clearTimeout(retry);
      retry = setTimeout(resume, 180);
    }
    function visible() {
      if (document.visibilityState === 'visible') void resume();
    }
    audio.srcObject = stream;
    audio.addEventListener('pause', interrupted);
    track?.addEventListener('unmute', resume);
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('pageshow', resume);
    void resume();
    return () => {
      active = false;
      clearTimeout(retry);
      audio.removeEventListener('pause', interrupted);
      track?.removeEventListener('unmute', resume);
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('pageshow', resume);
      audio.srcObject = null;
    };
  }, [stream, blocked]);
  return <audio ref={element} autoPlay playsInline muted={muted}/>;
}

export function VoiceOutput({ channels, muted, output, blocked }) {
  return <div ref={output} className="voice-output" aria-hidden="true">
    {channels.map(([peer, stream]) => <VoiceTrack key={peer} stream={stream} muted={muted} blocked={blocked}/>)}
  </div>;
}

export function VoiceControls({ voice, online }) {
  const micLabel = voice.mic ? 'خاموش کردن میکروفون' : 'روشن کردن میکروفون';
  const unlock = voice.joined && voice.blocked && !voice.muted;
  const audioLabel = unlock ? 'فعال کردن صدای تماس' : voice.muted ? 'وصل صدای تماس'
    : voice.joined || voice.resuming ? 'قطع صدای تماس' : 'شنیدن صدای تماس';
  const pending = !online || voice.joining || voice.micPending || voice.resuming;
  return <>
    <button className="icon voice-action" type="button" onClick={voice.toggleMic} disabled={pending && !voice.mic}
      aria-pressed={voice.mic} aria-label={micLabel} title={micLabel}>{voice.mic ? <Mic/> : <MicOff/>}</button>
    <button className="icon voice-action" type="button" onClick={unlock ? voice.playAudio : voice.toggleOutput}
      disabled={pending && !voice.joined && !voice.resuming}
      data-on={voice.joined && !voice.muted && !unlock} aria-pressed={voice.joined && !voice.muted && !unlock}
      aria-label={audioLabel} title={audioLabel}>{voice.muted ? <VolumeX/> : <Headphones/>}</button>
  </>;
}

export function VoiceStatus({ voice, className = '' }) {
  const message = voice.error || (voice.resuming || voice.recovering ? 'در حال وصل دوبارهٔ صدا…'
    : voice.joining ? 'در حال اتصال تماس…' : voice.micPending ? 'در انتظار دسترسی به میکروفون…' : '');
  return message && <p className={className + (voice.error ? ' error' : '')} role="status" dir="rtl">{message}
    {voice.canReconnect && <button className="quiet" type="button" onClick={voice.reconnect}>اتصال دوبارهٔ صدا</button>}
  </p>;
}

function VoiceMember({ person, speaking, joined, own }) {
  const name = person.displayName || person.username;
  const letter = Array.from(name?.trim() || '؟')[0].toUpperCase();
  const status = speaking ? 'میکروفون روشن' : joined ? 'میکروفون خاموش' : 'حاضر در اتاق';
  return <li className="voice-tile" data-mic={speaking} title={name + ' · ' + status} aria-label={name + ' · ' + status}>
    <span className="voice-initial" aria-hidden="true">{letter}</span>
    <span className="voice-name" dir="auto">{name}</span>
    {joined && <span className="tile-mic" aria-hidden="true">{speaking ? <Mic size={14}/> : <MicOff size={14}/>}</span>}
    {own && <span className="voice-self">شما</span>}
  </li>;
}

export function VoicePanel({ voice, people, user, online, compact, dock = false, displayAll = false }) {
  const byUser = new Map(voice.people.map((person) => [person.userId, person]));
  const sorted = [...people].sort((a, b) => Number(b.id === user.id) - Number(a.id === user.id));
  const tiles = sorted.map((person) => {
    const participant = byUser.get(person.id);
    return <VoiceMember key={person.id} person={person} joined={Boolean(participant)}
      speaking={Boolean(participant && !participant.muted)} own={person.id === user.id}/>;
  });
  return <section className="voice-panel" data-dock={dock} aria-label="اعضا و تماس" data-in-call={voice.joined}>
    <header className="voice-heading">
      {compact ? <span className="call-heading">
        <span className="call-signal" aria-hidden="true"><i/><i/><i/><i/><i/></span>
        {voice.joined ? 'در تماس' : 'تماس صوتی'}
        {voice.people.length > 0 && <small>{number.format(voice.people.length)} نفر</small>}
      </span> : <h2>اعضا و تماس</h2>}
      <div className="voice-actions" aria-label="کنترل‌های تماس">
        <VoiceControls voice={voice} online={online}/>
      </div>
    </header>
    {(!dock || displayAll) && (tiles.length ? <ul className="voice-tiles" aria-label="افراد حاضر در اتاق">
      {tiles}
    </ul> : <p className="voice-status" role="status">در حال اتصال به اتاق…</p>)}
    <VoiceStatus voice={voice} className="voice-status"/>
  </section>;
}
