// node evaluate.js <variant> [scoringFile]  -> metrics against speechocean762 human word accuracy.
const fs = require('node:fs');
const path = require('node:path');
const S = process.env.BENCH_DIR || path.join(__dirname, 'data');
const load = require('./pagefns.js');
const file = process.argv[3] || require('node:path').join(__dirname, '../../index.html');
const F = load(['SCORE_TOLERANCE', 'lexicalKey', 'isPlainObject', 'clip', 'parseModelJson', 'HOMOPHONES', 'squeeze', 'editDistance', 'saidDistance', 'CORRECT_SCORE',
  'scoreFromSaid', 'isLatinSaid', 'validateSegmentSaid', 'colorOf'], file);
const manifest = Object.fromEntries(JSON.parse(fs.readFileSync(path.join(S, 'bench/manifest.json'))).map(u => [u.id, u]));
const variant = process.argv[2];
const res = JSON.parse(fs.readFileSync(path.join(S, 'results', variant + '.json')));
const models = [...new Set(Object.values(res).flatMap(r => Object.keys(r.models)))].sort().reverse(); // flash first
const opts = JSON.parse(process.env.OPTS || '{}');
// Listener order matters (the second is the reviewer): take it from the variant, i.e. from .env for "page".
const order = opts.models ?? (require('./variants.js')[variant]?.models ?? ['qwen3.8-omni-flash', 'qwen3.5-omni-plus']).filter(m => models.includes(m));
const rows = [];
const stats = { invalid: Object.fromEntries(order.map(m => [m, 0])), utts: 0, failedUtts: 0, ms: Object.fromEntries(order.map(m => [m, []])) };
for (const [id, r] of Object.entries(res)) {
  const u = manifest[id];
  const tokens = r.text.split(' ').map((text, i) => ({ i, text, key: F.lexicalKey(text).toLowerCase(), scorable: true }));
  if (tokens.length !== u.words.length) continue;
  stats.utts++;
  const results = [];
  for (const m of order) {
    const x = r.models[m];
    if (!x || x.error) { stats.invalid[m]++; results.push(null); continue; }
    stats.ms[m].push(x.ms);
    const v = F.validateSegmentSaid(F.parseModelJson(x.text), tokens);
    if (!v) { stats.invalid[m]++; results.push(null); continue; }
    results.push(v);
  }
  if (!results.some(Boolean)) { stats.failedUtts++; continue; }
  const primary = results.find(Boolean);
  for (const t of tokens) {
    if (t.i < primary.first || t.i > primary.last) { rows.push({ id, w: t.key, human: u.words[t.i].accuracy, score: 0, saids: [] }); continue; }
    const saids = results.map(x => x?.said.has(t.i) ? x.said.get(t.i) : null);
    const s = F.scoreFromSaid(t.key, saids, 'standard');
    rows.push({ id, w: t.key, human: u.words[t.i].accuracy, score: s.score, saids, uttHuman: u.accuracy });
  }
}
const pearson = (a, b) => { const n = a.length, ma = a.reduce((s, x) => s + x, 0) / n, mb = b.reduce((s, x) => s + x, 0) / n; let c = 0, va = 0, vb = 0; for (let i = 0; i < n; i++) { c += (a[i] - ma) * (b[i] - mb); va += (a[i] - ma) ** 2; vb += (b[i] - mb) ** 2; } return c / Math.sqrt(va * vb); };
const rank = a => { const idx = a.map((x, i) => [x, i]).sort((p, q) => p[0] - q[0]); const r = new Array(a.length); for (let i = 0; i < idx.length;) { let j = i; while (j < idx.length && idx[j][0] === idx[i][0]) j++; for (let k = i; k < j; k++) r[idx[k][1]] = (i + j - 1) / 2; i = j; } return r; };
const human = rows.map(r => r.human), ours = rows.map(r => r.score);
const flagged = r => r.score <= 80;
const pos = rows.filter(r => r.human <= 6), neg10 = rows.filter(r => r.human === 10), mid = rows.filter(r => r.human >= 7 && r.human <= 9);
const tp = pos.filter(flagged).length, fp10 = neg10.filter(flagged).length;
const flaggedAll = rows.filter(flagged);
const precision = flaggedAll.filter(r => r.human <= 6).length / flaggedAll.length;
const recall = tp / pos.length;
const red = r => r.score <= 50;
// utterance level: mean word score vs human utterance accuracy
const byUtt = {};
for (const r of rows) (byUtt[r.id] ??= []).push(r);
const uttOurs = [], uttHuman = [];
for (const [id, rs] of Object.entries(byUtt)) { uttOurs.push(rs.reduce((s, r) => s + r.score, 0) / rs.length); uttHuman.push(manifest[id].accuracy); }
const pct = x => (100 * x).toFixed(1) + '%';
const med = a => a.length ? a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)] : 0;
console.log(`[${variant}] utts ${stats.utts} (no valid listener: ${stats.failedUtts}) invalid answers ${JSON.stringify(stats.invalid)} median ms ${JSON.stringify(Object.fromEntries(Object.entries(stats.ms).map(([m, a]) => [m, med(a)])))}`);
console.log(`words ${rows.length}: human<=6 ${pos.length}, 7-9 ${mid.length}, 10 ${neg10.length}`);
console.log(`recall(<=6 flagged) ${pct(recall)}  red-recall ${pct(pos.filter(red).length / pos.length)}  precision ${pct(precision)}  F1 ${(2 * precision * recall / (precision + recall)).toFixed(3)}  false flags on 10s ${pct(fp10 / neg10.length)} (red ${pct(neg10.filter(red).length / neg10.length)})  flagged 7-9 ${pct(mid.filter(flagged).length / mid.length)}`);
console.log(`word pearson ${pearson(human, ours).toFixed(3)} spearman ${pearson(rank(human), rank(ours)).toFixed(3)} | utterance pearson ${pearson(uttHuman, uttOurs).toFixed(3)}`);
if (process.env.SHOW) {
  const show = rows.filter(r => process.env.SHOW === 'miss' ? r.human <= 6 && !flagged(r) : process.env.SHOW === 'fp' ? r.human === 10 && flagged(r) : true).slice(0, Number(process.env.N || 40));
  for (const r of show) console.log(r.id, r.w, 'human', r.human, 'ours', r.score, JSON.stringify(r.saids), manifest[r.id].words.find(w => w.text.toLowerCase() === r.w)?.mis?.map(m => m.join('>')).join(','));
}
module.exports = rows;
