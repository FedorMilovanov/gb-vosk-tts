import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { StressLookup, StressMarkerDict, toVoskPlus } = require('../src/stress-lookup.js');

let pass = 0, fail = 0;
function check(name, got, want) {
  if (got === want) { pass++; }
  else { fail++; console.log(`FAIL ${name}\n  got:  ${JSON.stringify(got)}\n  want: ${JSON.stringify(want)}`); }
}

const buf = readFileSync(new URL('../data/russian-stress-marker.bin', import.meta.url));
const dict = new StressMarkerDict(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));

// Real-world stress checks (independently known-correct forms, incl. commonly
// mispronounced ones) — proves the FSA decoder, not just that it returns *something*.
check('машина', dict.lookup('машина'), "маши'на");
check('молоко', dict.lookup('молоко'), "молоко'");
check('президент', dict.lookup('президент'), "президе'нт");
check('звонит (correct, not the common mispronunciation)', dict.lookup('звонит'), "звони'т");
check('договор (correct, not the common mispronunciation)', dict.lookup('договор'), "догово'р");
check('торты (correct, not the common mispronunciation)', dict.lookup('торты'), "то'рты");
check('unknown word returns null', dict.lookup('диспенсационализм'), null);

check('toVoskPlus acute', toVoskPlus("маши'на"), 'маш+ина');
check('toVoskPlus grave dropped', toVoskPlus('слу`чай'), 'случай');

const custom = new Map([['диспенсационализм', 'диспенсационал+изм']]);
const lookup = new StressLookup({
  customTerms: custom,
  markerDictBuffer: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
});
check('custom layer wins', lookup.getPlusForm('диспенсационализм'), 'диспенсационал+изм');
check('falls through to marker dict', lookup.getPlusForm('машина'), 'маш+ина');
check('unknown returns null (caller falls back to vosk-tts own dict / unstressed)', lookup.getPlusForm('незнакомоеслово123'), null);

// Regression: Buffer / Uint8Array / DataView FSA inputs with real non-zero
// byteOffset must decode exactly like ArrayBuffer (fs.readFileSync returns a
// pooled Buffer whose byteOffset is often non-zero for small files).
const fsaBytes = Buffer.alloc(8);
fsaBytes.writeUInt32LE((((144 << 24) | (1 << 2) | 3) >>> 0), 0); // accepted word "а'"
const fsaArrayBuffer = fsaBytes.buffer.slice(fsaBytes.byteOffset, fsaBytes.byteOffset + fsaBytes.byteLength);
const padded = Buffer.alloc(16, 0xAA);
fsaBytes.copy(padded, 8);
const offsetArrayBuffer = padded.buffer.slice(padded.byteOffset, padded.byteOffset + padded.byteLength);
check('ArrayBuffer FSA input', new StressMarkerDict(fsaArrayBuffer).lookup('а'), "а'");
check('Buffer FSA input', new StressMarkerDict(fsaBytes).lookup('а'), "а'");
check('Uint8Array FSA input', new StressMarkerDict(new Uint8Array(fsaBytes)).lookup('а'), "а'");
check('offset Uint8Array FSA input (non-zero byteOffset)', new StressMarkerDict(new Uint8Array(offsetArrayBuffer, 8, 8)).lookup('а'), "а'");
check('offset Buffer FSA input (non-zero byteOffset)', new StressMarkerDict(padded.subarray(8, 16)).lookup('а'), "а'");
check('DataView FSA input (non-zero byteOffset)', new StressMarkerDict(new DataView(offsetArrayBuffer, 8, 8)).lookup('а'), "а'");
check('StressLookup accepts Buffer', new StressLookup({ markerDictBuffer: fsaBytes }).getPlusForm('а'), '+а');
check('StressLookup accepts offset Buffer', new StressLookup({ markerDictBuffer: padded.subarray(8, 16) }).getPlusForm('а'), '+а');
check('empty Buffer is safe', new StressMarkerDict(Buffer.alloc(0)).lookup('а'), null);
check('non-string word returns null', lookup.getPlusForm(null), null);
let misalignedRejected = false;
try { new StressMarkerDict(Buffer.alloc(6)); } catch (e) { misalignedRejected = e instanceof RangeError; }
check('misaligned Buffer rejected', misalignedRejected, true);
let misalignedViewRejected = false;
try { new StressMarkerDict(new DataView(new ArrayBuffer(6))); } catch (e) { misalignedViewRejected = e instanceof RangeError; }
check('misaligned DataView rejected', misalignedViewRejected, true);
let invalidInputRejected = false;
try { new StressMarkerDict('not a buffer'); } catch (e) { invalidInputRejected = e instanceof TypeError; }
check('invalid input rejected', invalidInputRejected, true);

// Behavior preservation: real ArrayBuffer calls must produce identical results
// when the same dictionary bytes are supplied as a Node Buffer.
const realBytes = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
const dictFromBuffer = new StressMarkerDict(Buffer.from(realBytes));
for (const w of ['машина', 'молоко', 'президент', 'звонит', 'договор', 'торты', 'диспенсационализм', 'незнакомоеслово123']) {
  check(`ArrayBuffer/Buffer parity: ${w}`, dictFromBuffer.lookup(w), dict.lookup(w));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
