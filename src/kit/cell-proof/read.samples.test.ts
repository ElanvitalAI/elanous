import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { jointVerdict, readingVerdict, type OneReading, type RowReading } from './index.js';
import { readAnswer, readingQuestion } from './read.js';
import samples from './read.samples.json';

test('the five slots and every character of the question match verify.py', () => {
  const prompt = readingQuestion({ rows: [{ id: 'C1', text: 'claim' }], goal: 'goal', diff: 'diff', red: 'red', scene: 'scene' });
  // Generated from P % ('C1: claim', 'goal', 'diff', 'red', 'scene') in the original reader.
  expect(createHash('sha256').update(prompt).digest('hex')).toBe('45d569a520265220c5ce2f01973157480464ec2320cf2a2b35b6f2c58106da17');
});

test('ten different cells of each stored joint verdict', () => {
  for (const v of ['enough', 'edge-hole', 'critical']) expect(new Set(samples.filter(s => s.verdict === v).map(s => s.cell)).size).toBe(10);
});

function storedVerdict(value: string): OneReading['verdict'] {
  if (value === 'enough' || value === 'edge-hole' || value === 'critical') return value;
  throw new Error(`Unexpected stored verdict: ${value}`);
}

// readall.joint wrote each reader's verdict after folding goal.covers into rowv. No quotes or conversation names were retained.
for (const sample of samples) test(`readall.py · ${sample.cell} · ${sample.verdict}`, () => {
  const readers = sample.readers.map((a, i): OneReading => {
    const rows = a.rows.map(r => ({ ...r, text: '', line: '' })) as RowReading[], goal = { ...a.goal, text: '' } as OneReading['goal'];
    const verdict = readingVerdict(rows, rows.map(r => r.row), goal);
    expect(verdict).toBe(storedVerdict(a.verdict));
    return { rows, goal, verdict, brain: 'sample', conversation: String(i) };
  });
  expect(jointVerdict(readers)).toBe(storedVerdict(sample.verdict));
});

test('only the machine measurement can stand without a quote, and half of a multiline quote must stand', () => {
  const scene = 'check(theResult);', rows = [{ id: 'C1', text: 'the result is checked' }], context = { rows, scene, shipped: true };
  const answer = (line: string) => JSON.stringify({ rows: [{ row: 'C1', seen: true, hole: 'none', line }], goal: { covers: 'whole' } });
  expect(readAnswer(answer(''), { ...context, rows: [{ id: 'C1', text: 'without the repair the scene is red' }] }).verdict).toBe('enough');
  expect(readAnswer(answer(''), context).verdict).toBe('unquoted');
  expect(readAnswer(answer('check( theWrong );\\ncheck(theResult),'), context).verdict).toBe('enough');
  expect(readAnswer(answer('wrong line\nwrong again\ncheck(theResult)'), context).verdict).toBe('unquoted');
  expect(readAnswer(answer(scene), { ...context, shipped: false }).verdict).toBe('not-shipped');
  expect(readAnswer(answer(scene), { ...context, rows: [...rows, { id: 'E1', text: 'another promise' }] }).verdict).toBe('no-answer');
  expect(readAnswer('not JSON', context).verdict).toBe('no-answer');
});
