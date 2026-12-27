import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { contractReviewAtLanded, type ReviewCellScope } from './contract-review.js';

const pr = 9100001, head = 'a'.repeat(40), text = '증명 부족: the proof writes its own answer';
const cells = [
  { id: 'ONE', evidence: '#9100001', scenes: ['judge/ONE-SCENE'] },
  { id: 'TWO', evidence: '#9100001', scenes: ['judge/TWO-SCENE'] },
];

test('weak proof is left to its owning cell, but ambiguous and security findings hold all', () => {
  const root = mkdtempSync(join(tmpdir(), 'review-cell-scope-'));
  try {
    mkdirSync(join(root, 'review-results'), { recursive: true });
    const ask = (finding: Record<string, unknown>, asked = 'TWO', board = cells) => {
      writeFileSync(join(root, 'review-results', `pr-${pr}-${head.slice(0, 12)}.json`), JSON.stringify({ pr, headCommit: head, reviewed: true, verdict: 'warn', mustFix: [], securityFindings: [], findings: [finding] }));
      const cellScope: ReviewCellScope = { asked, cells: board };
      return contractReviewAtLanded(root, pr, head, { cellScope, ruling: () => null });
    };
    expect(ask({ text, class: 'edge', scene: 'ONE' }, 'ONE').reviewCoreClear).toBe(false);
    const other = ask({ text, class: 'edge', scene: 'ONE' });
    expect(other.reviewCoreClear).toBe(true);
    expect(other.reviewLeft).toEqual(['증명 부족: the proof writes its own answer — left to ONE']);
    expect(ask({ text, class: 'edge', scene: 'judge/ONE-SCENE' }).reviewCoreClear).toBe(true);
    expect(ask({ text, class: 'edge' }).reviewCoreClear).toBe(false);
    expect(ask({ text, class: 'edge', scene: 'MISSING' }).reviewCoreClear).toBe(false);
    expect(ask({ text: `${text} TWO`, class: 'edge', scene: 'ONE' }).reviewCoreClear).toBe(false);
    expect(ask({ text: `${text} judge/TWO-SCENE`, class: 'edge', scene: 'ONE' }).reviewCoreClear).toBe(false);
    expect(ask({ text: '새 기능 미완: not wired', class: 'edge', scene: 'ONE' }).reviewCoreClear).toBe(false);
    expect(ask({ text, class: 'edge', scene: 'ONE', category: 'auth' }).reviewCoreClear).toBe(false);
    expect(ask({ text, class: 'edge', scene: 'ONE' }, 'TWO', [{ ...cells[0]!, evidence: '#99' }, cells[1]!]).reviewCoreClear).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
