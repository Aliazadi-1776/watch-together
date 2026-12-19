export function aheadOf(video, time = video.currentTime) {
  for (let i=0; i<video.buffered.length; i++) {
    if (video.buffered.start(i) <= time+0.08 && video.buffered.end(i) >= time)
      return video.buffered.end(i)-time;
  }
  return 0;
}

// The server cuts VOD into 4-second fragments. A healthy original can
// keep playing until the next complete fragment is ready at the room clock.
export function manualBoundary(video, time, rate) {
  const at=Math.ceil((time+2.25*rate)/4)*4;
  if (video.paused || video.seeking || video.readyState<3 || !(video.duration>at+4) ||
      aheadOf(video,time)<at-time+0.5*rate) return null;
  return at;
}

// Correct only this device. A moving target just inside the last few frames of
// the buffer used to cause another buffering event immediately after a seek.
export function localCorrection({drift, buffer, targetBuffer, nearEnd, sinceJump, rate, lagFor=0, rescued=false}) {
  const delta=Math.abs(drift);
  const covered = targetBuffer >= Math.max(1.5, 1.65*rate) || (nearEnd && targetBuffer > 0.1);
  if (delta>1.2 && covered && sinceJump >= 6000) return {seek:true, rate};
  // The target may be far beyond the rolling buffer after a network outage
  // or a suspended tab. Allow one local rebase per incident, never chase an
  // unbuffered target on each tick.
  if (!covered && !rescued && !nearEnd && delta>=6 && lagFor>=3000 && sinceJump>=10000)
    return {seek:true, rate, rebase:true};
  if (delta<=0.12) return {seek:false,rate};
  if (drift<0) return {seek:false,rate:rate * (delta>0.6 ? 0.93 : 0.975)};
  if (buffer < Math.max(1.5,1.5*rate) && !nearEnd) return {seek:false,rate};
  return {seek:false,rate:rate * (delta>0.6 ? 1.07 : 1.035)};
}

// A seek can leave several disconnected ranges. Never draw the gap between
// them as ready to play. The elapsed time is painted on top in screen.css.
export function downloadTrack(video, duration) {
  if (!Number.isFinite(duration) || duration<=0) return undefined;
  const ranges=video.buffered;
  const stops=[];
  const percent=seconds=>Number((100*seconds/duration).toFixed(4))+'%';
  let cursor=0;
  for(let i=0;i<ranges.length;i++) {
    const start=Math.max(cursor,ranges.start(i));
    const end=Math.min(duration,ranges.end(i));
    if (!(end>start)) continue;
    if (start>cursor) stops.push('transparent '+percent(cursor)+' '+percent(start));
    stops.push('#65efcf '+percent(start)+' '+percent(end));
    cursor=end;
  }
  if (!stops.length) return undefined;
  if (cursor<duration) stops.push('transparent '+percent(cursor)+' 100%');
  return 'linear-gradient(to right, '+stops.join(', ')+')';
}

// The badge describes only the playable stretch after the indicated time.
// Keep it independent of total cached data, including while the thumb is dragged.
export function timelineAhead(video, time, duration) {
  if (!video || !Number.isFinite(duration) || duration <= 0 || !Number.isFinite(time)) return null;
  if (time < 0 || time >= duration) return 0;
  const ranges = video.buffered;
  for (let i=0; i<ranges.length; i++) {
    // AAC priming can put the first buffered frame ~21 ms after time zero.
    // Match the player tolerance at the very start only, never across gaps.
    const start=ranges.start(i);
    if (start>time && !(i===0 && start<=0.08)) break;
    const end = Math.min(ranges.end(i),duration);
    if (time < end) return end-time;
  }
  return 0;
}

// A replacement must have contiguous data at the room clock. When playback
// is paused we only need the selected frame, otherwise keep a safety margin.
export function handoffReady(video, goal, running, rate) {
  const end=Number.isFinite(video.duration) && video.duration>0 ? video.duration : Infinity;
  const remaining=Math.max(0,end-goal);
  const needed=running ? Math.min(1.3*rate,remaining) : Math.min(0.12,remaining);
  return video.readyState>=2 && !video.seeking && Math.abs(video.currentTime-goal)<0.18 &&
    (remaining<0.08 || aheadOf(video,goal)+0.06>=needed);
}

export function retryDelay(failures) {
  return Math.min(90000,5000*2**Math.min(5,Math.max(0,failures-1)));
}

// A shared encoder serializes work. Count the full network + encoding
// time and only change levels at completed fragment boundaries. Two fast
// samples alone do not justify an upgrade when playback has no reserve.
export function nextRendition(index, ahead, samples) {
  const count=samples.length;
  const last=samples.at(-1);
  if (!count) return index;
  if (index>0 && ((ahead<5 && last>=1) ||
      (ahead<10 && count>=2 && samples.slice(-2).every(t=>t>0.94)))) return index-1;
  if (index>1 && ahead<10 && count>=3) return index-1;
  const reserve=[11,20,30,40][index];
  if (count<4 || !reserve || ahead<reserve) return index;
  const recent=samples.slice(-4);
  return Math.max(...recent)<0.95 && recent.reduce((a,b)=>a+b,0)/4<0.73 ? index+1 : index;
}
