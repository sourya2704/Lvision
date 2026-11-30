// Live Vision AI — browser side.
// Mode "gemini": streams mic audio (16 kHz PCM) + 1 camera frame/sec to Gemini Live over a WebSocket,
//                plays back the AI's voice (24 kHz PCM) and shows live transcripts.
// Mode "llm":    speech recognition in the browser -> on each question, grabs the current frame and
//                asks any OpenAI-compatible model -> speaks the answer.
const $ = (id) => document.getElementById(id);
const video = $('video'), canvas = $('canvas'), transcript = $('transcript');

const S = {
  active: false, mode: 'gemini', stream: null, facing: 'environment', muted: false,
  ws: null, ready: false, micCtx: null, micNode: null, playCtx: null, playTime: 0,
  sources: new Set(), frameTimer: null, curUser: null, curAi: null,
  recog: null, busy: false, history: [],
};

// ---------- UI helpers ----------
function setStatus(t) { $('status').textContent = t; }
function addMsg(role, text = '') {
  const el = document.createElement('div');
  el.className = `msg ${role}`;
  el.textContent = text;
  transcript.appendChild(el);
  transcript.scrollTop = transcript.scrollHeight;
  return el;
}
function appendTo(el, text) { el.textContent += text; transcript.scrollTop = transcript.scrollHeight; }
function updateSpeaking() {
  const on = S.sources.size > 0 || speechSynthesis.speaking;
  $('speaking').classList.toggle('hidden', !on);
}

// ---------- settings (each user types their own key; stored only in this browser) ----------
const SAVED = ['mode', 'geminiKey', 'model', 'voice', 'provider', 'llmKey', 'llmBase', 'llmModel', 'source', 'prompt'];
const KEYS = ['geminiKey', 'llmKey'];
function loadSettings() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem('lvision') || '{}'); } catch {}
  for (const id of SAVED) if (saved[id] != null) $(id).value = saved[id];
  if (!saved.llmBase) applyProvider();
}
function saveSettings() {
  const remember = $('remember').checked;
  const data = {};
  for (const id of SAVED) if (remember || !KEYS.includes(id)) data[id] = $(id).value;
  try { localStorage.setItem('lvision', JSON.stringify(data)); } catch {}
}
function applyProvider() {
  const [base, model] = $('provider').value.split('|');
  $('llmBase').value = base;
  $('llmModel').value = model;
}
$('provider').addEventListener('change', applyProvider);
$('mode').addEventListener('change', () => {
  $('geminiOpts').classList.toggle('hidden', $('mode').value !== 'gemini');
  $('llmOpts').classList.toggle('hidden', $('mode').value !== 'llm');
});
loadSettings();
$('mode').dispatchEvent(new Event('change'));
$('hint').textContent = window.isSecureContext
  ? 'Your API key stays in this browser and is sent only to the AI provider.'
  : '⚠️ The camera only works on https:// pages. Open the https link on your phone.';

// ---------- media ----------
async function getCamera(facing) {
  return navigator.mediaDevices.getUserMedia({
    video: { facingMode: { ideal: facing }, width: { ideal: 1280 }, height: { ideal: 720 } },
  });
}
async function startMedia(source) {
  const audio = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  let vid;
  if (source === 'screen') vid = await navigator.mediaDevices.getDisplayMedia({ video: true });
  else { S.facing = source; vid = await getCamera(source); }
  S.stream = new MediaStream([...vid.getVideoTracks(), ...audio.getAudioTracks()]);
  video.srcObject = S.stream;
  video.classList.toggle('mirror', source === 'user');
  $('flip').classList.toggle('hidden', source === 'screen');
}

// Returns a JPEG data URL of the current frame (longest side <= 768px, as Gemini recommends).
function captureFrame() {
  const w = video.videoWidth, h = video.videoHeight;
  if (!w || !h) return null;
  const scale = Math.min(1, 768 / Math.max(w, h));
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.7);
}

function bufToB64(buf) {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

// ---------- Gemini Live mode ----------
const WORKLET = `
class PcmCapture extends AudioWorkletProcessor {
  constructor() { super(); this.ratio = sampleRate / 16000; this.pos = 0; this.buf = new Int16Array(1600); this.n = 0; }
  process(inputs) {
    const ch = inputs[0][0];
    if (!ch) return true;
    while (this.pos < ch.length) {
      const s = Math.max(-1, Math.min(1, ch[Math.floor(this.pos)]));
      this.buf[this.n++] = s * 0x7fff;
      if (this.n === this.buf.length) { this.port.postMessage(this.buf.slice().buffer); this.n = 0; }
      this.pos += this.ratio;
    }
    this.pos -= ch.length;
    return true;
  }
}
registerProcessor('pcm-capture', PcmCapture);`;

function send(obj) { if (S.ws?.readyState === WebSocket.OPEN) S.ws.send(JSON.stringify(obj)); }

async function startMic() {
  try { S.micCtx = new AudioContext({ sampleRate: 16000 }); } catch { S.micCtx = new AudioContext(); }
  const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
  await S.micCtx.audioWorklet.addModule(url);
  const src = S.micCtx.createMediaStreamSource(new MediaStream(S.stream.getAudioTracks()));
  S.micNode = new AudioWorkletNode(S.micCtx, 'pcm-capture');
  S.micNode.port.onmessage = (e) => {
    if (S.muted || !S.ready) return;
    send({ realtimeInput: { audio: { data: bufToB64(e.data), mimeType: 'audio/pcm;rate=16000' } } });
  };
  src.connect(S.micNode);
}

function playPcm(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const pcm = new Int16Array(bytes.buffer);
  const ctx = S.playCtx;
  const buf = ctx.createBuffer(1, pcm.length, 24000);
  const ch = buf.getChannelData(0);
  for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 0x8000;
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(ctx.destination);
  S.playTime = Math.max(S.playTime, ctx.currentTime + 0.02);
  src.start(S.playTime);
  S.playTime += buf.duration;
  S.sources.add(src);
  src.onended = () => { S.sources.delete(src); updateSpeaking(); };
  updateSpeaking();
}
function stopPlayback() {
  S.sources.forEach((s) => { try { s.stop(); } catch {} });
  S.sources.clear();
  S.playTime = 0;
  updateSpeaking();
}

function connectGemini() {
  S.ws = new WebSocket(
    'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent' +
      `?key=${encodeURIComponent($('geminiKey').value.trim())}`
  );
  setStatus('Connecting…');

  S.ws.onopen = () => send({
    setup: {
      model: `models/${$('model').value.trim()}`,
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: $('voice').value } } },
      },
      systemInstruction: { parts: [{ text: $('prompt').value }] },
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      // lets the call run longer than the default audio+video session limit
      contextWindowCompression: { slidingWindow: {} },
    },
  });

  S.ws.onmessage = async (ev) => {
    const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : await ev.data.text());
    if (msg.setupComplete) {
      S.ready = true;
      setStatus('🟢 Live');
      addMsg('sys', 'Connected. Show me something and start talking!');
      await startMic();
      S.frameTimer = setInterval(() => {
        const frame = captureFrame();
        if (frame) send({ realtimeInput: { video: { data: frame.split(',')[1], mimeType: 'image/jpeg' } } });
      }, 1000);
      return;
    }
    const sc = msg.serverContent;
    if (sc) {
      if (sc.interrupted) { stopPlayback(); S.curAi = null; }
      if (sc.inputTranscription?.text) {
        S.curUser ??= addMsg('user');
        appendTo(S.curUser, sc.inputTranscription.text);
      }
      if (sc.outputTranscription?.text) {
        S.curUser = null;
        S.curAi ??= addMsg('ai');
        appendTo(S.curAi, sc.outputTranscription.text);
      }
      for (const p of sc.modelTurn?.parts ?? []) {
        if (p.inlineData?.mimeType?.startsWith('audio/')) playPcm(p.inlineData.data);
      }
      if (sc.turnComplete) { S.curAi = null; S.curUser = null; }
    }
    if (msg.goAway) addMsg('sys', 'Session is about to time out. Press End and start again to continue.');
  };

  S.ws.onclose = (ev) => {
    if (!S.active) return;
    addMsg('sys', `Disconnected${ev.reason ? ': ' + ev.reason : ''}`);
    endCall(false);
  };
}

// ---------- Any-LLM mode ----------
function startRecognition() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { addMsg('sys', 'Voice input is not supported in this browser. Use the text box (Chrome works best).'); return; }
  S.recog = new SR();
  S.recog.continuous = true;
  S.recog.interimResults = true;
  S.recog.lang = navigator.language || 'en-US';
  S.recog.onresult = (e) => {
    const r = e.results[e.results.length - 1];
    const text = r[0].transcript.trim();
    S.curUser ??= addMsg('user');
    S.curUser.textContent = text;
    if (r.isFinal) { S.curUser.remove(); S.curUser = null; if (text) askLLM(text); }
  };
  S.recog.onend = () => { if (S.active && !S.busy && !S.muted) try { S.recog.start(); } catch {} };
  S.recog.start();
}

async function askLLM(text) {
  if (S.busy) return;
  S.busy = true;
  try { S.recog?.stop(); } catch {}
  addMsg('user', text);
  const thinking = addMsg('ai', '…');
  const frame = captureFrame();
  const userContent = [{ type: 'text', text }];
  if (frame) userContent.push({ type: 'image_url', image_url: { url: frame } });
  try {
    const key = $('llmKey').value.trim();
    const r = await fetch($('llmBase').value.trim().replace(/\/$/, '') + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify({
        model: $('llmModel').value.trim(),
        max_tokens: 400,
        messages: [
          { role: 'system', content: $('prompt').value },
          ...S.history.slice(-10),
          { role: 'user', content: userContent },
        ],
      }),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error?.message || data[0]?.error?.message || `Request failed (${r.status})`);
    const answer = data.choices?.[0]?.message?.content ?? '';
    thinking.textContent = answer;
    S.history.push({ role: 'user', content: text }, { role: 'assistant', content: answer });
    await speak(answer);
  } catch (e) {
    thinking.className = 'msg sys';
    thinking.textContent = `Error: ${e.message}`;
  } finally {
    S.busy = false;
    if (S.active && !S.muted) try { S.recog?.start(); } catch {}
  }
}

function speak(text) {
  return new Promise((resolve) => {
    if (!('speechSynthesis' in window)) return resolve();
    const u = new SpeechSynthesisUtterance(text.replace(/[*#_`]/g, ''));
    u.lang = navigator.language || 'en-US';
    u.onend = u.onerror = () => { updateSpeaking(); resolve(); };
    speechSynthesis.speak(u);
    setTimeout(updateSpeaking, 100);
  });
}

// ---------- call lifecycle ----------
$('start').onclick = async () => {
  S.mode = $('mode').value;
  if (S.mode === 'gemini' && !$('geminiKey').value.trim()) { alert('Please enter your Gemini API key.'); return; }
  if (S.mode === 'llm' && (!$('llmBase').value.trim() || !$('llmModel').value.trim())) { alert('Please fill Base URL and Model.'); return; }
  saveSettings();
  // Create the playback context inside the tap so mobile browsers allow sound.
  if (S.mode === 'gemini') { S.playCtx = new AudioContext({ sampleRate: 24000 }); await S.playCtx.resume(); }
  try {
    await startMedia($('source').value);
  } catch (e) {
    alert(`Could not open camera/mic: ${e.message}`);
    return;
  }
  S.active = true;
  transcript.innerHTML = '';
  $('setup').classList.add('hidden');
  $('controls').classList.remove('hidden');
  if (S.mode === 'gemini') connectGemini();
  else { setStatus('🟢 Listening'); addMsg('sys', 'Ask a question out loud — I will look at the camera when you finish speaking.'); startRecognition(); }
};

function endCall(closeWs = true) {
  S.active = false;
  S.ready = false;
  clearInterval(S.frameTimer);
  if (closeWs) S.ws?.close();
  S.ws = null;
  stopPlayback();
  S.micNode?.disconnect();
  S.micCtx?.close(); S.micCtx = null;
  S.playCtx?.close(); S.playCtx = null;
  try { S.recog?.abort(); } catch {}
  S.recog = null;
  speechSynthesis.cancel();
  S.stream?.getTracks().forEach((t) => t.stop());
  S.stream = null;
  S.history = []; S.curUser = S.curAi = null; S.muted = false;
  $('mute').classList.remove('off');
  $('controls').classList.add('hidden');
  $('setup').classList.remove('hidden');
  setStatus('Idle');
  updateSpeaking();
}
$('end').onclick = () => endCall();

$('mute').onclick = () => {
  S.muted = !S.muted;
  $('mute').classList.toggle('off', S.muted);
  $('mute').textContent = S.muted ? '🔇' : '🎙️';
  if (S.mode === 'llm') {
    if (S.muted) try { S.recog?.stop(); } catch {}
    else if (!S.busy) try { S.recog?.start(); } catch {}
  }
};

$('flip').onclick = async () => {
  const facing = S.facing === 'user' ? 'environment' : 'user';
  try {
    const cam = await getCamera(facing);
    S.stream.getVideoTracks().forEach((t) => { t.stop(); S.stream.removeTrack(t); });
    S.stream.addTrack(cam.getVideoTracks()[0]);
    video.srcObject = S.stream;
    S.facing = facing;
    video.classList.toggle('mirror', facing === 'user');
  } catch (e) { addMsg('sys', `Could not switch camera: ${e.message}`); }
};

$('textForm').onsubmit = (e) => {
  e.preventDefault();
  const text = $('textInput').value.trim();
  if (!text) return;
  $('textInput').value = '';
  if (S.mode === 'gemini') {
    if (!S.ready) return;
    addMsg('user', text);
    S.curUser = null;
    send({ clientContent: { turns: [{ role: 'user', parts: [{ text }] }], turnComplete: true } });
  } else askLLM(text);
};
