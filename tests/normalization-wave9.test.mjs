/* Wave 9 regression suite: typographic number forms in normalizeText —
   space/NBSP thousands grouping and the Unicode minus sign (U+2212),
   without joining phone-number fragments or space-separated lists.
   Run: node tests/normalization-wave9.test.mjs */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const core = require('../src/vosk-tts-core.js');

let pass = 0, fail = 0;
function check(name, got, want) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) pass++;
  else { fail++; console.log(`FAIL ${name}\n  got:  ${g}\n  want: ${w}`); }
}

// Grouped thousands: Russian typography separates thousands with a space
// (plain, NBSP U+00A0, narrow NBSP U+202F, thin space U+2009).
check('G1: regular-space grouping',
  core.normalizeText('цена 1 000 рублей'), 'цена тысяча рублей');
check('G2: NBSP grouping',
  core.normalizeText('всего 1\u00A0000'), 'всего тысяча');
check('G3: narrow-NBSP multi-group',
  core.normalizeText('12\u202F000\u202F000'), 'двенадцать миллионов');
check('G4: thin-space grouping',
  core.normalizeText('2\u2009500'), 'две тысячи пятьсот');
check('G5: negative grouped number keeps минус',
  core.normalizeText('долг -1 500'), 'долг минус тысяча пятьсот');
check('G6: negative NBSP-grouped number',
  core.normalizeText('долг -1\u00A0500'), 'долг минус тысяча пятьсот');
check('G7: decimal with grouped integer part',
  core.normalizeText('1 000,5'), 'тысяча целых пять');

// Guards: invalid grouping must keep reading the numbers separately.
check('G8: phone-style fragments not joined',
  core.normalizeText('8 800 555 35 35'),
  'восемь восемьсот пятьсот пятьдесят пять тридцать пять тридцать пять');
check('G9: two-digit tail not a thousands group',
  core.normalizeText('12 34'), 'двенадцать тридцать четыре');
check('G10: year list not joined',
  core.normalizeText('1921 1922'),
  'тысяча девятьсот двадцать один тысяча девятьсот двадцать два');
check('G11: comma list not joined',
  core.normalizeText('100, 200, 300'), 'сто , двести , триста');

// Unicode minus sign U+2212 (common in copied/scientific text) is a real
// minus, not a dash to be silently dropped.
check('M1: U+2212 before digits spoken with минус',
  core.normalizeText('−5'), 'минус пять');
check('M2: U+2212 in sentence',
  core.normalizeText('температура −12 градусов'), 'температура минус двенадцать градусов');
check('M3: U+2212 between digits folds to dash (like other dashes)',
  core.normalizeText('5−3'), 'пять - три');

console.log(`${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
