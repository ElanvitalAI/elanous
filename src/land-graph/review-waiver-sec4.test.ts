// DELEGATION-SEC4-EDGE: the security-4 guard of the review-waiver delegation — shipped policy contract ⊕ the pure judgement ⊕ the
// independent check's rule fallback. The end-to-end scenes live in src/ux-sim/sim-world/judge/review-waiver-sec4-edge.ts.
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_LLM } from '../kit/resource-facts/defaults.js';
import { HOLD_TEXT, policyText } from '../ux-sim/sim-world/judge/review-waiver-collect-prefilter.js';
import { SEC4_RULE_TEXT } from '../ux-sim/sim-world/judge/review-waiver-sec4-edge.js';
import { judgeWaiver, loadReviewWaiverPolicy, modelFamily, parseReviewWaiverPolicy, REVIEW_WAIVER_SEC4_CHECK_GRAPH, runSec4Check, sec4AlwaysCrown,
  type Sec4Check, type WaiverFacts } from './review-waiver.js';
import { parseReviewHoldPolicy } from './review-hold.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'rw-sec4-')); dirs.push(d); return d; };

const NOW = new Date('2026-12-06T06:40:00Z');
const H1 = 'a'.repeat(40);
const POLICY = parseReviewWaiverPolicy(`${policyText('2027-01-05T00:00:00+09:00')}${SEC4_RULE_TEXT}`);
const RULE = POLICY.security4Rule!;
const EDGE: Sec4Check = { verdict: 'edge', why: '1 findings edge', reviewerFamily: 'codex', route: 'claude-acp', model: 'claude/opus', family: 'claude', findings: [{ cls: 'edge', reason: 'r' }], at: NOW.toISOString() };
const base: WaiverFacts = {
  pr: 1, head: H1, failHead: H1, reviewed: 'same-head', pregate: { status: 'GREEN', head: H1, carried: false },
  review: { securityFindings: [], mustFix: ['Windows grace'], reviewer: 'gpt-6.1-terra', failAt: '2026-12-06T05:20:00Z' },
  securityPathContact: true, rationale: { at: '2026-12-06T05:40:00Z', author: 'claude-op', text: '[review-over-strict]\n1. [over-strict] robustness only' },
  sec4: { alwaysCrown: [] },
};

describe('DELEGATION-SEC4-EDGE', () => {
  test('the shipped policy enables the guard · brains are real routes of another family · the check graph exists · HOLD still parses', () => {
    const p = loadReviewWaiverPolicy();
    const r = p.security4Rule!;
    expect(r.enabled).toBe(true);
    expect(r.alwaysCrownClasses).toEqual(expect.arrayContaining(['auth', 'secret']));
    expect(p.run.measureMinPerRun).toBeGreaterThan(0);
    for (const [fam, brain] of Object.entries(r.check.brainByReviewerFamily)) {
      const route = (DEFAULT_LLM.routes as Record<string, { provider: string; model: string }>)[brain];
      expect(route).toBeDefined();
      const answered = modelFamily(`${route!.provider === 'codex' ? 'openai-codex' : route!.provider}/${route!.model}`, r);
      expect(answered).not.toBe(fam);
      expect(r.check.forbiddenFamilies).not.toContain(answered);
    }
    expect(modelFamily('gpt-6.1-terra', r)).toBe('codex');
    expect(modelFamily('acp:claude/opus', r)).toBe('claude');
    expect(modelFamily('claude-acp', r)).toBe('claude');
    expect(existsSync(REVIEW_WAIVER_SEC4_CHECK_GRAPH)).toBe(true);
    // The waiver machinery and secret stores never take the delegation path.
    expect(sec4AlwaysCrown(['src/land-graph/review-waiver.ts', 'src/secret/vault.ts', 'src/shell-primitive/run.ts'], r)).toEqual(['secret:src/secret/vault.ts', 'waiver:src/land-graph/review-waiver.ts']);
    expect(sec4AlwaysCrown(['src/shell-primitive/terminate-tree.ts'], r)).toEqual([]);
    expect(() => parseReviewHoldPolicy(HOLD_TEXT, { delegationsText: `${policyText('2027-01-05T00:00:00+09:00')}${SEC4_RULE_TEXT}` })).not.toThrow();
  });

  test('judge: check first · edge → waive · doubt / always-crown / missing disposition → escalate (one card) · security finding → escalate', () => {
    expect(judgeWaiver(base, POLICY, NOW)).toEqual({ kind: 'check' });
    expect(judgeWaiver({ ...base, sec4: { alwaysCrown: [], check: EDGE } }, POLICY, NOW)).toMatchObject({ kind: 'waive' });
    expect(judgeWaiver({ ...base, sec4: { alwaysCrown: [], check: { ...EDGE, verdict: 'doubt', why: 'independent LLM unavailable' } } }, POLICY, NOW))
      .toMatchObject({ kind: 'escalate', reasons: ['Independent check: independent LLM unavailable'] });
    expect(judgeWaiver({ ...base, sec4: { alwaysCrown: ['secret:src/secret/vault.ts'] } }, POLICY, NOW)).toMatchObject({ kind: 'escalate' });
    expect(judgeWaiver({ ...base, rationale: { ...base.rationale!, text: '[review-over-strict] robustness only, no class tag' } }, POLICY, NOW)).toMatchObject({ kind: 'escalate' });
    expect(judgeWaiver({ ...base, review: { ...base.review!, securityFindings: ['x'] } }, POLICY, NOW)).toMatchObject({ kind: 'escalate' });
    // The waiver machinery is no security-4 path, yet it always needs the Crown (the guard applies without a contact).
    expect(judgeWaiver({ ...base, securityPathContact: false, sec4: { alwaysCrown: ['waiver:src/land-graph/review-waiver.ts'] } }, POLICY, NOW)).toMatchObject({ kind: 'escalate' });
    // Not a security-4 path → the guard does not apply (unchanged behaviour).
    expect(judgeWaiver({ ...base, securityPathContact: false }, POLICY, NOW)).toMatchObject({ kind: 'waive' });
    // A changed diff is repair (re-review), never a card.
    expect(judgeWaiver({ ...base, reviewed: 'changed' }, POLICY, NOW)).toMatchObject({ kind: 'repair' });
  });

  test('check rule fallback: no LLM · same family · forbidden family · a security verdict · count mismatch → doubt · other family all edge → edge', async () => {
    const i = { pr: 1, title: 't', files: ['src/shell-primitive/x.ts'], mustFix: ['a', 'b'], rationale: null, reviewer: 'gpt-6.1-terra' };
    const o = { root: tmp(), now: NOW };
    const llm = (model: string, verdicts: string) => () => async () => ({ model, text: JSON.stringify({ verdicts, reasons: 'one || two', outcome: verdicts === 'edge,edge' ? 'edge' : 'doubt' }) });
    expect((await runSec4Check(i, RULE, null, o)).verdict).toBe('doubt');
    expect((await runSec4Check(i, RULE, llm('openai-codex/gpt-6.1-terra', 'edge,edge'), o)).why).toContain("reviewer's own family");
    expect((await runSec4Check(i, RULE, llm('openrouter/z-ai/glm-5', 'edge,edge'), o)).why).toContain('forbidden family');
    expect((await runSec4Check(i, RULE, llm('claude/opus', 'edge,security'), o)).why).toContain('finding 2 classified security');
    expect((await runSec4Check(i, RULE, llm('claude/opus', 'edge'), o)).verdict).toBe('doubt');
    expect((await runSec4Check({ ...i, reviewer: 'mystery-model' }, RULE, llm('claude/opus', 'edge,edge'), o)).why).toContain('reviewer family unknown');
    // Verdicts and outcome that disagree are a doubt (the model's own outcome must say edge).
    const mixed = () => async () => ({ model: 'claude/opus', text: JSON.stringify({ verdicts: 'edge,edge', reasons: 'one || two', outcome: 'doubt' }) });
    expect((await runSec4Check(i, RULE, mixed, o)).verdict).toBe('doubt');
    const ok = await runSec4Check(i, RULE, llm('claude/opus', 'edge,edge'), o);
    expect(ok).toMatchObject({ verdict: 'edge', route: 'claude-acp', model: 'claude/opus', family: 'claude', reviewerFamily: 'codex' });
    expect(ok.findings.map(f => f.reason)).toEqual(['one', 'two']);
  });
});
