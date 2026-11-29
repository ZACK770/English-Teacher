export const browserTrialScript = `
const micWorklet = \`
class PilotMic extends AudioWorkletProcessor {
  constructor() { super(); this.phase = 0; this.sum = 0; this.count = 0; this.samples = []; }
  process(inputs) {
    const input = inputs[0]?.[0];
    if (!input) return true;
    for (const value of input) {
      this.sum += value; this.count++; this.phase += 8000;
      if (this.phase >= sampleRate) {
        this.samples.push(Math.max(-32768, Math.min(32767, this.sum / this.count * 32768)));
        if (this.samples.length === 160) { this.port.postMessage(Int16Array.from(this.samples)); this.samples = []; }
        this.phase -= sampleRate; this.sum = 0; this.count = 0;
      }
    }
    return true;
  }
}
registerProcessor('pilot-mic', PilotMic);
\`;
let stopTrial;
async function toggleTrial() {
  if (stopTrial) return stopTrial('הניסוי הופסק.');
  const draft = readDraft();
  if (draft.speech === 'google') {
    draft.googleKey = $('phone-google-key').value.trim();
    if (!draft.googleKey && !version.googleConfigured) {
      return write('trial-status', 'הזינו מפתח Google בשדה חיבור הספק. לא צריך לשמור את הטיוטה.');
    }
  }
  const errors = {
    invalid_voice_mix: 'בדקו את הערכים בטיוטה.',
    provider_unavailable: 'חיבור לאחד הספקים אינו זמין.',
    start_timeout: 'לא התקבלה טיוטה בזמן.',
  };
  let stream, context, socket, timer, ready = false, playAt = 0;
  const playing = new Set();
  const clearAudio = () => {
    for (const node of playing) { node.stop(); node.disconnect(); }
    playing.clear(); playAt = 0;
  };
  const finish = message => {
    if (stopTrial !== finish) return;
    stopTrial = undefined;
    clearTimeout(timer);
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    stream?.getTracks().forEach(track => track.stop());
    clearAudio();
    context?.close().catch(() => {});
    write('trial-toggle', 'התחל שיחת ניסיון במיקרופון');
    write('trial-status', message);
    refresh();
  };
  stopTrial = finish;
  write('trial-toggle', 'סיים ניסיון');
  write('trial-status', 'מתחבר למיקרופון…');
  try {
    if (!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode) throw new Error('unsupported');
    context = new AudioContext();
    await context.resume();
    if (stopTrial !== finish) return;
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true } });
    if (stopTrial !== finish) { stream.getTracks().forEach(track => track.stop()); return; }
    const worklet = URL.createObjectURL(new Blob([micWorklet], {type:'text/javascript'}));
    try { await context.audioWorklet.addModule(worklet); } finally { URL.revokeObjectURL(worklet); }
    if (stopTrial !== finish) return;
    const mic = new AudioWorkletNode(context, 'pilot-mic');
    const silent = context.createGain(); silent.gain.value = 0;
    context.createMediaStreamSource(stream).connect(mic).connect(silent).connect(context.destination);
    const url = new URL(base + 'trial', location.href);
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    socket = new WebSocket(url);
    socket.binaryType = 'arraybuffer';
    mic.port.onmessage = ({data}) => {
      if (ready && socket.readyState === WebSocket.OPEN && socket.bufferedAmount < 65536) socket.send(data);
    };
    timer = setTimeout(() => finish('החיבור לניסיון לא הושלם בזמן.'), 28000);
    socket.onopen = () => socket.send(JSON.stringify(draft));
    socket.onmessage = ({data}) => {
      if (stopTrial !== finish) return;
      if (typeof data === 'string') {
        const message = JSON.parse(data);
        if (message.type === 'ready') {
          clearTimeout(timer); ready = true;
          write('trial-status', 'מחובר · אפשר לדבר.');
        } else if (message.type === 'clear_audio') clearAudio();
        else if (message.type === 'hangup') finish('השיחה הסתיימה · ' + (errors[message.reason] || (ready ? 'אפשר להשוות בהיסטוריה.' : 'החיבור לא הושלם.')));
        return;
      }
      const samples = new Int16Array(data);
      if (!samples.length) return;
      const buffer = context.createBuffer(1, samples.length, 8000);
      buffer.getChannelData(0).set(Float32Array.from(samples, n => n / 32768));
      playAt = Math.max(context.currentTime + .025, playAt);
      if (playAt > context.currentTime + 1) { clearAudio(); playAt = context.currentTime + .025; }
      const audio = context.createBufferSource(); audio.buffer = buffer; audio.connect(context.destination);
      playing.add(audio);
      audio.onended = () => { playing.delete(audio); audio.disconnect(); };
      audio.start(playAt); playAt += buffer.duration;
    };
    socket.onclose = event => finish(errors[event.reason] || (ready ? 'השיחה הסתיימה.' : 'חיבור הניסיון נכשל או שניסיון אחר כבר פעיל.'));
  } catch {
    finish('לא הצלחנו לחבר שמע. נדרש דפדפן עדכני עם הרשאת מיקרופון.');
  }
}
addEventListener('pagehide', () => stopTrial?.(''));
`;
