// GOAL-ONE-GRAPH-BEFORE-THE-WALK-OK-PROOF — A self-checked body mentioning an existing PR still pushes its commit and opens its own PR.
// Drives the real runFleetBatch -> createChildHarnessFleetDriver -> runBodyWrap path against a real bare git origin and fake gh/brain in ctx.universeRoot.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import { loadBatchBodyKinds, loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { loadChildHarnessContinueSettings } from '../../../worker/child-harness-continue.js';
import { createChildHarnessFleetDriver, realChildHarnessHost, type ChildHarnessDriverOptions, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { loadWrapPolicy } from '../../../worker/body-wrap.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import { policiesDir } from '../../../kit/ops-values/reader.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { ownBrain } from './GOAL-ENDLESS-BODY-STOPS-PROOF.js';

type CaseKind = 'c1-mentions-old-pr' | 'e1-repair-then-pr' | 'e1-unrecoverable-up' | 'b-unreadable-policy' | 'c-batch-one-stuck';

async function runCase(root: string, kind: CaseKind) {
  const caseRoot = join(root, kind);
  mkdirSync(caseRoot, { recursive: true });
  const prevState = getTestStateRoot();
  setTestStateRoot(join(caseRoot, 'state'));

  const git: ChildHarnessHost['git'] = (cwd, args) => execFileSync('git', [
    '-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args,
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

  const origin = join(caseRoot, 'origin.git');
  const repo = join(caseRoot, 'repo');
  mkdirSync(origin, { recursive: true });
  git(origin, ['init', '-q', '--bare', '-b', 'main']);
  git(caseRoot, ['clone', '-q', origin, repo]);
  mkdirSync(join(repo, 'docs'), { recursive: true });
  writeFileSync(join(repo, 'docs/base.md'), 'base\n');
  git(repo, ['add', '.']);
  git(repo, ['commit', '-qm', 'base']);
  git(repo, ['push', '-q', 'origin', 'HEAD:main']);
  const baseSha = git(repo, ['rev-parse', 'HEAD']).trim();

  let prSeq = 76;
  const opened: { head: string; pr: number }[] = [];
  let draftAttempts = 0;

  const host: ChildHarnessHost = {
    ...realChildHarnessHost,
    git,
    // Existing old PR #52598 exists on GitHub; newly opened PRs (>= 77) also exist.
    prExists: ref => ref === '52598' || opened.some(o => String(o.pr) === ref),
    openDraftPr: (_cwd, pr) => {
      draftAttempts += 1;
      if (kind === 'e1-unrecoverable-up') {
        throw new Error('permission denied by remote');
      }
      if (kind === 'c-batch-one-stuck' && pr.title.includes('g-stuck')) {
        throw new Error('permission denied by remote');
      }
      prSeq += 1;
      opened.push({ head: pr.head, pr: prSeq });
      return `https://github.com/sim/repo/pull/${prSeq}`;
    },
    start(argv, cwd, env) {
      const p = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: () => true });
      const goalPrompt = argv.join(' ');
      const isStuckGoal = goalPrompt.includes('g-stuck');
      const isContinue = goalPrompt.includes('Go on with the goal');
      const isFirstIncomplete = kind === 'e1-repair-then-pr' && !isContinue;
      const isWorktree = existsSync(join(cwd, '.git'));
      setTimeout(() => {
        if (isWorktree && !isFirstIncomplete) {
          // Commit a non-product doc/scene file (just like POST-LAND-CORE-49513 / POST-LAND-CORE-50404)
          const marker = isStuckGoal ? 'stuck' : kind;
          writeFileSync(join(cwd, `docs/${marker}.md`), `proof for ${marker}\n`);
          git(cwd, ['add', '.']);
          git(cwd, ['commit', '-qm', `add ${marker} proof`]);
        }
        const reply = !isWorktree
          ? 'C1: doc proof exists'
          : isFirstIncomplete
            ? 'CHILD_HARNESS_END blocked still writing the doc'
            : 'CHILD_HARNESS_END done Main already includes commit 13a23f3b06 (PR #52598); added the SimKit proof scene.';
        p.stdout.emit('data', Buffer.from(`${JSON.stringify({ sessionId: 'S1', reply })}\n`));
        p.emit('close', 0);
      }, 1);
      return p as unknown as ChildProcess;
    },
  };

  const options: ChildHarnessDriverOptions = {
    bodyWrap: true,
    rulesGatePolicy: null,
    afterDone: null,
    spotCheckpointPolicy: null,
    continueSettings: { ...loadChildHarnessContinueSettings(join(policiesDir(), 'worker-fleet.yaml')), maxContinues: 1 },
    ...(kind === 'b-unreadable-policy' ? {
      wrapPolicy: () => { throw new Error('body-wrap.yaml cannot be read'); },
    } : {}),
  };

  const driver = createChildHarnessFleetDriver(host, options);
  const workdir = resolveElanWorkdirContract({
    ...currentElanWorkdirFacts({ run: kind, repo }),
    universe: 'sim',
    stateRoot: join(caseRoot, 'state'),
    configDir: join(caseRoot, 'config'),
    prodRoot: join(caseRoot, 'prod'),
    stateDirSource: 'sim',
  }, loadElanWorkdirPolicy());
  const bodyKinds = await loadBatchBodyKinds();
  const goals = kind === 'c-batch-one-stuck'
    ? [
        { id: 'g-stuck', goal: 'g-stuck: Make the doc proof.', isolationTags: ['verb:make'] },
        { id: 'g-ok', goal: 'g-ok: Make the doc proof.', isolationTags: ['verb:make'] },
      ]
    : [{ id: 'g-1', goal: 'Make the doc proof.', isolationTags: ['verb:make'] }];

  try {
    const result = await ownBrain(() => runFleetBatch({
      goals,
      kind: 'child-harness',
      params: { repo, base: baseSha, workdir, runtime: 'eln' },
      owner: 'sim',
      fleet: createWorkerFleet({ store: new WorkerRegistryStore(join(caseRoot, 'workers.db')), drivers: [driver] }),
      host: { hostname: 'sim-host', totalRamMb: 16384, freeRamMb: 16384, cpus: 8 },
      policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false },
      bodyKinds,
      sleep: () => Bun.sleep(1),
    }));
    const remoteBranches = git(origin, ['branch', '--format=%(refname:short)']).split('\n').map(s => s.trim()).filter(Boolean);
    return { result, opened, remoteBranches, repo };
  } finally {
    setTestStateRoot(prevState ?? null);
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-ONE-GRAPH-BEFORE-THE-WALK-OK-PROOF',
    title: 'A self-checked body mentioning an existing PR still pushes its commit and opens its own PR',
    async run(ctx) {
      // 1. C1: Body commits a doc/scene file and mentions existing PR #52598 in its reply.
      const c1 = await runCase(ctx.universeRoot, 'c1-mentions-old-pr');
      const c1Env = c1.result.envelopes[0]!;
      ctx.recorder.event('c1', { state: c1Env.state, outputPr: c1Env.outputPr, opened: c1.opened, reply: c1Env.reply });
      if (c1Env.state !== 'done' || c1.opened.length !== 1 || c1Env.outputPr !== `${c1.repo}#77` || (c1Env.reply ?? '').includes('#52598 as the body says')) {
        return simWorldFailure(
          `c1: state=${c1Env.state} outputPr=${c1Env.outputPr ?? 'none'} opened=${JSON.stringify(c1.opened)} summary=${JSON.stringify(c1Env.summary)} reply=${JSON.stringify(c1Env.reply)}`,
          `c1: self-checked body mentioning #52598 did not open its own PR #77`,
        );
      }
      assert.equal(c1Env.state, 'done');
      assert.equal(c1.opened.length, 1);
      assert.equal(c1Env.outputPr, `${c1.repo}#77`);
      assert.ok(c1.remoteBranches.some(b => b.startsWith('capsule/')), 'pushed capsule branch must exist on origin');

      // 2. E1a: Recoverable work-left refusal -> graph repairs and opens PR #77.
      const e1a = await runCase(ctx.universeRoot, 'e1-repair-then-pr');
      const e1aEnv = e1a.result.envelopes[0]!;
      ctx.recorder.event('e1a', { state: e1aEnv.state, outputPr: e1aEnv.outputPr, opened: e1a.opened, reply: e1aEnv.reply });
      assert.equal(e1aEnv.state, 'done');
      assert.equal(e1aEnv.outputPr, `${e1a.repo}#77`);
      assert.match(e1aEnv.reply ?? '', /work refused work-left → decide repair work-left → repair ok work-left → work ok .*push ok → pr ok/u);

      // 3. E1b: Unrecoverable PR failure -> graph stops at decide up and names the refusal for a person.
      const e1b = await runCase(ctx.universeRoot, 'e1-unrecoverable-up');
      const e1bEnv = e1b.result.envelopes[0]!;
      ctx.recorder.event('e1b', { state: e1bEnv.state, summary: e1bEnv.summary, reply: e1bEnv.reply });
      assert.equal(e1bEnv.state, 'failed');
      assert.equal(e1b.opened.length, 0);
      assert.match(e1bEnv.reply ?? '', /pr refused unknown → decide up unknown/u);
      assert.match(e1bEnv.summary ?? '', /permission denied by remote/u);

      // 4. B: Unreadable body-wrap.yaml -> names the read failure, never silently claims #52598, and still salvages PR #77.
      const b = await runCase(ctx.universeRoot, 'b-unreadable-policy');
      const bEnv = b.result.envelopes[0]!;
      ctx.recorder.event('b', { state: bEnv.state, outputPr: bEnv.outputPr, reply: bEnv.reply });
      assert.equal(bEnv.state, 'done');
      assert.equal(bEnv.outputPr, `${b.repo}#77`);
      assert.match(bEnv.reply ?? '', /graph broke \(Error: body-wrap\.yaml cannot be read\), the loop goes on/u);

      // 5. C: One stuck item in a batch holds only itself; the other still pushes and opens its PR.
      const c = await runCase(ctx.universeRoot, 'c-batch-one-stuck');
      const byId = Object.fromEntries(c.result.envelopes.map(e => [e.id, e]));
      ctx.recorder.event('c', { stuck: byId['g-stuck']?.state, ok: byId['g-ok']?.state, okPr: byId['g-ok']?.outputPr });
      assert.equal(byId['g-stuck']?.state, 'failed');
      assert.equal(byId['g-ok']?.state, 'done');
      assert.equal(byId['g-ok']?.outputPr, `${c.repo}#77`);

      return {
        ok: true,
        detail: 'self-checked bodies mentioning old PRs push their commits and open their own PRs; recoverable PR refusals repair; unrecoverable/unreadable errors surface; batch isolation holds',
      };
    },
  },
];
