import { describe, expect, test } from 'bun:test';
import type { ChecklistItem } from '../../release-loop/checklist.js';
import { loadRefillPolicy, skipReason } from './index.js';

const policy = loadRefillPolicy();
const empty = new Set<string>();
const exclusions = { mainLog: '', openPrCells: empty, conductorLive: empty, recentlyInjected: empty };
const cell = (body: string): ChecklistItem => ({
  id: 'DESIGN-REFERENCE-TEST', title: 'Implement design', body,
  status: 'yellow', priority: 'P1', doneCriterion: 'Implement the design',
} as ChecklistItem);

const reason = (body: string) => skipReason(cell(body), empty, exclusions, policy);

describe('supply refill design references', () => {
  test('admits an otherwise eligible cell referring to Figma or 피그마', () => {
    expect(reason('Follow the Figma mockup xq2JyLt9')).toBeNull();
    expect(reason('피그마 시안을 구현한다')).toBeNull();
  });

  test('still excludes cells requiring human approval or login', () => {
    expect(reason('Figma 시안은 사람 승인 후 적용')).toBe('human');
    expect(reason('Figma requires login')).toBe('human');
  });
});
