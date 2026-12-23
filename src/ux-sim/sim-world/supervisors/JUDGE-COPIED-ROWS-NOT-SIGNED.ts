import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runTick, type ButlerPorts, type ButlerView, type TickReport } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { parseGoalContract, type GoalContract } from '../../../kit/goal-contract/index.js';
import { tickChecklist } from '../../../kit/judge-queue/checklist.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { addItem, judgeCellInput, listChecklist, setItem } from '../../../release-loop/checklist.js';
import type { SimSummaryIn } from '../../../kit/requirement-judge/sim-evidence.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const SCENE = 'JUDGE-COPIED-ROWS-NOT-SIGNED';
const VERSION = '9.9.31';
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
  id: SCENE, title: 'A cell whose edge or event is copied from other cells is not signed',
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
    const add = (id: string, edge: string, event: string): void => {
      const pr = 48_000 + cells.size; const h = head(pr);
      cells.set(id, { id, title: id, status: 'yellow', owner: 'SIM-H-01', evidence: `#${pr} merged`, doneCriterion: 'the scene passes on the landed head', contract: contractWith(edge, event),
        updatedAt: new Date(T0).toISOString(), updatedBy: 'SIM-H-01' });
      facts.set(pr, { pr, merged: true, landedHead: h, files: ['src/judge-butler/body.ts'], securityFindings: [],
        binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear: true, securityClear: true,
        receipt: { head: h, dir: `PREGATE-GREEN/${pr}-${h.slice(0, 12)}-simhost`, focusedFiles: 1, focused: { pass: 9, fail: 0 }, grade: 'L2', focusedExit: 0, focusedList: ['src/judge-butler/body.ts'] } });
      disk.push(...receipts(pr));
    };
    // The three write their own id into the copied row: that does not make the row their own.
    for (const id of ['EDGE-A', 'EDGE-B', 'EDGE-C']) add(id, `The input of ${id} is refused`, `Only ${id === 'EDGE-A' ? 'the first' : id === 'EDGE-B' ? 'the second' : 'the third'} run`);
    add('EVENT-A', 'A closed tab', 'The shipped path runs once'); add('EVENT-B', 'A slow disk', 'The shipped path runs once');
    add('EVENT-WAITS', 'A lost lease', 'The shipped path runs once'); // its PR facts are not read yet, and it still shares the row
    add('PAIR-A', 'The door is asked twice', 'A first answer'); add('PAIR-B', 'The door is asked twice', 'A second answer');
    // An evidence command and no E4 line yet: a run would be sent before the sign, and for a green cell
    // that waits for its E4. The third cell of the shared row still waits for its PR facts.
    const command = '완료 증거 명령: eln sim run supervisors/' + SCENE;
    for (const [id, status] of [['RUN-A', 'yellow'], ['RUN-WAITS', 'yellow'], ['RUN-GREEN', 'green']] as const) {
      add(id, 'The shared run edge', `Only the run of ${id.slice(4)}`);
      const cell = cells.get(id)!;
      cells.set(id, { ...cell, status, doneCriterion: `${cell.doneCriterion} · ${command}`, evidence: `${cell.evidence}${status === 'green' ? '\nE4 대기 — E4 아직 안 돌림' : ''}` });
    }
    add('RUN-OWN', 'Its own run edge', 'Its own run event');
    cells.set('RUN-OWN', { ...cells.get('RUN-OWN')!, doneCriterion: `the scene passes on the landed head · ${command}` });
    // Alone when the tick begins; two other cells copy its edge before it is signed.
    add('LATE', 'A row that becomes a copy', 'One late event');
    add('OWN', 'A receipt of another head', 'One receipt arrives late');

    let clock = T0; const ran: string[] = []; const judging = new Set<string>();
    // LATE is on the shipped board of this sim world: the check is asked where the board is written, on the board as it is then.
    const late = cells.get('LATE')!, by = { by: 'generator', generator: 'roster-reconcile', purpose: 'work' } as const;
    addItem(VERSION, { id: 'LATE', title: 'LATE', doneCriterion: late.doneCriterion!, contract: late.contract as GoalContract, origin: by });
    setItem(VERSION, 'LATE', { evidence: late.evidence! }, late.updatedBy!);
    const lateNow = (): CellIn => ({ ...judgeCellInput(listChecklist(VERSION).items.find(i => i.id === 'LATE')!), owner: late.owner!, updatedAt: late.updatedAt!, updatedBy: late.updatedBy! }) as CellIn;
    cells.set('LATE', lateNow());
    const signLate: ButlerPorts['sign'] = (...args) => {
      // Two copies arrive after the judgment, with nothing left but the write.
      for (const id of ['COPY-1', 'COPY-2']) if (!listChecklist(VERSION).items.some(i => i.id === id))
        addItem(VERSION, { id, title: id, contract: contractWith('A row that becomes a copy', `The event of ${id.at(-1)}`), origin: by });
      tickChecklist(VERSION).sign(...args);
    };
    const ports: ButlerPorts = {
      memory: fileMemory(root), merged: new Set(facts.keys()), clockMs: () => clock,
      sign(id, evidence, expected, by, commit) { if (id === 'LATE') return signLate(id, evidence, expected, by, commit); cells.set(id, { ...cells.get(id)!, status: 'green', evidence, updatedBy: by.decidedBy }); },
      readCell: id => id === 'LATE' ? lateNow() : cells.get(id) ?? null,
      runEvidence: cell => { ran.push(cell); return { rc: 0, out: '' }; },
      freshFacts: cell => { judging.add(cell.id); const pr = Number(/#(\d+)/u.exec(cell.evidence!)![1]); return new Map([[pr, facts.get(pr)!]]); },
      decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
      judgeCriterion: async input => ({ trusted: true, policyVersion: 'sim', requirements: input.requirements.map(q => ({ id: q.id, classification: 'must' as const, fulfilled: true, evidenceIds: [input.evidence[0]!.id], reason: 'seeded' })) }),
      simSummaries: () => disk, prSimSummaries: () => [],
      simSourceAt: (_h, path) => readFileSync(join(REPO, path), 'utf8'),
      expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
    };
    const policies = lintAgentDir(join(REPO, 'graphs', 'loop-agents', 'judge-butler'), { triggersDir: join(REPO, 'graphs', 'triggers') }).compiled?.policies ?? {};
    const tick = async (): Promise<TickReport> => {
      const view: ButlerView = { now: new Date(clock), version: VERSION, cells: [...cells.values()].filter(c => !c.id.endsWith('-WAITS')), factsWaiting: [cells.get('EVENT-WAITS')!, cells.get('RUN-WAITS')!], prFacts: facts, holds: [], blocks: [], hands: [] };
      const report = await withPolicies(policies, () => runTick(view, ports));
      clock += 14 * 60_000;
      ctx.recorder.event('judge.copied-rows', { signed: report.signed, notSigned: report.notSigned, refused: report.signRefused });
      return report;
    };
    const is = (what: string, got: unknown, want: unknown): string | null =>
      JSON.stringify(got) === JSON.stringify(want) ? null : `${what}: ${JSON.stringify(got)} instead of ${JSON.stringify(want)}`;
    const held = (r: TickReport): string[] => r.notSigned.filter(x => x.why.startsWith("Contract rows are not this cell's own.")).map(x => x.cell).sort();

    const first = await tick(); const judged = [...judging].sort(); // the copied cells cost no judgment
    // One cell of the three gets a row of its own: the row is then in two cells, which may share a case.
    cells.set('EDGE-A', { ...cells.get('EDGE-A')!, contract: contractWith('The lease ends during the run', 'Only the first run') });
    const after = await tick();
    // LATE still had rows of its own when its evidence run was sent.
    const diff = is('signed', [...first.signed].sort(), ['OWN', 'PAIR-A', 'PAIR-B', 'RUN-OWN'])
      ?? is('held', held(first), ['EDGE-A', 'EDGE-B', 'EDGE-C', 'EVENT-A', 'EVENT-B', 'LATE', 'RUN-A'])
      ?? is('evidence runs', [ran, first.e4.copiedRows], [['RUN-OWN', 'LATE'], 2]) ?? is('judged', judged, ['LATE', 'OWN', 'PAIR-A', 'PAIR-B', 'RUN-OWN']) ?? is('refused', first.signRefused, []) ?? is('late on the board', lateNow().status, 'yellow')
      ?? is('signed after new rows', [...after.signed].sort(), ['EDGE-A', 'EDGE-B', 'EDGE-C'])
      ?? is('held after new rows', held(after), ['EVENT-A', 'EVENT-B', 'LATE', 'RUN-A']);
    return diff === null ? { ok: true } : { ok: false, diff };
}
