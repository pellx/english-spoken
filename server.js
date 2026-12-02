const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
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

const server = http.createServer(async (req, res) => {
  const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
  if (req.method === 'OPTIONS' && pathname === '/api/tts') {
    res.writeHead(204, { ...headers, 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Content-Type' });
    res.end();
    return;
  }
  if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
    res.writeHead(200, { ...headers, 'Content-Type': 'text/html; charset=utf-8' });
    res.end(fs.readFileSync(path.join(ROOT, 'index.html')));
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
      try {
        const { text, voice = 'en-US-JennyNeural' } = JSON.parse(body);
        if (typeof text !== 'string' || text.length > 400 || !textPattern.test(text) || !/[A-Za-z]/.test(text) || !VOICES.has(voice)) {
          res.writeHead(400, { ...headers, 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Invalid text or voice' }));
          return;
        }
        let audio = null;
        // Edge TTS sometimes answers the handshake with 429: retry up to 4 times, waiting 0.6 s and doubling.
        for (let attempt = 0; attempt < 5 && !audio; attempt++) {
          if (attempt) await new Promise(resolve => setTimeout(resolve, 600 * 2 ** (attempt - 1)));
          const chunks = [];
          try {
            const tts = new EdgeTTS({ voice, lang: voice.startsWith('en-GB') ? 'en-GB' : 'en-US', rate: '+0%', volume: '+0%', timeout: 15000 });
            for await (const chunk of tts.streamAudio(text)) {
              if (Buffer.isBuffer(chunk)) chunks.push(chunk);
            }
            // A partial stream is not a usable recording; retry it instead.
            if (chunks.length > 0) audio = Buffer.concat(chunks);
          } catch (error) {
            console.error(`TTS attempt ${attempt + 1} failed:`, error.message);
          }
        }
        if (!audio) throw new Error('No complete audio received');
        res.writeHead(200, { ...headers, 'Access-Control-Allow-Origin': '*', 'Content-Type': 'audio/mpeg', 'Content-Length': audio.length });
        res.end(audio);
      } catch (error) {
        console.error('TTS synthesis failed:', error.message);
        res.writeHead(500, { ...headers, 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' });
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
  console.log('Keep this window open while using English Spoken.');
});
