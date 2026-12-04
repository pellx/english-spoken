const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { EdgeTTS } = require('node-edge-tts');

const ROOT = __dirname;
const PORT = Number(process.env.PORT) || 8768;
// Passage sentences and single words: ASCII letters, digits, spaces, , ; : ' - and . ? !
const textPattern = /^[A-Za-z0-9 ,;:'.?!-]+$/;
const VOICES = new Set([
  'en-GB-SoniaNeural', 'en-GB-LibbyNeural', 'en-GB-RyanNeural', 'en-GB-ThomasNeural',
  'en-US-AvaNeural', 'en-US-AndrewNeural', 'en-US-EmmaNeural', 'en-US-BrianNeural',
  'en-US-JennyNeural', 'en-US-GuyNeural', 'en-US-AriaNeural', 'en-US-ChristopherNeural',
  'en-US-EricNeural', 'en-US-MichelleNeural', 'en-US-RogerNeural', 'en-US-SteffanNeural'
]);

// Minimal .env reader: KEY=value lines, # comments and blank lines ignored, optional surrounding quotes.
function loadEnv(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return {};
  }
  const env = {};
  for (const raw of text.replace(/^﻿/, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    let value = match[2].trim();
    if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.at(-1) === value[0]) value = value.slice(1, -1);
    env[match[1]] = value;
  }
  return env;
}
const env = loadEnv(path.join(ROOT, '.env'));
const setting = name => (env[name] ?? '').trim();
const allowedHosts = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);

// ===== Speech cache: memory (recent) + disk (cache/tts), so a sentence or word is synthesized once =====
// Files are named by a hash of voice and text; the oldest files are pruned when there are more than DISK_MAX.
const CACHE_DIR = path.join(ROOT, 'cache', 'tts');
const MEMORY_MAX = 400;
const DISK_MAX = 12000;
const memory = new Map();
let diskOk = true;
let diskWrites = 0;
try { fs.mkdirSync(CACHE_DIR, { recursive: true }); } catch { diskOk = false; }
const cacheId = (voice, text) => crypto.createHash('sha1').update(`${voice}\n${text}`).digest('hex');
function remember(id, audio) {
  memory.delete(id);
  memory.set(id, audio);
  if (memory.size > MEMORY_MAX) memory.delete(memory.keys().next().value);
}
async function cached(id) {
  const hit = memory.get(id);
  if (hit) { remember(id, hit); return hit; }
  if (!diskOk) return null;
  try {
    const audio = await fsp.readFile(path.join(CACHE_DIR, `${id}.mp3`));
    if (!audio.length) return null;
    remember(id, audio);
    return audio;
  } catch {
    return null;
  }
}
async function store(id, audio) {
  remember(id, audio);
  if (!diskOk) return;
  try {
    const file = path.join(CACHE_DIR, `${id}.mp3`);
    await fsp.writeFile(`${file}.part`, audio);
    await fsp.rename(`${file}.part`, file);
    if (++diskWrites % 300 === 0) pruneDisk();
  } catch { /* the memory copy still serves this session */ }
}
async function pruneDisk() {
  try {
    const names = (await fsp.readdir(CACHE_DIR)).filter(name => name.endsWith('.mp3'));
    if (names.length <= DISK_MAX) return;
    const files = await Promise.all(names.map(async name => ({ name, time: (await fsp.stat(path.join(CACHE_DIR, name))).mtimeMs })));
    files.sort((a, b) => a.time - b.time);
    for (const { name } of files.slice(0, files.length - DISK_MAX + 500)) await fsp.unlink(path.join(CACHE_DIR, name)).catch(() => {});
  } catch { /* pruning is best effort */ }
}

// ===== Edge TTS scheduler =====
// Priority 0: audio the learner is waiting for (a clicked word, a sentence being played). 1: passage audio being
// prepared. 2: background word audio. Higher priorities always start first; background work may use at most
// BACKGROUND_SLOTS of the MAX_ACTIVE connections, so a click never waits behind the vocabulary pass.
// A 429 from Edge pauses new connections briefly (doubling up to 8 s) for everyone.
const MAX_ACTIVE = 6;
const BACKGROUND_SLOTS = 3;
const ATTEMPTS = { 0: 4, 1: 4, 2: 2 };
const queue = [];
const inflight = new Map();
let active = 0;
let activeBackground = 0;
let coolUntil = 0;
let coolMs = 0;
let coolTimer = null;
function pump() {
  queue.sort((a, b) => a.priority - b.priority || a.seq - b.seq);
  while (active < MAX_ACTIVE && queue.length) {
    const wait = coolUntil - Date.now();
    if (wait > 0) {
      if (!coolTimer) coolTimer = setTimeout(() => { coolTimer = null; pump(); }, wait);
      return;
    }
    const index = queue.findIndex(job => job.priority < 2 || activeBackground < BACKGROUND_SLOTS);
    if (index < 0) return;
    const [job] = queue.splice(index, 1);
    job.background = job.priority === 2;
    active++;
    if (job.background) activeBackground++;
    job.start();
  }
}
let jobSeq = 0;
// entry: { priority, job } shared by everyone waiting for the same audio.
function schedule(entry, run) {
  return new Promise((resolve, reject) => {
    const job = {
      priority: entry.priority, seq: jobSeq++,
      start: () => run().then(resolve, reject).finally(() => {
        active--;
        if (job.background) activeBackground--;
        pump();
      })
    };
    entry.job = job;
    queue.push(job);
    pump();
  });
}
// Someone started waiting for audio that is already queued at a lower priority: move it up.
function raise(entry, priority) {
  if (priority >= entry.priority) return;
  entry.priority = priority;
  if (entry.job && queue.includes(entry.job)) {
    entry.job.priority = priority;
    pump();
  }
}
async function synthesizeOnce(text, voice) {
  const chunks = [];
  // About 0.6 s for a word from a good connection; long sentences stream for a few seconds.
  const tts = new EdgeTTS({ voice, lang: voice.startsWith('en-GB') ? 'en-GB' : 'en-US', rate: '+0%', volume: '+0%', timeout: 8000 + text.length * 40 });
  for await (const chunk of tts.streamAudio(text)) {
    if (Buffer.isBuffer(chunk)) chunks.push(chunk);
  }
  // An empty stream is not a usable recording; it is retried.
  if (!chunks.length) throw new Error('Empty audio stream');
  return Buffer.concat(chunks);
}
async function synthesize(text, voice, priority) {
  let lastError = null;
  const attempts = ATTEMPTS[priority];
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt) await new Promise(resolve => setTimeout(resolve, 400 * 2 ** (attempt - 1)));
    try {
      const audio = await synthesizeOnce(text, voice);
      coolMs = 0;
      return audio;
    } catch (error) {
      lastError = error;
      if (/429/.test(error.message)) {
        coolMs = Math.min(coolMs ? coolMs * 2 : 1000, 8000);
        coolUntil = Date.now() + coolMs;
      }
      console.error(`TTS attempt ${attempt + 1}/${attempts} failed (${voice}, ${text.length} chars):`, error.message);
    }
  }
  throw lastError ?? new Error('No audio');
}
// One synthesis per voice and text at a time; later requests for the same audio share it (and may raise its priority).
function speech(text, voice, priority) {
  const id = cacheId(voice, text);
  let entry = inflight.get(id);
  if (entry) {
    raise(entry, priority);
    return entry.promise;
  }
  entry = { priority, job: null };
  entry.promise = (async () => {
    const hit = await cached(id);
    if (hit) return hit;
    // Retries count as the priority the audio has when each attempt starts.
    const audio = await schedule(entry, () => synthesize(text, voice, entry.priority));
    await store(id, audio);
    return audio;
  })().finally(() => inflight.delete(id));
  inflight.set(id, entry);
  return entry.promise;
}

// ===== HTTP =====
let pageCache = null;
function pageBody(acceptsGzip) {
  const stat = fs.statSync(path.join(ROOT, 'index.html'));
  if (!pageCache || pageCache.mtime !== stat.mtimeMs) {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'));
    pageCache = { mtime: stat.mtimeMs, html, gzip: zlib.gzipSync(html, { level: 6 }) };
  }
  return acceptsGzip ? pageCache.gzip : pageCache.html;
}

const server = http.createServer(async (req, res) => {
  const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
  if (req.method === 'OPTIONS' && pathname === '/api/tts') {
    res.writeHead(204, { ...headers, 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Content-Type' });
    res.end();
    return;
  }
  if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
    const gzip = /\bgzip\b/.test(req.headers['accept-encoding'] ?? '');
    const body = pageBody(gzip);
    res.writeHead(200, { ...headers, 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': body.length, ...(gzip ? { 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' } : {}) });
    res.end(body);
    return;
  }
  if (req.method === 'GET' && pathname === '/api/config') {
    // Keys from .env go only to this machine's own page: no CORS headers, and the Host must be ours.
    if (!allowedHosts.has(req.headers.host ?? '')) {
      res.writeHead(403, { ...headers, 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Forbidden' }));
      return;
    }
    res.writeHead(200, { ...headers, 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({
      deepseekKey: setting('DEEPSEEK_API_KEY'),
      deepseekModel: setting('DEEPSEEK_MODEL'),
      scoreKey: setting('SCORE_API_KEY'),
      scoreBaseUrl: setting('SCORE_BASE_URL'),
      scoreModel: setting('SCORE_MODEL'),
      scoreModel2: setting('SCORE_MODEL_2')
    }));
    return;
  }
  if (req.method === 'POST' && pathname === '/api/tts') {
    let body = '';
    req.on('data', chunk => { body += chunk; if (body.length > 4096) req.destroy(); });
    req.on('end', async () => {
      const cors = { ...headers, 'Access-Control-Allow-Origin': '*' };
      try {
        const { text, voice = 'en-US-JennyNeural', priority = 0 } = JSON.parse(body);
        if (typeof text !== 'string' || text.length > 400 || !textPattern.test(text) || !/[A-Za-z]/.test(text) || !VOICES.has(voice) ||
            ![0, 1, 2].includes(priority)) {
          res.writeHead(400, { ...cors, 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Invalid text, voice or priority' }));
          return;
        }
        const audio = await speech(text, voice, priority);
        if (res.destroyed) return;
        res.writeHead(200, { ...cors, 'Content-Type': 'audio/mpeg', 'Content-Length': audio.length });
        res.end(audio);
      } catch (error) {
        if (res.destroyed) return;
        console.error('TTS synthesis failed:', error.message);
        res.writeHead(/429/.test(error.message) ? 429 : 500, { ...cors, 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Edge TTS synthesis failed after retries' }));
      }
    });
    return;
  }
  res.writeHead(404, headers);
  res.end('Not found');
});
server.listen(PORT, '127.0.0.1', () => {
  console.log(`Listening at http://127.0.0.1:${PORT}`);
  const loaded = ['DEEPSEEK_API_KEY', 'SCORE_API_KEY'].filter(name => setting(name));
  console.log(loaded.length ? `Loaded from .env: ${loaded.join(', ')}` : 'No API keys in .env; add them there before practicing.');
  console.log(diskOk ? `Speech cache: ${CACHE_DIR}` : 'Speech cache folder could not be created; caching in memory only.');
  console.log('Keep this window open while using English Spoken.');
  pruneDisk();
});
