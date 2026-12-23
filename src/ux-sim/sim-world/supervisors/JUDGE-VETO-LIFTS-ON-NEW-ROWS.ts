import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runTick, type ButlerPorts, type ButlerView, type TickReport } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { parseGoalContract, type GoalContract } from '../../../kit/goal-contract/index.js';
import type { SimSummaryIn } from '../../../kit/requirement-judge/sim-evidence.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const SCENE = 'JUDGE-VETO-LIFTS-ON-NEW-ROWS';
const T0 = Date.parse('2026-12-22T06:00:00.000Z');
const head = (pr: number): string => (pr.toString(16).padStart(8, '0') + 'c0ffee').repeat(4).slice(0, 40);
const proof = { kind: 'sim', ref: `supervisors/${SCENE}`, status: 'exists' } as const;
const contractWith = (edge: string, event: string): GoalContract => {
  const parsed = parseGoalContract({
    contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
    core: [{ id: 'C1', claim: 'The run finishes', security4: 'none', proof }],
    edges: [{ id: 'E1', case: edge, expect: 'pinned', proof }],
    universe: [{ id: 'U1', universe: 'test', event, proof }],
  });
  if ('error' in parsed) throw new Error(parsed.error);
  return parsed.value;
};
const row = (engine: 'legacy' | 'graph', seed: number) => ({ world: 'supervisors', scenario: SCENE, engine, seed, expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 });
const receipts = (pr: number): SimSummaryIn[] => [1, 2, 3, 4, 5].map(seed =>
  ({ runId: `${pr}-${head(pr).slice(0, 12)}-s${seed}-${SCENE}`, summary: { scenarios: [row('legacy', seed), row('graph', seed)] } }) as unknown as SimSummaryIn);

export const simWorldScenarios: SimWorldScenario[] = [{
  id: SCENE, title: 'A cell that was set back is signed again only after its rows were written again',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'judge');
    mkdirSync(root, { recursive: true });
    const cells = new Map<string, CellIn>(); const facts = new Map<number, PrFacts>(); const disk: SimSummaryIn[] = [];
    const add = (id: string, edge: string, event: string): void => {
      const pr = 48_000 + cells.size; const h = head(pr);
      cells.set(id, { id, title: id, status: 'yellow', owner: 'SIM-H-01', evidence: `#${pr} merged`, doneCriterion: 'the scene passes on the landed head', contract: contractWith(edge, event),
        updatedAt: new Date(T0).toISOString(), updatedBy: 'SIM-H-01' });
      facts.set(pr, { pr, merged: true, landedHead: h, files: ['src/judge-butler/body.ts'], securityFindings: [],
        binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear: true, securityClear: true,
        receipt: { head: h, dir: `PREGATE-GREEN/${pr}-${h.slice(0, 12)}-simhost`, focusedFiles: 1, focused: { pass: 9, fail: 0 }, grade: 'L2', focusedExit: 0, focusedList: ['src/judge-butler/body.ts'] } });
      disk.push(...receipts(pr));
    };
    add('REWRITTEN', 'The old edge of the first cell', 'The old event of the first cell');
    add('AS-IT-WAS', 'The edge of the second cell', 'The event of the second cell');
    add('REWRITTEN-BEFORE', 'The edge of the third cell', 'The event of the third cell'); // its rows were written before it was signed

    let clock = T0; const rowsAt = new Map([['REWRITTEN-BEFORE', T0 - 60_000]]);
    const ports: ButlerPorts = {
      memory: fileMemory(root), merged: new Set(facts.keys()), clockMs: () => clock,
      sign(id, evidence, _expected, by) { cells.set(id, { ...cells.get(id)!, status: 'green', evidence, updatedBy: by.decidedBy }); },
      readCell: id => cells.get(id) ?? null, rowsChangedAt: id => rowsAt.get(id) ?? null,
      runEvidence: () => ({ rc: 0, out: '' }),
      freshFacts: cell => { const pr = Number(/#(\d+)/u.exec(cell.evidence!)![1]); return new Map([[pr, facts.get(pr)!]]); },
      decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
      judgeCriterion: async input => ({ trusted: true, policyVersion: 'sim', requirements: input.requirements.map(q => ({ id: q.id, classification: 'must' as const, fulfilled: true, evidenceIds: [input.evidence[0]!.id], reason: 'seeded' })) }),
      simSummaries: () => disk, prSimSummaries: () => [],
      simSourceAt: (_h, path) => readFileSync(join(REPO, path), 'utf8'),
      expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
    };
    const policies = lintAgentDir(join(REPO, 'graphs', 'loop-agents', 'judge-butler'), { triggersDir: join(REPO, 'graphs', 'triggers') }).compiled?.policies ?? {};
    const tick = async (): Promise<TickReport> => {
      const view: ButlerView = { now: new Date(clock), version: '0.4.24', cells: [...cells.values()], prFacts: facts, holds: [], blocks: [], hands: [] };
      const report = await withPolicies(policies, () => runTick(view, ports));
      clock += 14 * 60_000;
      ctx.recorder.event('judge.set-back', { signed: report.signed, lifted: report.vetoLifted ?? [], refused: report.signRefused });
      return report;
    };
    const is = (what: string, got: unknown, want: unknown): string | null =>
      JSON.stringify(got) === JSON.stringify(want) ? null : `${what}: ${JSON.stringify(got)} instead of ${JSON.stringify(want)}`;
    const all = ['AS-IT-WAS', 'REWRITTEN', 'REWRITTEN-BEFORE'];
    const first = await tick();
    for (const id of all) cells.set(id, { ...cells.get(id)!, status: 'yellow', updatedBy: 'OP', updatedAt: new Date(clock - 60_000).toISOString() });
    const back = await tick(), again = await tick();
    rowsAt.set('REWRITTEN', clock - 60_000);
    cells.set('REWRITTEN', { ...cells.get('REWRITTEN')!, contract: contractWith('The new edge of the first cell', 'The new event of the first cell'), updatedAt: new Date(clock - 60_000).toISOString() });
    const after = await tick();
    cells.set('REWRITTEN', { ...cells.get('REWRITTEN')!, status: 'yellow', updatedBy: 'OP', updatedAt: new Date(clock - 60_000).toISOString() });
    const backAgain = await tick();
    const diff = is('signed at first', [...first.signed].sort(), all) ?? is('signed after the set-back', [back.signed, again.signed], [[], []])
      ?? is('signed after new rows', [after.signed, after.vetoLifted ?? []], [['REWRITTEN'], ['REWRITTEN']])
      ?? is('signed after a second set-back', [backAgain.signed, backAgain.vetoLifted ?? []], [[], []]);
    return diff === null ? { ok: true } : { ok: false, diff };
  },
}];
