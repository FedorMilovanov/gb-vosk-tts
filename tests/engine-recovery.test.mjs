/* Engine error-recovery regression suite: no orphan ONNX sessions on partial
   load failure, no leaked sessions on retry, self-healing corrupted cache.
   Run: node tests/engine-recovery.test.mjs */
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

function healthyFiles() {
  return {
    'config.json': enc.encode(JSON.stringify({ model_type: 'multistream_v3',
      inference: { noise_level: 0.8, duration_noise_level: 0.8, scale: 1.0, speech_rate: 1.0 },
      phoneme_id_map: { '_': 0, '^': 1, '$': 2, ' ': 3, 'a': 4 } })),
    'dictionary': enc.encode('а 1.0 a\n'),
    'model.onnx': new Uint8Array([1, 2, 3, 4]),
    'bert/model.onnx': new Uint8Array([5, 6, 7, 8]),
    'bert/vocab.txt': enc.encode('[PAD]\n[UNK]\n[CLS]\n[SEP]\nа\n.\n')
  };
}

function makeEngine(opts = {}) {
  const calls = { creates: 0, disposes: 0, fetches: 0, modelFetches: 0, cacheDeletes: 0, warns: [], errors: [] };
  const cache = new Map([[MODEL_URL, 'cachedFiles' in opts ? opts.cachedFiles : healthyFiles()]]);
  const audio = { style: {}, src: '', playbackRate: 1, onended: null, onerror: null,
    play() { return Promise.resolve(); }, pause() {}, removeAttribute() {}, load() {} };
  function makeSession(index) {
    return {
      _idx: index,
      dispose() { calls.disposes++; },
      inputNames: ['input', 'input_lengths', 'scales', 'sid', 'bert', 'phone_duration_extra',
                   'input_ids', 'attention_mask', 'token_type_ids'],
      outputNames: ['output'],
      run() { return Promise.resolve({ output: { data: new Float32Array(4), dims: [1, 1, 4] } }); }
    };
  }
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
            Promise.resolve().then(() => t.oncomplete && t.oncomplete()); }); return r; },
          delete(k) { const r = {}; Promise.resolve().then(() => {
            calls.cacheDeletes++; cache.delete(k); r.onsuccess && r.onsuccess();
            Promise.resolve().then(() => t.oncomplete && t.oncomplete()); }); return r; }
        });
        req.result = { createObjectStore() {}, close() {}, transaction() { return t; } };
        req.onsuccess && req.onsuccess();
      });
      return req;
    } },
    WebAssembly: {}, TextDecoder,
    fetch(url) {
      calls.fetches++;
      if (url === MODEL_URL) calls.modelFetches++;
      if (opts.fetchHook) return opts.fetchHook(url, calls);
      return Promise.resolve({ ok: true, json() { return Promise.resolve({}); },
        arrayBuffer() { return Promise.resolve(new ArrayBuffer(8)); } });
    },
    crypto: { subtle: null }, VoskTTSCore: core, VoskStressLookup: { StressLookup },
    URL: { createObjectURL() { return 'blob:mock'; }, revokeObjectURL() {} },
    Blob, setTimeout,
    console: { log() {}, warn(...a) { calls.warns.push(a.join(' ')); },
               error(...a) { calls.errors.push(a.join(' ')); } },
    fflate: { unzipSync() { return opts.unzipFiles || healthyFiles(); } },
    ort: { env: { wasm: {} },
      Tensor: class { constructor(type, data, dims) { this.type = type; this.data = data; this.dims = dims; } },
      InferenceSession: { create(buf) {
        calls.creates++;
        if (opts.createHook) return opts.createHook(buf, calls, makeSession);
        return Promise.resolve(makeSession(calls.creates));
      } } }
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
  return { engine: win.VoskTTSEngine, audio, calls, cache };
}

// R1: partial ONNX session failure must dispose the already-created session
{
  let mode = 'fail-bert';
  const h = makeEngine({ createHook(buf, calls, makeSession) {
    if (mode === 'fail-bert' && calls.creates === 2) return Promise.reject(new Error('bert WASM OOM'));
    return Promise.resolve(makeSession(calls.creates));
  } });
  let err = null;
  try { await h.engine.ensureLoaded(); } catch (e) { err = e.message; }
  check('R1: partial load failure reported', err, 'bert WASM OOM');
  check('R1: orphan main session disposed immediately', [h.calls.creates, h.calls.disposes, h.engine.isReady()],
    [2, 1, false]);

  mode = 'ok';
  await h.engine.ensureLoaded();
  check('R1: retry succeeds without leaking old sessions',
    [h.calls.creates, h.calls.disposes, h.engine.isReady()], [4, 1, true]);
}

// R2: corrupted IndexedDB cache must self-heal by evicting and re-downloading
{
  const poisoned = healthyFiles();
  poisoned['model.onnx'] = new Uint8Array([0xDE, 0xAD]);
  const h = makeEngine({ cachedFiles: poisoned,
    createHook(buf, calls, makeSession) {
      if (new Uint8Array(buf)[0] === 0xDE) return Promise.reject(new Error('corrupt model.onnx'));
      return Promise.resolve(makeSession(calls.creates));
    } });
  let err = null;
  try { await h.engine.ensureLoaded(); } catch (e) { err = e.message; }
  check('R2: poisoned cache fails first with explicit reason', err, 'corrupt model.onnx');
  check('R2: poisoned cache evicted', [h.calls.cacheDeletes, h.cache.has(MODEL_URL)], [1, false]);

  await h.engine.ensureLoaded();
  check('R2: fresh download recovers and repopulates cache',
    [h.engine.isReady(), h.calls.modelFetches, h.cache.has(MODEL_URL)], [true, 1, true]);
}

// R3: healthy cache stays healthy — no eviction, no network fetch
{
  const h = makeEngine();
  await h.engine.ensureLoaded();
  await h.engine.ensureLoaded();
  check('R3: cache hit is idempotent',
    [h.calls.creates, h.calls.disposes, h.calls.cacheDeletes, h.calls.modelFetches], [2, 0, 0, 0]);
}

// R4: fresh-download integrity failure resets loading state for retry
{
  const h = makeEngine({ cachedFiles: null,
    fetchHook() { return Promise.resolve({ ok: false, status: 503 }); } });
  let err = null;
  try { await h.engine.ensureLoaded(); } catch (e) { err = e.message; }
  check('R4: HTTP failure surfaced', err, 'model download HTTP 503');
  check('R4: no corrupted cache entry written', [h.cache.get(MODEL_URL), h.calls.cacheDeletes], [null, 0]);
  let err2 = null;
  try { await h.engine.ensureLoaded(); } catch (e) { err2 = e.message; } // proves loading promise was cleared
  check('R4: retry allowed after failure', [h.calls.modelFetches, err2], [2, 'model download HTTP 503']);
}

console.log(`${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
