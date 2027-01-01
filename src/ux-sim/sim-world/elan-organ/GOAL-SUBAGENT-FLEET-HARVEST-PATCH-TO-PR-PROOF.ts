// Synthetic L2 completion enters the live conductor harvest door. Git, salvage and handoff are real;
// only the PR transport is a port. Workspace allocation / AgentRegistry remain owned by the capsule-path cell.
import { nodeShipRound } from '../../../kit/fleet-conductor/ship-round.js';
import { execFileSync, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createChildHarnessFleetDriver } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet-policy.js';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ledgerPath, loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadHeteroBodyContract } from '../../../kit/hetero-body/contract.js';
import { receiveHandoff, writeBodyHandoff } from '../../../worker/child-work-graph.js';
import { endAfterShip, loadShipToHqPolicy, shipLocal } from '../../../worker/capsule-ship-to-hq.js';
import { endAfterSalvage, loadSalvagePushPolicy, salvagePush } from '../../../worker/capsule-salvage-push.js';
import { salvageAndRemoveCapsuleWorktree } from '../../../worker/fleet-child-harness-worktree.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import { childHarnessIncompleteSummary } from '../../../worker/fleet-child-harness.js';
import { workerFleetPolicyPath } from '../../../worker/fleet.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const at = '2026-12-21T10:00:00.000Z';
const now = new Date('2026-12-21T10:12:00.000Z');
const goal = 'SYNTHETIC-PATCH';
function agentRuntime() { return 'eln'; }
const end = { state: 'done', turns: 1, sessionId: null, reason: 'synthetic completion', reply: 'Edit complete' } as const;

function fixture(root: string, empty: boolean, ship = true) {
  const repo = join(root, 'repo'); mkdirSync(repo, { recursive: true });
  const git = (cwd: string, args: readonly string[]) => execFileSync('git', ['-C', cwd,
    '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git(repo, ['init', '-q', '-b', 'main']);
  writeFileSync(join(repo, 'result.txt'), 'before\n'); git(repo, ['add', '.']); git(repo, ['commit', '-qm', 'base']);
  const base = git(repo, ['rev-parse', 'HEAD']);
  git(repo, ['init', '-q', '--bare', join(root, 'remote.git')]);
  git(repo, ['remote', 'add', 'origin', join(root, 'remote.git')]); git(repo, ['push', '-qu', 'origin', 'main']);
  const checkout = join(root, 'checkout'); git(repo, ['worktree', 'add', '-q', '--detach', checkout, base]);
  if (!empty) {
    writeFileSync(join(checkout, 'result.txt'), 'after\n');
    git(checkout, ['add', '.']); git(checkout, ['commit', '-qm', 'subagent edit']);
  }
  const shipped = ship ? shipLocal({ id: 'synthetic', goalId: goal, goal: 'Edit result.txt', baseSha: base, end,
    policy: loadShipToHqPolicy(workerFleetPolicyPath()), git: args => git(checkout, args) }) : { branch: null, head: null, line: 'local salvage' };
  const completed = endAfterShip(empty ? { ...end, state: 'blocked', reason: 'done without artifact' } : end, shipped);
  const summary = completed.state === 'done' ? completed.reply : childHarnessIncompleteSummary(completed);
  return { root, repo, git, base, checkout, shipped, summary };
}

async function harvest(ctx: SimWorldScenarioContext, f: ReturnType<typeof fixture>, body: 'subagent' | 'child-harness', refused: boolean, state: 'done' | 'failed' = 'done') {
  const dir = join(ctx.universeRoot, body, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
  const g: GoalRow = { id: goal, version: '0.4.24', priority: 'P0', title: 'Synthetic edit', kind: 'implement', world: 'elan-organ',
    done: 'Open a PR for the committed edit', route: 'goal', why: 'synthetic', at, status: 'placed', batch: 'batch', attempts: 0, triedHosts: [] };
  const ledger: Ledger = { goals: { [goal]: g }, pregates: {}, batches: { batch: { id: 'batch', host: 'synthetic-worker', goals: [goal], at,
    state: 'placed', account: null, executionPath: 'capsule', hostClass: 'local', goalKinds: { [goal]: 'implement' } } } };
  let drafts = 0; let refuse = refused;
  const draftRequests: (boolean | undefined)[] = [];
  const ports = { hosts: () => ['synthetic-worker'], prView: () => null, crossStatus: () => new Map(),
    // A local subagent must not need a spot-host fact to hand its committed work to HQ.
    preemptible: () => body === 'child-harness',
    readBatch: () => JSON.stringify({ envelopes: [{ id: goal, state, body, summary: f.summary,
      measurement: { driver: body, minutes: 12, rss_mb: 128 } }] }),
    shipToHq: () => {
      const result = salvagePush({ id: 'synthetic', goal: 'Edit result.txt', baseSha: f.base, end,
        policy: loadSalvagePushPolicy(workerFleetPolicyPath()), ops: { git: args => f.git(f.checkout, args),
          openDraftPr: request => { drafts++; draftRequests.push(request.draft); if (refuse) throw Error('Synthetic PR door refusal'); return 'https://example.invalid/repo/pull/123'; } } });
      return result.prUrl ? { ok: true, pr: 123, head: f.git(f.checkout, ['rev-parse', 'HEAD']) }
        : { ok: false, detail: result.line };
    },
  } as unknown as ConductorPorts;
  const d: ConductorDeps = { dir, now, ports, policy: loadFleetConductorPolicy(), runId: ctx.scenarioId };
  writeFileSync(ledgerPath(d), JSON.stringify(ledger));
  nodeHarvest(d); await nodeShipRound(d);
  const events = () => readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(s => JSON.parse(s));
  return { d, rows: () => readLedger(d), events, drafts: () => drafts, draftRequests, retry: async () => { refuse = false; nodeHarvest(d); await nodeShipRound(d); } };
}

function judge(ctx: SimWorldScenarioContext, checks: Record<string, boolean>) {
  ctx.recorder.event('subagent-harvest.judgment', { checks });
  const failed = Object.keys(checks).filter(k => !checks[k]);
  return failed.length ? { ok: false as const, diff: failed.join(', ') } : { ok: true as const };
}

const shipScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SUBAGENT-FLEET-HARVEST-PATCH-TO-PR-PROOF', title: 'Local subagent commits use the capsule ship, PR and outcome envelope',
  async run(ctx) {
    // The named contract proof also covers the local no-commit regression.
    const local = await localSalvage(ctx, 'empty');
    if (!local.ok) return local;
    const f = fixture(join(ctx.universeRoot, 'git'), false);
    const sub = await harvest(ctx, f, 'subagent', false); const child = await harvest(ctx, f, 'child-harness', false);
    for (const [body, requests] of [['subagent', sub.draftRequests], ['child-harness', child.draftRequests]] as const) {
      if (requests.length !== 1 || requests[0] !== true)
        return { ok: false as const, diff: `${body} salvage draft requests expected [true], observed ${JSON.stringify(requests)}.` };
    }
    const row = sub.rows().batches.batch!.outcomes?.[0]; const other = child.rows().batches.batch!.outcomes?.[0];
    const art = join(ctx.universeRoot, 'artifacts'); mkdirSync(art);
    writeFileSync(join(art, 'result.txt'), 'after\n');
    writeFileSync(join(art, 'result.artifact.json'), JSON.stringify({ apiVersion: 'elanous/elan-artifact@1', id: 'body.result', kind: 'doc',
      title: 'Result', path: 'result.txt', producedBy: { elan: 'synthetic', template: 'work-graph', role: 'writer' }, version: 1, facts: {} }));
    const contract = loadHeteroBodyContract();
    const handoff = writeBodyHandoff(contract, { artifactsDir: art, node: 'synthetic', endState: 'done', stopReason: null });
    nodeHarvest(sub.d); await nodeShipRound(sub.d);
    return judge(ctx, {
      shipped: sub.drafts() === 1 && sub.rows().goals[goal]?.pr === 123 && !!sub.rows().pregates['123'],
      outcome: row?.class === 'pr' && row.body === 'subagent' && row.peakRssMb === 128,
      parity: !!row && !!other && JSON.stringify({ ...row, body: 'child-harness' }) === JSON.stringify(other),
      durable: JSON.stringify(sub.events().find(e => e.kind === 'harvest-outcome-updated')?.outcome) === JSON.stringify(row),
      once: sub.events().filter(e => e.kind === 'batch-harvested').length === 1,
      handoff: !!handoff.reference && receiveHandoff(contract, handoff.reference).outcome === 'ready',
    });
  },
}, {
  id: 'SUBAGENT-HARVEST-NO-COMMIT', title: 'Zero commits retains a no-change row without inventing a PR',
  async run(ctx) {
    const f = fixture(join(ctx.universeRoot, 'git'), true); const h = await harvest(ctx, f, 'subagent', false);
    const row = h.rows().batches.batch!.outcomes?.[0];
    return judge(ctx, { noChange: row?.class === 'no-change' && row.body === 'subagent',
      noPr: h.drafts() === 0 && Object.keys(h.rows().pregates).length === 0 && !h.rows().batches.batch!.produced,
      notVerified: h.rows().goals[goal]?.status !== 'done',
      durable: h.events().find(e => e.kind === 'batch-harvested')?.outcomes?.[0]?.class === 'no-change' });
  },
}, {
  id: 'SUBAGENT-HARVEST-PR-REFUSED', title: 'A refused PR keeps a salvage patch and retries the existing branch',
  async run(ctx) {
    const f = fixture(join(ctx.universeRoot, 'git'), false); const h = await harvest(ctx, f, 'subagent', true);
    const row = h.rows().batches.batch!.outcomes?.[0];
    const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: 'synthetic', repo: f.repo }),
      universe: 'sim', stateRoot: join(f.root, 'state'), configDir: join(f.root, 'config'), prodRoot: join(f.root, 'prod'), stateDirSource: 'sim' }, loadElanWorkdirPolicy());
    const cleanup = salvageAndRemoveCapsuleWorktree({ repo: f.repo, worktree: f.checkout, baseSha: f.base, workdir,
      salvageDir: join(f.root, 'salvage'), ended: 'failed', endState: 'blocked', endReason: 'Synthetic PR door refusal' }, f.git, () => now);
    const patch = cleanup.salvaged.find(p => p.endsWith('.patch'));
    // A refused push that will be tried again is «handed-over», not yet a failure (#51313): the class comes with the last try.
    const failed = row?.class === 'handed-over' && !row.failureClass && row.reason.includes('Synthetic PR door refusal') && row.reason.includes('preserved branch');
    const retained = !!patch && existsSync(patch) && readFileSync(patch, 'utf8').includes('+after');
    const uncounted = !h.rows().batches.batch!.produced;
    await h.retry();
    const recovered = h.rows().batches.batch!.outcomes?.[0];
    return judge(ctx, { failed: !!failed, retained, uncounted, recovered: recovered?.class === 'pr' && !recovered.failureClass,
      sameBatch: h.events().filter(e => e.kind === 'batch-harvested').length === 1,
      sameRow: h.rows().batches.batch!.outcomes?.length === 1, drafts: h.drafts() === 2 });
  },
}];

// L2 local salvage uses the same completion/harvest doors, without the HQ ship transport.
export async function localSalvage(ctx: SimWorldScenarioContext, mode: 'commit' | 'empty' | 'refused') {
  const f = fixture(join(ctx.universeRoot, `local-${mode}`), mode === 'empty', false);
  const initial = { ...end, reply: mode === 'empty' ? 'verdict=needs-design' : end.reply, state: 'blocked' as const, reason: 'done without artifact: no PR named' };
  let drafts = 0;
  let requestedDraft: boolean | undefined;
  const result = salvagePush({ id: 'local', goalId: goal, goal: 'Edit result.txt', baseSha: f.base, end: initial,
    policy: loadSalvagePushPolicy(workerFleetPolicyPath()), ops: { git: args => f.git(f.checkout, args),
      openDraftPr: request => { drafts++; requestedDraft = request.draft; if (mode === 'refused') throw Error('Synthetic PR door refusal'); return 'https://example.invalid/repo/pull/123'; } } });
  if (mode === 'commit' && requestedDraft !== true)
    return { ok: false as const, diff: `Salvage PR draft expected true, observed ${String(requestedDraft)}.` };
  const completed = endAfterSalvage(initial, result);
  // Exercise the real child driver as well as local git salvage for the verdict + no-change case.
  if (mode === 'empty') {
    const driver = createChildHarnessFleetDriver({
      git: (cwd, args) => f.git(cwd, args),
      start: () => {
        const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
        child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => true;
        setTimeout(() => {
          child.stdout.emit('data', Buffer.from(JSON.stringify({ sessionId: 'fixture', reply: 'verdict=needs-design\nCHILD_HARNESS_END blocked need design' }) + '\n'));
          child.emit('close', 0);
        }, 1);
        return child as unknown as ChildProcess;
      },
      rssBytes: () => null,
      openDraftPr: () => { throw Error('zero-commit result cannot open a PR'); },
    }, { afterDone: null, shipToHqPolicy: null, continueSettings: { maxContinues: 0, perTurnWallMs: 900000 },
      env: { ...process.env, ELANOUS_UNIVERSE_HEAD_SHA: undefined } });
    const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
    let finished!: () => void;
    const done = new Promise<void>(resolve => { finished = resolve; });
    const request = { goal: 'Edit result.txt', owner: 'fixture', params: { repo: f.repo, goalId: goal, runtime: agentRuntime() } };
    const spawned = await driver.spawn(request, policy, event => { if (event.kind === 'result') finished(); });
    await done;
    const collected = await driver.collect!(spawned.ref, policy, 'failed');
    f.summary = collected.result?.summary ?? '';
    if (!f.summary.includes('verdict=needs-design') || !f.summary.includes(`CAPSULE_NO_CHANGE ${goal} base=${f.base}`))
      return { ok: false as const, diff: `child-driver-no-change ${f.summary}` };
    await driver.cleanup!(spawned.ref, policy);
  } else {
    // runFleetBatch appends this marker to successful PR-bearing completion envelopes.
    f.summary = completed.state === 'done' ? `${completed.reply}\nCHILD_RESULT ${goal} pr=123`
      : childHarnessIncompleteSummary(completed);
  }
  const sub = await harvest({ ...ctx, universeRoot: join(ctx.universeRoot, mode) }, f, 'subagent', false, completed.state === 'done' ? 'done' : 'failed');
  const child = await harvest({ ...ctx, universeRoot: join(ctx.universeRoot, mode) }, f, 'child-harness', false, completed.state === 'done' ? 'done' : 'failed');
  const row = sub.rows().batches.batch!.outcomes?.[0];
  const other = child.rows().batches.batch!.outcomes?.[0];
  if (mode === 'empty') {
    nodeHarvest(sub.d); nodeHarvest(child.d);
  }
  // A failure gets the number of its own inbox case after the harvest was written down: every other field is the same.
  const same = (o: object | undefined) => JSON.stringify({ ...o, inboxCase: undefined });
  const checks: Record<string, boolean> = {
    parity: !!row && !!other && !row.inboxCase === !other.inboxCase && same({ ...row, body: 'child-harness' }) === same(other),
    durable: !!row && same(sub.events().find(e => e.kind === 'batch-harvested')?.outcomes?.[0]) === same(row),
    noHqShip: sub.drafts() === 0 && child.drafts() === 0,
  };
  if (mode === 'commit') {
    Object.assign(checks, { pr: drafts === 1 && row?.class === 'pr' && sub.rows().goals[goal]?.pr === 123,
      queued: !!sub.rows().pregates['123'], pushed: result.pushed && !!result.prUrl });
  } else {
    Object.assign(checks, { noPr: !sub.rows().batches.batch!.produced && Object.keys(sub.rows().pregates).length === 0,
      notVerified: sub.rows().goals[goal]?.status !== 'done' });
    if (mode === 'empty') Object.assign(checks, {
      noChange: row?.class === 'no-change' && other?.class === 'no-change' && drafts === 0 && !result.pushed,
      noChangeEvent: sub.events().find(e => e.kind === 'batch-harvested')?.outcomes?.[0]?.class === 'no-change'
        && child.events().find(e => e.kind === 'batch-harvested')?.outcomes?.[0]?.class === 'no-change',
      exactlyOnce: sub.events().filter(e => e.kind === 'batch-harvested').length === 1
        && child.events().filter(e => e.kind === 'batch-harvested').length === 1
        && sub.rows().batches.batch!.outcomes?.length === 1 && child.rows().batches.batch!.outcomes?.length === 1,
    });
    else {
      const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: 'local', repo: f.repo }),
        universe: 'sim', stateRoot: join(f.root, 'state'), configDir: join(f.root, 'config'), prodRoot: join(f.root, 'prod'), stateDirSource: 'sim' }, loadElanWorkdirPolicy());
      const cleanup = salvageAndRemoveCapsuleWorktree({ repo: f.repo, worktree: f.checkout, baseSha: f.base, workdir,
        salvageDir: join(f.root, 'salvage'), ended: 'failed', endState: 'blocked', endReason: completed.reason }, f.git, () => now);
      const patch = cleanup.salvaged.find(p => p.endsWith('.patch'));
      Object.assign(checks, { refusal: drafts === 1 && !result.prUrl && row?.reason.includes('Synthetic PR door refusal'),
        retained: !!patch && readFileSync(patch, 'utf8').includes('+after'),
        remoteKept: !!result.branch && f.git(f.repo, ['show', `origin/${result.branch}:result.txt`]) === 'after' });
    }
  }
  return judge(ctx, checks);
}

export const localSalvageScenarios: readonly SimWorldScenario[] = [
  { id: 'SUBAGENT-LOCAL-HARVEST-PR', title: 'Local committed subagent output opens one draft and matches the child outcome', run: ctx => localSalvage(ctx, 'commit') },
  { id: 'SUBAGENT-LOCAL-HARVEST-NO-COMMIT', title: 'L2: local zero-commit salvage produces a durable no-change outcome', run: ctx => localSalvage(ctx, 'empty') },
  { id: 'SUBAGENT-LOCAL-HARVEST-PR-REFUSED', title: 'L2: refused local PR preserves the committed patch without counting output', run: ctx => localSalvage(ctx, 'refused') },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [...shipScenarios, ...localSalvageScenarios];
