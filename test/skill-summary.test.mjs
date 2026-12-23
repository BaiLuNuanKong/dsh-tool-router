import assert from 'node:assert/strict';
import test from 'node:test';
import { summarizeEntries } from '../src/skill-summary.mjs';

const long = '🐉'.repeat(81);

test('keeps frozen entries in order even when the floor exceeds budget', () => {
  const entries = Object.freeze(['龙'.repeat(5000), 'b'].map(name =>
    Object.freeze({ name, description: long })));
  const r = summarizeEntries(entries, { budget: 31 });
  assert.equal(r.entries[0].description, '🐉'.repeat(15) + '…');
  assert.equal(r.overBudget, true);
  assert.deepEqual(r.entries.map(e => e.name), entries.map(e => e.name));
});

test('normalizes whitespace and preserves internal dots and sentence punctuation', () => {
  const entries = ['  看\n 文档。后文', 'Read a.io  v1.2.3 file.js. Next', '好！再见', 'Why? Later', '  ', undefined]
    .map((description, i) => ({ name: String(i), description }));
  assert.deepEqual(summarizeEntries(entries).entries.map(e => e.description),
    ['看 文档。', 'Read a.io v1.2.3 file.js.', '好！', 'Why?', '无描述', '无描述']);
});

test('default limits count descriptions alone and include ellipses', () => {
  const entries = Array.from({ length: 51 }, (_, i) => ({ name: String(i), description: long }));
  entries.push({ name: 'x'.repeat(5000), description: '短'.repeat(16) });
  const out = summarizeEntries(entries);
  assert.equal(out.entries.length, entries.length);
  assert.equal(out.entries[0].description, '🐉'.repeat(79) + '…');
  assert.equal(out.overBudget, false);
  entries.at(-1).description += '短';
  assert.equal(summarizeEntries(entries).entries[0].description, '🐉'.repeat(78) + '…');
});

test('uses largest common cap with short descriptions and respects low maxChars', () => {
  const entries = [{ name: 'a', description: long }, { name: 'b', description: '短' }];
  assert.equal(summarizeEntries(entries, { budget: 24 }).entries[0].description, '🐉'.repeat(22) + '…');
  const out = summarizeEntries(entries, { maxChars: 1, budget: 1 });
  assert.equal(out.entries[0].description, '…');
  assert.equal(out.overBudget, true);
});
