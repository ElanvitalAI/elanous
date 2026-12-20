import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { dispatchClaim } from '../../../kit/gate-desk/index.js';
import { withReviewLoopStateLock } from '../../../kit/review-loop/engine.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { repairPorts, runReviewRepair } from '../../../kit/gate-desk/review-repair.js';
import { directionRowOf, loadReviewRoundsPolicy, readRoundsLedger } from '../../../kit/review-rounds/index.js';
import { planReviewRoundsLive, recordReviewDirection } from '../../../kit/review-rounds/live.js';
import { directReviewRounds } from '../../../kit/review-rounds/directions.js';
import { readPrReviewRows } from '../../../kit/review-loop/r1-eval.js';
import type { SimWorldScenario } from '../types.js';

export async function proveDirections(root: string) {
  const dir = join(root, 'review-results');
  mkdirSync(dir, { recursive: true });
  const policy = loadReviewRoundsPolicy(), mail: string[] = [];
  const home = dirname(join(root, policy.ledger));
  const checkLocked = () => assert.throws(() => withReviewLoopStateLock(home, () => {}, { waitMs: 0 }), /lock busy/);
  const rows = () => readRoundsLedger(root, policy);
  const direction = (pr: number) => directionRowOf(rows(), pr);
  let now = new Date('2026-12-20T00:00:00Z');
  const tick = (pr: number, head: string) => directReviewRounds(root, [{ number: pr, headRefOid: head,
    files: [{ path: pr === 3 ? 'src/auth/session.ts' : 'src/work.ts' }] }], now,
    { ...repairPorts(root, now), post(to, body) { if (pr === 6) checkLocked(); mail.push(to + ' ' + body); } });
  async function round(pr: number, n: number, count: number, edge = false) {
    const head = n.toString().repeat(40);
    now = new Date(+now + 1000);
    const mustFix = Array.from({ length: count }, (_, i) => pr === 6 ? 'runner timeout' : 'missing check ' + i);
    const history = readPrReviewRows(pr, root);
    const field = planReviewRoundsLive({ pr: String(pr), head, root, mode: n === 1 ? 'r1' : 'gate', r1Head: '1'.repeat(40),
      r1Core: history[0]?.row.mustFix as string[] ?? mustFix, open: edge ? 1 : Math.min(count, (history[0]?.row.mustFix as string[] ?? mustFix).length), splitSuggested: false,
      roundCap: 5, rows: history, title: '', owner: 'DSP', board: () => pr === 8 ? [{ id: 'A', status: 'yellow', predecessors: [{ id: 'PRE', status: 'yellow' }] }] : [],
      gh: () => ({ status: 0, stdout: JSON.stringify({ mergeable: pr === 7 ? 'CONFLICTING' : 'MERGEABLE' }) }) })!.field;
    const row = { pr, headCommit: head, at: now.toISOString(), reviewed: true, reviewRounds: field, verdict: edge ? 'warn' : 'fail',
      modelVerdict: 'fail', mustFix: pr === 5 ? null : mustFix, findings: edge ? [{ class: 'edge', text: 'boundary' }] : undefined };
    const suffix = `${pr}-${head.slice(0, 12)}.json`;
    if (pr === 9) writeFileSync(join(dir, 'alias-' + suffix), JSON.stringify(row));
    writeFileSync(join(dir, 'pr-' + suffix), pr === 9 ? '{' : JSON.stringify(row));
    await tick(pr, head);
    return head;
  }
  await round(1, 1, 6);
  assert.equal(direction(1)?.by, 'REVIEW-LOOP');
  await round(1, 2, 9);
  await round(1, 3, 12);
  assert.deepEqual(direction(1)?.facts?.counts, [6, 9, 12]);
  assert.equal(direction(1)?.choice, 'close');
  assert.equal(mail.filter(m => m.startsWith('BRD #1@') && m.includes('recell')).length, 1);
  for (const pr of [2, 3]) {
    now = new Date(+now + 3_600_001);
    await round(pr, 1, 8);
    await round(pr, 2, 4);
    const head = await round(pr, 3, 0, true);
    await tick(pr, head);
    assert.equal(direction(pr)?.choice, 'core-edge-split');
    assert.equal(direction(pr)?.facts?.closedShare, 7 / 8);
  }
  assert.equal(mail.filter(m => m.startsWith('OP #2@')).length, 1);
  assert.ok(!mail.some(m => m.startsWith('OP #3@')));
  await round(4, 1, 1);
  const head = await round(4, 2, 1);
  assert.ok(rows().some(r => r.kind === 'review-act' && r.pr === 4 && r.state === 'queued'));
  now = new Date(+now + 3_600_001);
  await tick(4, head);
  const desk = liveDeskStore(root);
  const job = desk.list().find(j => j.kind === 'review-repair' && j.params.pr === '4' && j.params.head === head)!;
  assert.equal(job.status, 'queued');
  const host = crypto.randomUUID();
  let run: ReturnType<typeof runReviewRepair> | undefined;
  const report = dispatchClaim(desk, loadJobKinds(), { nowMs: +now, runnerHost: crypto.randomUUID(), alive: () => true, kill: () => assert.fail(),
    room: lane => lane === 'ta-launch' ? [{ host, free: 1, hq: false }] : [],
    launch(j) { run = runReviewRepair(root, j.key, j.attempt, new Map([[4, head]])); return process.pid; } }, job.key);
  assert.deepEqual(report.launched, [{ key: job.key, kind: job.kind, host }]);
  await run;
  const done = desk.read(job.key);
  assert.equal(done?.host, host);
  assert.equal(done?.status, 'done', done?.result?.why);
  const path = join(root, 'loop-agents/fleet-conductor/ledger.json');
  const ledger = JSON.parse(readFileSync(path, 'utf8')), goal = ledger.goals['LAND-REPAIR-4'];
  assert.deepEqual([done?.result?.outTail, goal.status, goal.repairHead, goal.deskHost], ['conductor:LAND-REPAIR-4', 'routed', head.slice(0, 12), host]);
  assert.ok(!mail.some(m => m.startsWith('RUN-DOCTOR')));
  goal.status = 'failed';
  writeFileSync(path, JSON.stringify(ledger));
  await tick(4, head);
  assert.ok(mail.some(m => m.startsWith('RUN-DOCTOR #4@') && m.includes('died')));
  await round(4, 3, 1);
  assert.ok(mail.some(m => m.includes('same failure')));
  await round(5, 1, 1);
  assert.equal(direction(5), null);
  assert.ok(mail.some(m => m.startsWith('REVIEW-LOOP #5 ')));
  for (const [pr, choice, to, action] of [[6, 're-pregate', 'DSP', 'pregate-light'], [7, 'smart-merge', 'TRAIN-MANAGER', 'merge main'], [8, 'prerequisite', 'BRD', 'PRE']] as const) {
    const h = await round(pr, 1, 1);
    await tick(pr, h);
    assert.equal(direction(pr)?.choice, choice);
    assert.equal(mail.filter(m => m.startsWith(`${to} #${pr}@`) && m.includes(action)).length, 1);
  }
  await round(9, 1, 1);
  assert.ok(rows().some(r => r.pr === 9 && r.kind === 'review-direction-required'));
  assert.ok(!direction(9) && !desk.list().some(j => j.params.pr === '9'));
  recordReviewDirection(root, { pr: 10, by: 'OP', choice: 'continue', now, get reason() {
    checkLocked();
    return 'Human decision';
  } });
  await round(10, 1, 1);
  assert.equal(direction(10)?.by, 'OP');
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REVIEW-LOOP-ELAN-BODY-DOORS-PROOF', title: 'Review loop decides and acts on canonical review rounds',
  async run(ctx) { await proveDirections(ctx.universeRoot); return { ok: true }; },
}];
