import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findingProven, findingRepaired } from './finding-proof.js';

test('an unchecked repair row cannot close an open finding', () => {
  const root = mkdtempSync(join(tmpdir(), 'unchecked-repair-'));
  const text = 'The repair does not verify the caller';
  const head = 'a'.repeat(40);
  try {
    mkdirSync(join(root, 'finding-proofs'));
    const file = join(root, 'finding-proofs', `pr-123-${head}.jsonl`);
    const row = {
      schema: 'finding-proof@1', pr: 123, head,
      finding: createHash('sha256').update(text).digest('hex'),
      green: { rc: 0, commit: 'b'.repeat(40) }, red: { rc: 1 },
      fixLines: [{ file: 'src/auth.ts', line: 1, text: 'verifyCaller()' }],
    };
    const repair = { pr: 456, landed: 'c'.repeat(40) };
    const write = (value: unknown) => writeFileSync(file, JSON.stringify(value) + '\n');
    const proven = () => findingProven(root, 123, head)({ text, class: 'core' });
    write({ ...row, repairedBy: repair });
    expect(proven()).toBe(false);
    expect(findingRepaired(root, 123, head)(text)).toBe(false);
    write(row);
    expect(proven()).toBe(true);
    const check = { brain: 'acp:claude/opus', asked: 'question', answer: { answer: 'gone' }, commit: 'b'.repeat(40) };
    write({ ...row, repairedBy: repair, check });
    expect(proven()).toBe(true);
    expect(findingRepaired(root, 123, head)(text)).toBe(true);
    write({ ...row, repairedBy: repair, check: { ...check, commit: 'd'.repeat(40) } });
    expect(proven()).toBe(false);
    expect(findingRepaired(root, 123, head)(text)).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
