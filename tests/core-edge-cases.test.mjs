import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const core = require('../src/vosk-tts-core.js');

let pass = 0, fail = 0;
function check(name, got, want) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) { pass++; }
  else { fail++; console.log(`FAIL ${name}\n  got:  ${g}\n  want: ${w}`); }
}
function checkThrows(name, fn, ctor) {
  try { fn(); fail++; console.log(`FAIL ${name}: expected ${ctor.name}`); }
  catch (e) { if (e instanceof ctor) pass++; else { fail++; console.log(`FAIL ${name}: wrong error ${e}`); } }
}

// 1. Negative numbers must not emit "миллиардов/миллионов/тысяч" from negative modulo.
check('negative number', core.numberToWords('-123'), 'минус сто двадцать три');
check('negative zero', core.numberToWords('-0'), 'минус ноль');
check('positive unchanged', core.numberToWords('1988'), 'тысяча девятьсот восемьдесят восемь');

// 2. Dictionary entries with zero probability must be retained.
check('zero-prob dictionary entry', [...core.parseDictionary('слово 0 а б').entries()], [['слово', 'а б']]);
check('highest probability wins', [...core.parseDictionary('слово 0 а\nслово 0.5 б').entries()], [['слово', 'б']]);

// 3. Overlong unpunctuated text must be split to <= maxLen.
const longChunks = core.splitSentences('а '.repeat(150).trim(), 100);
check('long unpunctuated text split', longChunks.length > 1 && longChunks.every((c) => c.length <= 100), true);

// 4. Invalid maxLen must fall back to 400 rather than degenerate splitting.
check('maxLen=0 falls back', core.splitSentences('Привет. Мир!', 0), ['Привет. Мир!']);
check('maxLen<0 falls back', core.splitSentences('Привет. Мир!', -1), ['Привет. Мир!']);
check('maxLen=NaN falls back', core.splitSentences('Привет. Мир!', NaN), ['Привет. Мир!']);

// 5. WAV header must reject invalid sampleRate instead of writing corrupt bytes.
checkThrows('sampleRate=0', () => core.int16ToWav(new Int16Array([1]), 0), RangeError);
checkThrows('sampleRate=-1', () => core.int16ToWav(new Int16Array([1]), -1), RangeError);
checkThrows('sampleRate=NaN', () => core.int16ToWav(new Int16Array([1]), NaN), RangeError);
check('valid WAV header', core.int16ToWav(new Int16Array([1]), 22050).byteLength, 46);

// 6. Non-finite PCM samples must become silence, not clipped infinity.
check('non-finite pcm', [...core.floatToInt16([NaN, Infinity, -Infinity, 0.5])], [0, 0, 0, 16383]);

// 7. Non-string g2p input must not synthesize phonemes from String(input).
check('g2p null', core.g2pConvert(null), '');
check('g2p empty', core.g2pConvert(''), '');
check('g2p valid unchanged', core.g2pConvert('маш+ина'), 'm a0 sh i1 n a0');

// 8. Empty tokens must not occupy a BERT word row.
check('selectBertRows skips empty', core.selectBertRows(['', '[CLS]', '##вет', 'мир']), [1, 3]);

// 9. Partial BERT vocab must not produce undefined token ids.
const partial = new core.WordPieceTokenizer('при\n##вет');
const enc = partial.encode('привет');
check('partial vocab ids are integers', enc.ids.every((id) => Number.isInteger(id)), true);
check('partial vocab uses 0 fallback', enc.ids, [0, 0, 1, 0]);

// 10. BERT normalization must strip control characters (Cc) like upstream clean_text.
check('control chars stripped', core.bertNormalize('а\u0001б\u0007в\tг'), 'абв г');
check('replacement char stripped', core.bertNormalize('а\uFFFDб'), 'аб');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
