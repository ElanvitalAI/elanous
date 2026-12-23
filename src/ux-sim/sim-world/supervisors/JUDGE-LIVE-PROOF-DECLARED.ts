import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runTick, type ButlerPorts, type ButlerView, type TickReport } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { parseGoalContract, type GoalContract } from '../../../kit/goal-contract/index.js';
import { loadLiveProofPolicy } from '../../../kit/requirement-judge/live-proof.js';
import type { SimSummaryIn } from '../../../kit/requirement-judge/sim-evidence.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const SCENE = 'JUDGE-LIVE-PROOF-DECLARED';
const T0 = Date.parse('2026-12-22T06:00:00.000Z');
const head = (pr: number): string => (pr.toString(16).padStart(8, '0') + 'c0ffee').repeat(4).slice(0, 40);
const proof = { kind: 'sim', ref: `supervisors/${SCENE}`, status: 'exists' } as const;
const contractWith = (live?: unknown): GoalContract => {
  const parsed = parseGoalContract({
    contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
    core: [{ id: 'C1', claim: 'The run finishes', security4: 'none', proof }],
    edges: [{ id: 'E1', case: 'Second run', expect: 'pinned', proof }],
    universe: [{ id: 'U1', universe: 'test', event: 'one run', proof }],
    ...(live === undefined ? {} : { live_proof: live }),
  });
  if ('error' in parsed) throw new Error(parsed.error);
  return parsed.value;
};
/** The same contract with rows of this cell: a row three cells share is not signed (JUDGE-COPIED-ROWS-NOT-SIGNED). */
const ownRows = (c: GoalContract, n: number): GoalContract => ({ ...c, edges: c.edges.map(r => ({ ...r, case: `${r.case} (case ${n})` })),
  ...(c.universe ? { universe: c.universe.map(r => ({ ...r, event: `${r.event} (case ${n})` })) } : {}) });
const row = (engine: 'legacy' | 'graph', seed: number) => ({ world: 'supervisors', scenario: SCENE, engine, seed, expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 });
const receipts = (pr: number): SimSummaryIn[] => [1, 2, 3, 4, 5].map(seed =>
  ({ runId: `${pr}-${head(pr).slice(0, 12)}-s${seed}-${SCENE}`, summary: { scenarios: [row('legacy', seed), row('graph', seed)] } }) as unknown as SimSummaryIn);

export const simWorldScenarios: SimWorldScenario[] = [{
  id: SCENE, title: 'Synthetic proof does not sign a cell that declares a real run',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'judge');
    mkdirSync(root, { recursive: true });
    const { kinds, deviceKinds } = loadLiveProofPolicy(); // device kinds need a device receipt: REAL-DEVICE-DONE-NEEDS-DEVICE-RECEIPT
    const [kind, second] = kinds.filter(k => !deviceKinds.includes(k));
    if (!kind || !second) return { ok: false, diff: 'The policy lists fewer than two kinds' };
    // The runs named on evidence lines are read from this universe's state root.
    const configDir = getElanousConfigDirOverride(), configSource = getElanousConfigDirOverrideSource();
    setElanousConfigDir(ctx.universeRoot);
    const runs = join(ctx.universeRoot, 'graph-runs', 'union'); mkdirSync(runs, { recursive: true });
    for (const run of ['r7', 'r8', 'r9']) writeFileSync(join(runs, `${run}.json`), '{}');
    writeFileSync(join(runs, 'empty.json'), '');
    try {
    const cells = new Map<string, CellIn>(); const facts = new Map<number, PrFacts>(); const disk: SimSummaryIn[] = [];
    const add = (id: string, doneCriterion: string, live?: unknown): void => {
      const pr = 48_000 + cells.size; const h = head(pr);
      cells.set(id, { id, title: id, status: 'yellow', owner: 'SIM-H-01', evidence: `#${pr} merged`, doneCriterion, contract: ownRows(contractWith(live), pr),
        updatedAt: new Date(T0).toISOString(), updatedBy: 'SIM-H-01' });
      facts.set(pr, { pr, merged: true, landedHead: h, files: ['src/judge-butler/body.ts'], securityFindings: [],
        binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear: true, securityClear: true,
        receipt: { head: h, dir: `PREGATE-GREEN/${pr}-${h.slice(0, 12)}-simhost`, focusedFiles: 1, focused: { pass: 9, fail: 0 }, grade: 'L2', focusedExit: 0, focusedList: ['src/judge-butler/body.ts'] } });
      disk.push(...receipts(pr));
    };
    add('PLAIN', 'the scene passes on the landed head');
    add('DECLARED-NONE', 'live terminal view shows the row', 'none');
    add('NEEDS-ONE', 'the scene passes on the landed head', [{ kind, what: 'one run' }]);
    add('NEEDS-TWO', 'the scene passes on the landed head', [{ kind, what: 'one run' }, { kind: second, what: 'one device' }]);
    add('UNDECLARED', 'the scene passes and one live run is attached');
    add('COMMAND-ONLY', 'deliver the olive row · 완료 증거 명령: eln ops --live');
    add('FOREIGN-KIND', 'the scene passes on the landed head', [{ kind: 'nobody-knows-this', what: 'one run' }]);

    let clock = T0;
    const ports: ButlerPorts = {
      memory: fileMemory(root), merged: new Set(facts.keys()), clockMs: () => clock,
      sign(id, evidence, _expected, by) { cells.set(id, { ...cells.get(id)!, status: 'green', evidence, updatedBy: by.decidedBy }); },
      readCell: id => cells.get(id) ?? null,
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
      ctx.recorder.event('judge.live-proof', { signed: report.signed, liveProof: report.liveProof, refused: report.signRefused });
      return report;
    };
    const is = (what: string, got: unknown, want: unknown): string | null =>
      JSON.stringify(got) === JSON.stringify(want) ? null : `${what}: ${JSON.stringify(got)} instead of ${JSON.stringify(want)}`;
    const waits = (r: TickReport) => [...(r.liveProof ?? [])].sort((a, b) => a.cell.localeCompare(b.cell)).map(x => [x.cell, x.wait, x.kinds]);
    const attach = (id: string, line: string): void => { const c = cells.get(id)!; cells.set(id, { ...c, evidence: `${c.evidence}\n${line}` }); };

    const first = await tick();
    const held = [['FOREIGN-KIND', 'live-unknown', []], ['NEEDS-ONE', 'live-proof', [kind]], ['NEEDS-TWO', 'live-proof', [kind, second]], ['UNDECLARED', 'live-unknown', []]];
    // Another cell's run and a failed run prove nothing; the carried tick keeps the same count.
    attach('NEEDS-ONE', `실제 증명 ${kind} — run:union/r7 · 칸 NEEDS-TWO · rc 0`);
    attach('NEEDS-ONE', `실제 증명 ${kind} — run:union/r7 · 칸 NEEDS-ONE · rc 1`);
    // A run nobody made, an empty file, a path out of the state root, a file outside the receipt folder and plain words.
    for (const ref of ['run:union/r6', 'run:union/empty', 'run:../graph-runs/union/r7', `file:${join(runs, 'r7.json')}`, 'r7']) attach('NEEDS-ONE', `실제 증명 ${kind} — ${ref} · 칸 NEEDS-ONE · rc 0`);
    const again = await tick();
    attach('NEEDS-ONE', `실제 증명 ${kind} — run:union/r8 · 칸 NEEDS-ONE · rc 0`);
    attach('NEEDS-TWO', `실제 증명 ${kind} — run:union/r9 · 칸 NEEDS-TWO · rc 0`);
    cells.set('UNDECLARED', { ...cells.get('UNDECLARED')!, contract: contractWith('none') });
    const after = await tick();
    const diff = is('signed', [...first.signed].sort(), ['COMMAND-ONLY', 'DECLARED-NONE', 'PLAIN'])
      ?? is('held', waits(first), held) ?? is('refused', first.signRefused, [])
      ?? is('named', first.notSigned.filter(x => !x.why.startsWith('합성 통과 · 실제 증명 ')), [])
      ?? is('signed without the run', again.signed, []) ?? is('held again', waits(again), held)
      ?? is('carried as refusal', again.signRefused, [])
      ?? is('missing run named', again.notSigned.some(x => x.cell === 'NEEDS-ONE' && x.why.includes('run:union/r6')), true)
      ?? is('signed after', [...after.signed].sort(), ['NEEDS-ONE', 'UNDECLARED'])
      ?? is('held after', waits(after), [held[0], ['NEEDS-TWO', 'live-proof', [second]]]);
    return diff === null ? { ok: true } : { ok: false, diff };
    } finally { if (configDir === undefined) resetElanousConfigDir(); else setElanousConfigDir(configDir, configSource); }
  },
}];
