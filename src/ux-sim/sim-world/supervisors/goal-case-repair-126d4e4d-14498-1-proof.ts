// GOAL-CASE-REPAIR-126D4E4D-14498-1-PROOF — Preserve latest actionable self-check refusal when body-wrap hits continuation limit
// Drives the real runBodyWrap and runFleetBatch -> createChildHarnessFleetDriver -> runBodyWrap -> selfCheck paths against
// fake git/gh/brain devices in ctx.universeRoot.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { policiesDir } from '../../../kit/ops-values/reader.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { loadWrapPolicy, runBodyWrap } from '../../../worker/body-wrap.js';
import { loadChildHarnessContinueSettings } from '../../../worker/child-harness-continue.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import { loadBatchBodyKinds, loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { createChildHarnessFleetDriver, realChildHarnessHost, type ChildHarnessDriverOptions, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { selfCheckInstruction } from '../../../worker/self-check.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import { ownBrain } from '../fleet/GOAL-ENDLESS-BODY-STOPS-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

async function runHarnessLimitCase(root: string) {
  const caseRoot = join(root, 'harness-self-check-limit');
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
  mkdirSync(join(repo, 'src'), { recursive: true });
  writeFileSync(join(repo, 'src/app.ts'), 'export const app = () => 1;\n');
  writeFileSync(join(repo, 'src/app.test.ts'), 'import { expect, test } from "bun:test"; test("ok", () => expect(1).toBe(1));\n');
  git(repo, ['add', '.']);
  git(repo, ['commit', '-qm', 'base']);
  git(repo, ['push', '-q', 'origin', 'HEAD:main']);
  const baseSha = git(repo, ['rev-parse', 'HEAD']).trim();

  let turn = 0;
  const host: ChildHarnessHost = {
    ...realChildHarnessHost,
    git,
    prExists: () => false,
    openDraftPr: () => 'https://github.com/sim/repo/pull/91',
    start(argv, cwd, env) {
      const p = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: () => true });
      const isWorktree = existsSync(join(cwd, '.git'));
      const matchedDir = argv.join(' ').match(/The check reads ([^\s]+)\/self-check\.json/)?.[1];
      const artifactsDir = matchedDir ?? env.ELANOUS_BODY_ARTIFACTS_DIR ?? join(caseRoot, 'artifacts');
      mkdirSync(artifactsDir, { recursive: true });
      setTimeout(() => { // async child turn completion
        if (isWorktree) {
          turn += 1;
          if (turn === 1) {
            writeFileSync(join(cwd, 'src/app.ts'), 'export const app = () => 2;\n');
            git(cwd, ['add', '.']);
            git(cwd, ['commit', '-qm', 'update app']);
          } else if (turn === 2) {
            writeFileSync(join(artifactsDir, 'self-check.json'), JSON.stringify({
              run: ['src/app.test.ts'],
              cuts: [{ proves: 'fix', file: 'src/app.ts', was: 'export const app = () => 2;', now: 'export const app = () => 1;' }],
            }));
          } else {
            writeFileSync(join(artifactsDir, 'self-check.json'), JSON.stringify({
              run: ['src/app.test.ts'],
              cuts: [{ proves: 'fix', file: 'src/app.ts', was: 'missing-snippet-not-in-file', now: 'export const app = () => 1;' }],
              none: { unread: 'no external reads in this helper', stuck: 'single synchronous return here', race: 'no shared mutable state here', stale: 'no persisted state or cache here' },
            }));
          }
        }
        const reply = !isWorktree
          ? 'C1: product change verified'
          : `CHILD_HARNESS_END done turn ${turn}`;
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
  };
  const driver = createChildHarnessFleetDriver(host, options);
  const workdir = resolveElanWorkdirContract({
    ...currentElanWorkdirFacts({ run: 'harness-self-check-limit', repo }),
    universe: 'sim',
    stateRoot: join(caseRoot, 'state'),
    configDir: join(caseRoot, 'config'),
    prodRoot: join(caseRoot, 'prod'),
    stateDirSource: 'sim',
  }, loadElanWorkdirPolicy());
  const bodyKinds = await loadBatchBodyKinds();

  try {
    return await ownBrain(() => runFleetBatch({
      goals: [{ id: 'g-1', goal: 'Update src/app.ts and prove it.', isolationTags: ['verb:make'] }],
      kind: 'child-harness',
      params: { repo, base: baseSha, workdir, runtime: 'eln' },
      owner: 'sim',
      fleet: createWorkerFleet({ store: new WorkerRegistryStore(join(caseRoot, 'workers.db')), drivers: [driver] }),
      host: { hostname: 'sim-host', totalRamMb: 16384, freeRamMb: 16384, cpus: 8 },
      policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false },
      bodyKinds,
      sleep: () => Bun.sleep(1), // sim batch poll interval
    }));
  } finally {
    setTestStateRoot(prevState ?? null);
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-CASE-REPAIR-126D4E4D-14498-1-PROOF',
    title: 'Preserve latest actionable self-check refusal when body-wrap hits continuation limit',
    async run(ctx) {
      // 1. C1 + W1: distinct self-check refusals hitting max_same=2 preserve latest refusal, limit, and history.
      const refusals = [
        `self-check: self-check.json is missing\n${selfCheckInstruction(ctx.universeRoot)}`,
        `self-check: no cut for «unread» and no reason in \`none\`\n${selfCheckInstruction(ctx.universeRoot)}`,
        `self-check: «was» of the cut for «fix» is not exactly once in src/app.ts\n${selfCheckInstruction(ctx.universeRoot)}`,
      ];
      let checks = 0;
      const w1 = await runBodyWrap({
        acts: ['continue'],
        record: () => {},
        step: async name => (name === 'check' ? refusals[checks++] ?? refusals.at(-1)! : null),
        repair: async () => null,
      });
      ctx.recorder.event('w1', { ok: w1.ok, limit: w1.limit, repairs: w1.repairs, why: w1.why });
      if (
        w1.ok
        || w1.limit !== 'same'
        || w1.repairs !== 2
        || !w1.why.includes('limit reached: «continue» 2 times for self-check')
        || !w1.why.includes('self-check: «was» of the cut for «fix» is not exactly once in src/app.ts')
        || !w1.why.includes('tried:')
      ) {
        return simWorldFailure(`w1: ${JSON.stringify({ ok: w1.ok, limit: w1.limit, repairs: w1.repairs, why: w1.why })}`, 'w1 missing latest refusal or limit');
      }

      // 2. W2: long refusal and long attempt history stay bounded while preserving the latest refusal.
      const longPolicy = { ...loadWrapPolicy(), maxSame: 10, maxRepairs: 10, maxTurns: 15 };
      let longChecks = 0;
      const w2 = await runBodyWrap({
        acts: ['continue'],
        record: () => {},
        step: async name => (name === 'check' ? `self-check: distinct failure #${++longChecks} in src/module-${longChecks}.ts ${'detail '.repeat(120)}\n${selfCheckInstruction(ctx.universeRoot)}` : null),
        repair: async () => null,
      }, longPolicy);
      ctx.recorder.event('w2', { ok: w2.ok, limit: w2.limit, repairs: w2.repairs, len: w2.why.length });
      assert.equal(w2.ok, false);
      assert.equal(w2.limit, 'same');
      assert.equal(w2.repairs, 10);
      assert.ok(w2.why.length <= 750, `expected bounded why <= 750 chars, got ${w2.why.length}`);
      assert.ok(w2.why.includes('self-check: distinct failure #11 in src/module-11.ts'));

      // 3. W3: full fleet-child-harness -> runBodyWrap -> selfCheck hits continuation limit and surfaces latest refusal in blocked result.
      const batch = await runHarnessLimitCase(ctx.universeRoot);
      const env = batch.envelopes[0]!;
      ctx.recorder.event('w3', { state: env.state, summary: env.summary });
      assert.equal(env.state, 'failed');
      assert.ok(env.summary?.includes('the self-check did not pass'));
      assert.ok(env.summary?.includes('limit reached: «continue» 2 times for self-check'));
      assert.ok(env.summary?.includes('self-check: «was» of the cut for «fix» is not exactly once in src/app.ts'));
      assert.ok(env.summary?.includes('tried:'));

      return {
        ok: true,
        detail: 'body-wrap continuation limit preserves latest actionable self-check refusal, limit, and bounded attempt history through fleet-child-harness',
      };
    },
  },
];
