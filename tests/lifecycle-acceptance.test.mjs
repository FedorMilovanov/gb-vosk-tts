/* PR #15 deep acceptance regression suite: lifecycle, concurrency, callback
   isolation, speed preservation, huge numbers, customTerms case normalization.
   Run: node tests/lifecycle-acceptance.test.mjs */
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

function makeEngine(opts = {}) {
  const calls = { runFeeds: [], errors: [], warns: [], creates: 0, revokes: 0,
                  play: 0, pause: 0, load: 0, rmSrc: 0 };
  const audio = { style: {}, src: '', playbackRate: 1, onended: null, onerror: null,
    play() { calls.play++; return opts.playHook ? opts.playHook(calls) : Promise.resolve(); },
    pause() { calls.pause++; }, removeAttribute() { calls.rmSrc++; }, load() { calls.load++; } };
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
    console: { log() {}, warn(...a) { calls.warns.push(a.join(' ')); },
               error(...a) { calls.errors.push(a.join(' ')); } },
    fflate: { unzipSync() { return {}; } },
    ort: { env: { wasm: {} },
      Tensor: class { constructor(type, data, dims) { this.type = type; this.data = data; this.dims = dims; } },
      InferenceSession: { create() { return Promise.resolve({
        inputNames: ['input', 'input_lengths', 'scales', 'sid', 'bert', 'phone_duration_extra',
                     'input_ids', 'attention_mask', 'token_type_ids'],
        outputNames: ['output'],
        run(feeds) {
          calls.runFeeds.push(feeds);
          if (opts.runHook) return opts.runHook(calls);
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
const teardown = c => [c.pause, c.load, c.rmSrc, c.revokes];

// H1: cancel(stale/foreign handle) must not tear down active playback
{
  const h = makeEngine();
  await h.engine.ensureLoaded();
  let ended = 0;
  h.engine.speak('а б', 1, 0, () => ended++, () => {});
  await tick();
  const before = teardown(h.calls);
  const stale = { engine: 'vosk', cancelled: false };
  h.engine.cancel(stale);
  check('H1: cancel(stale) marks only that handle', [stale.cancelled, teardown(h.calls)], [true, before]);
  h.audio.onended({});
  check('H1: active utterance still completes', ended, 1);

  // cancel() with no args still stops active playback
  h.engine.speak('а б', 1, 0, () => {}, () => {});
  await tick();
  const before2 = teardown(h.calls);
  h.engine.cancel();
  check('H1: cancel() still stops active audio',
    [h.calls.pause - before2[0], h.calls.load - before2[1], h.calls.revokes - before2[3]], [1, 1, 1]);
}
// H2: no duplicate onend on sequential speak; reentrancy safe
{
  const h = makeEngine();
  await h.engine.ensureLoaded();
  let e1 = 0, e2 = 0;
  h.engine.speak('а б', 1, 0, () => e1++, () => {});
  await tick(); h.audio.onended({});
  h.engine.speak('а б', 1, 0, () => e2++, () => {});
  await tick(); h.audio.onended({});
  check('H2: sequential utterances end exactly once', [e1, e2], [1, 1]);
}
{
  const h = makeEngine();
  await h.engine.ensureLoaded();
  let e2 = 0;
  h.engine.speak('а б', 1, 0, () => { h.engine.cancel(); }, () => {});
  h.engine.speak('а б', 1, 0, () => e2++, () => {});
  await tick();
  check('H2b: reentrant cancel() from prev.onend cancels new handle cleanly',
    [e2, h.calls.play], [0, 0]);
}
{
  const h = makeEngine();
  await h.engine.ensureLoaded();
  let eFinal = 0;
  h.engine.speak('а б', 1, 0, () => {
    h.engine.speak('а б', 1, 0, () => eFinal++, () => {});
  }, () => {});
  h.engine.speak('а б', 1, 0, () => {}, () => {});
  await tick(); h.audio.onended({});
  check('H2d: reentrant speak() from prev.onend leaves final handle active',
    [eFinal, h.calls.play], [1, 1]);
}
{
  const h = makeEngine();
  await h.engine.ensureLoaded();
  let re = 0;
  h.engine.speak('а б', 1, 0, () => { re++; h.engine.speak('а б', 1, 0, () => {}, () => {}); }, () => {});
  await tick(); h.audio.onended({}); await tick();
  check('H2c: reentrant speak() from onended starts next utterance', [re, h.calls.play], [1, 2]);
}
// H3: throwing user callbacks are isolated
{
  const h = makeEngine();
  await h.engine.ensureLoaded();
  let e2 = 0, thrown = null;
  h.engine.speak('а б', 1, 0, () => { throw new Error('supersede callback boom'); }, () => {});
  try { h.engine.speak('а б', 1, 0, () => e2++, e => thrown = e); } catch (e) { thrown = e; }
  await tick(); h.audio.onended({});
  check('H3: throwing supersede callback does not break new speak', [thrown, h.calls.play, e2], [null, 1, 1]);
  check('H3: callback error logged', h.calls.errors.some(m => /supersede callback boom/.test(m)), true);
}
{
  const h = makeEngine();
  await h.engine.ensureLoaded();
  let err = null;
  h.engine.speak('а б', 1, 0, () => { throw new Error('onend boom'); }, () => {});
  await tick();
  try { h.audio.onended({}); } catch (e) { err = e; }
  const revokesAfter = h.calls.revokes;
  h.engine.speak('а б', 1, 0, () => {}, e => err = e);
  await tick();
  check('H3b: throwing onend does not break subsequent speak', [err, h.calls.creates - 1, revokesAfter], [null, 1, 1]);
}
// H4: double sanitizeRate preserves every positive finite synthesis speed
{
  let mismatches = 0;
  for (const rate of [0.25, 0.5, 0.8, 1, 1.5, 2, 3]) {
    for (const sr of [0.5, 0.8, 1, 1.2, 2]) {
      const h = makeEngine({ inference: { speech_rate: sr } });
      await h.engine.ensureLoaded();
      h.engine.speak('а б', rate, 0, () => {}, () => {});
      await tick();
      const f = h.calls.runFeeds.find(x => x.scales);
      const got = f ? f.scales.data[1] : NaN;
      if (!(Math.abs(got - 1 / (rate * sr)) < 1e-6)) mismatches++;
    }
  }
  check('H4: all 35 positive rate x config.speed combinations preserved', mismatches, 0);
}
// H5: huge numbers stay exact (digit-by-digit, no float precision loss)
{
  const digits = '9876543210987654321098765432109876543210';
  const UNITS = ['ноль','один','два','три','четыре','пять','шесть','семь','восемь','девять'];
  const want = digits.split('').map(d => UNITS[+d]).join(' ');
  check('H5: 40-digit number exact', core.numberToWords(digits), want);
  check('H5: negative 40-digit number exact', core.numberToWords('-' + digits), 'минус ' + want);
}
// H6: customTerms key case normalization
{
  check('H6: uppercase Map key', new StressLookup({
    customTerms: new Map([['ИНТЕРНЕТ', 'Ин+тернет']])
  }).getPlusForm('интернет'), 'Ин+тернет');
  check('H6: mixed-case plain object key', new StressLookup({
    customTerms: { 'Москва': 'Моск+ва' }
  }).getPlusForm('москва'), 'Моск+ва');
  check('H6: lowercase key unchanged', new StressLookup({
    customTerms: new Map([['диспенсационализм', 'диспенсационал+изм']])
  }).getPlusForm('ДИСПЕНСАЦИОНАЛИЗМ'), 'диспенсационал+изм');
}

// AUDIO OWNERSHIP: stale callbacks must never revoke a newer utterance's Blob URL
{
  let rejectFirstPlay;
  const h = makeEngine({ playHook(calls) {
    if (calls.play === 1) return new Promise((_, rej) => { rejectFirstPlay = rej; });
    return Promise.resolve();
  } });
  await h.engine.ensureLoaded();
  let err2 = null;
  h.engine.speak('а б', 1, 0, () => {}, () => {});
  await tick();
  // Supersede while first play() promise is still pending
  h.engine.speak('а б', 1, 0, () => {}, e => err2 = e);
  await tick();
  const revokesBefore = h.calls.revokes;
  const urlBefore = h.audio.src;
  rejectFirstPlay(new Error('AbortError'));
  await tick();
  check('AO1: stale play() rejection does not revoke active Blob URL',
    [err2, h.audio.src, h.calls.revokes], [null, urlBefore, revokesBefore]);
}
// Superseded audio must stop immediately; failed new synthesis must not leave old audio playing
{
  let rejectSecondRun;
  const h = makeEngine({ runHook(calls) {
    if (calls.runFeeds.length === 3) return new Promise((_, rej) => { rejectSecondRun = rej; });
    return Promise.resolve({ output: { data: new Float32Array([0.1, -0.1, 0.2, -0.2, 0.3, -0.3]),
      dims: [1, 1, 6] } });
  } });
  await h.engine.ensureLoaded();
  let err2 = null;
  h.engine.speak('а б', 1, 0, () => {}, () => {});
  await tick();
  const pauseBefore = h.calls.pause;
  h.engine.speak('а б', 1, 0, () => {}, e => err2 = e);
  const stoppedImmediately = h.calls.pause > pauseBefore && !h.audio.onended;
  rejectSecondRun(new Error('inference failed'));
  await tick();
  check('AO2: supersede stops old audio immediately and failed synth reports error',
    [stoppedImmediately, !!err2], [true, true]);
}
// cancel() clears audio handlers so late browser error/ended events cannot run stale callbacks
{
  const h = makeEngine();
  await h.engine.ensureLoaded();
  let e1 = 0, err1 = 0;
  h.engine.speak('а б', 1, 0, () => e1++, () => err1++);
  await tick();
  h.engine.cancel();
  check('AO3: cancel clears audio event handlers',
    [h.audio.onended, h.audio.onerror], [null, null]);
}

// H7 (mock-level): ONNX feed shapes, scales, speaker id and WAV PCM sanity
{
  const h = makeEngine({ inference: { noise_level: 0.7, duration_noise_level: 0.9, speech_rate: 2 } });
  await h.engine.ensureLoaded();
  h.engine.speak('а б', 1.5, 2, () => {}, () => {});
  await tick();
  const main = h.calls.runFeeds.find(x => x.scales && x.input && x.input.dims.length === 3);
  const T = main.input.dims[2];
  const scales = Array.from(main.scales.data).map(x => Math.round(x * 1e6) / 1e6);
  check('H7: multistream feed shapes',
    [main.input.dims, main.input_lengths.data[0], main.bert.dims,
     main.bert.data.length, main.phone_duration_extra.data.length],
    [[1, 5, T], T, [1, 6, T], 6 * T, T]);
  check('H7: scales and speaker id', [scales, Number(main.sid.data[0])], [[0.7, 0.333333, 0.9], 2]);
  check('H7: bert rows aligned to frames (nonzero padding-safe)',
    main.bert.data.every(x => Number.isFinite(x)), true);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
