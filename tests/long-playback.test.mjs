/* Long-playback regression suite: chunked synthesis + sequential playback,
   BERT 512-token bound, single onend/onerror, cancel/revoke safety.
   Run: node tests/long-playback.test.mjs */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const core = require('../src/vosk-tts-core.js');
const { StressLookup } = require('../src/stress-lookup.js');

let pass = 0, fail = 0;
function check(name, got, want) {
  const repl = (_, v) => typeof v === 'bigint' ? Number(v) : v;
  const g = JSON.stringify(got, repl), w = JSON.stringify(want, repl);
  if (g === w) pass++;
  else { fail++; console.log(`FAIL ${name}\n  got:  ${g}\n  want: ${w}`); }
}
const enc = new TextEncoder();
const MODEL_URL = 'https://huggingface.co/CurtMil/gb-vosk-tts-model/resolve/main/model-quant.zip';
const tick = () => new Promise(r => setTimeout(r, 30));
async function until(fn, ms = 500) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return true; await tick(); }
  return false;
}

function makeEngine(opts = {}) {
  const calls = { runFeeds: [], creates: 0, revokes: 0, play: 0, pause: 0, load: 0, rmSrc: 0, errors: [] };
  const audio = { style: {}, src: '', playbackRate: 1, onended: null, onerror: null,
    play() { calls.play++; return Promise.resolve(); },
    pause() { calls.pause++; }, removeAttribute() { calls.rmSrc++; }, load() { calls.load++; } };
  const cfg = { model_type: 'multistream_v3',
    inference: { noise_level: 0.8, duration_noise_level: 0.8, scale: 1.0, speech_rate: 1.0 },
    phoneme_id_map: { '_': 0, '^': 1, '$': 2, ' ': 3, 'a': 4, 'a_B': 5, 'a_E': 6, 'б': 7, 'в': 8 } };
  // vocab allows every Cyrillic letter as its own token, so token count ~= char count
  let vocab = '[PAD]\n[UNK]\n[CLS]\n[SEP]\n.\n';
  for (let cp = 0x430; cp <= 0x44F; cp++) vocab += String.fromCharCode(cp) + '\n';
  const cache = new Map([[MODEL_URL, {
    'config.json': enc.encode(JSON.stringify(cfg)),
    'dictionary': enc.encode('а 1.0 a\n'),
    'model.onnx': new Uint8Array([1, 2, 3, 4]),
    'bert/model.onnx': new Uint8Array([1, 2, 3, 4]),
    'bert/vocab.txt': enc.encode(vocab)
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
            cache.set(k, v); r.onsuccess && r.onsuccess();
            Promise.resolve().then(() => t.oncomplete && t.oncomplete()); }); return r; }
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
    Blob, setTimeout, clearTimeout,
    console: { log() {}, warn() {}, error(...a) { calls.errors.push(a.join(' ')); } },
    fflate: { unzipSync() { return {}; } },
    ort: { env: { wasm: {} },
      Tensor: class { constructor(type, data, dims) { this.type = type; this.data = data; this.dims = dims; } },
      InferenceSession: { create() { return Promise.resolve({
        inputNames: ['input', 'input_lengths', 'scales', 'sid', 'bert', 'phone_duration_extra',
                     'input_ids', 'attention_mask', 'token_type_ids'],
        outputNames: ['output'],
        run(feeds) {
          calls.runFeeds.push(feeds);
          if (opts.runHook) return opts.runHook(calls, feeds);
          return Promise.resolve({ output: { data: new Float32Array([0.1, -0.1, 0.2, -0.2]),
            dims: feeds.input_ids ? [1, 1, feeds.input_ids.dims[2]] : [1, 1, 4] } });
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

const LONG = ('Привет, мир! Это длинный текст для проверки по чанкового синтеза и воспроизведения. ').repeat(12);
const bertLengths = c => c.runFeeds.filter(f => f.input_ids).map(f => f.input_ids.dims[1]);

// L1: long text is split into multiple chunks and onend fires once after all chunks
{
  const h = makeEngine();
  await h.engine.ensureLoaded();
  let ended = 0, errored = 0;
  h.engine.speak(LONG, 1, 0, () => ended++, () => errored++);
  await until(() => h.calls.play === 1);
  const first = bertLengths(h.calls);
  check('L1: first chunk BERT <= 510 tokens', first.length === 1 && first[0] <= 510, true);
  check('L1: only first chunk playing', [h.calls.play, ended, errored], [1, 0, 0]);
  for (let guard = 0; guard < 20 && !ended; guard++) {
    if (typeof h.audio.onended === 'function') h.audio.onended({});
    await tick();
  }
  const lens = bertLengths(h.calls);
  check('L1: long text split into multiple BERT passes', lens.length > 1, true);
  check('L1: every BERT pass <= 510 tokens', Math.max(...lens) <= 510, true);
  check('L1: onend once after final chunk', [h.calls.play, ended, errored], [lens.length, 1, 0]);
  check('L1: every Blob URL revoked', [h.calls.creates, h.calls.revokes], [lens.length, lens.length]);
}

// L2: cancel mid-playback stops remaining chunks and suppresses onend
{
  const h = makeEngine();
  await h.engine.ensureLoaded();
  let ended = 0;
  const handle = h.engine.speak(LONG, 1, 0, () => ended++, () => {});
  await until(() => h.calls.play === 1);
  const total = core.splitSentences(core.normalizeText(LONG), 280).length;
  h.engine.cancel(handle);
  if (typeof h.audio.onended === 'function') h.audio.onended({});
  await tick();
  check('L2: cancel halts further chunks', [h.calls.play, ended, h.calls.pause], [1, 0, 1]);
  check('L2: all created Blob URLs revoked on cancel', [h.calls.creates, h.calls.revokes], [1, 1]);
  check('L2: total chunks > 1', total > 1, true);
}

// L3: error on a later chunk fires onerror once and stops playback
{
  let mainRuns = 0;
  const h = makeEngine({ runHook(calls, feeds) {
    if (feeds.input_ids) return Promise.resolve({ output: { data: new Float32Array(4), dims: [1, 1, 4] } });
    mainRuns++;
    if (mainRuns === 2) return Promise.reject(new Error('WASM OOM on chunk 2'));
    return Promise.resolve({ output: { data: new Float32Array([0.1, -0.1, 0.2, -0.2]), dims: [1, 1, 4] } });
  } });
  await h.engine.ensureLoaded();
  let ended = 0; let errMsg = '';
  h.engine.speak(LONG, 1, 0, () => ended++, e => { errMsg = e.message; });
  await until(() => h.calls.play === 1);
  if (typeof h.audio.onended === 'function') h.audio.onended({}); // finish chunk 1 → triggers chunk 2 failure
  await until(() => !!errMsg);
  check('L3: later chunk error surfaces once', [ended, errMsg, h.calls.play], [0, 'WASM OOM on chunk 2', 1]);
  check('L3: no Blob URL leak on error', [h.calls.creates, h.calls.revokes], [1, 1]);
}

// L4: short text remains a single chunk (backward compatibility)
{
  const h = makeEngine();
  await h.engine.ensureLoaded();
  let ended = 0;
  h.engine.speak('Привет, мир!', 1, 0, () => ended++, () => {});
  await until(() => h.calls.play === 1);
  if (typeof h.audio.onended === 'function') h.audio.onended({});
  await tick();
  check('L4: short text single chunk', [h.calls.play, ended, bertLengths(h.calls).length], [1, 1, 1]);
}

console.log(`${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
