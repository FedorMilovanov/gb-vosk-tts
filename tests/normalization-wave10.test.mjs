/* Wave 10 regression suite: the percent sign must be spoken, with Russian
   agreement (процент / процента / процентов), instead of being silently
   dropped by normalizeText's final character filter.
   Run: node tests/normalization-wave10.test.mjs */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const core = require('../src/vosk-tts-core.js');

let pass = 0, fail = 0;
function check(name, got, want) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) pass++;
  else { fail++; console.log(`FAIL ${name}\n  got:  ${g}\n  want: ${w}`); }
}

check('P1: percent spoken after integer',
  core.normalizeText('скидка 50%'), 'скидка пятьдесят процентов');
check('P2: 1% singular', core.normalizeText('1%'), 'один процент');
check('P3: 2% paucal', core.normalizeText('2%'), 'два процента');
check('P4: 5% plural genitive', core.normalizeText('5%'), 'пять процентов');
check('P5: 21% singular agreement', core.normalizeText('21%'), 'двадцать один процент');
check('P6: 11% plural genitive exception', core.normalizeText('11%'), 'одиннадцать процентов');
check('P7: decimal percent fractional', core.normalizeText('3,5%'), 'три целых пять процента');
check('P8: space before %', core.normalizeText('100 %'), 'сто процентов');
check('P9: negative percent keeps минус', core.normalizeText('-5%'), 'минус пять процентов');
check('P10: grouped thousands percent', core.normalizeText('1 000%'), 'тысяча процентов');
check('P11: zero percent', core.normalizeText('0%'), 'ноль процентов');
check('P12: percent before following noun', core.normalizeText('50% скидки'), 'пятьдесят процентов скидки');
check('P13: multi-digit decimal percent', core.normalizeText('12,5%'), 'двенадцать целых пять процента');

// Guards: spelled-out percent untouched; symbol without digits invents nothing.
check('G1: spelled-out процентов unchanged',
  core.normalizeText('50 процентов'), 'пятьдесят процентов');
check('G2: bare % without digits invents no word',
  core.normalizeText('скидка %'), 'скидка');

console.log(`${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
