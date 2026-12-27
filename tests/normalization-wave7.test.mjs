/* Wave 7 regression suite: negative-number sign preservation in normalizeText,
   without misreading year/number ranges as minus signs.
   Run: node tests/normalization-wave7.test.mjs */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const core = require('../src/vosk-tts-core.js');

let pass = 0, fail = 0;
function check(name, got, want) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) pass++;
  else { fail++; console.log(`FAIL ${name}\n  got:  ${g}\n  want: ${w}`); }
}

check('N1: negative integer spoken with минус',
  core.normalizeText('Температура -5 градусов'), 'Температура минус пять градусов');
check('N2: negative multi-digit number',
  core.normalizeText('Долг -12 миллионов'), 'Долг минус двенадцать миллионов');
check('N3: negative decimal',
  core.normalizeText('-0,5'), 'минус ноль целых пять');
check('N4: minus with whitespace before digits',
  core.normalizeText('- 5'), 'минус пять');
check('N5: year range keeps dash, not минус',
  core.normalizeText('1918-1921'),
  'тысяча девятьсот восемнадцать - тысяча девятьсот двадцать один');
check('N6: hyphenated word+digit not treated as minus',
  core.normalizeText('долг-5'), 'долг- пять');
check('N7: positive numbers and decimals unchanged',
  core.normalizeText('1988 год, 3,5 процента'),
  'тысяча девятьсот восемьдесят восемь год, три целых пять процента');
check('N8: parenthesized negative number',
  core.normalizeText('(-7)'), ', минус семь ,');

console.log(`${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
