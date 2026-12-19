import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyPgTap } from './verify-pgtap.mjs';
const sample = n => ['1..' + n, ...Array.from({length:n}, (_,i) => 'ok ' +(i+1)+' - assertion'), ''].join('\n');
test('54 exact passing assertions', () => assert.equal(verifyPgTap(sample(54),54),54));
test('accepts known fixture rows and CRLF', () => assert.equal(verifyPgTap('1..1\r\nauthenticated\r\n11111111-1111-4111-8111-111111111111\r\nok 1 - row\r\n',1),1));
for (const [name, input] of [
 ['missing plan','ok 1 - assertion'],
 ['wrong plan','1..2\nok 1 - assertion'],
 ['duplicate plan','1..1\n1..1\nok 1 - assertion'],
 ['missing assertion','1..1'],
 ['failed assertion','1..1\nnot ok 1 - assertion'],
 ['skip','1..1\nok 1 - assertion # SKIP reason'],
 ['todo','1..1\nok 1 - assertion # TODO reason'],
 ['out of order','1..1\nok 2 - assertion'],
 ['extra assertion','1..1\nok 1 - assertion\nok 2 - extra'],
 ['duplicate assertion','1..2\nok 1 - assertion\nok 1 - duplicate'],
 ['bailout','1..1\nok 1 - assertion\nBail out! error'],
 ['finish diagnostic','1..1\nok 1 - assertion\n# Looks like you failed 1 test'],
 ['aligned output','1..1\n ok 1 - assertion'],
 ['unrecognized noise','1..1\nok 1 - assertion\nERROR: bad'],
 ['unplanned assertion','ok 1 - assertion\n1..1'],
 ['skip all','1..0 # SKIP'],
]) test('rejects '+name, () => assert.throws(() => verifyPgTap(input,name==='duplicate assertion'?2:1)));
test('rejects invalid expected count', () => assert.throws(() => verifyPgTap(sample(1),0)));
