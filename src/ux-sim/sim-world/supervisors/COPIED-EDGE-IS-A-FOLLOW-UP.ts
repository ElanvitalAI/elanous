import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runTick, type ButlerPorts, type ButlerView, type TickReport } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { parseGoalContract, type GoalContract } from '../../../kit/goal-contract/index.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import type { SimSummaryIn } from '../../../kit/requirement-judge/sim-evidence.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { SimWorldScenario } from '../types.js';
import { quotingReader } from '../judge/SCENE-READ-WHERE-IT-STANDS.js';

const REPO = resolve(import.meta.dir, '../../../..');
const SCENE = 'COPIED-EDGE-IS-A-FOLLOW-UP';
const VERSION = '9.9.31';
const T0 = Date.parse('2026-12-22T06:00:00.000Z');
const head = (pr: number): string => (pr.toString(16).padStart(8, '0') + 'c0ffee').repeat(4).slice(0, 40);
const proof = { kind: 'sim', ref: `supervisors/${SCENE}`, status: 'exists' } as const;
const contractWith = (edge: string, event: string, claim: string, security4: 'none' | 'data-loss'): GoalContract => {
  const parsed = parseGoalContract({
    contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
    core: [{ id: 'C1', claim, security4, proof }],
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
  id: SCENE, title: 'A copied edge is left to a follow-up; the promise itself is still measured',
  async run(ctx) {
    const previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    setElanousConfigDir(ctx.universeRoot);
    try { return await scene(ctx); } finally { if (previous) setElanousConfigDir(previous, source); else resetElanousConfigDir(); }
  },
}];

async function scene(ctx: Parameters<SimWorldScenario['run']>[0]): ReturnType<SimWorldScenario['run']> {
    const root = join(ctx.universeRoot, 'judge');
    mkdirSync(root, { recursive: true });
    const cells = new Map<string, CellIn>(); const facts = new Map<number, PrFacts>(); const disk: SimSummaryIn[] = [];
    const add = (id: string, edge: string, event: string, claim = `${id} finishes`, security4: 'none' | 'data-loss' = 'none'): void => {
      const pr = 48_000 + cells.size; const h = head(pr);
      cells.set(id, { id, title: id, status: 'yellow', owner: 'SIM-H-01', evidence: `#${pr} merged`, doneCriterion: 'the scene passes on the landed head', contract: contractWith(edge, event, claim, security4),
        updatedAt: new Date(T0).toISOString(), updatedBy: 'SIM-H-01' });
      facts.set(pr, { pr, merged: true, landedHead: h, files: ['src/judge-butler/body.ts'], securityFindings: [],
        binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear: true, securityClear: true,
        receipt: { head: h, dir: `PREGATE-GREEN/${pr}-${h.slice(0, 12)}-simhost`, focusedFiles: 1, focused: { pass: 9, fail: 0 }, grade: 'L2', focusedExit: 0, focusedList: ['src/judge-butler/body.ts'] } });
      disk.push(...receipts(pr));
    };
    const shared = 'The repair is left out and the scene is red';
    // Nobody can measure the shared edge for one of these cells: the reader says so whenever it is asked.
    for (const id of ['OPEN-A', 'OPEN-B', 'OPEN-C']) add(id, shared, `Only the run of ${id}`);
    add('UNPROVEN', shared, 'Only the unproven run', 'A promise the scene does not measure');
    add('DELETES', shared, 'Only the deleting run', 'Old files are deleted', 'data-loss');
    // EDGE-NOT-SEEN-IS-A-FOLLOW-UP: the promise is measured and one edge is not. The cell is accepted and the signature names the edge.
    add('OWN-HOLE', 'An edge of its own that is not measured', 'Only the run with a hole');
    add('DELETES-HOLE', 'An edge of the deleting cell that is not measured', 'Only the deleting run with a hole', 'Old folders are deleted', 'data-loss');

    let clock = T0; const asked: string[] = [];
    const ports: ButlerPorts = {
      memory: fileMemory(root), merged: new Set(facts.keys()), clockMs: () => clock,
      sign(id, evidence, expected, by, commit) { cells.set(id, { ...cells.get(id)!, status: 'green', evidence, updatedBy: by.decidedBy }); },
      readCell: id => cells.get(id) ?? null,
      runEvidence: () => ({ rc: 0, out: '' }),
      freshFacts: cell => { const pr = Number(/#(\d+)/u.exec(cell.evidence!)![1]); return new Map([[pr, facts.get(pr)!]]); },
      decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
      judgeCriterion: async input => {
        asked.push(...input.requirements.map(q => q.text));
        const read = await quotingReader(input);
        return input.sceneReview ? { ...read, requirements: read.requirements.map(q => /left out and the scene is red|does not measure|is not measured/u.test(input.requirements.find(r => r.id === q.id)!.text) ? { ...q, fulfilled: false } : q) } : read;
      },
      simSummaries: () => disk, prSimSummaries: () => [],
      simSourceAt: (_h, path) => readFileSync(join(REPO, path), 'utf8'),
      expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
    };
    const policies = lintAgentDir(join(REPO, 'graphs', 'loop-agents', 'judge-butler'), { triggersDir: join(REPO, 'graphs', 'triggers') }).compiled?.policies ?? {};
    const tick = async (): Promise<TickReport> => {
      const view: ButlerView = { now: new Date(clock), version: VERSION, cells: [...cells.values()], factsWaiting: [], prFacts: facts, holds: [], blocks: [], hands: [] };
      const report = await withPolicies(policies, () => runTick(view, ports));
      clock += 14 * 60_000;
      ctx.recorder.event('judge.copied-rows', { signed: report.signed, notSigned: report.notSigned, refused: report.signRefused });
      return report;
    };
    const is = (what: string, got: unknown, want: unknown): string | null =>
      JSON.stringify(got) === JSON.stringify(want) ? null : `${what}: ${JSON.stringify(got)} instead of ${JSON.stringify(want)}`;
    const report = await tick();
    const why = (id: string): string => report.notSigned.find(x => x.cell === id)?.why ?? '';
    const diff = is('signed', [...report.signed].sort(), ['OPEN-A', 'OPEN-B', 'OPEN-C', 'OWN-HOLE'])
      ?? is('the signature names the edge nobody saw', /follow-up: the reader did not see rows E1 measured/u.test(cells.get('OWN-HOLE')!.evidence!), true)
      ?? is('the signature names the row that was not measured', ['OPEN-A', 'OPEN-B', 'OPEN-C'].map(id => /follow-up: rows E1, U1 repeat other cells/u.test(cells.get(id)!.evidence!)), [true, true, true])
      ?? is('the copied edge is not asked for an ordinary cell', asked.filter(t => t.includes('left out and the scene is red')).length, 0)
      ?? is('a deleting promise needs an edge of its own', why('DELETES').startsWith("Contract rows are not this cell's own."), true)
      ?? is('still yellow', ['UNPROVEN', 'DELETES-HOLE'].map(id => cells.get(id)!.status), ['yellow', 'yellow']);
    return diff === null ? { ok: true } : { ok: false, diff: `${diff} · refused ${JSON.stringify([...report.signRefused, ...report.notSigned]).slice(0, 900)}` };
}
