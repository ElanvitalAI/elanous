import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizePriorFindings } from '../../../agent-substrate/review-intent.js';
import { assessDeltaReview, deltaReviewIntent } from '../../../agent-substrate/self-review-cli.js';
import { runSimWorldPackInProcess } from '../kernel.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

const PACK_ROOT = join(import.meta.dir, '..', '..', 'worlds');
const EXPECT_FILE = join(PACK_ROOT, 'expect', 'supervisors', 'review-delta-nested-prior-findings.json');
const base = (mustFix: string[]) => ({ file: 'r.json', headCommit: 'b'.repeat(40), mustFix, reviewInputChars: 10, reviewDurationMs: 10, result: {} });
const review = (requirements: string[]) => ({ verdict: 'fail' as const, reviewed: true, mustFix: [], shouldFix: [], requirements });

describe('REVIEW-DELTA-NESTED-PRIOR-FINDINGS', () => {
  test('nested and duplicate prior findings collapse to one id per claim', () => {
    expect(normalizePriorFindings([
      '앞 지적(직전 head must #1): 앞 지적(직전 head must #3): A 결함 — 근거: r1 — 근거: r2',
      '앞 지적(직전 head must #2): B 결함 — 근거: r3',
      '앞 지적(직전 head must #1):   A   결함 — 근거: r4',
      'B 결함',
    ])).toEqual(['A 결함', 'B 결함']);
  });

  test('un-nested distinct findings stay byte-identical (dash text inside a plain finding is kept)', () => {
    const plain = ['X — 근거: 원문 일부', 'Y 결함'];
    expect(normalizePriorFindings(plain)).toEqual(plain);
  });

  test('delta re-review over nested priors is assessed instead of delta-assessment-incomplete', () => {
    const prior = base([
      '앞 지적(직전 head must #1): 앞 지적(직전 head must #3): A 결함 — 근거: r1 — 근거: r2',
      '앞 지적(직전 head must #2): B 결함 — 근거: r3',
      '앞 지적(직전 head must #1): A 결함 — 근거: r4',
    ]);
    const intent = deltaReviewIntent(prior, true);
    expect(intent).toContain('앞 지적(직전 head must #1): A 결함\n앞 지적(직전 head must #2): B 결함');
    expect(intent).not.toContain('앞 지적(직전 head must #3)');
    const assessed = assessDeltaReview(review(['DELTA-FINDING 1: OPEN | 여전히 없음', 'DELTA-FINDING 2: FIXED']), prior, true);
    expect(assessed).toMatchObject({ valid: true, mustFix: ['앞 지적(직전 head must #1): A 결함 — 근거: 여전히 없음'],
      deltaFindings: [{ finding: 'A 결함', status: 'open' }, { finding: 'B 결함', status: 'fixed' }] });
  });

  test('plain priors keep main results (E1)', () => {
    const prior = base(['X 결함', 'Y 결함']);
    expect(assessDeltaReview(review(['DELTA-FINDING 1: FIXED', 'DELTA-FINDING 2: OPEN | z']), prior, true))
      .toMatchObject({ valid: true, mustFix: ['앞 지적(직전 head must #2): Y 결함 — 근거: z'] });
    expect(assessDeltaReview(review(['DELTA-FINDING 1: FIXED']), prior, true)).toEqual({ valid: false, reason: 'delta-assessment-incomplete', deltaAssessmentInvalid: [] });
  });

  test('scene passes across seeds and both engines', async () => {
    const runRoot = mkdtempSync(join(tmpdir(), 'review-delta-nested-sim-'));
    temps.push(runRoot);
    for (const seed of [1, 2, 3]) { // 출처: goal CONTRACT proof_budget.seeds
      const out = await runSimWorldPackInProcess({
        world: 'supervisors', packRoot: PACK_ROOT, only: 'REVIEW-DELTA-NESTED-PRIOR-FINDINGS', seed, engine: 'both',
        expectFile: EXPECT_FILE, expectBaseFile: null, runDir: join(runRoot, `s${seed}`),
      });
      expect(out.rows.map(r => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
    }
  });

  test('scene is registered green in its shard pack and expect manifest', () => {
    expect(readFileSync(join(PACK_ROOT, 'packs', 'supervisors', 'review-delta-nested-prior-findings.yaml'), 'utf8')).toContain('REVIEW-DELTA-NESTED-PRIOR-FINDINGS');
    const manifest = JSON.parse(readFileSync(EXPECT_FILE, 'utf8')) as { entries: Record<string, { expect: string }> };
    expect(manifest.entries['supervisors/REVIEW-DELTA-NESTED-PRIOR-FINDINGS']?.expect).toBe('green');
  });
});
