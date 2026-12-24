import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { cellReviewPersonRead } from './cell-review-scope.js';
test('the shipped policy starts empty and a broken or missing rollout policy holds the cell', () => {
  expect(cellReviewPersonRead(process.cwd(), 'NOT-LISTED')).toBe(false);
  const root = mkdtempSync(join(tmpdir(), 'cell-person-policy-'));
  try {
    const file = join(root, 'graphs/policies/cell-review-scope.yaml');
    mkdirSync(join(root, 'graphs/policies'), { recursive: true });
    expect(cellReviewPersonRead(root, 'A')).toBe(false);
    for (const text of ['{broken', '[]', 'person_reads_first: true\nread_by_person: []', 'person_reads_first: true\nread_by_person: [A, 3]']) {
      writeFileSync(file, text); expect(cellReviewPersonRead(root, 'A')).toBe(false);
    }
    writeFileSync(file, 'person_reads_first: true\nread_by_person: [A]');
    expect(cellReviewPersonRead(root, 'A')).toBe(true); expect(cellReviewPersonRead(root, 'B')).toBe(false);
    writeFileSync(file, 'person_reads_first: false\nread_by_person: []');
    expect(cellReviewPersonRead(root, 'B')).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
