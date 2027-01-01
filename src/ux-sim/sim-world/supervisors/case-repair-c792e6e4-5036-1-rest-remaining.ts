// Exercise the actual HQ shipping entry against a synthetic local forge.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { liveShipToHq, loadFleetConductorPolicy, nodePlace, type BatchGoalRow, type ConductorDeps, type ShipToHqResult } from '../../../kit/fleet-conductor/graph-nodes.js';
import { branchOf, writeGoal, shipGoalText, type Candidate } from '../../../kit/fleet-conductor/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function setup(root: string, branch = 'fleet/cell') {
  const remote = join(root, 'origin.git'), hq = join(root, 'hq');
  mkdirSync(remote, { recursive: true }); mkdirSync(hq, { recursive: true });
  const env = { ...process.env, GIT_AUTHOR_NAME: 'Sim', GIT_AUTHOR_EMAIL: 'sim@example.invalid', GIT_COMMITTER_NAME: 'Sim', GIT_COMMITTER_EMAIL: 'sim@example.invalid' };
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git(remote, 'init', '-q', '--bare', '-b', 'main');
  git(hq, 'init', '-q', '-b', 'main');
  git(hq, 'commit', '-q', '--allow-empty', '-m', 'base');
  git(hq, 'remote', 'add', 'origin', remote); git(hq, 'push', '-q', 'origin', 'main');
  git(hq, 'checkout', '-q', '-b', branch);
  writeFileSync(join(hq, 'old'), 'other work'); git(hq, 'add', 'old'); git(hq, 'commit', '-q', '-m', 'other');
  const other = git(hq, 'rev-parse', 'HEAD'); git(hq, 'push', '-q', 'origin', branch);
  git(hq, 'checkout', '-q', 'main');
  writeFileSync(join(hq, 'new'), 'retained work'); git(hq, 'add', 'new'); git(hq, 'commit', '-q', '-m', 'retained');
  const head = git(hq, 'rev-parse', 'HEAD'); git(hq, 'update-ref', `refs/elanous/security-recheck/${head}`, head);
  return { remote, hq, git, head, other };
}

export function shipDivergent(root: string, rejectAll = false) {
  const { remote, hq, git, head, other } = setup(root);
  if (rejectAll) { const hook = join(remote, 'hooks', 'pre-receive'); writeFileSync(hook, '#!/bin/sh\nexit 1\n'); chmodSync(hook, 0o755); }
  const base = loadFleetConductorPolicy(); const policy = { ...base, ship: { ...base.ship, labels: [] } };
  const calls: string[][] = [];
  const gh = (args: string[]) => { calls.push(args); return { ok: true, stdout: Buffer.from(args[1] === 'list' ? '[]' : 'https://forge.invalid/pull/42'), stderr: Buffer.alloc(0), exitCode: 0, maybeTruncated: false }; };
  const result = liveShipToHq({ host: 'worker', branch: 'fleet/cell', goalId: 'CELL', title: 'Change', body: 'Sim', expectedHead: head, securityCommit: head }, policy, hq, gh);
  const branch = result.ok ? result.branch : undefined;
  return { result, head, other, original: git(remote, 'rev-parse', 'refs/heads/fleet/cell'), published: branch ? git(remote, 'rev-parse', `refs/heads/${branch}`) : '', createdHead: calls.find(a => a[1] === 'create')?.[calls.find(a => a[1] === 'create')!.indexOf('--head') + 1] };
}

async function child(hq: string, root: string, head: string, mode: string, id: string): Promise<ShipToHqResult> {
  const script = fileURLToPath(new URL('./case-repair-c792e6e4-5036-1-rest-remaining-worker.ts', import.meta.url));
  return await new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [script, hq, root, head, mode, id], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    p.stdout.on('data', b => { stdout += b; }); p.stderr.on('data', b => { stderr += b; });
    p.on('error', reject);
    p.on('close', code => {
      if (mode === 'cut' && code === 71) return resolve({ ok: false, detail: 'shipping process interrupted after push' });
      if (code !== 0) return reject(Error(`shipping child exit ${code}: ${stderr}`));
      try { resolve(JSON.parse(stdout)); } catch { reject(Error(`invalid child output: ${stdout} ${stderr}`)); }
    });
  });
}

/** Real simultaneous HQ processes sharing a local Git remote; the fake forge enforces one PR per branch. */
export async function shipRace(root: string, sameHead: boolean) {
  const { remote, hq, git, head, other } = setup(root);
  let second = head;
  if (!sameHead) {
    git(hq, 'checkout', '-q', 'main'); git(hq, 'reset', '-q', '--hard', 'HEAD^');
    writeFileSync(join(hq, 'second'), 'second retained commit'); git(hq, 'add', 'second'); git(hq, 'commit', '-q', '-m', 'second');
    second = git(hq, 'rev-parse', 'HEAD'); git(hq, 'update-ref', `refs/elanous/security-recheck/${second}`, second);
  }
  const results = await Promise.all([child(hq, root, head, 'race', '1'), child(hq, root, second, 'race', '2')]);
  const refs = git(remote, 'for-each-ref', '--format=%(refname:short) %(objectname)', 'refs/heads/fleet/').split('\n');
  return { results, refs, head, second, other, prs: readdirSync(root).filter(s => s.startsWith('pr-')).length };
}

/** A connection cut after push but before a PR is created, followed by the same shipment. */
export async function shipCut(root: string) {
  const { remote, hq, git, head, other } = setup(root);
  const cut = await child(hq, root, head, 'cut', '1');
  const resumed = await child(hq, root, head, 'resume', '2');
  const refs = git(remote, 'for-each-ref', '--format=%(refname:short) %(objectname)', 'refs/heads/fleet/').split('\n');
  return { cut, resumed, refs, head, other, prs: readdirSync(root).filter(s => s.startsWith('pr-')).length };
}

export async function shipClosedRecovery(root: string) {
  const { hq, git, head } = setup(root);
  git(hq, 'push', '-q', 'origin', `${head}:refs/heads/fleet/cell-${head}`);
  const result = await child(hq, root, head, 'closed', '1');
  return { result, head, prs: readdirSync(root).filter(s => s.startsWith('pr-')).length };
}

export async function shipOccupied(root: string) {
  const { remote, hq, git, head, other } = setup(root);
  const occupied = `fleet/cell-${head}`;
  git(hq, 'push', '-q', 'origin', `${other}:refs/heads/${occupied}`);
  const result = await child(hq, root, head, 'resume', '1');
  return { result, occupied: git(remote, 'rev-parse', `refs/heads/${occupied}`), other, head,
    refs: git(remote, 'for-each-ref', '--format=%(refname:short) %(objectname)', 'refs/heads/fleet/').split('\n') };
}

export function workerPublication(root: string, kind: 'implement' | 'sim-scene', rejectAll = false) {
  const policy = loadFleetConductorPolicy();
  const candidate = { id: 'CELL', kind, title: 'Test', done: 'Publish', version: '1', priority: 'P0', world: 'supervisors' } as Candidate;
  const goal = writeGoal(candidate, 'Retain the commit', policy);
  const instruction = /`bun (src\/kit\/fleet-conductor\/worker-publish\.ts) ([^` ]+)`/.exec(goal);
  if (!instruction) throw new Error(`missing executable worker publication instruction: ${kind}`);
  const branch = instruction[2]!;
  const { remote, hq, git, head, other } = setup(root, branch);
  if (rejectAll) { const hook = join(remote, 'hooks', 'pre-receive'); writeFileSync(hook, '#!/bin/sh\nexit 1\n'); chmodSync(hook, 0o755); }
  const script = fileURLToPath(new URL('../../../kit/fleet-conductor/worker-publish.ts', import.meta.url));
  const run = spawnSync(process.execPath, [script, branch], { cwd: hq, encoding: 'utf8', timeout: 30_000 });
  const published = run.stdout.trim();
  const retry = spawnSync(process.execPath, [script, branch], { cwd: hq, encoding: 'utf8', timeout: 30_000 });
  return { status: run.status, stderr: run.stderr, branch, published, retryStatus: retry.status, retryBranch: retry.stdout.trim(), head, other,
    original: git(remote, 'rev-parse', `refs/heads/${branch}`),
    target: published ? git(remote, 'rev-parse', `refs/heads/${published}`) : '',
    hasResultBranch: goal.includes('branch=<published-branch>'),
    hasPrBranch: goal.includes('--head <published-branch>'),
    hqSafe: !shipGoalText(goal, policy).includes('bun src/kit/fleet-conductor/worker-publish.ts') };
}

export const originalScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-REPAIR-C792E6E4-5036-1-REST-REMAINING',
  title: 'Retained commits survive divergent remote branches',
  async run(ctx) {
    for (const kind of ['implement', 'sim-scene'] as const) {
      const worker = workerPublication(join(ctx.universeRoot, kind), kind);
      ctx.recorder.event(`worker-${kind}`, worker);
      if (worker.status !== 0 || worker.retryStatus !== 0 || worker.retryBranch !== worker.published || !worker.published.startsWith(`${worker.branch}-`) || worker.target !== worker.head || worker.original !== worker.other || !worker.hasResultBranch || !worker.hasPrBranch || !worker.hqSafe)
        return simWorldFailure(`worker publication failed for ${kind}: ${JSON.stringify(worker)}`);
    }
    const seen = shipDivergent(join(ctx.universeRoot, 'ship'));
    ctx.recorder.event('shipment', seen);
    if (!seen.result.ok || seen.result.pr !== 42 || !seen.result.branch?.startsWith('fleet/cell-') || seen.published !== seen.head || seen.original !== seen.other || seen.createdHead !== seen.result.branch)
      return simWorldFailure(`divergent shipment did not preserve both commits: ${JSON.stringify(seen)}`);
    const same = await shipRace(join(ctx.universeRoot, 'same'), true);
    ctx.recorder.event('same-head-race', same);
    if (same.results.some(r => !r.ok) || same.refs.length !== 2 || same.prs !== 1 || !same.refs.includes(`fleet/cell ${same.other}`) || !same.refs.some(r => r.endsWith(` ${same.head}`)))
      return simWorldFailure(`same-head concurrent shipments duplicated or lost work: ${JSON.stringify(same)}`);
    const different = await shipRace(join(ctx.universeRoot, 'different'), false);
    ctx.recorder.event('different-head-race', different);
    if (different.results.some(r => !r.ok) || different.refs.length !== 3 || different.prs !== 2 || !different.refs.includes(`fleet/cell ${different.other}`) || !different.refs.some(r => r.endsWith(` ${different.head}`)) || !different.refs.some(r => r.endsWith(` ${different.second}`)))
      return simWorldFailure(`different-head concurrent shipments lost work: ${JSON.stringify(different)}`);
    const occupied = await shipOccupied(join(ctx.universeRoot, 'occupied'));
    ctx.recorder.event('occupied-recovery', occupied);
    if (!occupied.result.ok || occupied.occupied !== occupied.other || occupied.result.branch !== `fleet/cell-${occupied.head}-1` || !occupied.refs.includes(`fleet/cell-${occupied.head}-1 ${occupied.head}`))
      return simWorldFailure(`occupied recovery branch was changed or not bypassed: ${JSON.stringify(occupied)}`);
    const cut = await shipCut(join(ctx.universeRoot, 'cut'));
    ctx.recorder.event('cut-and-retry', cut);
    if (cut.cut.ok || !cut.resumed.ok || cut.refs.length !== 2 || cut.prs !== 1 || !cut.refs.includes(`fleet/cell ${cut.other}`) || !cut.refs.some(r => r.endsWith(` ${cut.head}`)))
      return simWorldFailure(`interrupted shipment duplicated or lost work: ${JSON.stringify(cut)}`);
    return { ok: true };
  },
}];
// CASE-REPAIR-C792E6E4-5036-1-REST-REMAINING — publishes repeated fleet attempts without overwriting divergent work
import { admittedWorkers } from '../fleet/admitted-workers.js';
import { createChildHarnessFleetDriver, realChildHarnessHost, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import type { FleetDriverPolicy } from '../../../worker/fleet.js';
import { world as repairWorld } from '../fleet/repair-goals-go-to-subagents.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';

const git = (cwd: string, ...args: string[]) => spawnSync('git', args, { cwd, encoding: 'utf8' });
const out = (r: ReturnType<typeof git>) => String(r.stdout ?? '').trim();
const must = (cwd: string, ...args: string[]) => {
  const r = git(cwd, ...args);
  if (r.status !== 0) throw Error(`git ${args.join(' ')}: ${String(r.stderr ?? r.stdout).trim()}`);
  return out(r);
};

const shipInput = (branch: string) => ({ gatewayBatch: 'batch', host: 'fake-host', branch, goalId: 'CASE-REPAIR-C792E6E4-5036-1-REST-REMAINING', title: 'publish', body: 'body', branchOnly: true });

const middleScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CASE-REPAIR-C792E6E4-5036-1-REST-REMAINING',
    title: 'publishes repeated fleet attempts without overwriting divergent work',
    async run(ctx) {
      const root = mkdtempSync(join(ctx.universeRoot, 'fleet-branch-publish-'));
      try {
        // Worker path: the real goal writer must not derive two implement branches from only kind + id.
        const policy = loadFleetConductorPolicy();
        const candidate = { id: 'CASE-REPAIR-C792E6E4-5036-1-REST-REMAINING', version: '0.4.31', priority: 'P0', title: 'publish', done: 'publish', kind: 'implement', world: 'supervisors' } as const;
        const launchGoal = (kind: 'implement' | 'sim-scene', n: number): string => {
          const c = { ...candidate, kind };
          const dir = join(root, `launch-${kind}-${n}`);
          mkdirSync(dir, { recursive: true });
          const goal = { ...c, route: 'goal', why: 'test', status: 'verified', attempts: n, at: '2026-12-01T00:00:00Z', triedHosts: [], goal: writeGoal(c, 'publish', policy) };
          writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [c.id]: goal }, batches: {}, pregates: {} }));
          let sent = '';
          const ports = { hosts: admittedWorkers(['worker']), batchHost: (hostname: string) => ({ hostname, cpus: 32, load1: 0, totalRamMb: 131072, freeRamMb: 131072 }),
            accountPin: () => ({ account: null, why: 'test' }), preemptible: () => true,
            launch: (_host: string, _batch: string, goals: readonly BatchGoalRow[]) => { sent = goals[0]?.goal ?? ''; return { ok: true, detail: 'launched' }; } };
          const d = { dir, now: new Date('2026-12-28T10:00:00Z'), runId: `run-${n}`, policy, ports } as unknown as ConductorDeps;
          nodePlace(d);
          return sent;
        };
        const firstGoal = launchGoal('implement', 0);
        const retryGoal = launchGoal('implement', 1);
        const simFirst = launchGoal('sim-scene', 0), simRetry = launchGoal('sim-scene', 1);
        if (!simFirst || !simRetry || simFirst === simRetry || simFirst.includes(`git checkout -B ${branchOf({ ...candidate, kind: 'sim-scene' })} `)) return simWorldFailure('sim-scene attempts not distinct', 'launch text missing or branch unchanged');
        const branchLine = (text: string) => text.match(/git checkout -B (fleet\/(?:implement|sim-scene)-[a-z0-9-]+)/)?.[1] ?? '';
        const firstBranch = branchLine(firstGoal), retryBranch = branchLine(retryGoal), simBranch = branchLine(simFirst), simRetryBranch = branchLine(simRetry);
        if (!simBranch || !simRetryBranch || simBranch === simRetryBranch) return simWorldFailure('sim-scene branch names collided', `${simBranch}|${simRetryBranch}`);
        if (!firstBranch || !retryBranch || firstBranch === retryBranch) return simWorldFailure('worker branch names collided', `${firstBranch}|${retryBranch}`);
        ctx.recorder.event('worker-branches', { firstBranch, retryBranch });

        // Fake HQ device: an actual bare remote with a candidate commit and a divergent existing branch.
        const remote = join(root, 'origin.git'), hq = join(root, 'hq');
        mkdirSync(hq, { recursive: true });
        must(root, 'init', '--bare', remote);
        must(hq, 'init');
        must(hq, 'config', 'user.email', 'sim@example.test');
        must(hq, 'config', 'user.name', 'sim');
        writeFileSync(join(hq, 'base.txt'), 'base\n');
        must(hq, 'add', 'base.txt'); must(hq, 'commit', '-m', 'base'); must(hq, 'branch', '-M', 'main');
        must(hq, 'remote', 'add', 'origin', remote); must(hq, 'push', '-q', 'origin', 'main');
        const mainHead = must(hq, 'rev-parse', 'HEAD');
        writeFileSync(join(hq, 'candidate.txt'), 'kept\n');
        must(hq, 'add', 'candidate.txt'); must(hq, 'commit', '-m', 'candidate');
        const keptHead = must(hq, 'rev-parse', 'HEAD');
        must(hq, 'update-ref', 'refs/spot/verified/batch', keptHead);
        must(hq, 'checkout', 'main');
        writeFileSync(join(hq, 'divergent.txt'), 'do not overwrite\n');
        must(hq, 'add', 'divergent.txt'); must(hq, 'commit', '-m', 'divergent');
        const divergentHead = must(hq, 'rev-parse', 'HEAD');
        must(hq, 'push', '-q', 'origin', `HEAD:refs/heads/OP/spot-batch`);
        must(hq, 'checkout', 'main');
        must(hq, 'update-ref', 'refs/spot/verified/batch', keptHead);

        // Real child-harness workers, real git, fake brain and fake PR service. Each base ref already holds divergent work.
        const workerBranches = [firstBranch, retryBranch, simBranch, simRetryBranch];
        for (const branch of workerBranches) must(hq, 'push', '-q', 'origin', `${divergentHead}:refs/heads/${branch}`);
        const workerPolicy: FleetDriverPolicy = {
          id: 'child-harness', label: 'child harness', contractKind: 'pane-agent', receives: ['cli'], operations: ['spawn', 'collect', 'stop'],
          collectTailLines: 5, defaultRuntime: 'eln', runtimes: { eln: ['eln', 'agent', '--json', '{goal}'] },
          cost: { rssMb: null, minutes: null, source: 'test' }, workspaceDir: '.worktrees/capsule', salvageDir: '.worktrees/capsule-salvage',
        };
        const brain = `
          import {execFileSync,spawnSync} from 'node:child_process'; import {writeFileSync} from 'node:fs';
          const goal=process.argv[1], match=goal?.match(/git checkout -B (fleet\\/(?:implement|sim-scene)-[a-z0-9-]+) origin\\/main/);
          if(!match || !goal.includes('do not reset or force-push') || !goal.includes('push HEAD to that ref')) throw Error('missing worker instructions');
          const branch=match[1];
          if(!goal.includes('git push -u origin HEAD:refs/heads/'+branch) || !goal.includes(branch+'-retry-<short-head>-<attempt>') || !goal.includes('--head <fresh-ref>')) throw Error('missing publish or PR instructions');
          const git=(...args)=>execFileSync('git',args,{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
          git('fetch','origin','main'); git('checkout','-B',branch,'origin/main');
          writeFileSync('worker-result.txt',branch+'\\n'); git('add','worker-result.txt');
          git('-c','user.name=worker','-c','user.email=worker@example.test','commit','-m','worker result');
          const head=git('rev-parse','HEAD'); const first=spawnSync('git',['push','-u','origin','HEAD:refs/heads/'+branch],{encoding:'utf8'});
          if(first.status===0) throw Error('expected divergent ref rejection');
          const retry=branch+'-retry-'+head.slice(0,12)+'-1'; git('push','-u','origin','HEAD:refs/heads/'+retry);
          console.log(JSON.stringify({sessionId:'sim',reply:'CHILD_HARNESS_END done PR #123 sha '+head+' receipt /sim/receipt.json'}));
        `;
        const host: ChildHarnessHost = { ...realChildHarnessHost,
          start(argv, cwd, env) {
            const goal = argv.find(s => s.includes('git checkout -B fleet/')) ?? '';
            return spawn(process.execPath, ['-e', brain, goal], { cwd, env: { ...env, NODE_ENV: process.env.NODE_ENV ?? 'test' }, stdio: ['ignore', 'pipe', 'pipe'] });
          },
          prExists: () => true, openDraftPr: () => { throw Error('unexpected external PR'); },
        };
        const launchWorker = async (goal: string, name: string) => {
          const repo = join(root, name); must(root, 'clone', '-q', '-b', 'main', remote, repo);
          const driver = createChildHarnessFleetDriver(host, { continueSettings: { maxContinues: 0, perTurnWallMs: 900_000 }, afterDone: null, salvagePushPolicy: null, shipToHqPolicy: null, spotCheckpointPolicy: null, rulesGatePolicy: null, env: { ...process.env, ELANOUS_UNIVERSE_HEAD_SHA: undefined, ELANOUS_UNIVERSE_PATCH_HASH: undefined } });
          const stateRoot = join(root, `${name}-state`), prodRoot = join(root, 'prod-state');
          mkdirSync(stateRoot, { recursive: true }); mkdirSync(prodRoot, { recursive: true });
          const workdir = resolveElanWorkdirContract({ run: name, universe: 'test', prodRoot, stateRoot, configDir: stateRoot, stateDirSource: 'explicit',
            runtimeRoot: resolve(import.meta.dir, '../../../..'), installed: false, execPath: process.execPath, installedEln: null,
            repo, worktreeRoot: workerPolicy.workspaceDir, salvageRoot: workerPolicy.salvageDir, parentEnv: process.env }, loadElanWorkdirPolicy());
          const events: unknown[] = [];
          const started = await driver.spawn({ goal, owner: 'TC', params: { repo, workdir } }, workerPolicy, e => events.push(e));
          await driver.cleanup!(started.ref, workerPolicy);
          return { end: driver.end(started.ref), events };
        };
        const workers = await Promise.all([launchWorker(firstGoal, 'worker-a'), launchWorker(retryGoal, 'worker-b'), launchWorker(simFirst, 'worker-c'), launchWorker(simRetry, 'worker-d')]);
        if (workers.some(w => w.end?.state !== 'done')) return simWorldFailure('actual workers failed', JSON.stringify(workers));
        for (const branch of workerBranches) {
          const refs = must(root, 'ls-remote', '--heads', remote, `refs/heads/${branch}*`).split('\n');
          if (!refs.some(r => r === `${divergentHead}\trefs/heads/${branch}`)) return simWorldFailure('worker overwrote divergent work', refs.join('|'));
          const fresh = refs.find(r => r.includes(`\trefs/heads/${branch}-retry-`));
          if (!fresh) return simWorldFailure('worker did not publish a fresh branch', refs.join('|'));
          const head = fresh.split('\t')[0]!;
          must(hq, 'fetch', '-q', remote, head);
          if (must(hq, 'show', `${head}:worker-result.txt`) !== branch) return simWorldFailure('worker lost its commit', fresh);
        }
        ctx.recorder.event('worker-executed', { workerBranches, ends: workers.map(w => w.end) });

        const basePolicy = loadFleetConductorPolicy();
        const hqPolicy = { ...basePolicy, ship: { ...basePolicy.ship, remote, base: 'main', fetchRefPrefix: 'refs/elanous/fleet/' } };
        const first = liveShipToHq(shipInput('OP/spot-batch'), hqPolicy, hq);
        if (!first.ok || first.head !== keptHead || first.branch !== `OP/spot-batch-retry-${keptHead.slice(0, 12)}-1`) return simWorldFailure('HQ did not publish the kept head and return its ref', JSON.stringify(first));
        const freshRefs = must(root, 'ls-remote', '--heads', remote).split('\n').filter(Boolean);
        const fresh = freshRefs.find(line => line.endsWith(`\trefs/heads/OP/spot-batch-retry-${keptHead.slice(0, 12)}-1`));
        if (!fresh || !fresh.startsWith(keptHead)) return simWorldFailure('HQ did not choose a fresh ref', fresh ?? 'missing fresh ref');
        if (must(root, 'ls-remote', remote, 'refs/heads/OP/spot-batch').split('\t')[0] !== divergentHead) return simWorldFailure('divergent work was overwritten', 'original ref moved');
        ctx.recorder.event('hq-divergence', { keptHead, divergentHead, fresh });

        // The normal HQ path must open its PR on the published ref, not on the divergent original.
        must(hq, 'push', '-q', 'origin', `${divergentHead}:refs/heads/OP/spot-pr`);
        must(hq, 'update-ref', 'refs/spot/verified/pr', keptHead);
        const ghCalls: string[][] = [];
        const fakeGh = ((args: string[]) => {
          ghCalls.push(args);
          const text = args[0] === 'pr' && args[1] === 'list' ? '[]' :
            args[0] === 'pr' && args[1] === 'create' ? 'https://example.test/owner/repo/pull/123\n' : '';
          return { ok: !!text, stdout: Buffer.from(text), stderr: Buffer.alloc(0), exitCode: text ? 0 : 1 };
        }) as NonNullable<Parameters<typeof liveShipToHq>[3]>;
        const prResult = liveShipToHq({ ...shipInput('OP/spot-pr'), gatewayBatch: 'pr', branchOnly: false }, hqPolicy, hq, fakeGh);
        const create = ghCalls.find(args => args[0] === 'pr' && args[1] === 'create');
        const prBranch = `OP/spot-pr-retry-${keptHead.slice(0, 12)}-1`;
        if (!prResult.ok || prResult.pr !== 123 || prResult.head !== keptHead || !create || create[create.indexOf('--head') + 1] !== prBranch ||
            must(root, 'ls-remote', remote, `refs/heads/${prBranch}`).split('\t')[0] !== keptHead ||
            must(root, 'ls-remote', remote, 'refs/heads/OP/spot-pr').split('\t')[0] !== divergentHead)
          return simWorldFailure('HQ PR did not use the preserved commit on a fresh branch', JSON.stringify({ prResult, ghCalls }));
        ctx.recorder.event('hq-pr', { branch: prBranch, pr: prResult.pr });

        // Cut the publisher after its push, before it receives a PR result; a retry must use the same kept commit.
        must(hq, 'push', '-q', 'origin', `${divergentHead}:refs/heads/OP/spot-cut`);
        must(hq, 'update-ref', 'refs/spot/verified/cut', keptHead);
        const cutModule = resolve(import.meta.dir, '../../../kit/fleet-conductor/graph-nodes.ts');
        const cutInput = { ...shipInput('OP/spot-cut'), gatewayBatch: 'cut', branchOnly: false };
        const cutScript = `const m=await import(${JSON.stringify(cutModule)}); const gh=(a)=>{if(a[1]==='create') process.exit(75); return {ok:true,stdout:Buffer.from('[]'),stderr:Buffer.alloc(0),exitCode:0}}; m.liveShipToHq(${JSON.stringify(cutInput)},${JSON.stringify(hqPolicy)},${JSON.stringify(hq)},gh); process.exit(1);`;
        const cut = spawnSync(process.execPath, ['-e', cutScript], { cwd: hq, encoding: 'utf8', timeout: 30000 });
        const cutBranch = `OP/spot-cut-retry-${keptHead.slice(0, 12)}-1`;
        if (cut.status !== 75 || must(root, 'ls-remote', remote, `refs/heads/${cutBranch}`).split('\t')[0] !== keptHead)
          return simWorldFailure('publisher was not cut after its push', `${cut.status}: ${cut.stderr}`);
        const beforeRetryCalls = ghCalls.length;
        const resumed = liveShipToHq(cutInput, hqPolicy, hq, fakeGh);
        const resumedCreate = ghCalls.slice(beforeRetryCalls).find(args => args[0] === 'pr' && args[1] === 'create');
        if (!resumed.ok || resumed.pr !== 123 || resumed.head !== keptHead || !resumedCreate ||
            resumedCreate[resumedCreate.indexOf('--head') + 1] !== cutBranch ||
            must(root, 'ls-remote', remote, 'refs/heads/OP/spot-cut').split('\t')[0] !== divergentHead)
          return simWorldFailure('publisher did not resume from its kept commit', JSON.stringify(resumed));
        ctx.recorder.event('hq-resumed', { branch: cutBranch, pr: resumed.pr });

        // Race two processes on a divergent name whose retry ref does not exist yet.
        must(hq, 'push', '-q', 'origin', `${divergentHead}:refs/heads/OP/spot-race`);
        must(hq, 'update-ref', 'refs/spot/verified/race', keptHead);
        const module = resolve(import.meta.dir, '../../../kit/fleet-conductor/graph-nodes.ts');
        const serializedPolicy = JSON.stringify({ remote, policy: hqPolicy, cwd: hq });
        const child = `const x=${serializedPolicy}; const m=await import(${JSON.stringify(module)}); const r=m.liveShipToHq({gatewayBatch:'race',host:'fake-host',branch:'OP/spot-race',goalId:'CASE-REPAIR-C792E6E4-5036-1-REST-REMAINING',title:'publish',body:'body',branchOnly:true}, x.policy, x.cwd); console.log(JSON.stringify(r)); if (!r.ok || r.head !== ${JSON.stringify(keptHead)}) process.exitCode=1;`;
        const runChild = () => spawn(process.execPath, ['-e', child], { cwd: hq, stdio: ['ignore', 'pipe', 'pipe'] });
        const wait = (p: ReturnType<typeof runChild>) => new Promise<{ code: number; output: string }>(resolveExit => {
          let output = ''; p.stdout?.on('data', chunk => { output += String(chunk); }); p.stderr?.on('data', chunk => { output += String(chunk); });
          p.on('close', code => resolveExit({ code: code ?? -1, output }));
        });
        const a = runChild(), b = runChild();
        const [ar, br] = await Promise.all([wait(a), wait(b)]);
        const aCode = ar.code, bCode = br.code;
        if (aCode !== 0 || bCode !== 0) return simWorldFailure('concurrent HQ attempts failed', `${JSON.stringify(ar)}|${JSON.stringify(br)}`);
        if (must(root, 'ls-remote', remote, `refs/heads/OP/spot-race-retry-${keptHead.slice(0, 12)}-1`).split('\t')[0] !== keptHead || must(root, 'ls-remote', remote, 'refs/heads/OP/spot-race').split('\t')[0] !== divergentHead) return simWorldFailure('concurrent retry lost work', 'remote ref mismatch');
        ctx.recorder.event('hq-concurrent', { aCode, bCode, keptHead });

        // A repeated HQ publish is idempotent.
        const repeated = liveShipToHq(shipInput('OP/spot-batch'), hqPolicy, hq);
        if (!repeated.ok || repeated.head !== keptHead) return simWorldFailure('repeated publish lost the kept commit', JSON.stringify(repeated));
        ctx.recorder.step('repeated publishes preserve HEAD');
        return { ok: true };
      } catch (error) {
        return simWorldFailure('scene execution failed', error instanceof Error ? error.message : String(error));
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];

const mainScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-REPAIR-C792E6E4-5036-1-REST-REMAINING',
  title: 'Concurrent fleet publishers preserve both commits',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, 'worker-branch'); mkdirSync(root, { recursive: true });
      const run = (cwd: string, command: string): string => {
        const r = spawnSync('sh', ['-c', command], { cwd, encoding: 'utf8', timeout: 30000, env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid' } });
        if (r.status !== 0) throw Error(`${command}: ${r.stderr || r.error || r.status}`);
        return r.stdout.trim();
      };
      run(root, 'git init -q --bare origin.git && git clone -q origin.git seed');
      const seed = join(root, 'seed');
      writeFileSync(join(seed, 'base'), 'base');
      run(seed, 'git add base && git commit -q -m base && git push -q origin HEAD:refs/heads/main');
      run(root, 'git clone -q -b main origin.git worker');
      const worker = join(root, 'worker'), policy = loadFleetConductorPolicy();
      let source = '', keptHead = '';
      const sources: { branch: string; head: string }[] = [];
      for (const kind of ['implement', 'sim-scene']) {
        const fixed = `fleet/${kind}-collision-test`;
        run(seed, `git checkout -q -B ${fixed} && git commit -q --allow-empty -m remote && git push -q origin HEAD:refs/heads/${fixed}`);
        const old = run(seed, 'git rev-parse HEAD');
        const goal = writeGoal({ id: 'COLLISION-TEST', version: '0.4.31', priority: 'P0', title: 'test', done: '', kind, world: 'supervisors' }, 'test', policy);
        const checkout = /`(git fetch origin main && [^`]+)`/.exec(goal)?.[1];
        const push = /and push `([^`]+)`/.exec(goal)?.[1];
        if (!checkout || !push) return simWorldFailure(`${kind}: missing checkout or push instruction`);
        run(worker, checkout);
        const first = run(worker, 'git branch --show-current');
        run(worker, `git commit -q --allow-empty -m worker-${kind}`);
        const head = run(worker, 'git rev-parse HEAD');
        // A competing publisher takes even the supposedly fresh name before push.
        run(seed, `git push -q origin ${old}:refs/heads/${first}`);
        run(worker, push);
        const publishedWorker = run(worker, 'git branch --show-current');
        source = publishedWorker; keptHead = head; sources.push({ branch: source, head });
        run(worker, checkout);
        const second = run(worker, 'git branch --show-current');
        const remoteOld = run(seed, `git ls-remote origin refs/heads/${fixed}`).split(/\s+/)[0];
        const remoteFirst = run(seed, `git ls-remote origin refs/heads/${first}`).split(/\s+/)[0];
        const remotePublished = run(seed, `git ls-remote origin refs/heads/${publishedWorker}`).split(/\s+/)[0];
        ctx.recorder.event('worker-publication', { kind, first, second, publishedWorker, oldPreserved: old === remoteOld, published: head === remotePublished });
        if (!first.startsWith(`${fixed}-`) || !second.startsWith(`${fixed}-`) || first === second || first === publishedWorker || old !== remoteOld || old !== remoteFirst || head !== remotePublished)
          return simWorldFailure(`${kind}: worker branch or published commit was not preserved`);
        if (!goal.includes('--head $(git branch --show-current)')) return simWorldFailure(`${kind}: PR head does not name the current branch`);
      }
      for (const kind of ['implement', 'sim-scene']) {
        const goal = writeGoal({ id: 'RACE-TEST', version: '0.4.31', priority: 'P0', title: 'test', done: '', kind, world: 'supervisors' }, 'test', policy);
        const checkout = /`(git fetch origin main && [^`]+)`/.exec(goal)?.[1];
        const push = /and push `([^`]+)`/.exec(goal)?.[1];
        if (!checkout || !push) return simWorldFailure(`${kind}: missing race instructions`);
        const paths = [join(root, `${kind}-race-1`), join(root, `${kind}-race-2`)];
        for (const p of paths) run(root, `git clone -q -b main origin.git '${p}'`);
        const publish = (cwd: string, n: number) => new Promise<{ branch: string; head: string }>((resolve, reject) => {
          const command = `${checkout} && git commit -q --allow-empty -m worker-${n} && ${push} && printf '\\nRESULT %s %s\\n' "$(git branch --show-current)" "$(git rev-parse HEAD)"`;
          const child = spawn('sh', ['-c', command], { cwd, env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid' }, stdio: ['ignore', 'pipe', 'pipe'] });
          let out = '', err = ''; child.stdout.on('data', data => out += data); child.stderr.on('data', data => err += data);
          const timer = setTimeout(() => { child.kill(); reject(Error('concurrent worker timed out')); }, 30000);
          child.on('error', reject); child.on('close', code => { clearTimeout(timer); const m = /RESULT ([^\s]+) ([0-9a-f]{40})/.exec(out); if (code !== 0 || !m) reject(Error(`worker ${n}: ${err}`)); else resolve({ branch: m[1]!, head: m[2]! }); });
        });
        const results = await Promise.all(paths.map(publish));
        if (results[0]!.branch === results[1]!.branch || results[0]!.head === results[1]!.head || results.some(r => run(seed, `git ls-remote origin refs/heads/${r.branch}`).split(/\s+/)[0] !== r.head))
          return simWorldFailure(`${kind}: simultaneous workers did not preserve both commits`);
        ctx.recorder.event('concurrent-workers', { kind, results });
      }
      run(root, 'git clone -q -b main origin.git hq');
      const hq = join(root, 'hq'), hop = join(root, 'ssh');
      writeFileSync(hop, '#!/bin/sh\nfor arg do last=$arg; done\nexec sh -c "$last"\n'); chmodSync(hop, 0o700);
      const p = { ...policy, placement: { ...policy.placement, remoteRepo: worker }, ship: { ...policy.ship, remote: 'origin', gitSsh: hop } };
      let opened = '';
      const gh: NonNullable<Parameters<typeof liveShipToHq>[3]> = args => {
        if (args[1] === 'create') opened = args[args.indexOf('--head') + 1] ?? '';
        return { ok: true, stdout: Buffer.from(args[1] === 'create' ? 'https://example.invalid/repo/pull/42' : '[]'), stderr: Buffer.alloc(0), exitCode: 0, maybeTruncated: false };
      };
      const branch = 'fleet/sim-scene-collision-test';
      const original = run(seed, `git ls-remote origin refs/heads/${branch}`).split(/\s+/)[0];
      const input = { host: 'one', branch, from: source, goalId: 'HQ-COLLISION', title: 'collision', body: 'test', expectedHead: keptHead };
      const shipped = liveShipToHq(input, p, hq, gh);
      if (!shipped.ok) return simWorldFailure(`HQ collision: ${shipped.detail}`);
      const published = shipped.branch;
      if (!published || published === branch || opened !== published || shipped.head !== keptHead || shipped.pr !== 42 ||
          run(seed, `git ls-remote origin refs/heads/${branch}`).split(/\s+/)[0] !== original ||
          run(seed, `git ls-remote origin refs/heads/${published}`).split(/\s+/)[0] !== keptHead)
        return simWorldFailure('HQ did not preserve both commits and return the PR branch');
      const only = liveShipToHq({ ...input, goalId: 'HQ-BRANCH-ONLY', branchOnly: true }, p, hq, gh);
      if (!only.ok || !only.branch || only.branch === branch || only.head !== keptHead || only.pr !== 0 ||
          run(seed, `git ls-remote origin refs/heads/${only.branch}`).split(/\s+/)[0] !== keptHead)
        return simWorldFailure(`HQ branch-only did not return a published branch: ${JSON.stringify(only)}`);
      ctx.recorder.event('hq-publication', { kept: true, published, original, head: keptHead, branchOnly: only.branch });
      const script = join(root, 'ship.ts');
      const modulePath = join(process.cwd(), 'src/kit/fleet-conductor/graph-nodes.ts');
      writeFileSync(script, `import { liveShipToHq, loadFleetConductorPolicy } from ${JSON.stringify(modulePath)};\nconst p=loadFleetConductorPolicy(); const input=JSON.parse(process.env.SIM_INPUT!); const result=liveShipToHq(input,{...p,placement:{...p.placement,remoteRepo:process.env.SIM_WORKER!},ship:{...p.ship,remote:'origin',gitSsh:process.env.SIM_HOP!}},process.env.SIM_HQ!); console.log(JSON.stringify(result));`);
      const concurrently = (s: { branch: string; head: string }) => new Promise<{ ok: boolean; branch?: string; head?: string; detail?: string }>((resolve, reject) => {
        const child = spawn(process.execPath, [script], { cwd: process.cwd(), env: { ...process.env, SIM_WORKER: worker, SIM_HOP: hop, SIM_HQ: hq, SIM_INPUT: JSON.stringify({ ...input, from: s.branch, expectedHead: s.head, goalId: 'SAME-GOAL', branchOnly: true }) }, stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '', err = ''; child.stdout.on('data', data => out += data); child.stderr.on('data', data => err += data);
        const timer = setTimeout(() => { child.kill(); reject(Error('concurrent HQ timed out')); }, 30000);
        child.on('error', reject); child.on('close', code => { clearTimeout(timer); try { if (code !== 0) throw Error(err); resolve(JSON.parse(out)); } catch (e) { reject(e); } });
      });
      const both = await Promise.all(sources.map(concurrently));
      for (let i = 0; i < 2; i++) {
        const r = both[i]!, want = sources[i]!;
        if (!r.ok || !r.branch || r.branch === branch || r.head !== want.head || run(seed, `git ls-remote origin refs/heads/${r.branch}`).split(/\s+/)[0] !== want.head)
          return simWorldFailure(`concurrent HQ ${i}: ${JSON.stringify(r)}`);
      }
      if (both[0]!.branch === both[1]!.branch || run(seed, `git ls-remote origin refs/heads/${branch}`).split(/\s+/)[0] !== original)
        return simWorldFailure('concurrent HQ overwrote a branch');
      ctx.recorder.event('concurrent-hq', { heads: both.map(r => r.head), branches: both.map(r => r.branch) });
      const previousState = getTestStateRoot();
      try {
        setTestStateRoot(join(root, 'prior-state'));
        const prior = await repairWorld(join(root, 'prior-repair'), { 42: { branch: 'fleet/part-42' } });
        prior.policy.yield.subagentCodeMax = 0;
        prior.deps().ports.typecheckSlot = () => false;
        const before = prior.tip('fleet/part-42'), [launch] = prior.placed();
        if (!launch) return simWorldFailure('prior repair was not placed');
        const body = await prior.capsuleBody(launch);
        await prior.harvest();
        if (body.envelope.state !== 'done' || !prior.grew(before, 'fleet/part-42') || prior.row().ship?.pr !== 42 || prior.row().ship?.head !== prior.tip('fleet/part-42'))
          return simWorldFailure('prior repair did not extend its original PR');
        ctx.recorder.event('prior-repair', { pr: 42, extended: true });
      } finally { setTestStateRoot(previousState ?? null); }
      return { ok: true };
    } catch (e) { return simWorldFailure(`worker scene: ${String(e)}`); }
  },
}];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...originalScenarios[0]!,
  async run(ctx) {
    const first = await originalScenarios[0]!.run(ctx);
    if (!first.ok) return first;
    const middle = await middleScenarios[0]!.run(ctx);
    if (!middle.ok) return middle;
    return await mainScenarios[0]!.run(ctx);
  },
}];
