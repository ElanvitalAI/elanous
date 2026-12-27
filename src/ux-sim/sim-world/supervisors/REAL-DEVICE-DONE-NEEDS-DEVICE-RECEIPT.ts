// REAL-DEVICE-DONE-NEEDS-DEVICE-RECEIPT — a condition that asks for a run on a device is met by device receipts only, as many in a row as it says.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runTick, type ButlerPorts, type ButlerView, type TickReport } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { parseGoalContract, type GoalContract } from '../../../kit/goal-contract/index.js';
import { writeDeviceReceipt } from '../../../kit/requirement-judge/live-proof.js';
import type { SimSummaryIn } from '../../../kit/requirement-judge/sim-evidence.js';
import { repairCellContract } from '../../../land-graph/repair-cell.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const SCENE = 'REAL-DEVICE-DONE-NEEDS-DEVICE-RECEIPT';
const T0 = Date.parse('2026-12-23T00:00:00.000Z');
const DONE = 'the scene passes on the landed head';
const head = (pr: number): string => (pr.toString(16).padStart(8, '0') + 'c0ffee').repeat(4).slice(0, 40);
const proof = { kind: 'sim', ref: `supervisors/${SCENE}`, status: 'exists' } as const;
const contractWith = (words: { claim?: string; edge?: string; event?: string }, live?: unknown): GoalContract => {
  const parsed = parseGoalContract({
    contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
    core: [{ id: 'C1', claim: words.claim ?? 'The run finishes', security4: 'none', proof }],
    edges: [{ id: 'E1', case: words.edge ?? 'Second run', expect: 'pinned', proof }],
    universe: [{ id: 'U1', universe: 'test', event: words.event ?? 'one run', proof }],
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
  id: SCENE, title: 'A cell that asks for a device run is signed only on device receipts',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'judge'); const seats = join(ctx.universeRoot, 'seat-state');
    const configDir = getElanousConfigDirOverride(), configSource = getElanousConfigDirOverrideSource(), seatState = process.env.ELANOUS_SEAT_STATE;
    for (const dir of [root, seats, join(ctx.universeRoot, 'graph-runs')]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(ctx.universeRoot, 'graph-runs', 'sim.json'), '{}');
    setElanousConfigDir(ctx.universeRoot);
    process.env.ELANOUS_SEAT_STATE = seats;
    try {
    const cells = new Map<string, CellIn>(); const facts = new Map<number, PrFacts>(); const disk: SimSummaryIn[] = [];
    const add = (id: string, doneCriterion: string, contract: GoalContract): void => {
      const pr = 51_000 + cells.size; const h = head(pr);
      cells.set(id, { id, title: id, status: 'yellow', owner: 'SIM-H-01', evidence: `#${pr} merged`, doneCriterion, contract: ownRows(contract, pr), updatedAt: new Date(T0).toISOString(), updatedBy: 'SIM-H-01' });
      facts.set(pr, { pr, merged: true, landedHead: h, files: ['src/judge-butler/body.ts'], securityFindings: [],
        binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear: true, securityClear: true,
        receipt: { head: h, dir: `PREGATE-GREEN/${pr}-${h.slice(0, 12)}-simhost`, focusedFiles: 1, focused: { pass: 9, fail: 0 }, grade: 'L2', focusedExit: 0, focusedList: ['src/judge-butler/body.ts'] } });
      disk.push(...receipts(pr));
    };
    const mac = [{ kind: 'mac', what: 'one run' }];
    add('ASKED-IN-CLAIM', DONE, contractWith({ claim: '설치본에서 메모장 작업이 끝난다 — 완료: 실기 영수 1' }));
    add('ASKED-IN-DONE', 'the scene passes ⊕ live 런 1회', contractWith({}));
    add('ASKED-IN-EVENT', DONE, contractWith({ event: '합성 사건 1 · 실기 = 27.3 읽기만 1회' }));
    add('ASKED-NO-NUMBER', DONE, contractWith({ claim: '실제 기기에서 실행한다' }));
    add('ASKED-IN-ENGLISH', 'the scene passes and one real device run is recorded', contractWith({}));
    add('NO-DEVICE-KIND', DONE, contractWith({ claim: '실기 1회' }, [{ kind: 'hq-live', what: 'one run' }]));
    add('ONLY-MENTIONED', DONE, contractWith({ claim: '실기 호스트 목록을 원장에서 읽는다', edge: '실기 1회 실패 → 결과 무효' }));
    add('ONLY-NAMED', 'src/judge-butler/live.ts and WIN-NATIVE-LIVE-SWEEP are read by `eln ops --live`', contractWith({}));
    add('ONE-RUN', DONE, contractWith({}, mac));
    add('ONE-HQ-RUN', DONE, contractWith({}, [{ kind: 'hq-live', what: 'the loop ends, 3번 연속' }]));
    add('ONE-UNION-RUN', DONE, contractWith({}, [{ kind: 'remote-union', what: 'one union run' }]));
    add('THREE-IN-A-ROW', '설치본 실기 3번 연속', contractWith({}, mac));

    let clock = T0;
    const ports: ButlerPorts = {
      memory: fileMemory(root), merged: new Set(facts.keys()), clockMs: () => clock,
      sign(id, evidence, _expected, by) { cells.set(id, { ...cells.get(id)!, status: 'green', evidence, updatedBy: by.decidedBy }); },
      readCell: id => cells.get(id) ?? null,
      freshFacts: cell => { const pr = Number(/#(\d+)/u.exec(cell.evidence!)![1]); return new Map([[pr, facts.get(pr)!]]); },
      decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
      judgeCriterion: async input => ({ trusted: true, policyVersion: 'sim', requirements: input.requirements.map(q => ({ id: q.id, classification: 'must' as const, fulfilled: true, evidenceIds: [input.evidence[0]!.id],
        reason: input.sceneReview ? input.evidence[0]!.text.split('\n').map(line => line.trim()).find(line => line.startsWith("is('held'")) ?? '' : 'seeded' })) }),
      simSummaries: () => disk, prSimSummaries: () => [],
      simSourceAt: (_h, path) => readFileSync(join(REPO, path), 'utf8'),
      expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
    };
    const policies = lintAgentDir(join(REPO, 'graphs', 'loop-agents', 'judge-butler'), { triggersDir: join(REPO, 'graphs', 'triggers') }).compiled?.policies ?? {};
    const tick = async (): Promise<TickReport> => {
      const view: ButlerView = { now: new Date(clock), version: '0.4.25', cells: [...cells.values()], prFacts: facts, holds: [], blocks: [], hands: [] };
      const report = await withPolicies(policies, () => runTick(view, ports));
      clock += 14 * 60_000;
      ctx.recorder.event('judge.device-receipt', { signed: report.signed, liveProof: report.liveProof, refused: report.signRefused });
      return report;
    };
    const waits = (r: TickReport) => (r.liveProof ?? []).map(x => `${x.cell} ${x.wait}`).sort();
    const attach = (id: string, line: string): void => { const c = cells.get(id)!; cells.set(id, { ...c, evidence: `${c.evidence}\n${line}` }); };
    let runs = 0;
    /** One run on the device through the door an operator uses · `same` = the log of the run before it. */
    const receipt = (cell: string, passed = true, same = false): string => {
      if (!same) runs += 1;
      const log = join(ctx.universeRoot, 'device.log'); writeFileSync(log, `run ${runs}: Notepad\n`);
      clock += 60_000;
      return writeDeviceReceipt({ cell, kind: 'mac', device: 'test-mac', build: '0.4.25', passed, log, at: new Date(clock) }).replace(/provenance: .+$/u, 'provenance: test/real');
    };
    const fileOf = (line: string): string => /file:(\S+)/u.exec(line)![1]!;
    const problems: string[] = [];
    const is = (what: string, got: unknown, want: unknown): void => { if (JSON.stringify(got) !== JSON.stringify(want)) problems.push(`${what}: ${JSON.stringify(got)} instead of ${JSON.stringify(want)}`); };
    const asked = ['ASKED-IN-CLAIM', 'ASKED-IN-DONE', 'ASKED-IN-ENGLISH', 'ASKED-IN-EVENT', 'ASKED-NO-NUMBER', 'NO-DEVICE-KIND'].map(id => `${id} live-unknown`);
    attach('NO-DEVICE-KIND', '실제 증명 hq-live — run:sim · 칸 NO-DEVICE-KIND · rc 0');

    // A later failing run holds even these non-device kinds; an earlier success cannot cover it.
    for (const [id, kind] of [['ONE-HQ-RUN', 'hq-live'], ['ONE-UNION-RUN', 'remote-union']] as const) for (const rc of [0, 1]) attach(id, `실제 증명 ${kind} — run:sim · 칸 ${id} · rc ${rc}`);

    const failedKinds = ['ONE-HQ-RUN live-proof', 'ONE-UNION-RUN live-proof'];
    const first = await tick();
    is('signed on scenes alone', [...first.signed].sort(), ['ONLY-MENTIONED', 'ONLY-NAMED']);
    is('held', waits(first), [...asked, ...failedKinds, 'ONE-RUN live-proof', 'THREE-IN-A-ROW live-proof'].sort());

    // A synthetic run, a file somebody wrote, a receipt of another cell and a receipt whose log changed are no device run.
    attach('ONE-RUN', '실제 증명 mac — run:sim · 칸 ONE-RUN · rc 0');
    writeFileSync(join(seats, 'note.json'), '{"result":"pass"}');
    attach('ONE-RUN', `실제 증명 mac — file:${join(seats, 'note.json')} · 칸 ONE-RUN · rc 0`);
    attach('ONE-RUN', receipt('THREE-IN-A-ROW').replace('칸 THREE-IN-A-ROW', '칸 ONE-RUN'));
    const changed = receipt('ONE-RUN'); appendFileSync(fileOf(changed).replace(/json$/u, 'log'), 'edited\n');
    attach('ONE-RUN', changed);
    // Two runs, the second named twice; then a failure and two more: never three in a row, not even with a receipt from before the failure.
    const before = receipt('THREE-IN-A-ROW');
    for (const line of [before, receipt('THREE-IN-A-ROW'), receipt('THREE-IN-A-ROW', true, true), receipt('THREE-IN-A-ROW', false), receipt('THREE-IN-A-ROW'), receipt('THREE-IN-A-ROW'), before]) attach('THREE-IN-A-ROW', line);
    const second = await tick();
    is('signed on what is no device run', second.signed, []);
    is('still held', waits(second), [...asked, ...failedKinds, 'ONE-RUN live-proof', 'THREE-IN-A-ROW live-proof'].sort());
    is('the count is told', second.notSigned.find(x => x.cell === 'THREE-IN-A-ROW')?.why.includes('연속 2/3'), true);

    attach('ONE-RUN', receipt('ONE-RUN'));
    attach('THREE-IN-A-ROW', receipt('THREE-IN-A-ROW'));
    const third = await tick();
    is('signed on device receipts', [...third.signed].sort(), ['ONE-RUN', 'THREE-IN-A-ROW']);
    is('the undeclared and failed ones stay', waits(third), [...asked, ...failedKinds]);

    // A repair of the pull request closes when it lands; the device run stays with the cell that asked for it.
    const repair = (id: string): string => JSON.stringify(repairCellContract('LAND-REPAIR-51000', 51_000, 'no-receipt', null, cells.get(id)!.contract ?? undefined));
    is('repair of an asking cell', ['실기', 'live_proof'].filter(w => ['ASKED-IN-CLAIM', 'ONE-RUN'].some(id => repair(id).includes(w))), []);
    const mixed = contractWith({ claim: 'The save is kept' }, [{ kind: 'mac', what: 'the saved file opens' }, { kind: 'hq-live', what: 'one save on the running service' }]);
    const both = repairCellContract('LAND-REPAIR-51001', 51_001, 'no-receipt', null, { ...mixed,
      core: [...mixed.core, { ...mixed.core[0]!, id: 'C2', claim: 'Windows 실기 1회에서 저장된다' }] });
    is('repair of a mixed cell leaves out its device rows only', { core: both.core.map(r => r.claim), edges: both.edges.map(r => r.case), events: both.universe?.map(r => r.event), live: both.live_proof },
      { core: ['The save is kept'], edges: mixed.edges.map(r => r.case), events: mixed.universe?.map(r => r.event), live: [{ kind: 'hq-live', what: 'one save on the running service' }] });
    is('repair of a plain cell keeps its contract', repair('ONLY-MENTIONED').includes('실기 호스트 목록을 원장에서 읽는다'), true);
    is('repair of a cell with a recorded run keeps its contract', repair('ONE-HQ-RUN').includes('hq-live'), true);
    return problems.length ? { ok: false, diff: problems.join('\n') } : { ok: true };
    } finally {
      if (configDir === undefined) resetElanousConfigDir(); else setElanousConfigDir(configDir, configSource);
      if (seatState === undefined) delete process.env.ELANOUS_SEAT_STATE; else process.env.ELANOUS_SEAT_STATE = seatState;
    }
  },
}];
