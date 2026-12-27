// CORE-FINDINGS-WORKER-4 — Fleet worker passes final commit pregate to salvagePush before PR creation
import { execFileSync, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createChildHarnessFleetDriver, realChildHarnessHost, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { loadSalvagePushPolicy } from '../../../worker/capsule-salvage-push.js';
import { loadWorkerFleetPolicy, workerFleetPolicyPath } from '../../../worker/fleet.js';
import type { FleetDriverPolicy } from '../../../worker/fleet.js';
import type { CapsulePregateOutcome } from '../../../worker/capsule-pregate.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

function initRepo(root: string, name: string): { repo: string; baseSha: string } {
  const dir = join(root, name);
  const remote = join(dir, 'remote.git');
  const repo = join(dir, 'repo');
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '--bare', '-q', remote);
  git(dir, 'clone', '-q', remote, repo);
  writeFileSync(join(repo, 'tracked.txt'), 'base\n');
  git(repo, 'add', 'tracked.txt');
  git(repo, 'commit', '-q', '-m', 'base');
  const baseSha = git(repo, 'rev-parse', 'HEAD').trim();
  git(repo, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  return { repo, baseSha };
}

function makePolicy(script: string): FleetDriverPolicy {
  return {
    id: 'child-harness',
    label: 'child harness',
    contractKind: 'cli',
    receives: [],
    operations: ['spawn', 'collect', 'stop'],
    collectTailLines: 5,
    defaultRuntime: 'sh',
    runtimes: { sh: ['sh', '-c', script] },
    cost: { rssMb: null, minutes: null, source: 'sim' },
    workspaceDir: '.worktrees/capsule',
    salvageDir: '.worktrees/capsule-salvage',
  };
}

interface CaseRun {
  readonly order: string[];
  readonly pregateHeads: string[];
  readonly requests: Array<{ head: string; draft: boolean | undefined; body: string }>;
  readonly endState: string | undefined;
  readonly endReason: string;
  readonly remoteHead: string;
}

async function runHarnessCase(opts: {
  readonly root: string;
  readonly name: string;
  readonly origin: string;
  readonly policyPath: string;
  readonly runtime: string;
  readonly driverPolicy: ReturnType<typeof loadWorkerFleetPolicy>['drivers']['child-harness'];
  readonly endReply: string;
  readonly afterDone: (worktree: string, headSha: string) => Promise<CapsulePregateOutcome>;
}): Promise<CaseRun> {
  const repo = join(opts.root, `repo-${opts.name}`);
  git(opts.root, 'clone', '-q', opts.origin, repo);
  const order: string[] = [];
  const pregateHeads: string[] = [];
  const requests: Array<{ head: string; draft: boolean | undefined; body: string }> = [];

  const hostOps: ChildHarnessHost = {
    ...realChildHarnessHost,
    start(_argv, cwd) {
      writeFileSync(join(cwd, 'file.txt'), `change-${opts.name}\n`);
      const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => true;
      setTimeout(() => {
        child.stdout.emit('data', Buffer.from(`${JSON.stringify({ sessionId: `S-${opts.name}`, reply: opts.endReply })}\n`));
        child.emit('close', 0);
      }, 1);
      return child as unknown as ChildProcess;
    },
    prExists: () => false,
    openDraftPr(_cwd, request) {
      order.push('openDraftPr');
      requests.push({ head: request.head, draft: request.draft, body: request.body });
      return `https://example.invalid/pull/${400 + requests.length}`;
    },
    prHead() {
      const req = requests.at(-1);
      if (!req) return null;
      const head = git(opts.origin, 'rev-parse', `refs/heads/${req.head}`);
      return { branch: req.head, head, state: 'OPEN', crossRepository: false };
    },
  };

  const driver = createChildHarnessFleetDriver(hostOps, {
    policyPath: opts.policyPath,
    env: {
      ...process.env,
      ELANOUS_UNIVERSE_HEAD_SHA: undefined,
      ELANOUS_UNIVERSE_PATCH_HASH: undefined,
      ELANOUS_SHIP_TO_HQ: undefined,
    },
    rulesGatePolicy: null,
    salvagePushPolicy: loadSalvagePushPolicy(workerFleetPolicyPath()),
    shipToHqPolicy: null,
    afterDone: async (worktree, headSha) => {
      order.push('afterDone');
      pregateHeads.push(headSha);
      return await opts.afterDone(worktree, headSha);
    },
  });

  const spawned = await driver.spawn(
    { goal: `Verify pregate salvage (${opts.name})`, owner: 'sim', params: { repo, runtime: opts.runtime, goalId: `CFW4-${opts.name}` } },
    opts.driverPolicy,
    () => {},
  );
  await driver.cleanup!(spawned.ref, opts.driverPolicy);
  const end = driver.end(spawned.ref);
  const req = requests[0];
  const remoteHead = req ? git(opts.origin, 'rev-parse', `refs/heads/${req.head}`) : '';
  return { order, pregateHeads, requests, endState: end?.state, endReason: end?.reason ?? '', remoteHead };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CORE-FINDINGS-WORKER-4',
    title: 'Fleet worker passes final commit pregate to salvagePush before PR creation',
    async run(ctx) {
      const first = await (async () => {
      const root = join(ctx.universeRoot, `seed-${ctx.seed}`);
      mkdirSync(root, { recursive: true });
      const policyPath = join(root, 'first-worker-fleet.yaml');
      writeFileSync(policyPath, readFileSync(workerFleetPolicyPath(), 'utf8').replace('capsule_outer_checks_only: true', 'capsule_outer_checks_only: false'));
      const cleanEnv = Object.fromEntries(
        Object.entries(process.env).filter(([k]) => k !== 'ELANOUS_UNIVERSE_HEAD_SHA' && k !== 'ELANOUS_UNIVERSE_PATCH_HASH'),
      );

      // 1. Done without PR + GREEN pregate -> pregate runs on final commit BEFORE PR creation, PR opens ready (draft: false)
      const case1 = initRepo(root, 'case1');
      const opened1: Array<{ head: string; base: string; draft: boolean | undefined; body: string }> = [];
      const gated1: Array<{ checkout: string; head: string; openedBeforePregate: number }> = [];
      const driver1 = createChildHarnessFleetDriver({
        ...realChildHarnessHost,
        openDraftPr: (_cwd, pr) => {
          opened1.push({ head: pr.head, base: pr.base, draft: pr.draft, body: pr.body });
          return `https://example.invalid/pull/${200 + opened1.length}`;
        },
      }, {
        policyPath,
        salvagePushPolicy: loadSalvagePushPolicy(workerFleetPolicyPath()),
        shipToHqPolicy: null,
        env: cleanEnv,
        rulesGatePolicy: null,
        afterDone: async (checkout, head) => {
          gated1.push({ checkout, head, openedBeforePregate: opened1.length });
          return { state: 'ready', host: 'gcp4', status: 'LIGHT_PASS_NOT_FULL_GATE', line: 'capsule pregate on gcp4: LIGHT_PASS_NOT_FULL_GATE · ready' };
        },
      });
      const policy1 = makePolicy('echo "ready-change" > tracked.txt && printf \'%s\\n\' \'{"sessionId":"S1","reply":"CHILD_HARNESS_END done finished work"}\'');
      const s1 = await driver1.spawn({ goal: 'Open ready PR on pregate GREEN (CORE-FINDINGS-WORKER-4)', owner: 'sim', params: { repo: case1.repo } }, policy1, () => {});
      await driver1.cleanup!(s1.ref, policy1);
      const end1 = driver1.end(s1.ref);
      const col1 = await driver1.collect(s1.ref, policy1, 'done');

      const readyOk = Boolean(
        end1?.state === 'done' &&
        gated1.length === 1 &&
        gated1[0]!.openedBeforePregate === 0 &&
        /^[a-f0-9]{40}$/.test(gated1[0]!.head) &&
        gated1[0]!.head !== case1.baseSha &&
        opened1.length === 1 &&
        opened1[0]!.draft === false &&
        opened1[0]!.body.includes('Pregate: GREEN (LIGHT_PASS_NOT_FULL_GATE on gcp4)') &&
        opened1[0]!.body.includes('"s":"ready"') &&
        col1.tail?.includes('capsule pregate on gcp4: LIGHT_PASS_NOT_FULL_GATE'),
      );

      // 2. Done without PR + non-GREEN pregate -> PR opens draft (draft: true) with pregate reason
      const case2 = initRepo(root, 'case2');
      const opened2: Array<{ draft: boolean | undefined; body: string }> = [];
      const gated2: Array<{ head: string }> = [];
      const driver2 = createChildHarnessFleetDriver({
        ...realChildHarnessHost,
        openDraftPr: (_cwd, pr) => {
          opened2.push({ draft: pr.draft, body: pr.body });
          return `https://example.invalid/pull/${300 + opened2.length}`;
        },
      }, {
        policyPath,
        salvagePushPolicy: loadSalvagePushPolicy(workerFleetPolicyPath()),
        shipToHqPolicy: null,
        env: cleanEnv,
        rulesGatePolicy: null,
        afterDone: async (_checkout, head) => {
          gated2.push({ head });
          return { state: 'draft', host: 'gcp4', status: 'RED', line: 'capsule pregate on gcp4: RED (exit 1) · stays draft' };
        },
      });
      const policy2 = makePolicy('echo "red-change" > tracked.txt && printf \'%s\\n\' \'{"sessionId":"S2","reply":"CHILD_HARNESS_END done finished work"}\'');
      const s2 = await driver2.spawn({ goal: 'Keep PR draft on pregate RED (CORE-FINDINGS-WORKER-4)', owner: 'sim', params: { repo: case2.repo } }, policy2, () => {});
      await driver2.cleanup!(s2.ref, policy2);

      const draftOk = Boolean(
        gated2.length === 1 &&
        opened2.length === 1 &&
        opened2[0]!.draft === true &&
        opened2[0]!.body.includes('Draft reason: capsule pregate on gcp4: RED (exit 1) · stays draft') &&
        opened2[0]!.body.includes('"s":"draft"'),
      );

      // 3. Incomplete (budget) end -> pregate NOT called, PR opens draft (draft: true)
      const case3 = initRepo(root, 'case3');
      const opened3: Array<{ draft: boolean | undefined; body: string }> = [];
      const gated3: Array<{ head: string }> = [];
      const driver3 = createChildHarnessFleetDriver({
        ...realChildHarnessHost,
        openDraftPr: (_cwd, pr) => {
          opened3.push({ draft: pr.draft, body: pr.body });
          return `https://example.invalid/pull/${400 + opened3.length}`;
        },
      }, {
        policyPath,
        salvagePushPolicy: loadSalvagePushPolicy(workerFleetPolicyPath()),
        shipToHqPolicy: null,
        env: cleanEnv,
        rulesGatePolicy: null,
        afterDone: async (_checkout, head) => {
          gated3.push({ head });
          return { state: 'ready', host: 'gcp4', status: 'LIGHT_PASS_NOT_FULL_GATE', line: 'capsule pregate on gcp4: LIGHT_PASS_NOT_FULL_GATE · ready' };
        },
      });
      const policy3 = makePolicy('echo "budget-change" > tracked.txt && printf \'%s\\n\' \'{"reply":"CHILD_HARNESS_END budget tool cap"}\'');
      const s3 = await driver3.spawn({ goal: 'Keep incomplete PR draft without pregate (CORE-FINDINGS-WORKER-4)', owner: 'sim', params: { repo: case3.repo } }, policy3, () => {});
      await driver3.cleanup!(s3.ref, policy3);

      const incompleteOk = Boolean(
        gated3.length === 0 &&
        opened3.length === 1 &&
        opened3[0]!.draft === true &&
        opened3[0]!.body.includes('Draft reason: capsule ended budget; finish the work before review.') &&
        opened3[0]!.body.includes('"s":"draft"'),
      );

      ctx.recorder.event('fleet.core-findings-worker-4', { readyOk, draftOk, incompleteOk });
      ctx.recorder.event('simkit.metric', { tasks: 3, completed: [readyOk, draftOk, incompleteOk].filter(Boolean).length });

      if (!readyOk) return simWorldFailure('ready-open-mismatch', JSON.stringify({ end1, gated1, opened1, tail: col1.tail }));
      if (!draftOk) return simWorldFailure('draft-pregate-mismatch', JSON.stringify({ gated2, opened2 }));
      if (!incompleteOk) return simWorldFailure('incomplete-draft-mismatch', JSON.stringify({ gated3, opened3 }));

        return { ok: true } as const;
      })();
      if (!first.ok) return first;
      ctx.readProduct('src/worker/fleet-child-harness.ts');
      const root = join(ctx.universeRoot, `seed-${ctx.seed}`);
      const origin = join(root, 'origin.git');
      const init = join(root, 'init');
      mkdirSync(root, { recursive: true });
      git(root, 'init', '-q', '--bare', '-b', 'main', origin);
      git(root, 'clone', '-q', origin, init);
      git(init, 'checkout', '-q', '-B', 'main');
      writeFileSync(join(init, 'file.txt'), 'base\n');
      git(init, 'add', 'file.txt');
      git(init, 'commit', '-qm', 'base');
      const baseSha = git(init, 'rev-parse', 'HEAD');
      git(init, 'push', '-q', 'origin', 'main');

      const policyPath = join(root, 'worker-fleet.yaml');
      writeFileSync(policyPath, readFileSync(workerFleetPolicyPath(), 'utf8').replace('capsule_outer_checks_only: true', 'capsule_outer_checks_only: false'));

      const driverPolicy = loadWorkerFleetPolicy().drivers['child-harness']!;
      const runtime = Object.keys(driverPolicy.runtimes).find((k) => driverPolicy.runtimes[k]?.[1] === 'agent' && !driverPolicy.modelEnvRuntimes?.includes(k));
      if (!runtime) return simWorldFailure('missing-agent-runtime', 'No agent runtime in worker-fleet.yaml');

      // 1. GREEN pregate before PR creation -> opens ready (draft: false) on the final commit, runs once
      const green = await runHarnessCase({
        root,
        name: 'green',
        origin,
        policyPath,
        runtime,
        driverPolicy,
        endReply: 'CHILD_HARNESS_END done staged',
        afterDone: async () => ({ state: 'ready', host: 'gcp4', status: 'LIGHT_PASS_NOT_FULL_GATE', line: 'capsule pregate on gcp4: LIGHT_PASS_NOT_FULL_GATE · #1 ready' }),
      });
      const greenReq = green.requests[0];
      const greenOk =
        green.order.length === 2 &&
        green.order[0] === 'afterDone' &&
        green.order[1] === 'openDraftPr' &&
        green.pregateHeads.length === 1 &&
        green.pregateHeads[0] === green.remoteHead &&
        green.remoteHead !== baseSha &&
        green.requests.length === 1 &&
        greenReq?.draft === false &&
        greenReq.body.includes('Pregate: GREEN (LIGHT_PASS_NOT_FULL_GATE on gcp4) — opened ready for review.') &&
        greenReq.body.includes('"train":{"s":"ready"}') &&
        green.endState === 'done' &&
        green.endReason.includes('(ready · capsule/');

      // 2. RED / draft pregate -> opens draft with pregate failure reason
      const draft = await runHarnessCase({
        root,
        name: 'draft',
        origin,
        policyPath,
        runtime,
        driverPolicy,
        endReply: 'CHILD_HARNESS_END done staged',
        afterDone: async () => ({ state: 'draft', host: 'gcp4', status: 'PREGATE_RED', line: 'capsule pregate on gcp4: PREGATE_RED (exit 1) · stays draft' }),
      });
      const draftReq = draft.requests[0];
      const draftOk =
        draft.order.length === 2 &&
        draft.order[0] === 'afterDone' &&
        draft.order[1] === 'openDraftPr' &&
        draft.requests.length === 1 &&
        draftReq?.draft === true &&
        draftReq.body.includes('Draft reason: capsule pregate on gcp4: PREGATE_RED (exit 1) · stays draft') &&
        draftReq.body.includes('"train":{"s":"draft"}') &&
        draft.endState === 'done' &&
        draft.endReason.includes('(draft · capsule/');

      // 3. Skipped pregate -> opens draft with standard missing-receipt reason
      const skipped = await runHarnessCase({
        root,
        name: 'skipped',
        origin,
        policyPath,
        runtime,
        driverPolicy,
        endReply: 'CHILD_HARNESS_END done staged',
        afterDone: async () => ({ state: 'skipped', line: 'capsule pregate skipped: gcp1 is the HQ — no local pregate here' }),
      });
      const skippedReq = skipped.requests[0];
      const skippedOk =
        skipped.requests.length === 1 &&
        skippedReq?.draft === true &&
        skippedReq.body.includes('Draft reason: no pregate receipt yet — run pregate before landing.') &&
        skippedReq.body.includes('"train":{"s":"draft"}');

      // 4. Non-done (budget) end -> pregate not run, opens draft with unfinished reason
      const budget = await runHarnessCase({
        root,
        name: 'budget',
        origin,
        policyPath,
        runtime,
        driverPolicy,
        endReply: 'CHILD_HARNESS_END budget incomplete',
        afterDone: async () => ({ state: 'ready', host: 'gcp4', status: 'LIGHT_PASS_NOT_FULL_GATE', line: 'should not run' }),
      });
      const budgetReq = budget.requests[0];
      const budgetOk =
        !budget.order.includes('afterDone') &&
        budget.requests.length === 1 &&
        budgetReq?.draft === true &&
        budgetReq.body.includes('Draft reason: capsule ended budget; finish the work before review.');

      // 5. Pregate throws -> never treated as GREEN; opens draft with failure reason
      const threw = await runHarnessCase({
        root,
        name: 'threw',
        origin,
        policyPath,
        runtime,
        driverPolicy,
        endReply: 'CHILD_HARNESS_END done staged',
        afterDone: async () => {
          throw new Error('pregate timeout');
        },
      });
      const threwReq = threw.requests[0];
      const threwOk =
        threw.requests.length === 1 &&
        threwReq?.draft === true &&
        threwReq.body.includes('Draft reason: capsule pregate failed: pregate timeout');

      ctx.recorder.event('fleet.core-findings-worker-4', { greenOk, draftOk, skippedOk, budgetOk, threwOk });
      ctx.recorder.event('simkit.metric', { tasks: 5, completed: [greenOk, draftOk, skippedOk, budgetOk, threwOk].filter(Boolean).length });

      if (!greenOk) return simWorldFailure('green-pregate-not-ready', JSON.stringify(green));
      if (!draftOk) return simWorldFailure('draft-pregate-mismatch', JSON.stringify(draft));
      if (!skippedOk) return simWorldFailure('skipped-pregate-mismatch', JSON.stringify(skipped));
      if (!budgetOk) return simWorldFailure('budget-pregate-mismatch', JSON.stringify(budget));
      if (!threwOk) return simWorldFailure('threw-pregate-mismatch', JSON.stringify(threw));
      return { ok: true };
    },
  },
];
