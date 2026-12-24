// JUDGE-SIGN-BEFORE-STALE-REJUDGE (12-21 19:33 KST tick: collect over budget → 197 carried PR facts → every refusal on the same key
// re-judged first as «changed» · freshFacts 585 s · 138 «틱 서명 예산 소진» incl. 51 signable · signed 0). A refusal whose key did
// not move and whose facts are only carried is still judged (#47156) — after the cells whose inputs really moved.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runTick, type ButlerPorts, type ButlerView } from './body.js';
import type { CellIn, PrFacts } from './done-when.js';
import { fileMemory } from './memory.js';
import type { GoalContract } from '../kit/goal-contract/index.js';
import type { SimSummaryIn } from '../kit/requirement-judge/sim-evidence.js';
import { lintAgentDir } from '../loop-agent/v3/agent-yaml.js';
import { withPolicies } from '../loop-agent/policy-context.js';
import { quotingReader } from '../ux-sim/sim-world/judge/SCENE-READ-WHERE-IT-STANDS.js';

const REPO = resolve(import.meta.dir, '../..');
const originalEnv = { ...process.env };
afterEach(() => { process.env = { ...originalEnv }; });
const SCENE = 'GOAL-JUDGE-SIGN-BUDGET-REFUSAL-CACHE-PROOF'; // an existing supervisors scene module (the receipt names it)
const T0 = Date.parse('2026-12-21T10:14:00.000Z');
const READ_MS = 15_000; const REFUSED = 30; const NEW = 3;
const head = (pr: number): string => (pr.toString(16).padStart(8, '0') + 'c0ffee').repeat(4).slice(0, 40);
const proof = { kind: 'sim', ref: `supervisors/${SCENE}`, status: 'exists' } as const;
/** One contract per cell: a row three cells share is not signed. */
const contractFor = (pr: number): GoalContract => ({
  contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: 'c', security4: 'none', proof }], edges: [{ id: 'E1', case: `e (PR ${pr})`, expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: `u (PR ${pr})`, proof }],
});
const passRow = (engine: 'legacy' | 'graph', seed: number) => ({ world: 'supervisors', scenario: SCENE, engine, seed, expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 });
const receipt = (pr: number): SimSummaryIn[] => [1, 2, 3, 4, 5].map(seed =>
  ({ runId: `${pr}-${head(pr).slice(0, 12)}-s${seed}-${SCENE}`, summary: { scenarios: [passRow('legacy', seed), passRow('graph', seed)] } }) as unknown as SimSummaryIn);

test('carried facts on an unchanged refusal key are judged after the cells whose inputs moved — the signable ones sign first', async () => {
  const root = mkdtempSync(join(tmpdir(), 'judge-stale-'));
  try {
    const cells = new Map<string, CellIn>(); const facts = new Map<number, PrFacts>(); const disk: SimSummaryIn[] = [];
    const add = (id: string, pr: number, reviewCoreClear: boolean) => {
      const h = head(pr);
      cells.set(id, { id, title: id, status: 'yellow', owner: 'SIM-H-01', evidence: `#${pr} merged`, doneCriterion: 'the scene passes on the landed head',
        contract: contractFor(pr), updatedAt: new Date(T0).toISOString(), updatedBy: 'SIM-H-01' });
      facts.set(pr, { pr, merged: true, landedHead: h, files: ['src/judge-butler/body.ts'], securityFindings: [],
        binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear, securityClear: true,
        receipt: { head: h, dir: `PREGATE-GREEN/${pr}-${h.slice(0, 12)}-simhost`, focusedFiles: 1, focused: { pass: 9, fail: 0 }, grade: 'L2', focusedExit: 0, focusedList: ['src/judge-butler/body.ts'] } });
    };
    // the refused cells first in board order (the 19:33 shape: they ate the window), the signable ones last
    for (let r = 1; r <= REFUSED; r++) { add(`R-${String(r).padStart(3, '0')}`, 47000 + r, false); disk.push(...receipt(47000 + r)); }
    for (let n = 1; n <= NEW; n++) add(`N-${n}`, 47900 + n, true);
    let clock = T0; let nowMs = T0;
    const ports: ButlerPorts = {
      memory: fileMemory(root), merged: new Set(facts.keys()), clockMs: () => clock,
      sign(id, evidence, _expected, attribution) { const c = cells.get(id)!; cells.set(id, { ...c, status: 'green', evidence, updatedBy: attribution.decidedBy }); },
      readCell: id => cells.get(id) ?? null,
      freshFacts: c => { clock += READ_MS; return new Map([...facts].filter(([pr]) => (c.evidence ?? '').includes(`#${pr}`))); },
      decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
      judgeCriterion: async input => input.sceneReview ? quotingReader(input) : ({ trusted: true, policyVersion: 'sim', requirements: input.requirements.map(q => ({ id: q.id, classification: 'must' as const, fulfilled: true, evidenceIds: [input.evidence[0]!.id], reason: 'seeded' })) }),
      simSummaries: () => disk, prSimSummaries: () => [],
      simSourceAt: (_h, path) => readFileSync(join(REPO, path), 'utf8'),
      expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
    };
    const policies = lintAgentDir(join(REPO, 'graphs', 'loop-agents', 'judge-butler'), { triggersDir: join(REPO, 'graphs', 'triggers') }).compiled?.policies ?? {};
    const tick = (room: number | null) => {
      clock = nowMs; const deadline = room === null ? null : clock + room;
      const view: ButlerView = { now: new Date(nowMs), version: '0.4.23', build: 'b'.repeat(40), cells: [...cells.values()], prFacts: facts, holds: [], blocks: [], hands: [],
        signDeadlineMs: deadline, workDeadlineMs: deadline === null ? null : deadline + 60_000 };
      return withPolicies(policies, () => runTick(view, ports));
    };
    const t1 = await tick(null); // every cell judged: R refused (no core review) · N refused (no scene receipt yet)
    expect(t1.signed).toEqual([]);
    expect(t1.signRefused.length).toBe(REFUSED + NEW);
    // collect ran over budget: the R facts are only carried (same head) · the N receipts arrived
    for (let r = 1; r <= REFUSED; r++) { const f = facts.get(47000 + r)!; facts.set(47000 + r, { ...f, carried: true } as PrFacts); }
    for (let n = 1; n <= NEW; n++) disk.push(...receipt(47900 + n));
    nowMs += 20 * 60_000;
    const t2 = await tick(NEW * 2 * READ_MS + READ_MS); // room for the new judgments only
    expect(t2.signed.map(s => typeof s === 'string' ? s : (s as { cell: string }).cell).sort()).toEqual(['N-1', 'N-2', 'N-3']);
    expect(t2.notSigned.filter(x => x.why === '틱 서명 예산 소진 — 다음 틱').every(x => x.cell.startsWith('R-'))).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
