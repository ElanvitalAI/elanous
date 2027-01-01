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
import { quotingReader } from './SCENE-READ-WHERE-IT-STANDS.js';

const REPO = resolve(import.meta.dir, '../../../..');
const SCENE = 'A-PROMISE-NAMES-ITS-FAULT';
const VERSION = '9.9.31';
const T0 = Date.parse('2026-12-22T06:00:00.000Z');
const head = (pr: number): string => (pr.toString(16).padStart(8, '0') + 'c0ffee').repeat(4).slice(0, 40);
const proof = { kind: 'sim', ref: `judge/${SCENE}`, status: 'exists' } as const;
const contractWith = (edge: string, event: string, claim: string, security4: 'none' | 'data-loss'): GoalContract => {
  const parsed = parseGoalContract({
    contract: 'goal-contract@1', sim: { device: 'judge', status: 'exists' },
    core: [{ id: 'C1', claim, security4, proof }],
    edges: [{ id: 'E1', case: edge, expect: 'pinned', proof }],
    universe: [{ id: 'U1', universe: 'test', event, proof }],
  });
  if ('error' in parsed) throw new Error(parsed.error);
  return parsed.value;
};
const row = (engine: 'legacy' | 'graph', seed: number) => ({ world: 'judge', scenario: SCENE, engine, seed, expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 });
const receipts = (pr: number): SimSummaryIn[] => [1, 2, 3, 4, 5].map(seed =>
  ({ runId: `${pr}-${head(pr).slice(0, 12)}-s${seed}-${SCENE}`, summary: { scenarios: [row('legacy', seed), row('graph', seed)] } }) as unknown as SimSummaryIn);

export const simWorldScenarios: SimWorldScenario[] = [{
  id: SCENE, title: 'A promise that names no fault is refused before a run or a reader is asked',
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
    const add = (id: string, edge: string, event: string, claim = `${id} finishes`, security4: 'none' | 'data-loss' = 'none', body?: string): void => {
      const pr = 48_000 + cells.size; const h = head(pr);
      cells.set(id, { id, title: id, status: 'yellow', owner: 'SIM-H-01', ...(body ? { body } : {}), evidence: `#${pr} merged`, doneCriterion: 'the scene passes on the landed head', contract: contractWith(edge, event, claim, security4),
        updatedAt: new Date(T0).toISOString(), updatedBy: 'SIM-H-01' });
      facts.set(pr, { pr, merged: true, landedHead: h, files: ['src/judge-butler/body.ts'], securityFindings: [],
        binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear: true, securityClear: true,
        receipt: { head: h, dir: `PREGATE-GREEN/${pr}-${h.slice(0, 12)}-simhost`, focusedFiles: 1, focused: { pass: 9, fail: 0 }, grade: 'L2', focusedExit: 0, focusedList: ['src/judge-butler/body.ts'] } });
      disk.push(...receipts(pr));
    };
    // On 12-31 the judge signed 14 cells with the first sentence in one hour. Every cell here has a landed change, a run and a reader who says yes to everything.
    const real = 'The backup that runs over its time is stopped and says so';
    add('FU-RECOVERY-1', 'The first repair is out again', 'Only the first run', 'Investigate the reported failure, repair its cause and verify with a regression test.');
    add('CLEAR-FU-2', 'The second repair is out again', 'Only the second run', 'CLEAR-FU-2: Reproduce the finding on main and verify the fix in a test universe.');
    add('BY-A-PERSON', 'The third repair is out again', 'Only the third run', 'Verify with a regression test');
    const reproduce = 'Reproduce first. If already green, close with test evidence without opening a PR. Otherwise fix or justify deleting an obsolete test.';
    add('FU-MAIN-4', 'The fifth repair is out again', 'Only the fifth run', reproduce, 'none', 'Main was red in the night');
    add('FU-MAIN-5', 'The sixth repair is out again', 'Only the sixth run', reproduce, 'none', 'src/kit/x.test.ts > a full disk is told');
    add('REAL', 'The fourth repair is out again', 'Only the fourth run', real);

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
        return quotingReader(input);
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
      ctx.recorder.event('judge.empty-promise', { signed: report.signed, notSigned: report.notSigned, refused: report.signRefused });
      return report;
    };
    const is = (what: string, got: unknown, want: unknown): string | null =>
      JSON.stringify(got) === JSON.stringify(want) ? null : `${what}: ${JSON.stringify(got)} instead of ${JSON.stringify(want)}`;
    const report = await tick();
    const why = (id: string): string => report.notSigned.find(x => x.cell === id)?.why ?? '';
    const empty = ['FU-RECOVERY-1', 'CLEAR-FU-2', 'BY-A-PERSON', 'FU-MAIN-4'];
    const diff = is('signed', report.signed.filter(id => id !== 'FU-MAIN-5'), ['REAL'])
      ?? is('the reason', empty.map(id => why(id).startsWith('Its promise names no fault, no file and no behaviour')), [true, true, true, true])
      ?? is('a reader was asked about them', asked.filter(t => /regression test|test universe/u.test(t)).length, 0)
      ?? is('the real promise was read', asked.some(t => t.includes(real)), true)
      ?? is('still yellow', empty.map(id => cells.get(id)!.status), ['yellow', 'yellow', 'yellow', 'yellow'])
      ?? is('the cell of a red test that names the test goes on', why('FU-MAIN-5').startsWith('Its promise names no fault'), false);
    return diff === null ? { ok: true } : { ok: false, diff: `${diff} · refused ${JSON.stringify([...report.signRefused, ...report.notSigned]).slice(0, 900)}` };
}
