/* Wave 8 regression suite: IndexedDB is a cache, never a hard dependency.
   Blocked/quota-exceeded storage must degrade to uncached playback rather
   than killing TTS or hanging ensureLoaded().
   Run: node tests/cache-degradation-wave8.test.mjs */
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
  const calls = { creates: 0, disposes: 0, fetches: 0, modelFetches: 0,
                  cacheDeletes: 0, cachePuts: 0, warns: [], errors: [] };
  const cache = new Map('cachedFiles' in opts && opts.cachedFiles ? [[MODEL_URL, opts.cachedFiles]] : []);
  const audio = { style: {}, src: '', playbackRate: 1, onended: null, onerror: null,
    play() { return Promise.resolve(); }, pause() {}, removeAttribute() {}, load() {} };
  function makeSession() {
    return {
      dispose() { calls.disposes++; },
      inputNames: ['input', 'input_lengths', 'scales', 'sid', 'bert', 'phone_duration_extra',
                   'input_ids', 'attention_mask', 'token_type_ids'],
      outputNames: ['output'],
      run() { return Promise.resolve({ output: { data: new Float32Array(4), dims: [1, 1, 4] } }); }
    };
  }
  const indexedDB = { open() {
    if (opts.openHook) return opts.openHook();
    const req = {};
    Promise.resolve().then(() => {
      if (opts.blocked) { req.onblocked && req.onblocked(); return; }
      const t = { oncomplete: null, onerror: null, onabort: null };
      t.objectStore = () => ({
        get(k) { const r = {}; Promise.resolve().then(() => {
          if (opts.getHook) return opts.getHook(k, r, t, cache);
          r.result = cache.get(k) || null; r.onsuccess && r.onsuccess();
          Promise.resolve().then(() => t.oncomplete && t.oncomplete()); }); return r; },
        put(v, k) { const r = {}; Promise.resolve().then(() => {
          calls.cachePuts++;
          if (opts.putHook) return opts.putHook(v, k, r, t, cache);
          cache.set(k, v); r.onsuccess && r.onsuccess();
          Promise.resolve().then(() => t.oncomplete && t.oncomplete()); }); return r; },
        delete(k) { const r = {}; Promise.resolve().then(() => {
          calls.cacheDeletes++;
          if (opts.deleteHook) return opts.deleteHook(k, r, t, cache);
          cache.delete(k); r.onsuccess && r.onsuccess();
          Promise.resolve().then(() => t.oncomplete && t.oncomplete()); }); return r; }
      });
      req.result = { createObjectStore() {}, close() {}, transaction() { return t; } };
      req.onsuccess && req.onsuccess();
    });
    return req;
  } };
  const win = {
    indexedDB, WebAssembly: {}, TextDecoder,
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
    fflate: { unzipSync() { return healthyFiles(); } },
    ort: { env: { wasm: {} },
      Tensor: class { constructor(type, data, dims) { this.type = type; this.data = data; this.dims = dims; } },
      InferenceSession: { create(buf) {
        calls.creates++;
        if (opts.createHook) return opts.createHook(buf, calls, makeSession);
        return Promise.resolve(makeSession());
      } } }
  };
  win.window = win;
  const doc = { head: { appendChild() {} }, documentElement: { appendChild() {} },
                body: { appendChild() {} },
                createElement(t) { return t === 'audio' ? audio : { style: {} }; } };
  const sandbox = { window: win, document: doc, indexedDB, fetch: win.fetch,
    fflate: win.fflate, ort: win.ort, VoskTTSCore: core, VoskStressLookup: win.VoskStressLookup,
    URL: win.URL, Blob, TextDecoder, BigInt64Array, Float32Array, Promise, console: win.console,
    setTimeout, clearTimeout, ArrayBuffer, Uint8Array, Math, JSON, Object, Error, RangeError, TypeError };
  vm.runInNewContext(readFileSync(new URL('../src/vosk-tts-engine.js', import.meta.url), 'utf8'),
    sandbox, { filename: 'vosk-tts-engine.js' });
  return { engine: win.VoskTTSEngine, audio, calls, cache };
}

// C1: indexedDB.open() throws SecurityError (private mode / sandboxed iframe)
{
  const h = makeEngine({ openHook() { throw new Error('SecurityError: storage disabled'); } });
  let err = null;
  try { await h.engine.ensureLoaded(); } catch (e) { err = (e && e.message) || String(e); }
  check('C1: blocked IndexedDB does not kill playback', [err, h.engine.isReady()], [null, true]);
  check('C1: fresh model downloaded once and cache warning emitted',
    [h.calls.modelFetches, h.calls.creates, h.calls.warns.some(w => /cache/i.test(w))], [1, 2, true]);
}

// C2: IndexedDB upgrade blocked by another tab -> must not hang forever
{
  const h = makeEngine({ blocked: true });
  const outcome = await Promise.race([
    h.engine.ensureLoaded().then(() => 'ready', e => 'error:' + e.message),
    new Promise(r => setTimeout(() => r('timed-out'), 1000))
  ]);
  check('C2: blocked upgrade resolves instead of hanging', [outcome, h.engine.isReady()], ['ready', true]);
  check('C2: warning emitted for blocked upgrade', h.calls.warns.some(w => /cache/i.test(w)), true);
}

// C3: cache put fails with QuotaExceededError -> in-memory playback still works
{
  const h = makeEngine({ putHook(v, k, r, t) {
    r.onerror && r.onerror(new Error('QuotaExceededError'));
    Promise.resolve().then(() => t.onerror && t.onerror(new Error('QuotaExceededError')));
  } });
  let err = null;
  try { await h.engine.ensureLoaded(); } catch (e) { err = (e && e.message) || String(e); }
  check('C3: quota-exceeded cache write does not kill playback', [err, h.engine.isReady()], [null, true]);
  check('C3: no repeated download on subsequent ensureLoaded',
    [h.calls.modelFetches, h.cache.has(MODEL_URL)], [1, false]);
  check('C3: warning emitted for cache write', h.calls.warns.some(w => /cache/i.test(w)), true);
}

// C4: poisoned-cache eviction failing must not mask the original model error,
// and must still clear state.loading so the next play click can retry
{
  const poisoned = healthyFiles();
  poisoned['model.onnx'] = new Uint8Array([0xDE, 0xAD]);
  let evictedExternally = false;
  const h = makeEngine({ cachedFiles: poisoned,
    createHook(buf, calls, makeSession) {
      if (new Uint8Array(buf)[0] === 0xDE) return Promise.reject(new Error('corrupt model.onnx'));
      return Promise.resolve(makeSession());
    },
    getHook(k, r, t, cache) {
      if (evictedExternally) cache.delete(k);
      r.result = cache.get(k) || null; r.onsuccess && r.onsuccess();
      Promise.resolve().then(() => t.oncomplete && t.oncomplete());
    },
    deleteHook(k, r, t) {
      r.onerror && r.onerror(new Error('IndexedDB delete blocked'));
      Promise.resolve().then(() => t.onerror && t.onerror(new Error('IndexedDB delete blocked')));
    }
  });
  let err = null;
  try { await h.engine.ensureLoaded(); } catch (e) { err = (e && e.message) || String(e); }
  check('C4: failed cache eviction does not mask load error', err, 'corrupt model.onnx');
  evictedExternally = true;
  await h.engine.ensureLoaded();
  check('C4: retry after failed eviction succeeds from network',
    [h.engine.isReady(), h.calls.modelFetches], [true, 1]);
}

// C5: read transaction error (corrupt/blocked DB handle) falls back to network
{
  const h = makeEngine({ getHook(k, r, t) {
    r.onerror && r.onerror(new Error('IDBTransaction: store missing'));
    Promise.resolve().then(() => t.onerror && t.onerror(new Error('IDBTransaction: store missing')));
  } });
  let err = null;
  try { await h.engine.ensureLoaded(); } catch (e) { err = (e && e.message) || String(e); }
  check('C5: failed cache read degrades to network fetch', [err, h.engine.isReady()], [null, true]);
  check('C5: warning emitted for cache read', h.calls.warns.some(w => /cache/i.test(w)), true);
}

console.log(`${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
