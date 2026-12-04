// Run listener variants over the benchmark and cache raw answers.
// node listen.js <variant> [limit] [concurrency]  -> results/<variant>.json  (resumable)
const fs = require('node:fs');
const path = require('node:path');
const S = process.env.BENCH_DIR || path.join(__dirname, 'data');
const env = Object.fromEntries(fs.readFileSync(path.join(__dirname, '../../.env'), 'utf8').split(/\r?\n/).map(l => /^([A-Z_0-9]+)\s*=\s*(.*)$/.exec(l.trim())).filter(Boolean).map(m => [m[1], m[2].trim()]));
const BASE = (env.SCORE_BASE_URL || 'https://dashscope.aliyuncs.com/compatible-mode/v1').replace(/\/+$/, '');
const variants = require('./variants.js');
const manifest = JSON.parse(fs.readFileSync(path.join(S, 'bench/manifest.json')));
const name = process.argv[2];
const limit = Number(process.argv[3] || manifest.length);
const conc = Number(process.argv[4] || 6);
const v = variants[name];
if (!v) throw new Error('unknown variant ' + name);
const outFile = path.join(S, 'results', name + '.json');
fs.mkdirSync(path.dirname(outFile), { recursive: true });
const out = fs.existsSync(outFile) ? JSON.parse(fs.readFileSync(outFile)) : {};
const sentenceCase = text => { const s = text.toLowerCase().replace(/[^a-z' ]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/\bi\b/g, 'I'); return s[0].toUpperCase() + s.slice(1) + '.'; };
async function call(model, system, user, wavB64, extra = {}) {
  const t = Date.now();
  const r = await fetch(BASE + '/chat/completions', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.SCORE_API_KEY },
    body: JSON.stringify({ model, messages: [{ role: 'system', content: system }, { role: 'user', content: [
      { type: 'input_audio', input_audio: { data: 'data:;base64,' + wavB64, format: 'wav' } }, { type: 'text', text: user }] }],
      stream: true, stream_options: { include_usage: true }, modalities: ['text'], enable_thinking: false, temperature: 0, max_tokens: 1500, ...extra }),
    signal: AbortSignal.timeout(90000)
  });
  const raw = await r.text();
  if (!r.ok) throw new Error(r.status + ' ' + raw.slice(0, 200));
  let text = '';
  let usage = null;
  for (const line of raw.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const d = line.slice(5).trim();
    if (d === '[DONE]') break;
    try { const j = JSON.parse(d); text += j.choices?.[0]?.delta?.content ?? ''; if (j.usage) usage = j.usage; } catch {}
  }
  return { text, ms: Date.now() - t, usage };
}
(async () => {
  const todo = manifest.slice(0, limit).filter(u => !out[u.id]);
  let i = 0, done = 0;
  const worker = async () => {
    while (i < todo.length) {
      const u = todo[i++];
      const wav = fs.readFileSync(path.join(S, 'bench/wav', u.file)).toString('base64');
      const text = sentenceCase(u.text);
      const tokens = text.split(' ');
      const rec = { text, models: {} };
      await Promise.all(v.models.map(async model => {
        for (let tries = 0; tries < 3; tries++) {
          try {
            const res = await call(model, v.system, v.user(tokens), wav, v.extra);
            rec.models[model] = res;
            return;
          } catch (e) { rec.models[model] = { error: String(e.message).slice(0, 200) }; await new Promise(r => setTimeout(r, 1500 * (tries + 1))); }
        }
      }));
      out[u.id] = rec;
      if (++done % 10 === 0) { fs.writeFileSync(outFile, JSON.stringify(out)); process.stdout.write(`${done}/${todo.length} `); }
    }
  };
  await Promise.all(Array.from({ length: conc }, worker));
  fs.writeFileSync(outFile, JSON.stringify(out));
  console.log('\ndone', Object.keys(out).length);
})();
