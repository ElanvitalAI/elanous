import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { lintBehavior, matchBehavior } from './behavior.js';
import { REPO_ROOT } from './policy.js';
import type { ElanSimTickRow } from './run.js';
import type { SceneExpect } from './scene.js';

const table = readFileSync(join(REPO_ROOT, 'graphs/loop-agents/guardian/behavior.yaml'), 'utf8');
const rows = lintBehavior(table, 'guardian');
const check = (row: string, events: ElanSimTickRow['events']) => matchBehavior(
  { tick: 1, kind: 'behavior', row } as SceneExpect, rows,
  { woke: true, events, resources: { brainCalls: 0, costUsd: 0 } } as ElanSimTickRow, undefined,
);

describe('guardian behavior table refusal expectations', () => {
  test('the declared on-demand refusal requires a real refusal and no actions', () => {
    expect(rows.has('ondemand-covered-refuse')).toBe(true);
    const refusal = { tick: 1, kind: 'refused' as const, row: 'ondemand-covered', detail: 'covered by spot' };
    expect(check('ondemand-covered-refuse', [refusal]).pass).toBe(true);
    expect(check('ondemand-covered-refuse', []).pass).toBe(false);
    expect(check('ondemand-covered-refuse', [refusal, { tick: 1, kind: 'acted', row: 'scale', detail: 'started' }]).pass).toBe(false);
  });
  test('budget-over requires an OP card and no actions', () => {
    expect(rows.has('budget-over-card')).toBe(true);
    const refusal = { tick: 1, kind: 'refused' as const, row: 'budget-over', detail: 'over budget' };
    const card = { tick: 1, kind: 'card' as const, row: 'budget-over', to: 'OP', detail: 'over budget' };
    expect(check('budget-over-card', [refusal, card]).pass).toBe(true);
    expect(check('budget-over-card', [refusal]).pass).toBe(false);
    expect(check('budget-over-card', [refusal, { ...card, to: 'OTHER' }]).pass).toBe(false);
  });
  test('unknown rows and malformed expectations never pass', () => {
    expect(check('unknown-row', []).pass).toBe(false);
    expect(() => lintBehavior(table.replace('expect: { acts: [] }', 'expect: { acts: [], typo: true }'), 'guardian')).toThrow();
  });
});
