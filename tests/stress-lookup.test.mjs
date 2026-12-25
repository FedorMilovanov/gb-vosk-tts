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

// Regression: Buffer / Uint8Array FSA inputs must decode like ArrayBuffer.
// Before the fix, new Uint32Array(Buffer) widened each byte into its own word.
const fsaBytes = Buffer.alloc(8);
fsaBytes.writeUInt32LE((((144 << 24) | (1 << 2) | 3) >>> 0), 0); // accepted word "а'"
const fsaArrayBuffer = fsaBytes.buffer.slice(fsaBytes.byteOffset, fsaBytes.byteOffset + fsaBytes.byteLength);
check('Buffer FSA input', new StressMarkerDict(fsaBytes).lookup('а'), "а'");
check('Uint8Array FSA input', new StressMarkerDict(new Uint8Array(fsaBytes)).lookup('а'), "а'");
check('offset Uint8Array FSA input', new StressMarkerDict(new Uint8Array(fsaArrayBuffer, 0, 8)).lookup('а'), "а'");
check('StressLookup accepts Buffer', new StressLookup({ markerDictBuffer: fsaBytes }).getPlusForm('а'), '+а');
check('non-string word returns null', lookup.getPlusForm(null), null);
let misalignedRejected = false;
try { new StressMarkerDict(Buffer.alloc(6)); } catch (e) { misalignedRejected = e instanceof RangeError; }
check('misaligned FSA rejected', misalignedRejected, true);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
