// GOAL-FU-RECOVERY-757A3E466A2B3B9FB07E-23060-PROOF — Include artifactsDir self-check.json path in line-open repair prompt
// Drives the real runFleetBatch -> createChildHarnessFleetDriver -> runBodyWrap -> readConditions -> selfCheck path
// against fake git/gh/brain devices in ctx.universeRoot.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { policiesDir } from '../../../kit/ops-values/reader.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { loadChildHarnessContinueSettings } from '../../../worker/child-harness-continue.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import { loadBatchBodyKinds, loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { createChildHarnessFleetDriver, realChildHarnessHost, type ChildHarnessDriverOptions, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import { readConditions } from '../../../worker/wrap-author.js';
import { ownBrain } from '../fleet/GOAL-ENDLESS-BODY-STOPS-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const GOAL_TEXT = `Update src/app.ts and prove it.

## CONTRACT
\`\`\`yaml
{
  "contract": "goal-contract@1",
  "core": [
    {
      "id": "C1",
      "claim": "app returns 2",
      "security4": "none",
      "proof": {
        "kind": "sim",
        "ref": "supervisors/GOAL-FU-RECOVERY-757A3E466A2B3B9FB07E-23060-PROOF",
        "status": "exists"
      }
    }
  ],
  "sim": { "device": "supervisors", "status": "exists" },
  "edges": []
}
\`\`\``;

async function runLineOpenCase(root: string) {
  const caseRoot = join(root, 'line-open-artifacts-path');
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
  writeFileSync(join(repo, 'src/app.test.ts'), 'import { expect, test } from "bun:test"; import { app } from "./app.js"; test("app returns 2", () => expect(app()).toBe(2));\n');
  git(repo, ['add', '.']);
  git(repo, ['commit', '-qm', 'base']);
  git(repo, ['push', '-q', 'origin', 'HEAD:main']);
  const baseSha = git(repo, ['rev-parse', 'HEAD']).trim();

  let turn = 0;
  const host: ChildHarnessHost = {
    ...realChildHarnessHost,
    git,
    prExists: () => false,
    openDraftPr: () => 'https://github.com/sim/repo/pull/92',
    start(argv, cwd) {
      const p = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: () => true });
      const isWorktree = existsSync(join(cwd, '.git'));
      const prompt = argv.join(' ');
      setTimeout(() => { // async child turn completion
        if (isWorktree) {
          turn += 1;
          if (turn === 1) {
            // Turn 1: worker commits product + test change without writing artifactsDir/self-check.json.
            writeFileSync(join(cwd, 'src/app.ts'), 'export const app = () => 2;\n');
            git(cwd, ['add', '.']);
            git(cwd, ['commit', '-qm', 'update app']);
          } else {
            // Repair turn: worker only knows the self-check.json path if the line-open prompt names it.
            const matched = prompt.match(/Name the proof of each line in ([^\s]+)\/self-check\.json/)?.[1];
            const targetDir = matched ?? cwd;
            mkdirSync(targetDir, { recursive: true });
            writeFileSync(join(targetDir, 'self-check.json'), JSON.stringify({
              run: ['src/app.test.ts'],
              cuts: [{ proves: 'fix', file: 'src/app.ts', was: 'export const app = () => 2;', now: 'export const app = () => 1;' }],
              none: { unread: 'no external reads in this helper', stuck: 'single synchronous return here', race: 'no shared mutable state here', stale: 'no persisted state or cache here' },
              conditions: { C1: { file: 'src/app.test.ts', assert: 'expect(app()).toBe(2)' } },
            }));
          }
        }
        const reply = !isWorktree
          ? 'C1: app returns 2'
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
    ...currentElanWorkdirFacts({ run: 'line-open-artifacts-path', repo }),
    universe: 'sim',
    stateRoot: join(caseRoot, 'state'),
    configDir: join(caseRoot, 'config'),
    prodRoot: join(caseRoot, 'prod'),
    stateDirSource: 'sim',
  }, loadElanWorkdirPolicy());
  const bodyKinds = await loadBatchBodyKinds();

  try {
    return await ownBrain(() => runFleetBatch({
      goals: [{ id: 'g-1', goal: GOAL_TEXT, isolationTags: ['verb:make'] }],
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
    id: 'GOAL-FU-RECOVERY-757A3E466A2B3B9FB07E-23060-PROOF',
    title: 'Include artifactsDir self-check.json path in line-open repair prompt',
    async run(ctx) {
      // 1. Direct readConditions check: missing self-check.json names the exact artifactsDir/self-check.json path.
      const artDir = join(ctx.universeRoot, 'direct-artifacts');
      mkdirSync(artDir, { recursive: true });
      const direct = readConditions(artDir, [{ id: 'C1', text: 'app returns 2' }], () => null);
      ctx.recorder.event('direct', { no: direct.no });
      if (!direct.no?.includes(join(artDir, 'self-check.json'))) {
        return simWorldFailure(`direct readConditions missing artifactsDir path: ${direct.no}`);
      }

      // 2. Full fleet-child-harness -> runBodyWrap -> readConditions -> selfCheck path recovers from line-open on turn 2.
      const batch = await runLineOpenCase(ctx.universeRoot);
      const env = batch.envelopes[0]!;
      ctx.recorder.event('batch', { state: env.state, summary: env.summary });
      assert.equal(env.state, 'done');
      assert.ok(env.summary?.includes('pr=92'), `expected PR summary, got: ${env.summary}`);
      assert.ok(!env.summary?.includes('limit reached: «continue» 2 times for line-open'), `unexpected line-open limit failure: ${env.summary}`);

      return {
        ok: true,
        detail: 'line-open repair prompt includes artifactsDir/self-check.json so child harness recovers without hitting continue limit',
      };
    },
  },
];
