// 12-31: 1,044 of 1,775 scene runs of one day were a scene that had only been red at the same head, red again: 19 of 47 server hours. The desk asked every hour for ever.
// Real: the desk (submit, its files, the shipped job kinds), the judge's round, its memory on disk, the line of `eln green status`. Synthetic: the servers' answers, the clock.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runTick, type ButlerPorts, type TickReport } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { collect, fileDeskStore, submit, type Job, type JobKinds } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { redWaits } from '../../../kit/gate-desk/red-wait.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { greenStatus, statusText } from '../../../kit/grid/green-status.js';
import { scopedSeedVerdict } from '../../../kit/requirement-judge/sim-evidence-receipts.js';
import { loadSimEvidencePolicy } from '../../../kit/requirement-judge/sim-evidence-policy.js';
import { sceneModule } from '../../../kit/requirement-judge/sim-evidence-scenes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID = 'A-SECOND-RED-WAITS-LONGER', SCENE = 'SETTLED-FORMULA-ONE', HEAD = 'a'.repeat(40), NEXT = 'b'.repeat(40), MIN = 60_000;
type Answer = { rc: number; outTail: string };
const RED: Answer = { rc: 1, outTail: 's1 rc 1 — regression@graph(the lamp stays dark)' }, GREEN: Answer = { rc: 0, outTail: 's1 rc 0 · s2 rc 0 · s3 rc 0 · s4 rc 0 · s5 rc 0' }, NOTHING: Answer = { rc: -1, outTail: 'build 0123456789ab does not carry #301' };

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: ID, title: 'The same red at the same head is asked for ever more rarely, and everything new goes at once', async run(ctx) {
  const failures: string[] = [], want = (label: string, expected: unknown, actual: unknown) => { if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`); };
  const start = Math.floor(Date.now() / MIN) * MIN, kinds: JobKinds = loadJobKinds();
  // The words of the server itself, not a copy: a scene at that head that still expects red.
  const summary = JSON.stringify({ schema: 'sim-world.summary/1', ok: true, runId: 'r', sourceHead: HEAD, seed: 1, scenarios: ['legacy', 'graph'].map(engine => ({ world: 'supervisors', scenario: SCENE, engine, seed: 1, verdict: 'xfail', expected: 'red', observedReason: 'the entry is missing' })) });
  const lacks = scopedSeedVerdict(summary, { runId: 'r', head: HEAD, scene: SCENE, world: 'supervisors', seed: 1 }, loadSimEvidencePolicy());
  const LACKS: Answer = { rc: 1, outTail: `s1 rc 1 — ${lacks.pass ? 'passed' : lacks.why}` };

  const desk = () => {
    const store = fileDeskStore(mkdtempSync(join(ctx.universeRoot, 'red-wait-'))), runs: number[] = [], params = { world: 'supervisors', scene: SCENE, pr: '301', head: HEAD, cell: 'A1', scene_text_hash: 'one', contract_hash: 'p1' };
    /** Ask at that minute; a run that starts is answered one minute later. */
    const ask = (minute: number, answer: Answer, over: Record<string, string> = {}, by = 'JUDGE-BUTLER') => {
      const r = submit(store, kinds, { kind: 'sim-scene', by, params: { ...params, ...over } }, start + minute * MIN);
      if (r.reused) return r;
      runs.push(minute); const at = new Date(start + (minute + 1) * MIN).toISOString();
      store.write({ ...store.read(r.job.key)!, status: 'done', endedAt: at, updatedAt: at, result: { rc: answer.rc, outTail: answer.outTail } as Job['result'] });
      return r;
    };
    return { store, runs, ask, waits: (minute: number) => redWaits(store.list('sim-scene-'), kinds, start + minute * MIN) };
  };
  const day = (answer: Answer) => { const d = desk(); for (let m = 0; m < 1440; m += 10) d.ask(m, answer); return d; };

  const red = day(RED);
  want('one day of the same red: after 1, 2, 4 and then every 6 hours', [0, 70, 200, 450, 820, 1190], red.runs);
  want('it is shown while it waits, with the first red and the next try', [{ cell: 'A1', scene: `supervisors/${SCENE}`, pr: '301', reds: 6, since: new Date(start + MIN).toISOString(), until: new Date(start + 1551 * MIN).toISOString() }], red.waits(1440));
  want('one that nobody asks about any more is not shown', 0, red.waits(1550 + 360).length);
  want('a head without the implementation is not tried by time', [0], day(LACKS).runs);
  // Two reds, 5 minutes later: what is new goes at once, the same question does not.
  const twice = () => { const d = desk(); d.ask(0, RED); d.ask(61, RED); d.runs.length = 0; return d; };
  const at65 = (over: Record<string, string>, by?: string) => { const d = twice(); d.ask(65, RED, over, by); return d.runs; };
  want('the same question five minutes later', [], at65({}));
  for (const [label, over, by] of [['a new head', { head: NEXT }], ['a changed scene', { scene_text_hash: 'two' }], ['a changed promise', { contract_hash: 'p2' }], ['a server fault that is tried again', { infra_retry: '1' }], ['a hand that asks by name', {}, 'OP']] as [string, Record<string, string>, string?][]) want(`${label} goes at once`, [65], at65(over, by));
  const lost = desk(); lost.ask(0, NOTHING); lost.ask(5, NOTHING); lost.ask(10, NOTHING); lost.ask(66, NOTHING);
  want('a run without a result goes at once, then in its ordinary hour, and never counts as a red', [[0, 5, 66], 0], [lost.runs, lost.waits(70).length]);
  const mixed = desk(); mixed.ask(0, RED); mixed.ask(61, NOTHING); mixed.ask(62, RED); mixed.ask(130, RED);
  want('a run without a result between two reds takes no red away', [[0, 61, 62], 2], [mixed.runs, mixed.waits(130)[0]?.reds]);
  const healed = desk(); healed.ask(0, RED); healed.ask(61, RED); healed.ask(182, GREEN); healed.ask(200, RED, { regate: 'x' });
  want('a green ends the count', [[0, 61, 182, 200], []], [healed.runs, healed.waits(202)]);
  const failed = desk(); failed.ask(0, RED); { const j = failed.store.list('sim-scene-')[0]!; failed.store.write({ ...j, status: 'failed', result: { rc: null, why: 'infra checkout' } as Job['result'] }); } failed.ask(5, RED);
  want('a server that failed is no red', [0, 5], failed.runs);

  // Through the judge's own round: the cell says once that the head lacks it, and the last record and the status line show the wait.
  const root = mkdtempSync(join(ctx.universeRoot, 'red-wait-judge-')), store = fileDeskStore(join(root, 'desk')), said: string[] = [];
  const proof = { kind: 'sim', ref: `supervisors/${SCENE}`, status: 'exists' } as const, file = 'src/kit/requirement-judge/contract-evidence.ts';
  const contract: GoalContract = { contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' }, core: [{ id: 'C1', claim: 'The colour of the lamp is bound to its head', security4: 'none', proof }],
    edges: [{ id: 'E1', case: 'Another head paints the lamp', expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: 'Load the ledger about the lamp', proof }] };
  const cell: CellIn = { id: 'A1', title: 'A1', status: 'yellow', contract, evidence: '#301\nE4 test 층 — runId A1 · 칸 A1 · 명령: bun test src/kit/requirement-judge/contract-review.test.ts · rc 0' };
  const facts = new Map<number, PrFacts>([[301, { pr: 301, merged: true, landedHead: HEAD, files: [file], securityFindings: [], binding: { declared: ['A1'], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear: true, securityClear: true,
    receipt: { head: HEAD, dir: root, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: [file], grade: 'L2' } } as PrFacts]]);
  const text = readFileSync(join(process.cwd(), sceneModule('supervisors', SCENE)!), 'utf8');
  let last: TickReport | undefined, runs = 0;
  for (const minute of [0, 70, 140, 210]) {
    const now = start + minute * MIN;
    const ports = { memory: fileMemory(join(root, 'state')), merged: new Set([301]), readCell: () => cell, freshFacts: () => facts, sign: () => { failures.push('a red scene was signed'); },
      desk: { submit: (kind: string, params: Record<string, string>) => { const r = submit(store, kinds, { kind, by: 'JUDGE-BUTLER', params }, now); if (!r.reused) runs++; return { key: r.job.key, status: r.job.status, reused: r.reused, requeued: r.requeued, attempt: r.job.attempt, reason: r.reason }; },
        redWaits: () => redWaits(store.list('sim-scene-'), kinds, now), noteCell: (id: string, line: string) => { said.push(`${id}: ${line}`); return true; }, collect: () => collect(store, 'JUDGE-BUTLER') },
      expireHolds: () => [], post: () => 1, answerHand: () => null, escalateHand: () => null, simSourceAt: () => text, simSummaries: () => [], doorHoldMs: 0 } as unknown as ButlerPorts;
    last = await runTick({ now: new Date(now), version: '9.9.9', cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [] }, ports);
    for (const j of store.list('sim-scene-').filter(j => j.status === 'queued')) store.write({ ...j, status: 'done', endedAt: new Date(now + MIN).toISOString(), result: { rc: 1, outTail: LACKS.outTail } as Job['result'] });
  }
  want('the judge has it run once', 1, runs);
  want('the cell says once which pull request must get a new head', [`A1: supervisors/${SCENE} waits for a new head of #301: its run says that the implementation is not in #301@${HEAD.slice(0, 12)}`], said);
  want('the last record of the judge names it', [['A1', null]], last?.redWaits?.map(w => [w.cell, w.until]));
  mkdirSync(join(root, 'loop-agents/judge-butler'), { recursive: true }); writeFileSync(join(root, 'loop-agents/judge-butler/last-tick.json'), JSON.stringify(last));
  const line = statusText(greenStatus({ root, stampRoot: root, now: start, history: () => [], values: () => ({ width: 1, plan_min: 10 }) })).split('\n').find(l => l.includes('두 번 빨강')) ?? '';
  want('the status line counts it and names the oldest', true, /기다림: 1 \(새 head 를 기다림 1\) · 가장 오래된 것 A1, \d\d-\d\d \d\d:\d\d 부터/u.test(line));
  ctx.recorder.event('judge.second-red-waits', { runsOfADay: red.runs, said, line });
  return failures.length ? simWorldFailure(failures.join(' ')) : { ok: true };
} }];
