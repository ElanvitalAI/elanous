import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { dispatchClaim } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { repairPorts, runReviewRepair } from '../../../kit/gate-desk/review-repair.js';
import { withReviewLoopStateLock } from '../../../kit/review-loop/engine.js';
import { directReviewRounds } from '../../../kit/review-rounds/directions.js';
import { appendRoundsLedger, directionRowOf, loadReviewRoundsPolicy, readRoundsLedger } from '../../../kit/review-rounds/index.js';
import { planReviewRoundsLive, recordReviewDirection } from '../../../kit/review-rounds/live.js';
import type { SimWorldScenario } from '../types.js';

const now = new Date('2026-12-20T00:00:00Z');
const head = 'a'.repeat(40);
const pr = 71;
function setup(root: string) {
  const dir = join(root, 'review-results');
  mkdirSync(dir, { recursive: true });
  const policy = loadReviewRoundsPolicy();
  const mustFix = ['Missing check'];
  const field = planReviewRoundsLive({ pr: String(pr), head, root, mode: 'r1', r1Head: head, r1Core: mustFix, open: 1,
    splitSuggested: false, roundCap: 5, rows: [], title: '', owner: 'DSP', board: () => [],
    gh: () => ({ status: 0, stdout: JSON.stringify({ mergeable: 'MERGEABLE' }) }) })!.field;
  const row = { pr, headCommit: head, at: now.toISOString(), reviewed: true, reviewRounds: field,
    verdict: 'fail', modelVerdict: 'fail', mustFix };
  const canonical = join(dir, `pr-${pr}-${head.slice(0, 12)}.json`);
  writeFileSync(canonical, JSON.stringify(row));
  const rows = () => readRoundsLedger(root, policy);
  const messages: string[] = [];
  const tick = (ports = repairPorts(root, now)) => directReviewRounds(root, [{ number: pr, headRefOid: head,
    files: [{ path: 'src/work.ts' }] }], now, { ...ports, post(_to, body) { messages.push(body); } });
  return { dir, policy, row, canonical, rows, messages, tick };
}

async function race(root: string) {
  const s = setup(root);
  const home = dirname(join(root, s.policy.ledger));
  // The writer is paused inside its real entry point. The automatic tick starts while
  // that writer holds the shared lock, and resumes after the human row is committed.
  appendRoundsLedger(root, s.policy, { kind: 'review-act', at: now.toISOString(), pr, head, door: 'review-repair-request',
    to: 'REVIEW-LOOP', line: 'Prior repair', state: 'sent', job: 'prior-job' });
  let tick: Promise<number> | undefined;
  const result = recordReviewDirection(root, { pr, head, choice: 'continue', by: 'OP', now, get reason() {
    assert.throws(() => withReviewLoopStateLock(home, () => {}, { waitMs: 0 }), /lock busy/);
    tick = s.tick({ ...repairPorts(root, now), dead: async () => false });
    return 'Human decision';
  } });
  assert.equal(result.ok, true);
  await tick;
  assert.equal(directionRowOf(s.rows(), pr)?.by, 'OP');
  assert.equal(s.rows().filter(r => r.kind === 'review-direction' && r.pr === pr).length, 1);
  assert.equal(liveDeskStore(root).list().length, 0);
}

async function corrupt(root: string) {
  const s = setup(root);
  writeFileSync(join(s.dir, `alias-${pr}-${head.slice(0, 12)}.json`), JSON.stringify(s.row));
  writeFileSync(s.canonical, '{');
  await s.tick();
  assert.ok(s.rows().some(r => r.kind === 'review-direction-required' && r.pr === pr && r.head === head));
  assert.equal(directionRowOf(s.rows(), pr), null);
  assert.equal(liveDeskStore(root).list().length, 0);
  assert.ok(s.messages.some(m => m.includes('direction-required')));
}

async function dispatch(root: string) {
  const s = setup(root);
  await s.tick();
  const desk = liveDeskStore(root);
  const job = desk.list().find(j => j.kind === 'review-repair' && j.params.pr === String(pr));
  assert.ok(job);
  assert.equal(job.status, 'queued');
  const host = crypto.randomUUID();
  let run: ReturnType<typeof runReviewRepair> | undefined;
  const report = dispatchClaim(desk, loadJobKinds(), { nowMs: +now, runnerHost: crypto.randomUUID(), alive: () => true,
    kill: () => assert.fail('Unexpected kill'), room: lane => lane === 'ta-launch' ? [{ host, free: 1, hq: false }] : [],
    launch(j) { run = runReviewRepair(root, j.key, j.attempt, new Map([[pr, head]])); return process.pid; } }, job.key);
  assert.deepEqual(report.launched, [{ key: job.key, kind: job.kind, host }]);
  assert.ok(run);
  await run;
  const done = desk.read(job.key);
  const ledger = JSON.parse(readFileSync(join(root, 'loop-agents/fleet-conductor/ledger.json'), 'utf8'));
  const goal = ledger.goals[`LAND-REPAIR-${pr}`];
  assert.deepEqual([done?.status, done?.host, done?.result?.outTail, goal?.status, goal?.repairHead, goal?.deskHost],
    ['done', host, `conductor:LAND-REPAIR-${pr}`, 'routed', head.slice(0, 12), host]);
}

const scenes = [
  ['direction-human-race', race], ['canonical-review-corrupt', corrupt], ['desk-dispatch-repair', dispatch],
] as const;
async function checked(run: (root: string) => Promise<void>, root: string) {
  try { await run(root); return { ok: true as const }; }
  catch (error) { return { ok: false as const, reason: 'Scene did not produce the expected result', diff: String(error) }; }
}
export const simWorldScenarios: readonly SimWorldScenario[] = [
  ...scenes.map(([id, run]) => ({ id, title: id, run: (ctx: { universeRoot: string }) => checked(run, ctx.universeRoot) })),
  { id: 'S58-010-SCENES', title: 'Review finding scenes', async run(ctx) {
    for (const [id, run] of scenes) {
      const result = await checked(run, join(ctx.universeRoot, id));
      if (!result.ok) return { ...result, diff: `${id}: ${result.diff}` };
    }
    return { ok: true };
  } },
];
