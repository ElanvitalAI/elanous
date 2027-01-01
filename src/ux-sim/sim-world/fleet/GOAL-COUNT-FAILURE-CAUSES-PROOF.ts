// COUNT-FAILURE-CAUSES — 12-22 21:00~03:06: 109 fleet failures, 60 of them «unclassified», 19 of them finished work. Real: harvest,
// HQ publication, the policy and the letter to the owner. Replaced: the host, the bodies' words, HQ's push and the clock.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { harvestFunnel } from '../../../kit/fleet-conductor/harvest-funnel.js';
import { nodeShipRound } from '../../../kit/fleet-conductor/ship-round.js';
import type { GoalOutcome } from '../../../kit/fleet-conductor/execution-yield.js';
import { splitScene } from './GOAL-SPLIT-CARRIED-TO-HQ-PROOF.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

export const SCENES = ['every-failure-has-an-owner', 'unnamed-is-told', 'letter-lost', 'on-its-way', 'published', 'refused-for-good', 'nothing-to-publish', 'split-at-hq', 'words-before-class', 'refill-tells'] as const;
export type Scene = typeof SCENES[number];
const AT = '2026-12-22T16:00:00.000Z', HEAD = 'a'.repeat(40);
/** Real last words, by cause. A second answer of the same cause has a number behind `--`. */
const WORDS: Record<string, string> = {
  'checkout-race': "error: cannot lock ref 'refs/remotes/origin/main': is at fca97f02 but expected e158b4f8",
  'main-already-green': 'Could not reproduce: the named test passes on origin/main.',
  'test-not-on-main': 'The named test file does not exist on origin/main.',
  'push-refused': 'The commit is ready. Push was refused by the pre-push hook.',
  'relay-no-answer': 'Error: agent exited with code 1: HQ relay returned no final answer',
  'asks-to-split': 'No code changed. Needs decomposition: recovery and retirement are separate areas.',
  'ended-waiting': 'The fix is in place. Running the focused test now.',
  'read-only-body': 'BLOCKED: this is a read-only session, so nothing could be changed.',
  // 12-23 daytime: 28 failures «unnamed» and the hourly funnel said «unclassified» for all of them.
  'security-file-refused': 'incomplete blocked · workspace-requires-child-harness: subagent result not exported, security files changed: auth:src/els/holder.ts · no branch on the remote',
  'repository-incomplete': 'child-harness spawn: git worktree base sync failed — pinned base/history unavailable',
  'repository-incomplete--2': 'Error: git merge-base: ',
  'hq-not-known': 'needs a person (size → register → needs-human · board rows not written: A-1: Cannot route ledger write to HQ: expected one HQ in world facts, found 0 — no sub-cell launched)',
  'split-not-placed': 'decompose A: blocked — w0:A-1 failed 2/2 tries — #1: Conductor wait expired for A-1: awaiting conductor route',
  'turn-count-limit': 'Error: agent exited with code 1: max turns',
  'renewal-stopped': 'HQ stopped renewing this body for 30 min; the work is kept and no PR is opened',
  'push-refused--2': 'Publisher failed: git push timed out at 120000 ms while its hook ran; no PR returned. Commit preserved.',
  'push-refused--3': '지정된 게시 도구의 push가 120초에 타임아웃했으며, 확인 시 원격 브랜치도 없었습니다.',
  'test-not-on-main--2': '2 pass, 0 fail. Neither named test exists in the checkout or ran, so nothing is established.',
  'main-already-green--2': 'No code change was made.\nCHILD_RESULT A pr=none already-on-main ops/LEASE-EXTEND',
  'left-unfinished': 'Interim: main has a probe, but not the bundle. No implementation, tests or commit was completed.',
  // 12-23 night: twelve more of them.
  'slots-refused': 'Error: slot-timeout: no memory seat on far within 20 min: no-free-slot: ledger full: 3 running',
  'push-refused--4': 'Fixed and tested.\nRESULT: A blocked=approval:git-push the review of approvals refused the push',
  'goal-without-facts': 'Investigation incomplete: HQ trigger definition, command and failed-run stderr are needed.',
  'goal-forbids-its-file': 'incomplete blocked · terminal parked (failed) · goal-elaboration needs-human: goal-elaboration-protected-path (attempts: 2)',
  'left-unfinished--2': 'The task is **not complete**. An uncommitted change covers two sources; 15 focused tests pass.',
  'left-unfinished--3': 'incomplete blocked · the self-check did not pass · CAPSULE_KEPT A branch=capsule/a · last reply: it has to be checked again',
  'pr-not-confirmed': 'incomplete blocked · failed node open-pr (git) · salvaged to https://github.com/o/r/pull/44 (draft · capsule/a) — continue there',
};
const STRANGE = 'The lantern was already lit when I arrived.';

/** One capsule batch on one host whose bodies answered `said`; HQ's push answers `ship` in turn. */
function world(root: string, said: Record<string, string>, ship: ({ ok: true; pr: number; head: string } | { ok: false; detail: string })[] = [], mailWorks = true, state = 'done') {
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const ids = Object.keys(said), policy = loadFleetConductorPolicy();
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ pregates: {}, batches: { b: { id: 'b', host: 'far', goals: ids, at: AT, state: 'placed', account: null, executionPath: 'capsule', hostClass: 'spot' } },
    goals: Object.fromEntries(ids.map(id => [id, { id, title: id, version: 'sim', kind: 'implement', world: 'fleet', priority: 'P0', done: 'works', route: 'goal', why: '', goal: `# ${id} — do it\n\nDo it.`,
      status: 'placed', attempts: 0, at: AT, triedHosts: [], batch: 'b', host: 'far' }])) }));
  const mails: { to: string; body: string }[] = [], door = { mail: mailWorks };
  const ports = { hosts: () => ['far'], preemptible: () => true, prView: () => ({ state: 'OPEN', head: HEAD, isDraft: true, branch: 'fleet/x', base: 'main' }), crossStatus: () => new Map(), mainSubjectsRead: () => [],
    readBatch: () => JSON.stringify({ envelopes: ids.map(id => ({ id, state, summary: said[id] })) }), shipToHq: () => ship.shift() ?? { ok: false, detail: 'push: refused' },
    mail: (_key: string, _from: string, to: string, body: string) => { if (door.mail) mails.push({ to, body }); return door.mail; } } satisfies Partial<Record<keyof ConductorPorts, unknown>>;
  const d: ConductorDeps = { dir, now: new Date(Date.parse(AT) + 600_000), runId: 'sim', policy, ports: ports as unknown as ConductorPorts };
  const rows = (): GoalOutcome[] => readLedger(d).batches['b']!.outcomes ?? [];
  return { d, mails, door, rows, retries: policy.ship.retryMax };
}

export async function redOf(scene: Scene, ctx: SimWorldScenarioContext): Promise<string | null> {
  const root = ctx.universeRoot, answer = 'Recovery reads the rule. Two tests pass.', shipping = { A: `${answer}\nCAPSULE_SHIP A branch=fleet/implement-a head=cccccccccccccccccccccccccccccccccccccccc` };
  const settle = (ok: boolean, seen: unknown) => ok ? null : JSON.stringify(seen);
  if (scene === 'every-failure-has-an-owner') {
    const w = world(root, Object.fromEntries(Object.entries(WORDS).map(([cause, words]) => [cause.toUpperCase(), words])));
    nodeHarvest(w.d);
    const seen = w.rows().map(o => [o.goal.toLowerCase().split('--')[0], o.cause, !!o.action && !!o.owner]);
    // the hourly count that people read says the same cause
    const top = harvestFunnel(readLedger(w.d), () => false, 0).flatMap(row => row.unfinished);
    return settle(seen.length === Object.keys(WORDS).length && seen.every(([goal, cause, owned]) => goal === cause && owned) && !w.mails.length
      && top[0]?.reason === 'push-refused' && top[0].goals === 4 && top.every(row => row.reason in WORDS), [seen, w.mails, top]);
  }
  if (scene === 'unnamed-is-told' || scene === 'letter-lost') {
    const lost = scene === 'letter-lost', w = world(root, { ODD: STRANGE, KNOWN: WORDS['checkout-race']! }, [], !lost);
    nodeHarvest(w.d);
    const first = w.mails.length;
    w.door.mail = true;
    nodeHarvest(w.d); nodeHarvest(w.d);
    const letter = w.mails[0], owner = w.rows().find(o => o.goal === 'ODD')?.owner;
    return settle(first === (lost ? 0 : 1) && w.mails.length === 1 && letter?.to === owner && letter!.body.includes(`ODD · far · b: ${STRANGE}`) && !letter!.body.includes('KNOWN'), [first, w.mails, w.rows()]);
  }
  if (scene === 'split-at-hq') {
    // a real body on a host that knows no HQ: its answer carries the split, and the harvest puts the steps in the cell
    const split = await splitScene('no-hq', root, ctx.random), row = readLedger({ dir: join(root, 'loop-agents', 'fleet-conductor') }).batches['b']!.outcomes?.[0];
    return settle(split.steps.length === 2 && row?.class === 'handed-over' && !row.cause && !row.failureClass, [split.written, row]);
  }
  if (scene === 'words-before-class') {
    // its class fits an earlier row (body-time-limit) and its words a later one
    const w = world(root, { A: 'needs-decision: which price applies?' }, [], true, 'timeout');
    nodeHarvest(w.d);
    const row = w.rows()[0];
    return settle(row?.class === 'timeout' && row.cause === 'needs-decision', row);
  }
  if (scene === 'refill-tells') {
    const w = world(root, { ODD: STRANGE });
    nodeHarvest(w.d, undefined, new Set(['b']));
    const told = w.rows()[0]?.told, letters = w.mails.length;
    nodeHarvest(w.d);
    return settle(letters === 1 && told === true && w.mails.length === 1 && w.mails[0]!.body.includes(STRANGE), [letters, w.mails, w.rows()]);
  }
  const no = { ok: false as const, detail: 'push: fetch first' };
  const w = world(root, shipping, scene === 'published' ? [no, { ok: true, pr: 7, head: HEAD }] : scene === 'nothing-to-publish' ? [{ ok: false, detail: 'nothing to ship: no commit' }] : []);
  nodeHarvest(w.d);
  await nodeShipRound(w.d);
  const first = { ...w.rows()[0]! };
  const waits = first.class === 'handed-over' && !first.cause && !first.failureClass && first.reason.includes(answer);
  if (scene === 'on-its-way') return settle(waits, first);
  if (scene === 'nothing-to-publish') return settle(first.class === 'agent-fail' && !!first.cause && !!first.owner && first.reason.startsWith(answer), first);
  for (let n = 1; n < w.retries; n++) await nodeShipRound(w.d);
  const last = w.rows()[0]!;
  if (scene === 'published') return settle(waits && last.class === 'pr' && !last.cause && !last.failureClass, [first, last]);
  return settle(waits && last.class === 'agent-fail' && last.cause === 'push-refused' && !!last.owner && last.reason.includes('push: refused') && last.reason.split(answer).length === 2, [first, last]);
}

export const simWorldScenarios: readonly SimWorldScenario[] = SCENES.map((scene, i) => ({
  id: `GOAL-COUNT-FAILURE-CAUSES-PROOF${i ? `-${scene.toUpperCase()}` : ''}`,
  title: `Every fleet failure says why and who: ${scene}`,
  async run(ctx) { const red = await redOf(scene, ctx); return red ? simWorldFailure(red) : { ok: true }; },
}));
