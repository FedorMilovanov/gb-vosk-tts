/* Wave-4 regression checks: 10 more real defects (core + engine + stress lookup).
   Run: node tests/wave4-edge-cases.test.mjs */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const core = require('../src/vosk-tts-core.js');
const { StressLookup } = require('../src/stress-lookup.js');

let pass = 0, fail = 0;
function check(name, got, want) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) pass++;
  else { fail++; console.log(`FAIL ${name}\n  got:  ${g}\n  want: ${w}`); }
}

const enc = new TextEncoder();
const MODEL_URL = 'https://huggingface.co/CurtMil/gb-vosk-tts-model/resolve/main/model-quant.zip';

// --- Bug 1: g2pConvert mixed-case input produced uppercase garbage ("Г" was the only mapped capital) ---
{
  check('bug1: uppercase word lowercased consistently', core.g2pConvert('БАР'), core.g2pConvert('бар'));
  check('bug1: uppercase capital Г consistent', core.g2pConvert('ГАР'), core.g2pConvert('гар'));
}
// --- Bug 2: g2pNoembed hardcoded 0 as inter-phoneme blank instead of map["_"] ---
{
  const cfg = { phoneme_id_map: { '_': 9, '^': 1, '$': 2, ' ': 3, 'a': 4 } };
  check('bug2: blank id from phoneme_id_map used', core.g2pNoembed('а', cfg, new Map([['а', 'a']])), [1, 9, 4, 9, 2]);
}
// --- Bug 3: WordPieceTokenizer constructor crashed on non-string vocab ---
{
  let threw = false;
  try { new core.WordPieceTokenizer(null); } catch (e) { threw = true; }
  check('bug3: constructor(null) does not throw', threw, false);
  check('bug3: empty vocabulary yields [UNK] ids', threw ? null : new core.WordPieceTokenizer(null).encode('а').ids, [0, 0, 0]);
}
// --- Bug 4: numberToWords accepted non-numeric garbage via parseInt ---
{
  check('bug4: trailing letters rejected', core.numberToWords('12abc'), '');
  check('bug4: scientific notation rejected', core.numberToWords('1e12'), '');
  check('bug4: valid number unchanged', core.numberToWords('1988'), 'тысяча девятьсот восемьдесят восемь');
}
// --- Bug 5: parseDictionary kept uppercase word keys that never matched lowercased g2p input ---
{
  const dic = core.parseDictionary('Москва 1.0 a b\n');
  const cfg = { phoneme_id_map: { '_': 0, '^': 1, '$': 2, ' ': 3, 'a': 4, 'b': 5 } };
  const g = core.g2pMultistream('москва', cfg, dic, { wordPos: false, scales: false });
  check('bug5: uppercase dictionary word reachable', g.streams.map(s => s[0]), [1, 4, 5, 3, 2]);
}
// --- Bug 9: StressLookup required a Map even though plain JSON objects are natural ---
{
  let threw = false, got = null;
  try { got = new StressLookup({ customTerms: { 'диспенсационализм': 'диспенсационал+изм' } })
    .getPlusForm('диспенсационализм'); } catch (e) { threw = true; }
  check('bug9: plain-object customTerms accepted', [threw, got], [false, 'диспенсационал+изм']);
}
// --- Bug 10: non-string customTerms value was returned verbatim, breaking getPlusForm contract ---
{
  const sl = new StressLookup({ customTerms: new Map([['слово', 123], ['другое', { plus: 'др+угое' }]]) });
  check('bug10: numeric custom term ignored', sl.getPlusForm('слово'), null);
  check('bug10: object custom term ignored', sl.getPlusForm('другое'), null);
  check('bug10: valid string custom term still works',
    new StressLookup({ customTerms: new Map([['слово', 'сл+ово']]) }).getPlusForm('слово'), 'сл+ово');
}

function makeEngine(opts = {}) {
  const calls = { runFeeds: [], warns: [], creates: 0, revokes: 0, play: 0 };
  const audio = { style: {}, src: '', playbackRate: 1, onended: null, onerror: null,
    play() { calls.play++; return Promise.resolve(); }, pause() {}, removeAttribute() {}, load() {} };
  const cfg = { model_type: 'multistream_v3',
    inference: Object.assign({ noise_level: 0.8, duration_noise_level: 0.8, scale: 1.0, speech_rate: 1.0 },
      opts.inference || {}),
    phoneme_id_map: { '_': 0, '^': 1, '$': 2, ' ': 3, 'a': 4, 'a_B': 5, 'a_E': 6, 'b': 7 } };
  const cache = new Map([[MODEL_URL, {
    'config.json': enc.encode(JSON.stringify(cfg)),
    'dictionary': enc.encode('а 1.0 a\nб 1.0 b\n'),
    'model.onnx': new Uint8Array([1, 2, 3, 4]),
    'bert/model.onnx': new Uint8Array([1, 2, 3, 4]),
    'bert/vocab.txt': enc.encode('[PAD]\n[UNK]\n[CLS]\n[SEP]\nа\nб\n.\n')
  }]]);
  const win = {
    indexedDB: { open() {
      const req = {};
      Promise.resolve().then(() => {
        const t = { oncomplete: null, onerror: null, onabort: null };
        t.objectStore = () => ({
          get(k) { const r = {}; Promise.resolve().then(() => {
            r.result = cache.get(k) || null; r.onsuccess && r.onsuccess();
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
    fetch() { return Promise.resolve({ ok: true, json() { return Promise.resolve({}); },
      arrayBuffer() { return Promise.resolve(null); } }); },
    crypto: { subtle: null }, VoskTTSCore: core, VoskStressLookup: { StressLookup },
    URL: { createObjectURL() { calls.creates++; return 'blob:mock/' + calls.creates; },
           revokeObjectURL() { calls.revokes++; } },
    Blob, setTimeout,
    console: { log() {}, warn(...a) { calls.warns.push(a.join(' ')); }, error() {} },
    fflate: { unzipSync() { return {}; } },
    ort: { env: { wasm: {} },
      Tensor: class { constructor(type, data, dims) { this.type = type; this.data = data; this.dims = dims; } },
      InferenceSession: { create() { return Promise.resolve({
        inputNames: ['input', 'input_lengths', 'scales', 'sid', 'bert', 'phone_duration_extra',
                     'input_ids', 'attention_mask', 'token_type_ids'],
        outputNames: ['output'],
        run(feeds) {
          calls.runFeeds.push(feeds);
          return Promise.resolve({ output: { data: new Float32Array([0.1, -0.1, 0.2, -0.2, 0.3, -0.3]),
            dims: [1, 1, 6] } });
        }
      }); } } }
  };
  win.window = win;
  const doc = { head: { appendChild() {} }, documentElement: { appendChild() {} },
                body: { appendChild() {} },
                createElement(t) { return t === 'audio' ? audio : { style: {} }; } };
  const sandbox = { window: win, document: doc, indexedDB: win.indexedDB, fetch: win.fetch,
    fflate: win.fflate, ort: win.ort, VoskTTSCore: core, VoskStressLookup: win.VoskStressLookup,
    URL: win.URL, Blob, TextDecoder, BigInt64Array, Float32Array, Promise, console: win.console,
    setTimeout, clearTimeout, ArrayBuffer, Uint8Array, Math, JSON, Object, Error, RangeError, TypeError };
  vm.runInNewContext(readFileSync(new URL('../src/vosk-tts-engine.js', import.meta.url), 'utf8'),
    sandbox, { filename: 'vosk-tts-engine.js' });
  return { engine: win.VoskTTSEngine, audio, calls };
}
const tick = () => new Promise(r => setTimeout(r, 40));

// --- Bug 6: invalid config.inference.speech_rate produced Infinity/NaN duration scale ---
{
  const h = makeEngine({ inference: { speech_rate: 0, noise_level: 'bad', duration_noise_level: NaN } });
  await h.engine.ensureLoaded();
  h.engine.speak('а б', 1, 0, () => {}, () => {});
  await tick();
  const feed = h.calls.runFeeds.find(f => f.scales);
  const scales = feed ? Array.from(feed.scales.data) : null;
  check('bug6: all inference scales finite and positive',
    scales && scales.every(v => Number.isFinite(v) && v > 0), true);
}
// --- Bug 7: superseded speak() left previous handle callbacks hanging forever ---
{
  const h = makeEngine();
  await h.engine.ensureLoaded();
  let end1 = 0, end2 = 0;
  h.engine.speak('а б', 1, 0, () => end1++, () => {});
  h.engine.speak('а б', 1, 0, () => end2++, () => {});
  await tick();
  h.audio.onended({});
  check('bug7: superseded handle ends once and new handle ends once', [end1, end2], [1, 1]);
}
// --- Bug 8: cancel(non-active handle) cleared currentHandle, breaking later cancel() ---
{
  const h = makeEngine();
  await h.engine.ensureLoaded();
  let ended = 0;
  h.engine.speak('а б', 1, 0, () => ended++, () => {});
  h.engine.cancel({ engine: 'vosk', cancelled: false });
  h.engine.cancel();
  await tick();
  if (h.audio.onended) h.audio.onended({});
  check('bug8: active handle still cancelled by later cancel()', ended, 0);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
