import { expect, test } from 'bun:test';
import { assessSimEvidence, type SimSummaryIn } from './sim-evidence.js';
import type { SimWorldVerdictRecord } from '../../ux-sim/sim-world/types.js';

const head = 'b'.repeat(40);
const base: SimWorldVerdictRecord = { world: 'supervisors', scenario: 'PROOF', engine: 'legacy', seed: 1,
  expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null, observedReason: null };
const check = (row: Partial<SimWorldVerdictRecord>, criterion = 'The brain answers on this body') => {
  const summaries: SimSummaryIn[] = [1, 2, 3, 4, 5].map(seed => ({ runId: `1-${head.slice(0, 12)}-s${seed}`, summary: {
    scenarios: (['legacy', 'graph'] as const).map(engine => ({ ...base, ...row, seed, engine, dir: 'fixture', wallMs: 1 })),
  } }));
  return assessSimEvidence({ cellId: 'C', criterion, e4Line: null, prs: [{ pr: 1, head }], requiredScenes: ['supervisors/PROOF'] },
    { summaries, index: new Map([['PROOF', 'supervisors']]), sceneModule: () => null });
};
const scripted = { door: 'real', network: 'scripted', provider: 'scripted' } as const;
const real = { door: 'real', network: 'real', provider: 'real' } as const;
const completed = { status: 'completed', id: 'turn-1', provider: 'provider-1' } as const;

test('a completed real turn is named in the evidence, not merely declared', () => {
  const result = check({ brainPath: real, brainTurn: completed });
  expect(result.need).toBe('met');
  if (result.need === 'met') expect(result.rows.find(row => row.id === 'SIM-REAL-BRAIN-TURN')?.text)
    .toBe('{"scene":"PROOF","runId":"1-bbbbbbbbbbbb-s1","id":"turn-1","provider":"provider-1"}');
  expect(check({ brainPath: real }).need).toBe('missing');
  expect(check({ brainPath: real, brainTurn: { ...completed, id: ' ' } }).need).toBe('missing');
});

test('scripted and undeclared providers cannot prove the answer', () => {
  expect(check({ brainPath: scripted, brainTurn: completed }).need).toBe('missing');
  expect(check({ brainTurn: completed }).need).toBe('missing');
  expect(check({ brainPath: scripted, brainTurn: completed }, '두뇌가 이 몸에서 답한다').need).toBe('missing');
});

test('a timed-out real turn remains open with its reason', () => {
  const result = check({ brainPath: real, brainTurn: { status: 'timeout', reason: 'provider deadline' } });
  expect(result.need).toBe('missing');
  if (result.need === 'missing') expect(result.why).toContain('Real provider turn timed out: provider deadline');
});

test('an E4 line without a named scene and turn is not enough', () => {
  const result = assessSimEvidence({ cellId: 'C', criterion: 'The brain answers on this body', e4Line: 'E4 sim rc 0', prs: [] }, { summaries: [], index: new Map() });
  expect(result.need).toBe('missing');
});
