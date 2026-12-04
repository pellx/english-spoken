# Export a stratified speechocean762 subset: wav files + manifest.json (text, words with accuracy, utterance scores).
import sys, json, os, random, collections, pyarrow.parquet as pq
src, out, n = sys.argv[1], sys.argv[2], int(sys.argv[3])
t = pq.read_table(src).to_pylist()
acc = collections.Counter(w['accuracy'] for r in t for w in r['words'])
print('word accuracy distribution', sorted(acc.items()))
print('utterance accuracy', sorted(collections.Counter(r['accuracy'] for r in t).items()))
random.seed(762)
def low(r): return sum(w['accuracy'] <= 6 for w in r['words'])
withlow = [r for r in t if low(r) > 0 and len(r['words']) >= 4]
clean = [r for r in t if low(r) == 0 and len(r['words']) >= 4]
print('utts with a word <=6:', len(withlow), 'without:', len(clean))
pick = random.sample(withlow, min(len(withlow), n * 2 // 3)) + random.sample(clean, n - min(len(withlow), n * 2 // 3))
os.makedirs(os.path.join(out, 'wav'), exist_ok=True)
manifest = []
for i, r in enumerate(pick):
    name = f'u{i:04d}.wav'
    with open(os.path.join(out, 'wav', name), 'wb') as f: f.write(r['audio']['bytes'])
    manifest.append({'id': name[:-4], 'file': name, 'text': r['text'], 'speaker': r['speaker'], 'age': r['age'],
        'accuracy': r['accuracy'], 'fluency': r['fluency'], 'total': r['total'],
        'words': [{'text': w['text'], 'accuracy': w['accuracy'], 'mis': [(m['canonical-phone'], m['pronounced-phone']) for m in w['mispronunciations']], 'phones': w['phones']} for w in r['words']]})
json.dump(manifest, open(os.path.join(out, 'manifest.json'), 'w'), indent=0)
wa = collections.Counter(w['accuracy'] for m in manifest for w in m['words'])
print('exported', len(manifest), 'utts; words', sum(wa.values()), sorted(wa.items()))
