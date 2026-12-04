// Listener set-ups to benchmark. "page" is what the app does: its own SEGMENT_SYSTEM prompt, both models from .env.
const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '../../index.html'), 'utf8');
const env = Object.fromEntries(fs.readFileSync(path.join(__dirname, '../../.env'), 'utf8').split(/\r?\n/)
  .map(line => /^([A-Z_0-9]+)\s*=\s*(.*)$/.exec(line.trim())).filter(Boolean).map(match => [match[1], match[2].trim()]));
const grab = name => {
  const match = new RegExp('const ' + name + ' = `([\\s\\S]*?)`;').exec(html);
  if (!match) throw new Error('no ' + name + ' in index.html');
  return match[1];
};
// The reference as the page sends it: [index, word] for every word, expected span = the whole sentence.
const pageUser = tokens => `Reference words [index, word]: ${JSON.stringify(tokens.map((token, i) => [i, token]))}\nExpected span: 0..${tokens.length - 1}`;
const models = [env.SCORE_MODEL || 'qwen3.8-omni-flash', env.SCORE_MODEL_2 || 'qwen3.5-omni-plus'].filter(model => !/^(none|off)$/i.test(model));
module.exports = {
  page: { models, system: grab('SEGMENT_SYSTEM'), user: pageUser }
};
