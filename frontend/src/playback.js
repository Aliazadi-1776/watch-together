// One ordered stream of commands per source and socket connection. The server
// increments the version on each edit, including edits by other viewers.
export function createPlaybackCommands(send, onPlayback, onPreview, onError) {
  let active;
  function reset() {
    clearTimeout(active?.timer);
    active = null;
    onPreview(null);
    onError(null);
  }
  function observe(sourceId, playback) {
    if (active?.sourceId !== sourceId) {
      reset();
      if (sourceId) active = { sourceId, playback, queue: [], busy: false };
    } else if (active && playback.version > active.playback.version) {
      active.playback = playback;
    }
  }
  function preview(session) {
    let paused = session.playback.paused;
    let position;
    for (const edit of session.queue) {
      if (edit.action === 'pause' || edit.action === 'play') paused = edit.action === 'pause';
      if (edit.position !== undefined) position = edit.position;
    }
    return { sourceId: session.sourceId, paused, position };
  }
  async function flush(session) {
    if (active !== session || session.busy) return;
    clearTimeout(session.timer);
    session.timer = null;
    const edit = session.queue[0];
    if (!edit) return;
    session.busy = true;
    const { sourceId, playback } = session;
    try {
      const result = await send({ sourceId, version: playback.version, ...edit });
      if (active !== session || result.sourceId !== sourceId) return;
      if (result.playback.version >= session.playback.version) {
        observe(sourceId, result.playback);
        onPlayback(result);
      }
    } catch (issue) {
      if (active !== session) return;
      const snapshot = issue.state;
      if (snapshot?.source?.id === sourceId && snapshot.playback.version > session.playback.version) {
        observe(sourceId, snapshot.playback);
        onPlayback({ sourceId, playback: snapshot.playback });
      }
      // Never replay an outdated edit over another member's newer command.
      if (issue.message !== 'stale_playback') {
        session.queue.length = 0;
        onError(issue);
      }
    } finally {
      if (active === session) {
        session.busy = false;
        session.queue.shift();
        onPreview(session.queue.length ? preview(session) : null);
        if (!session.timer) void flush(session);
      }
    }
  }
  function command(sourceId, action, position, rate, duration) {
    const session = active;
    if (!session || session.sourceId !== sourceId) return;
    const { queue } = session;
    const pending = preview(session);
    if (action === 'ended' && (queue.length || pending.paused)) return;
    if (action === 'toggle') {
      action = pending.paused ? 'play' : 'pause';
      position = action === 'pause' ? position : action === 'play' && duration && (pending.position ?? session.playback.position) >= duration - 0.12 ? 0 : undefined;
    }
    if (action === 'step') {
      position = (pending.position ?? position) + rate;
      rate = undefined;
      action = 'seek';
    }
    const edit = { action };
    if (Number.isFinite(position)) edit.position = Math.min(duration || 86400, 86400, Math.max(0, position));
    if (rate !== undefined) edit.rate = rate;
    const last = queue.at(-1);
    // Keep an in-flight edit intact until it is acknowledged.
    if (queue.length > Number(session.busy) && last.action === action && ['seek', 'rate'].includes(action)) {
      queue.pop();
    }
    queue.push(edit);
    onError(null);
    onPreview(preview(session));
    clearTimeout(session.timer);
    session.timer = null;
    if (action === 'seek') {
      session.timer = setTimeout(() => {
        session.timer = null;
        void flush(session);
      }, 100);
    } else void flush(session);
  }
  function update(sourceId, playback) {
    if (active?.sourceId === sourceId) observe(sourceId, playback);
  }
  return { observe, update, command, reset };
}
