// Live Vision AI server
// - Serves the web app from ./public
// - /live  : WebSocket proxy to the Gemini Live API (keeps your API key on the server)
// - /api/chat : turn-based proxy to ANY OpenAI-compatible LLM (OpenAI, Ollama, your own model...)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT || 3000);
const { GEMINI_API_KEY, LLM_BASE_URL, LLM_API_KEY, LLM_MODEL } = process.env;

const GEMINI_WS =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readBody(req, limit = 15 * 1024 * 1024) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new Error('Request too large');
    chunks.push(c);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function handleChat(req, res) {
  if (!LLM_BASE_URL || !LLM_MODEL) {
    return json(res, 400, { error: 'LLM_BASE_URL and LLM_MODEL are not set in .env' });
  }
  try {
    const { messages } = await readBody(req);
    const r = await fetch(LLM_BASE_URL.replace(/\/$/, '') + '/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(LLM_API_KEY ? { Authorization: `Bearer ${LLM_API_KEY}` } : {}),
      },
      body: JSON.stringify({ model: LLM_MODEL, messages, max_tokens: 400 }),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) return json(res, r.status, { error: data.error?.message || `LLM error ${r.status}` });
    json(res, 200, { text: data.choices?.[0]?.message?.content ?? '' });
  } catch (e) {
    json(res, 500, { error: e.message });
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/api/config') {
    return json(res, 200, { gemini: !!GEMINI_API_KEY, llm: !!(LLM_BASE_URL && LLM_MODEL), llmModel: LLM_MODEL || null });
  }
  if (url.pathname === '/api/chat' && req.method === 'POST') return handleChat(req, res);

  // static files
  const file = path.normalize(path.join(PUBLIC, url.pathname === '/' ? 'index.html' : url.pathname));
  if (!file.startsWith(PUBLIC)) return json(res, 403, { error: 'forbidden' });
  fs.readFile(file, (err, buf) => {
    if (err) return json(res, 404, { error: 'not found' });
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(buf);
  });
});

// ---- Gemini Live WebSocket proxy ----
const wss = new WebSocketServer({ server, path: '/live' });
wss.on('connection', (client) => {
  if (!GEMINI_API_KEY) {
    client.close(4000, 'GEMINI_API_KEY is not set in .env');
    return;
  }
  const upstream = new WebSocket(`${GEMINI_WS}?key=${encodeURIComponent(GEMINI_API_KEY)}`);
  const pending = [];

  upstream.on('open', () => pending.splice(0).forEach((m) => upstream.send(m)));
  upstream.on('message', (data) => client.readyState === WebSocket.OPEN && client.send(data.toString()));
  upstream.on('close', (code, reason) => {
    if (client.readyState === WebSocket.OPEN) client.close(code === 1005 ? 1000 : code, reason.toString().slice(0, 120));
  });
  upstream.on('error', (e) => {
    console.error('Gemini upstream error:', e.message);
    if (client.readyState === WebSocket.OPEN) client.close(1011, 'Upstream error');
  });

  client.on('message', (data) => {
    const msg = data.toString();
    if (upstream.readyState === WebSocket.OPEN) upstream.send(msg);
    else pending.push(msg);
  });
  client.on('close', () => upstream.close());
});

server.listen(PORT, () => {
  console.log(`Live Vision AI running at http://localhost:${PORT}`);
  console.log(`  Gemini Live mode: ${GEMINI_API_KEY ? 'ready' : 'off (set GEMINI_API_KEY)'}`);
  console.log(`  Any-LLM mode:     ${LLM_BASE_URL && LLM_MODEL ? `ready (${LLM_MODEL})` : 'off (set LLM_BASE_URL + LLM_MODEL)'}`);
});
