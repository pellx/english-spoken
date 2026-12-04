// Load named top-level declarations from index.html's main script into a sandbox (pure functions only).
const fs = require('node:fs');
const vm = require('node:vm');
module.exports = function load(names, file = require('node:path').join(__dirname, '../../index.html'), extra = '') {
  const html = fs.readFileSync(file, 'utf8');
  const lines = html.split('\n');
  const starts = /^    (?:const|let|function|async function|class) ([A-Za-z_$][\w$]*)/;
  const boundary = /^    (?:const|let|function|async function|class|\/\/|if \(|for \(|el\.|queueWords|loadSettings|document\.|window\.)/;
  const src = [];
  for (const name of names) {
    const i = lines.findIndex(l => { const m = starts.exec(l); return m && m[1] === name; });
    if (i < 0) throw new Error('not found: ' + name);
    let j = i + 1;
    while (j < lines.length && !boundary.test(lines[j]) && !/^  <\/script>/.test(lines[j])) j++;
    src.push(lines.slice(i, j).join('\n'));
  }
  const ctx = { console };
  vm.createContext(ctx);
  vm.runInContext(src.join('\n') + '\n' + extra + '\n;globalThis.__x = {' + names.join(',') + '};', ctx);
  return ctx.__x;
};
