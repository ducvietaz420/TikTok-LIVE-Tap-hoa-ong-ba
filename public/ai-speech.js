/** Bounded speech queue shared with the overlay's existing gift speech priority. */
export function createAiSpeechPlayer({createAudio = url => new Audio(url), now = Date.now, canStart = () => true,
  onStart = () => {}, onEnd = () => {}, onStatus = () => {}, onFallback = () => {},
  setTimeoutImpl = setTimeout, clearTimeoutImpl = clearTimeout} = {}) {
  let settings = {enabled: false, voiceEnabled: true, paused: false, muted: false, preview: false, volume: 1, unlocked: false, contextVersion: null};
  let pending = [], current = null, epoch = 0, disposed = false;
  const seen = new Set();
  const allowed = () => !disposed && settings.enabled && settings.voiceEnabled && !settings.paused && !settings.muted && !settings.preview && settings.unlocked && settings.volume > 0;
  const fresh = reply => now() - reply.at <= 45000 && reply.at <= now() + 5000 && (settings.contextVersion === null || reply.contextVersion === settings.contextVersion);
  function report(reply, ok, provider, message = '') { onStatus({id: reply.id, ok, provider, message}); }
  function finish(token, cancelled = false) {
    if (!current || current.token !== token) return;
    const finished = current; current = null;
    clearTimeoutImpl(finished.timer);
    if (finished.audio) { finished.audio.onended = null; finished.audio.onerror = null; if (cancelled) finished.audio.pause(); }
    onEnd(finished.reply, {cancelled});
  }
  function cancel(clearQueue = true) {
    epoch++;
    if (clearQueue) pending = [];
    if (current) finish(current.token, true);
  }
  function originalVoiceFallback(record) {
    if (current !== record || !allowed()) return;
    report(record.reply, false, 'fallback', 'Chưa phát được giọng Nam Minh. Ông dùng lời thoại gốc có sẵn.');
    finish(record.token); onFallback(record.reply);
  }
  async function pump() {
    if (!allowed() || current || !canStart()) return false;
    pending = pending.filter(fresh);
    const reply = pending.shift();
    if (!reply) return false;
    const token = ++epoch, record = {reply, token, audio: null, utterance: null, timer: null};
    current = record;
    onStart(reply);
    record.timer = setTimeoutImpl(() => {
      if (current !== record) return;
      report(reply, false, 'fallback', 'Câu nói đã quá thời gian, ông chuyển sang lượt tiếp theo.');
      finish(token, true);
    }, 30000);
    const validEdge=/^\/api\/ai\/audio\/[a-f0-9-]{36}\.mp3$/.test(reply.audioUrl||'')&&(!reply.voiceProvider||reply.voiceProvider==='edge');
    const validLocal=/^\/api\/ai\/audio\/[a-f0-9-]{36}\.wav$/.test(reply.audioUrl||'')&&reply.voiceProvider==='local';
    if(!validEdge&&!validLocal){originalVoiceFallback(record);return true;}
    let audio;
    try {audio = createAudio(reply.audioUrl);} catch {originalVoiceFallback(record); return false;}
    record.audio = audio; audio.volume = settings.volume;
    const audioProvider = validLocal?'local':'edge';
    audio.onended = () => { if (current !== record) return; report(reply, true, audioProvider); finish(token); };
    audio.onerror = () => { if (current !== record) return; audio.onended = null; audio.onerror = null; audio.pause(); record.audio = null; originalVoiceFallback(record); };
    try {
      await audio.play();
      if (current !== record || !allowed() || token !== epoch) { audio.pause(); return false; }
      return true;
    } catch (error) {
      if (current !== record) { audio.pause(); return false; }
      if (error?.name === 'NotAllowedError') {
        report(reply, false, audioProvider, 'Bấm để bật tiếng trên màn hình phát.');
        finish(token, true);
      } else audio.onerror();
      return false;
    }
  }
  return {
    enqueue(value) {
      if (!allowed() || !value?.id || seen.has(value.id)) return false;
      const reply = {...value, text: String(value.text || '').normalize('NFC').slice(0, 240), at: Number(value.at)};
      if (!reply.text.trim() || !fresh(reply)) return false;
      seen.add(reply.id); if (seen.size > 100) seen.delete(seen.values().next().value);
      pending.push(reply); if (pending.length > 2) pending.shift();
      void pump(); return true;
    },
    update(value = {}) {
      const previousVersion = settings.contextVersion;
      settings = {...settings, ...value};
      settings.volume = Number.isFinite(settings.volume) ? Math.max(0, Math.min(1, settings.volume)) : 1;
      if (!allowed() || previousVersion !== settings.contextVersion) cancel();
      if (current?.audio) current.audio.volume = settings.volume;
      void pump();
    },
    pump,
    interrupt: () => cancel(true),
    dispose() { cancel(); disposed = true; },
    get playing() { return Boolean(current); },
    get queueLength() { return pending.length; },
  };
}
