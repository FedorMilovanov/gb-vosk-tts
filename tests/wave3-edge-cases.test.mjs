/* Wave-3 regression checks: 10 more real defects (core + engine + stress FSA).
   Run: node tests/wave3-edge-cases.test.mjs */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const core = require('../src/vosk-tts-core.js');
const { StressMarkerDict, StressLookup } = require('../src/stress-lookup.js');

let pass = 0, fail = 0;
function check(name, got, want) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) pass++;
  else { fail++; console.log(`FAIL ${name}\n  got:  ${g.length > 120 ? g.slice(0, 120) + '...' : g}\n  want: ${w.length > 120 ? w.slice(0, 120) + '...' : w}`); }
}

const MAP = { '_': 0, '^': 1, '$': 2, ' ': 3, 'a': 4, 'a_B': 5, 'a_E': 6, 'b': 7 };
const CFG = { model_type: 'multistream_v3',
  inference: { noise_level: 0.8, duration_noise_level: 0.8, scale: 1.0, speech_rate: 1.0 },
  phoneme_id_map: MAP };
const enc = new TextEncoder();
const MODEL_URL = 'https://huggingface.co/CurtMil/gb-vosk-tts-model/resolve/main/model-quant.zip';
const cache = new Map([[MODEL_URL, {
  'config.json': enc.encode(JSON.stringify(CFG)),
  'dictionary': enc.encode('а 1.0 a\nб 1.0 b\n'),
  'model.onnx': new Uint8Array([1, 2, 3, 4]),
  'bert/model.onnx': new Uint8Array([1, 2, 3, 4]),
  'bert/vocab.txt': enc.encode('[PAD]\n[UNK]\n[CLS]\n[SEP]\nа\nб\n.\n')
}]]);

// --- Bug 1: WordPieceTokenizer.encode(non-string) threw TypeError ---
{
  const tok = new core.WordPieceTokenizer('[PAD]\n[UNK]\n[CLS]\n[SEP]\nа\n');
  let threw = false;
  try { tok.encode(null); } catch (e) { threw = true; }
  check('bug1: encode(null) does not throw', threw, false);
  check('bug1: encode(null) yields [CLS] [SEP]', threw ? null : tok.encode(null).ids, [2, 3]);
  check('bug1: encode(string) unchanged', tok.encode('а').ids, [2, 4, 3]);
}
// --- Bug 2: splitSentences(non-string) threw TypeError ---
{
  let threw = false;
  try { core.splitSentences(null); } catch (e) { threw = true; }
  check('bug2: splitSentences(null) does not throw', threw, false);
  check('bug2: splitSentences(123) works', threw ? null : core.splitSentences(123), ['123']);
}
// --- Bug 3: >=1e12 number with leading zeros emitted spurious "ноль" words ---
{
  check('bug3: leading zeros stripped for >=1e12',
    core.numberToWords('0001000000000000'), 'один ' + Array(12).fill('ноль').join(' '));
  check('bug3: plain <1e12 unchanged', core.numberToWords('00042'), 'сорок два');
}
// --- Bug 4: sampleRate * 2 overflowed uint32 byteRate in WAV header ---
{
  let threw = false;
  try { core.int16ToWav(new Int16Array(0), 0x80000000); } catch (e) { threw = e instanceof RangeError; }
  check('bug4: sampleRate > 0x7fffffff rejected', threw, true);
  const dv = new DataView(core.int16ToWav(new Int16Array(0), 22050));
  check('bug4: valid WAV byteRate preserved', dv.getUint32(28, true), 44100);
}
// --- Bug 10 (FSA): recursive DFS overflowed stack on long input words ---
{
  const N = 6000, chain = Buffer.alloc(N * 4);
  for (let i = 0; i < N; i++) {
    const flags = 2 | (i === N - 1 ? 1 : 0); // bit1 = last edge of this node, bit0 = accepting
    const label = i === N - 1 ? 144 : 224; // final edge carries acute stress "а'"
    chain.writeUInt32LE((((label << 24) | ((i + 1) << 2) | flags) >>> 0), i * 4);
  }
  let threw = false, result = null;
  try { result = new StressMarkerDict(chain).lookup('а'.repeat(N)); } catch (e) { threw = true; }
  check('bug10: 6000-char FSA lookup does not overflow stack', threw, false);
  check('bug10: 6000-char FSA lookup returns accented word', result, 'а'.repeat(N - 1) + "а'");
}

// --- Browser engine harness ---
function makeEngine(opts = {}) {
  const calls = { runFeeds: [], warns: [], creates: 0, revokes: 0, play: 0 };
  const audio = { style: {}, src: '', playbackRate: 1, onended: null, onerror: null,
    play() { calls.play++; return Promise.resolve(); }, pause() {}, removeAttribute() {}, load() {} };
  let seen = '';
  const coreProxy = Object.assign({}, core, {
    normalizeText(t) { seen = t; return core.normalizeText(t); }
  });
  const URLMock = { createObjectURL() { calls.creates++; return 'blob:mock/' + calls.creates; },
                    revokeObjectURL() { calls.revokes++; } };
  const win = {
    indexedDB: { open() {
      const req = {};
      Promise.resolve().then(() => {
        const t = { oncomplete: null, onerror: null, onabort: null };
        t.objectStore = () => ({
          get(k) { const r = {}; Promise.resolve().then(() => {
            r.result = opts.emptyCache ? null : (cache.get(k) || null); r.onsuccess && r.onsuccess();
            Promise.resolve().then(() => t.oncomplete && t.oncomplete()); }); return r; },
          put(v, k) { const r = {}; Promise.resolve().then(() => {
            r.onsuccess && r.onsuccess(); Promise.resolve().then(() => t.oncomplete && t.oncomplete()); }); return r; }
        });
        req.result = { createObjectStore() {}, close() {}, transaction() { return t; } };
        req.onsuccess && req.onsuccess();
      });
      return req;
    } },
    WebAssembly: {}, TextDecoder,
    fetch() { return Promise.resolve({ ok: true,
      json() { return Promise.resolve({}); },
      arrayBuffer() { return Promise.resolve(new Uint8Array([1, 2, 3, 4]).buffer); } }); },
    crypto: { subtle: null }, VoskTTSCore: coreProxy, VoskStressLookup: { StressLookup },
    URL: URLMock, Blob, setTimeout,
    console: { log() {}, warn(...a) { calls.warns.push(a.join(' ')); }, error() {} },
    fflate: { unzipSync() { return opts.zipResult || {}; } },
    ort: { env: { wasm: {} },
      Tensor: class { constructor(type, data, dims) { this.type = type; this.data = data; this.dims = dims; } },
      InferenceSession: { create() { return Promise.resolve({
        inputNames: ['input', 'input_lengths', 'scales', 'sid', 'bert', 'phone_duration_extra',
                     'input_ids', 'attention_mask', 'token_type_ids'],
        outputNames: ['output'],
        run(feeds) {
          calls.runFeeds.push(feeds);
          return Promise.resolve({ output: { data: new Float32Array([0.1, -0.1, 0.2, -0.2, 0.3, -0.3, 0.4, -0.4]),
            dims: opts.bertDims || [1, 1, 2] } });
        }
      }); } } }
  };
  win.window = win;
  const doc = { head: { appendChild() {} }, documentElement: { appendChild() {} },
                body: opts.noBody ? null : { appendChild() {} },
                createElement(t) { return t === 'audio' ? audio : { style: {} }; } };
  const sandbox = { window: win, document: doc, indexedDB: win.indexedDB, fetch: win.fetch,
    fflate: win.fflate, ort: win.ort, VoskTTSCore: coreProxy, VoskStressLookup: win.VoskStressLookup,
    URL: URLMock, Blob, TextDecoder, BigInt64Array, Float32Array, Promise, console: win.console,
    setTimeout, clearTimeout, ArrayBuffer, Uint8Array, Math, JSON, Object, Error, RangeError, TypeError };
  vm.runInNewContext(readFileSync(new URL('../src/vosk-tts-engine.js', import.meta.url), 'utf8'),
    sandbox, { filename: 'vosk-tts-engine.js' });
  return { engine: win.VoskTTSEngine, audio, calls, getSeen: () => seen };
}
const tick = () => new Promise(r => setTimeout(r, 40));

// --- Bug 5: bertRows used dims[1] as hidden size, injecting NaN when batch > 1 ---
{
  const h = makeEngine({ bertDims: [2, 3, 2] });
  await h.engine.ensureLoaded();
  h.engine.speak('а б', 1, 0, () => {}, () => {});
  await tick();
  const bertFeed = h.calls.runFeeds.find(f => f.bert);
  const vals = bertFeed ? Array.from(bertFeed.bert.data) : [];
  check('bug5: BERT tensor dims use last axis as hidden', bertFeed && bertFeed.bert.dims[1], 2);
  check('bug5: BERT tensor contains no NaN', vals.every(Number.isFinite), true);
}
// --- Bug 6: getAudioEl() crashed when document.body was not yet available ---
{
  const h = makeEngine({ noBody: true });
  await h.engine.ensureLoaded();
  let err = null;
  h.engine.speak('а б', 1, 0, () => {}, e => { err = e; });
  await tick();
  check('bug6: speak() works before document.body exists', [err && err.message, h.calls.play], [null, 1]);
}
// --- Bug 7: final audio Blob URL was never revoked after natural playback end ---
{
  const h = makeEngine();
  await h.engine.ensureLoaded();
  let ended = 0;
  h.engine.speak('а б', 1, 0, () => ended++, () => {});
  await tick();
  h.audio.onended({});
  check('bug7: Blob URL revoked on natural end', [h.calls.creates, h.calls.revokes, ended], [1, 1, 1]);
}
// --- Bug 8: uppercase Latin pronoun "I" was converted to "1" -> spoken "один" ---
{
  const h = makeEngine();
  await h.engine.ensureLoaded();
  h.engine.speak('I am here', 1, 0, () => {}, () => {});
  await tick();
  check('bug8: Latin "I" not converted to Roman numeral 1', h.getSeen(), 'I am here');
  const h2 = makeEngine();
  await h2.engine.ensureLoaded();
  h2.engine.speak('XIX', 1, 0, () => {}, () => {});
  await tick();
  check('bug8: multi-letter Roman numeral still expands', h2.getSeen(), '19');
}
// --- Bug 9: extractZip silently accepted duplicate normalized archive members ---
{
  const zipResult = {
    'a/model.onnx': enc.encode('FIRST'), 'b/model.onnx': enc.encode('SECOND'),
    'model/dictionary': enc.encode('а 1.0 a\n'), 'model/config.json': enc.encode('{}')
  };
  const h = makeEngine({ emptyCache: true, zipResult });
  let err = null;
  try { await h.engine.ensureLoaded(); } catch (e) { err = e; }
  check('bug9: duplicate normalized ZIP members rejected', err && /duplicate/i.test(err.message), true);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
