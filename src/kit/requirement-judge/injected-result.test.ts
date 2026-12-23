// JUDGE-RULE-NO-INJECTED-RESULT — detector over scene source text (expectations are independent literals).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runTick, type ButlerPorts } from '../../judge-butler/body.js';
import { fileMemory } from '../../judge-butler/memory.js';
import type { CellIn, PrFacts } from '../../judge-butler/done-when.js';
import { EMPTY_INJECTED_RESULT_POLICY, injectedResultHits, injectedResultWhy, loadInjectedResultPolicy } from './injected-result.js';
import { assessSimEvidence, loadSimEvidencePolicy, simSceneIndex, type SimSummaryIn } from './sim-evidence.js';
import { SceneHeadUnavailable } from './sim-evidence-scenes.js';

const p = { kpiTokens: ['greens', 'greensLastHour'], maxHits: 2 }; // 출처: #45768 fixture supplies three hits and expects the first two.

test('a later unavailable head is unmeasured, not absent', () => {
  const a = 'a'.repeat(40), b = 'b'.repeat(40);
  const result = assessSimEvidence({ cellId: 'C', criterion: '', e4Line: null,
    prs: [{ pr: 7, head: a }, { pr: 8, head: b }], requiredScenes: ['judge/JUDGE-EVIDENCE-CMD-MISSING-GATE'] },
    { summaries: [], index: simSceneIndex(), sourceAt: (head) => {
      if (head === b) throw new SceneHeadUnavailable(head, 8, 'read failed');
      return null;
    } });
  expect(result.need).toBe('missing');
  if (result.need !== 'missing') throw new Error('expected missing');
  expect(result.infra?.scenes).toEqual(['JUDGE-EVIDENCE-CMD-MISSING-GATE']);
  expect(result.supplyScenes).toBeUndefined();
}, 60_000);

test('an absent scene does not suppress the runnable scene', () => {
  const head = 'a'.repeat(40);
  const missing = 'judge/JUDGE-EVIDENCE-CMD-MISSING-GATE';
  const runnable = 'supervisors/SMART-RECEIPT-GAPS-E4';
  const result = assessSimEvidence({ cellId: 'C', criterion: '', e4Line: null,
    prs: [{ pr: 7, head }], requiredScenes: [missing, runnable] },
    { summaries: [], index: simSceneIndex(), sourceAt: (_head, path) => path.includes('judge-evidence-cmd-missing-gate') ? null : 'export const value = 1;' });
  expect(result.need).toBe('missing');
  if (result.need !== 'missing') throw new Error('expected missing');
  expect(result.supplyScenes).toEqual([missing]);
  expect(result.runs?.scenes).toEqual([{ world: 'supervisors', scene: 'SMART-RECEIPT-GAPS-E4' }]);
}, 60_000);

test('butler runs the available scene while another awaits supply', async () => {
  const head = 'a'.repeat(40);
  const cell: CellIn & { status: string; evidence: string } = { id: 'MIXED-SCENES', title: 'MIXED-SCENES',
    doneCriterion: 'JUDGE-EVIDENCE-CMD-MISSING-GATE SMART-RECEIPT-GAPS-E4 sim green', status: 'yellow', owner: 'TC', evidence: '#42529 merged',
    updatedAt: '2026-12-04T00:00:00.000Z', updatedBy: 'TC' };
  const fact = { pr: 42529, merged: true, landedHead: head, files: ['src/x.ts'], securityFindings: [],
    receipt: { head, dir: '/r', focusedFiles: 1, focused: { pass: 3, fail: 0 }, grade: 'L2', focusedExit: 0 },
    binding: { declared: [cell.id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] } } as PrFacts;
  const facts = new Map([[42529, fact]]);
  const calls: string[] = [];
  const ports = { memory: fileMemory(mkdtempSync(join(tmpdir(), 'mixed-scenes-'))), merged: new Set([42529]),
    sign: () => { throw new Error('must not sign'); }, readCell: () => ({ ...cell }), freshFacts: () => facts,
    simSourceAt: (_head: string, path: string) => path.includes('judge-evidence-cmd-missing-gate') ? null : 'export const value = 1;',
    stageInputs: () => ({ evidenceBacklog: 0, cacheHitRatio: null, availableBodies: 1, busyBodies: 0, costLastHour: null }),
    simSummaries: () => [], runSimScene: (world: string, scene: string) => { calls.push(`${world}/${scene}`); return { rc: 0, out: 'ok' }; },
    expireHolds: () => [], answerHand: () => null, escalateHand: () => null, post: () => null } as unknown as ButlerPorts;
  const result = await runTick({ now: new Date(Date.UTC(2026, 11, 4)), version: '0.4.6', build: 'e'.repeat(40),
    cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [] }, ports, { signOnly: cell.id });
  expect(calls).toEqual(['supervisors/SMART-RECEIPT-GAPS-E4']);
  expect(result.signed).toEqual([]);
}, 60_000);

test('same head read separately for each PR cannot hide an unavailable read', () => {
  const head = 'a'.repeat(40);
  const reads: number[] = [];
  const result = assessSimEvidence({ cellId: 'C', criterion: '', e4Line: null,
    prs: [{ pr: 7, head }, { pr: 8, head }], requiredScenes: ['judge/JUDGE-EVIDENCE-CMD-MISSING-GATE'] },
    { summaries: [], index: simSceneIndex(), sourceAt: (_head, _path, pr) => {
      reads.push(pr);
      if (pr === 8) throw new SceneHeadUnavailable(head, pr, 'read failed');
      return null;
    } });
  expect(reads).toEqual([7, 8]);
  expect(result.need).toBe('missing');
  if (result.need !== 'missing') throw new Error('expected missing');
  expect(result.infra?.scenes).toEqual(['JUDGE-EVIDENCE-CMD-MISSING-GATE']);
  expect(result.why).toContain('not measured');
  expect(result.supplyScenes).toBeUndefined();
}, 60_000);

test('butler retries an infrastructure scene while another awaits supply', async () => {
  const head = 'a'.repeat(40);
  const cell: CellIn & { status: string; evidence: string } = { id: 'MIXED-INFRA', title: 'MIXED-INFRA',
    doneCriterion: 'JUDGE-EVIDENCE-CMD-MISSING-GATE SMART-RECEIPT-GAPS-E4 sim green', status: 'yellow', owner: 'TC', evidence: '#42529 merged',
    updatedAt: '2026-12-04T00:00:00.000Z', updatedBy: 'TC' };
  const fact = { pr: 42529, merged: true, landedHead: head, files: ['src/x.ts'], securityFindings: [],
    receipt: { head, dir: '/r', focusedFiles: 1, focused: { pass: 3, fail: 0 }, grade: 'L2', focusedExit: 0 },
    binding: { declared: [cell.id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] } } as PrFacts;
  const facts = new Map([[42529, fact]]);
  const calls: string[] = [];
  const summaries = [{ runId: `42529-${head.slice(0, 12)}-s1-SMART-RECEIPT-GAPS-E4`, summary: { scenarios: [
    { world: 'supervisors', scenario: 'SMART-RECEIPT-GAPS-E4', engine: 'legacy', seed: 1, expected: 'green', actual: 'infra-error', verdict: 'infra-error', diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 },
  ] } }] as SimSummaryIn[];
  const ports = { memory: fileMemory(mkdtempSync(join(tmpdir(), 'mixed-infra-'))), merged: new Set([42529]),
    sign: () => { throw new Error('must not sign'); }, readCell: () => ({ ...cell }), freshFacts: () => facts,
    simSourceAt: (_head: string, path: string) => path.includes('judge-evidence-cmd-missing-gate') ? null : 'export const value = 1;',
    stageInputs: () => ({ evidenceBacklog: 0, cacheHitRatio: null, availableBodies: 1, busyBodies: 0, costLastHour: null }),
    simSummaries: () => summaries, runSimScene: (world: string, scene: string) => { calls.push(`${world}/${scene}`); return { rc: 0, out: 'ok' }; },
    expireHolds: () => [], answerHand: () => null, escalateHand: () => null, post: () => null } as unknown as ButlerPorts;
  const result = await runTick({ now: new Date(Date.UTC(2026, 11, 4)), version: '0.4.6', build: 'e'.repeat(40),
    cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [] }, ports, { signOnly: cell.id });
  expect(calls).toEqual(['supervisors/SMART-RECEIPT-GAPS-E4']);
  expect(result.signed).toEqual([]);
}, 60_000);

describe('injectedResultHits', () => {
  test('a re-assignment of a KPI token to a number inside a fake door is a hit', () => {
    expect(injectedResultHits('let greens = 3;\nconst d = { lift: () => { greens = 11; return true; } };', p))
      .toEqual([{ line: 2, token: 'greens', text: 'const d = { lift: () => { greens = 11; return true; } };' }]);
  });
  test('member paths and compound assignment are hits', () => {
    expect(injectedResultHits('tick.kpi.greensLastHour = 12;\ngreens += 8;', p).map(h => [h.line, h.token])).toEqual([[1, 'greensLastHour'], [2, 'greens']]);
  });
  test('declarations · comparisons · computed values · strings · comments are not', () => {
    const src = ['let greens = 3;', 'const greensLastHour = 0;', 'if (greens === 11) x();', 'greens = cells.filter(c => c.ok).length;',
      "const t = 'greens = 11';", '// greens = 11', 'myGreens = 11;', 'greens => 11;'].join('\n');
    expect(injectedResultHits(src, p)).toEqual([]);
  });
  test('no tokens → no hits', () => {
    expect(injectedResultHits('greens = 11;', EMPTY_INJECTED_RESULT_POLICY)).toEqual([]);
  });
  test('the why line names scene · file:line · capped at max_hits', () => {
    const hits = injectedResultHits('greens = 1;\ngreens = 2;\ngreens = 3;', p);
    expect(injectedResultWhy('S', 'a.ts', hits, p)).toBe('Scene S injects its measured KPI through a fake brain or port (JUDGE-RULE-NO-INJECTED-RESULT). Compute the KPI from scene inputs: a.ts:1 assigns greens · a.ts:2 assigns greens');
    expect(injectedResultWhy('S', 'a.ts', [], p)).toBe(null);
  });
  test('judging.yaml carries the rule', () => {
    const live = loadInjectedResultPolicy();
    expect(live.kpiTokens).toContain('greens');
    expect(live.maxHits).toBe(3);
  });
});

// r1 core 1: only a literal constant is an injection — a computed right-hand side is the scene measuring.
test('JUDGE-RULE-NO-INJECTED-RESULT r1: a computed KPI is not a hit; the literal alone on the right-hand side is', () => {
  const computed = ['greens = 2 * inputs.length;', 'greens = 10 + inputs.length;', 'greens = n - 1;', 'greensLastHour = 3 * rows.filter(r => r.ok).length;',
    'greens = 11 ? a : b;', 'greens = 1e3 * rate;'].join('\n');
  expect(injectedResultHits(computed, p)).toEqual([]);
  const literal = ['greens = 11;', 'greens = -3', 'o.greensLastHour = 0x0b;', 'greens = 11, other = 2;', 'f(greens = 7);', 'greens = 1_000;'].join('\n');
  expect(injectedResultHits(literal, p).map(h => h.line)).toEqual([1, 2, 3, 4, 5, 6]);
});

// r1 core 2: comments mid-line and across lines are not code; code after a comment, and inside a template `${}`, still is.
test('JUDGE-RULE-NO-INJECTED-RESULT r1: block comments mid-line or over many lines are not code; code beside them still is', () => {
  const comments = ['foo(); /* greens = 11 */', '/*', ' greens = 11;', '*/ bar();', 'const t = `greens = 11`;', 'const r = /greens = 11/;',
    'x(); // greens = 11'].join('\n');
  expect(injectedResultHits(comments, p)).toEqual([]);
  const code = ['/* note */ greens = 11;', 'const s = "/*"; greens = 12;', 'const t = `${greens = 13}`;', 'const r = /"/; greens = 14;',
    '/* a\n b */ greens = 15;'].join('\n');
  // r2: a `/` after an identifier · number · `)` · `]` · postfix ++/-- divides — the KPI assignment between two divisions is code
  const division = ['x++ / 2; greens = 11; y / 3;', 'a = b / c; greens = 12; d / e;', '(a) / 2; greens = 13; b / 4;', 'v[0] / 2; greens = 14; w / 5;',
    'n-- / 2; greens = 15; m / 6;', 'return /"/.test(s) && (greens = 16);'].join('\n');
  expect(injectedResultHits(division, p).map(h => h.line)).toEqual([1, 2, 3, 4, 5, 6]);
  expect(injectedResultHits(code, p).map(h => [h.line, h.text])).toEqual([
    [1, '/* note */ greens = 11;'], [2, 'const s = "/*"; greens = 12;'], [3, 'const t = `${greens = 13}`;'], [4, 'const r = /"/; greens = 14;'], [6, 'b */ greens = 15;'],
  ]);
});

// r1 core 3 (and cores 1·2 through the real gate): a registered scene with full green receipts is judged by the module blob at the
// PR head its receipts are bound to — never the judge's checkout.
test('JUDGE-RULE-NO-INJECTED-RESULT r1: the gate reads the scene source at the receipt head, not the checkout', () => {
  const policy = loadSimEvidencePolicy();
  const index = simSceneIndex();
  const COMPUTING = { world: 'judge', scene: 'JUDGE-EVIDENCE-CMD-MISSING-GATE', module: 'src/ux-sim/sim-world/judge/judge-evidence-cmd-missing-gate.ts' };
  const INJECTING = { world: 'supervisors', scene: 'GOAL-ELAN-GAP-JUDGE-BUTLER-34A0288CCDC72B03-PROOF', module: 'src/ux-sim/sim-world/supervisors/goal-elan-gap-judge-butler-34a0288ccdc72b03-proof.ts' };
  const repo = resolve(import.meta.dir, '../../..');
  expect(index.get(COMPUTING.scene)).toBe(COMPUTING.world);
  expect(index.get(INJECTING.scene)).toBe(INJECTING.world);
  expect(injectedResultHits(readFileSync(resolve(repo, COMPUTING.module), 'utf8'))).toEqual([]); // checkout computes
  expect(injectedResultHits(readFileSync(resolve(repo, INJECTING.module), 'utf8'))).not.toEqual([]); // checkout injects
  const receipts = (pr: number, head: string, world: string, scene: string): SimSummaryIn[] => Array.from({ length: policy.minSeeds }, (_, i) => i + 1).map(seed => ({
    runId: `${pr}-${head.slice(0, 12)}-s${seed}-${scene}`,
    summary: { scenarios: policy.engines.map(engine => ({ world, scenario: scene, engine, seed, expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 })) },
  })) as never;
  const sources: Record<string, string> = {
    ['a'.repeat(40)]: 'let greens = 0;\nconst door = { lift: () => { greens = 2 * inputs.length; return true; } };',
    ['b'.repeat(40)]: 'let greens = 0;\nconst door = { lift: () => { greens = 11; return true; } };',
    ['c'.repeat(40)]: 'let greens = 0;\nfoo(); /* greens = 11 */\n/*\n greens = 11;\n*/\ngreens = rows.length;',
  };
  const reads: string[] = [];
  const sourceAt = (head: string, path: string, pr: number) => { reads.push(`${pr}@${head.slice(0, 12)}:${path}`); return sources[head] ?? null; };
  const judge = (ref: { world: string; scene: string }, head: string) => assessSimEvidence(
    { cellId: 'C', criterion: '', e4Line: null, prs: [{ pr: 7, head, scenes: [ref.scene] }], requiredScenes: [`${ref.world}/${ref.scene}`] },
    { summaries: receipts(7, head, ref.world, ref.scene), index, policy, sourceAt });
  // head computes / comments only → met, though the checkout INJECTS (the reverse of r1's case)
  expect(judge(INJECTING, 'a'.repeat(40)).need).toBe('met');
  expect(judge(INJECTING, 'c'.repeat(40)).need).toBe('met');
  // head injects → refused naming file:line, though the checkout COMPUTES
  const refused = judge(COMPUTING, 'b'.repeat(40));
  expect(refused.need).toBe('missing');
  expect(refused.need === 'missing' && refused.why).toContain(`${COMPUTING.module}:2 assigns greens`);
  // a blob the reader cannot read is a refusal, never the checkout
  const unread = judge(COMPUTING, 'd'.repeat(40));
  expect(unread.need === 'missing' && unread.why).toContain('is missing at all cited PR heads');
  // r2: no reader port is a refusal too — the checkout (which computes) is never read
  const noPort = assessSimEvidence(
    { cellId: 'C', criterion: '', e4Line: null, prs: [{ pr: 7, head: 'a'.repeat(40), scenes: [COMPUTING.scene] }], requiredScenes: [`${COMPUTING.world}/${COMPUTING.scene}`] },
    { summaries: receipts(7, 'a'.repeat(40), COMPUTING.world, COMPUTING.scene), index, policy });
  expect(noPort.need === 'missing' && noPort.why).toContain('has no source reader');
  expect(reads).toContain(`7@${'b'.repeat(12)}:${COMPUTING.module}`);
}, 60_000); // 출처: #45768 pregate 12-15 — simSceneIndex() loads every world pack: 3.2 s on the HQ, 5.5 s on minim5 under load (bun default 5 s)
