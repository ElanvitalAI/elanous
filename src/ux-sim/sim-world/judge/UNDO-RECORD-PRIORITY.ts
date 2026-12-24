import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import type { SimSummaryIn } from '../../../kit/requirement-judge/sim-evidence.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { quotingReader } from './SCENE-READ-WHERE-IT-STANDS.js';
import { sceneCheckLines } from '../../../kit/requirement-judge/scene-check-line.js';

const SCENE = 'GOAL-JUDGE-SIGN-BUDGET-REFUSAL-CACHE-PROOF';
const T0 = Date.parse('2026-12-21T10:14:00.000Z');
const READ_MS = 15_000, REFUSED = 3, NEW = 1; // source: #54762
const head = (pr: number): string => (pr.toString(16).padStart(8, '0') + 'c0ffee').repeat(4).slice(0, 40); // source: #54762
const proof = { kind: 'sim', ref: `supervisors/${SCENE}`, status: 'exists' } as const;
const contractFor = (pr: number): GoalContract => ({
  contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: 'c', security4: 'none', proof }], edges: [{ id: 'E1', case: `e (PR ${pr})`, expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: `u (PR ${pr})`, proof }],
});
const receipt = (pr: number): SimSummaryIn[] => [1, 2, 3, 4, 5].map(seed => ({
  runId: `${pr}-${head(pr).slice(0, 12)}-s${seed}-${SCENE}`, // source: #54762
  summary: { scenarios: ['legacy', 'graph'].map(engine => ({ world: 'supervisors', scenario: SCENE, engine, seed,
    expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 })) },
}) as unknown as SimSummaryIn);

/** A late receipt moves ahead of unchanged carried refusals, even when each has a different decision shard. */
export async function priorityRound(root: string): Promise<{ firstSigned: number; secondSigned: string[]; staleDeferred: boolean }> {
  const cells = new Map<string, CellIn>(), facts = new Map<number, PrFacts>(), disk: SimSummaryIn[] = [];
  const add = (id: string, pr: number, reviewCoreClear: boolean) => {
    const h = head(pr);
    cells.set(id, { id, title: id, status: 'yellow', owner: 'SIM-H-01', evidence: `#${pr} merged`, doneCriterion: 'the scene passes on the landed head',
      contract: contractFor(pr), updatedAt: new Date(T0).toISOString(), updatedBy: 'SIM-H-01' });
    facts.set(pr, { pr, merged: true, landedHead: h, files: ['src/judge-butler/body.ts'], securityFindings: [],
      binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear, securityClear: true,
      receipt: { head: h, dir: `PREGATE-GREEN/${pr}-${h.slice(0, 12)}-simhost`, focusedFiles: 1, focused: { pass: 9, fail: 0 }, grade: 'L2', focusedExit: 0, focusedList: ['src/judge-butler/body.ts'] } }); // source: #54762
  };
  for (let r = 1; r <= REFUSED; r++) { add(`R-${String(r).padStart(3, '0')}`, 47000 + r, false); disk.push(...receipt(47000 + r)); } // source: #54762
  for (let n = 1; n <= NEW; n++) add(`N-${n}`, 47900 + n, true);
  let clock = T0, nowMs = T0;
  const ports: ButlerPorts = {
    memory: fileMemory(root), merged: new Set(facts.keys()), clockMs: () => clock,
    stageInputs: () => ({ waitingCells: 40, evidenceBacklog: 0, cacheHitRatio: null, availableBodies: 0, busyBodies: 0, costLastHour: null }), // source: #54762
    sign(id, evidence, _expected, attribution) { const c = cells.get(id)!; cells.set(id, { ...c, status: 'green', evidence, updatedBy: attribution.decidedBy }); },
    readCell: id => cells.get(id) ?? null,
    freshFacts: c => { clock += READ_MS; return new Map([...facts].filter(([pr]) => (c.evidence ?? '').includes(`#${pr}`))); },
    decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
    judgeCriterion: async input => input.sceneReview ? { ...(await quotingReader(input)), requirements: input.requirements.map(q => ({ id: q.id, classification: 'must' as const, fulfilled: true, evidenceIds: ['SCENE'], reason: [...sceneCheckLines(input.evidence[0]!.text, '', '', 0, () => null)][0] ?? '' })) } : ({ trusted: true, policyVersion: 'sim', requirements: input.requirements.map(q => ({ id: q.id, classification: 'must' as const, fulfilled: true, evidenceIds: [input.evidence[0]!.id], reason: 'seeded' })) }),
    simSummaries: () => disk, prSimSummaries: () => [], simSourceAt: (_h, path) => readFileSync(join(process.cwd(), path), 'utf8'),
    expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
  };
  const policies = lintAgentDir(join(process.cwd(), 'graphs', 'loop-agents', 'judge-butler'), { triggersDir: join(process.cwd(), 'graphs', 'triggers') }).compiled?.policies ?? {};
  const tick = (room: number | null) => {
    clock = nowMs; const deadline = room === null ? null : clock + room;
    const view: ButlerView = { now: new Date(nowMs), version: '0.4.23', build: 'b'.repeat(40), cells: [...cells.values()], prFacts: facts, holds: [], blocks: [], hands: [],
      signDeadlineMs: deadline, workDeadlineMs: deadline === null ? null : deadline + 60_000 }; // source: #54762
    return withPolicies(policies, () => runTick(view, ports));
  };
  const first = await tick(null);
  for (let r = 1; r <= REFUSED; r++) { const f = facts.get(47000 + r)!; facts.set(47000 + r, { ...f, carried: true } as PrFacts); }
  for (let n = 1; n <= NEW; n++) disk.push(...receipt(47900 + n));
  nowMs += 20 * 60_000; // source: #54762
  const second = await tick(NEW * 2 * READ_MS + READ_MS); // source: #54762
  return { firstSigned: first.signed.length, secondSigned: second.signed.map(s => typeof s === 'string' ? s : (s as { cell: string }).cell).sort(),
    staleDeferred: second.notSigned.filter(x => x.why === '틱 서명 예산 소진 — 다음 틱').every(x => x.cell.startsWith('R-')) };
}
