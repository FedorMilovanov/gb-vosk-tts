/* Wave-2 regression checks: 10 additional real defects (core + browser engine).
   Run: node tests/edge-cases-wave2.test.mjs */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const core = require('../src/vosk-tts-core.js');
const { StressLookup } = require('../src/stress-lookup.js');

let pass = 0, fail = 0;
const asyncErrors = [];
const safeSetTimeout = (fn, ms) => setTimeout(() => { try { fn(); } catch (e) { asyncErrors.push(e); } }, ms);
function check(name, got, want) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) pass++;
  else { fail++; console.log(`FAIL ${name}\n  got:  ${g}\n  want: ${w}`); }
}

const MAP = { '_': 0, '^': 1, '$': 2, ' ': 3, 'a': 4, 'a_B': 5, 'a_E': 6, 'b': 7, 'b_B': 8, 'b_E': 9, '-': 10 };
const CFG = { model_type: 'multistream_v3',
  inference: { noise_level: 0.8, duration_noise_level: 0.8, scale: 1.0, speech_rate: 1.0 },
  phoneme_id_map: MAP };
const MODEL_URL = 'https://huggingface.co/CurtMil/gb-vosk-tts-model/resolve/main/model-quant.zip';
const enc = new TextEncoder();
const td = new TextDecoder();

// --- Bug 1: parseDictionary kept trailing spaces as a trailing empty phoneme ---
{
  const dic = core.parseDictionary('слово 1.0 a b   \r\n');
  const g = core.g2pMultistream('слово', CFG, dic, { wordPos: true, scales: true });
  check('bug1: dictionary phones trimmed (no trailing blank phoneme)',
    g.streams.map(s => s[0]), [MAP['^'], MAP['a_B'], MAP['b_E'], MAP[' '], MAP['$']]);
}
// --- Bug 2: invalid (NaN) probability line shadowed later valid entry ---
{
  const dic = core.parseDictionary('слово nan a\nслово 1.0 b\n');
  check('bug2: NaN probability does not shadow valid entry', dic.get('слово'), 'b');
}
// --- Bug 3: bertNormalize missed C1 control characters (Unicode category Cc) ---
{
  check('bug3: C1 control chars stripped (BERT clean_text Cc)',
    core.bertNormalize('а\u0085б\u009fв'), 'абв');
  check('bug3: ASCII controls still stripped', core.bertNormalize('а\u0001б'), 'аб');
}
// --- Bug 4: negative or NaN floatToInt16 scale inverted/zeroed audio ---
{
  let rejected = 0;
  try { core.floatToInt16(new Float32Array([0.5]), -1); } catch (e) { if (e instanceof RangeError) rejected++; }
  try { core.floatToInt16(new Float32Array([0.5]), NaN); } catch (e) { if (e instanceof RangeError) rejected++; }
  try { core.floatToInt16(new Float32Array([0.5]), Infinity); } catch (e) { if (e instanceof RangeError) rejected++; }
  check('bug4: invalid scale rejected', rejected, 3);
  check('bug4: valid scale preserved', Array.from(core.floatToInt16(new Float32Array([0.5]), 1)), [16383]);
}

// --- Browser engine harness (deterministic, no network / real WASM) ---
function makeEngine(opts = {}) {
  const calls = { play: 0, load: 0, runFeeds: [], closes: 0, opens: 0 };
  const cache = new Map([
    [MODEL_URL, {
      'config.json': enc.encode(JSON.stringify(CFG)),
      'dictionary': enc.encode('а 1.0 a\nб 1.0 b\n'),
      'model.onnx': new Uint8Array([1, 2, 3, 4]),
      'bert/model.onnx': new Uint8Array([1, 2, 3, 4]),
      'bert/vocab.txt': enc.encode('[PAD]\n[UNK]\n[CLS]\n[SEP]\nа\nб\n.\n')
    }]
  ]);
  const abbrText = opts.abbrText || '';
  let abbrSeen = abbrText;
  const audio = {
    style: {}, src: '', playbackRate: 1, onended: null, onerror: null,
    play() { calls.play++; return Promise.resolve(); },
    pause() { calls.pause = (calls.pause || 0) + 1; },
    removeAttribute() {},
    load() { calls.load++; }
  };
  const win = {
    indexedDB: { open() {
      calls.opens++;
      const req = {};
      Promise.resolve().then(() => {
        const db = {
          createObjectStore() {},
          close() { calls.closes++; },
          transaction() {
            const t = { oncomplete: null, onerror: null, onabort: null };
            const complete = () => Promise.resolve().then(() => { t.oncomplete && t.oncomplete(); });
            t.objectStore = () => ({
              get(key) {
                const r = {};
                Promise.resolve().then(() => { r.result = cache.get(key) || null; r.onsuccess && r.onsuccess(); complete(); });
                return r;
              },
              put(val, key) {
                const r = {};
                cache.set(key, val);
                Promise.resolve().then(() => { r.onsuccess && r.onsuccess(); complete(); });
                return r;
              }
            });
            return t;
          }
        };
        req.result = db;
        req.onsuccess && req.onsuccess();
      });
      return req;
    } },
    WebAssembly: {}, TextDecoder,
    fetch() { return Promise.resolve({ ok: false }); },
    crypto: { subtle: null },
    VoskTTSCore: Object.assign({}, core, {
      normalizeText(t) {
        if (opts.captureAbbr) abbrSeen = t;
        return core.normalizeText(t);
      }
    }),
    VoskStressLookup: { StressLookup },
    URL, Blob, setTimeout: safeSetTimeout, console,
    fflate: { unzipSync() { return {}; } },
    ort: {
      env: { wasm: {} },
      Tensor: class { constructor(type, data, dims) { this.type = type; this.data = data; this.dims = dims; } },
      InferenceSession: { create() { return Promise.resolve({
        inputNames: ['input', 'input_lengths', 'scales', 'sid', 'bert', 'phone_duration_extra', 'input_ids', 'attention_mask', 'token_type_ids'],
        outputNames: ['output'],
        run(feeds) {
          calls.runFeeds.push(feeds);
          return Promise.resolve({ output: { data: new Float32Array([0.1, -0.1, 0.2, -0.2, 0.3, -0.3]), dims: [1, 1, 6] } });
        }
      }); } }
    }
  };
  win.window = win;
  const doc = {
    head: { appendChild() {} }, body: { appendChild() {} },
    createElement(t) { return t === 'audio' ? audio : { style: {} }; }
  };
  const sandbox = { window: win, document: doc, indexedDB: win.indexedDB, fetch: win.fetch,
    fflate: win.fflate, ort: win.ort, VoskTTSCore: win.VoskTTSCore,
    VoskStressLookup: win.VoskStressLookup, URL, Blob, TextDecoder,
    BigInt64Array, Float32Array, Promise, console, setTimeout: safeSetTimeout, clearTimeout,
    ArrayBuffer, Uint8Array, Math, JSON, Object, Error, RangeError, TypeError };
  vm.runInNewContext(readFileSync(new URL('../src/vosk-tts-engine.js', import.meta.url), 'utf8'),
    sandbox, { filename: 'vosk-tts-engine.js' });
  return { engine: win.VoskTTSEngine, audio, calls, getAbbr: () => abbrSeen };
}
const tick = () => new Promise(r => setTimeout(r, 40));

// --- Bug 5: speak() before ensureLoaded() crashed on null state.config ---
{
  const h = makeEngine();
  let errs = 0;
  let threw = false;
  try { h.engine.speak('а б', 1, 0, () => {}, () => errs++); } catch (e) { threw = true; }
  await tick(); await tick();
  check('bug5: speak() auto-loads engine (no crash)', [threw, errs], [false, 0]);
  check('bug5: speak() produced audio after auto-load', h.calls.play, 1);
}
// --- Bug 6: optional onend/onerror callbacks threw TypeError ---
{
  const h = makeEngine();
  await h.engine.ensureLoaded();
  const before = asyncErrors.length;
  let threw = false;
  try { h.engine.speak('', 1, 0); } catch (e) { threw = true; }
  await tick();
  check('bug6: speak() with omitted callbacks does not throw',
    [threw, asyncErrors.length - before], [false, 0]);
}
// --- Bug 7: negative rate produced negative duration scale (-1) ---
{
  const h = makeEngine();
  await h.engine.ensureLoaded();
  h.engine.speak('а б', -1, 0, () => {}, () => {});
  await tick();
  const modelFeed = h.calls.runFeeds.find(f => f.scales);
  const scales = modelFeed ? Array.from(modelFeed.scales.data) : null;
  check('bug7: negative rate sanitized to positive duration scale',
    scales && scales[1] > 0, true);
}
// --- Bug 8: cancel() without a handle left active utterance uncancelled ---
{
  const h = makeEngine();
  await h.engine.ensureLoaded();
  let ended = 0, errs = 0;
  h.engine.speak('а б', 1, 0, () => ended++, () => errs++);
  h.engine.cancel();
  await tick();
  if (h.audio.onended) h.audio.onended({});
  check('bug8: cancel() without handle cancels active utterance', [ended, errs], [0, 0]);
}
// --- Bug 9: IndexedDB connections opened by idbGet/idbSet were never closed ---
{
  const h = makeEngine();
  await h.engine.ensureLoaded();
  check('bug9: IndexedDB connection closed after load', h.calls.closes >= h.calls.opens, true);
}
// --- Bug 10: site abbreviation substring match corrupted "11 Цар." -> spurious "один" ---
{
  const h = makeEngine({ captureAbbr: true });
  await h.engine.ensureLoaded();
  h.engine.speak('11 Цар.', 1, 0, () => {}, () => {});
  await tick();
  check('bug10: numbered abbreviation not matched inside larger number',
    h.getAbbr().indexOf('первая книга Царств'), -1);
}
// Verify "1 Цар." still expands after the boundary fix (engine-independent expectation checked via speak).
{
  const h = makeEngine({ captureAbbr: true });
  await h.engine.ensureLoaded();
  h.engine.speak('1 Цар.', 1, 0, () => {}, () => {});
  await tick();
  check('bug10: valid "1 Цар." still expands', h.getAbbr(), 'первая книга Царств');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
