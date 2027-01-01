// CONNECT-SUBAGENT-MAKE-L2B-REST-OPEN — Refuse L2b subagent goal when copy cannot be made on this server.
// Drives the shipped entry (createSubagentCapsuleFleetDriver + runFleetBatch) with real git in ctx.universeRoot.
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentRegistry } from '../../../agent/registry.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import type { ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { createSubagentCapsuleFleetDriver } from '../../../worker/fleet-subagent-capsule.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import { testFakeLlmProvider } from '../../fake-llm.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const COPY_FAIL_REASON = 'the copy cannot be made on this server: no space left on device';

const git = (cwd: string, args: readonly string[]) => execFileSync(
  'git',
  ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args],
  { encoding: 'utf8', env: process.env, stdio: ['ignore', 'pipe', 'pipe'] },
);

// Include ignored and untracked entries, not just what git status reports. Git's own metadata is outside the shared working tree.
function sharedTree(root: string): string[] {
  const entries: string[] = [];
  const walk = (dir: string, prefix: string) => {
    for (const name of readdirSync(dir).sort()) {
      if (!prefix && name === '.git') continue;
      const path = join(dir, name), relative = prefix ? `${prefix}/${name}` : name, stat = lstatSync(path);
      if (stat.isSymbolicLink()) entries.push(`link ${relative} ${readlinkSync(path)}`);
      else if (stat.isDirectory()) { entries.push(`dir ${relative}`); walk(path, relative); }
      else if (stat.isFile()) entries.push(`file ${relative} ${readFileSync(path).toString('base64')}`);
      else entries.push(`other ${relative} ${stat.mode}`);
    }
  };
  walk(root, '');
  return entries;
}

async function runCase(root: string, failCopy: boolean) {
  const previousStateRoot = getTestStateRoot();
  setTestStateRoot(join(root, 'state'));
  const repo = join(root, 'repo');
  mkdirSync(repo, { recursive: true });
  git(repo, ['init', '-q', '-b', 'main']);
  writeFileSync(join(repo, 'shared.txt'), 'base\n');
  writeFileSync(join(repo, '.gitignore'), 'ignored-*\n');
  git(repo, ['add', '.']);
  git(repo, ['commit', '-qm', 'base']);
  writeFileSync(join(repo, 'ignored-existing'), 'keep\n');
  const remote = join(root, 'remote.git');
  git(repo, ['init', '-q', '--bare', remote]);
  git(repo, ['remote', 'add', 'origin', remote]);
  git(repo, ['push', '-qu', 'origin', 'main']);
  const baseHead = git(repo, ['rev-parse', 'HEAD']).trim();

  const store = new WorkerRegistryStore(':memory:');
  const registry = new AgentRegistry();
  const worktrees: string[] = [];
  const drafts: string[] = [];

  const host: ChildHarnessHost = {
    git(cwd, args) {
      if (failCopy && args[0] === 'worktree' && args[1] === 'add') {
        throw new Error(COPY_FAIL_REASON);
      }
      return git(cwd, args);
    },
    start() { throw new Error('In-process capsule must not start a child harness'); },
    rssBytes: () => null,
    openDraftPr(cwd, pr) {
      drafts.push(git(cwd, ['show', `HEAD:shared.txt`]).trim());
      return `https://example.invalid/repo/pull/${drafts.length}`;
    },
    prExists: () => true,
  };

  try {
    const driver = createSubagentCapsuleFleetDriver(
      registry,
      body => {
        worktrees.push(body.cwd);
        return {
          definition: { name: 'capsule-proof', tools: ['Write'], systemPrompt: 'Perform the requested edit.', omitInheritedContext: true },
          provider: testFakeLlmProvider,
          tools: [{ name: 'Write', description: 'Write the requested file', parameters: { type: 'object', properties: {} } }],
          dispatchTool: async () => {
            writeFileSync(join(body.cwd, 'shared.txt'), 'agent-edit\n');
            return 'written';
          },
        };
      },
      host,
      { rulesGatePolicy: null, afterDone: null, shipToHqPolicy: null, spotCheckpointPolicy: null, env: { ...process.env, ELANOUS_UNIVERSE_HEAD_SHA: baseHead } },
    );
    const fleet = createWorkerFleet({ store, drivers: [driver] });
    const workdir = resolveElanWorkdirContract({
      ...currentElanWorkdirFacts({ run: 'connect-l2b', repo }),
      universe: 'sim',
      stateRoot: join(root, 'state'),
      configDir: join(root, 'config'),
      prodRoot: join(root, 'prod'),
      stateDirSource: 'sim',
    }, loadElanWorkdirPolicy());

    const treeBefore = sharedTree(repo);
    const result = await runFleetBatch({
      goals: [{ id: 'G1', goal: 'Edit shared.txt', files: ['src/shared.ts'], isolationTags: ['verb:make'] }],
      kind: 'subagent',
      params: { repo, workdir, isolationLevel: 'L2b' },
      owner: 'sim',
      fleet,
      host: { hostname: 'synthetic', totalRamMb: 16384, freeRamMb: 16384, cpus: 8 },
      policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false },
      // source: src/ux-sim/sim-world/fleet/subagent-capsule-path.ts
      sleep: () => Bun.sleep(1),
    });

    return {
      result,
      treeBefore,
      treeAfter: sharedTree(repo),
      baseHead,
      headAfter: git(repo, ['rev-parse', 'HEAD']).trim(),
      statusAfter: git(repo, ['status', '--porcelain']).trim(),
      sharedAfter: readFileSync(join(repo, 'shared.txt'), 'utf8'),
      agentCount: registry.list().length,
      worktrees,
      leftWorktrees: worktrees.filter(existsSync),
    };
  } finally {
    store.close();
    setTestStateRoot(previousStateRoot ?? null);
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CONNECT-SUBAGENT-MAKE-L2B-REST-OPEN',
    title: 'Refuse L2b subagent goal when copy cannot be made on this server',
    async run(ctx) {
      const started = Date.now();
      const envBackup = {
        ELANOUS_LLM_MODE: process.env.ELANOUS_LLM_MODE,
        ELANOUS_TEST_FAKE_LLM_TOOL_CALL: process.env.ELANOUS_TEST_FAKE_LLM_TOOL_CALL,
        ELANOUS_TEST_FAKE_LLM_RESPONSE: process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE,
        ELANOUS_UNIVERSE_HEAD_SHA: process.env.ELANOUS_UNIVERSE_HEAD_SHA,
        ELANOUS_UNIVERSE_PATCH_HASH: process.env.ELANOUS_UNIVERSE_PATCH_HASH,
      };
      process.env.ELANOUS_LLM_MODE = 'fake';
      process.env.ELANOUS_TEST_FAKE_LLM_TOOL_CALL = JSON.stringify({ when: 'Edit', name: 'Write', args: {} });
      process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE = 'The requested change is complete.';
      delete process.env.ELANOUS_UNIVERSE_HEAD_SHA;
      delete process.env.ELANOUS_UNIVERSE_PATCH_HASH;

      try {
        const refused = await runCase(join(ctx.universeRoot, 'c1-copy-unavailable'), true);
        const envelope = refused.result.envelopes[0];
        if (!envelope || envelope.state !== 'refused') {
          return simWorldFailure('C1: expected refused envelope when copy cannot be made', JSON.stringify(refused.result.envelopes));
        }
        if (!envelope.summary.includes(COPY_FAIL_REASON)) {
          return simWorldFailure(`C1: refusal summary missing reason (${COPY_FAIL_REASON})`, envelope.summary);
        }
        if (refused.agentCount !== 0 || refused.worktrees.length !== 0) {
          return simWorldFailure('C1: body started despite copy refusal', JSON.stringify({ agentCount: refused.agentCount, worktrees: refused.worktrees }));
        }
        if (JSON.stringify(refused.treeAfter) !== JSON.stringify(refused.treeBefore)) {
          return simWorldFailure('C1: shared tree entries changed on copy refusal', JSON.stringify({ before: refused.treeBefore, after: refused.treeAfter }));
        }
        if (refused.sharedAfter !== 'base\n' || refused.statusAfter !== '' || refused.headAfter !== refused.baseHead) {
          return simWorldFailure('C1: shared tree was modified on copy refusal', JSON.stringify({ sharedAfter: refused.sharedAfter, statusAfter: refused.statusAfter, headAfter: refused.headAfter }));
        }
        ctx.recorder.event('connect.l2b.copy-refused', { state: envelope.state, reason: COPY_FAIL_REASON, sharedClean: true });

        const working = await runCase(join(ctx.universeRoot, 'e1-copy-working'), false);
        const okEnvelope = working.result.envelopes[0];
        if (!okEnvelope || okEnvelope.state !== 'done' || !okEnvelope.summary.includes('/pull/')) {
          return simWorldFailure('E1/U1: expected working L2b run to succeed through shipped entry', JSON.stringify(working.result.envelopes));
        }
        const workingStatus = working.statusAfter.split('\n').filter(line => line && line !== '?? .worktrees/').join('\n');
        if (working.sharedAfter !== 'base\n' || workingStatus !== '' || working.headAfter !== working.baseHead || working.leftWorktrees.length !== 0) {
          return simWorldFailure('E1/U1: shared tree modified or worktree left behind', JSON.stringify(working));
        }
        ctx.recorder.event('connect.l2b.copy-working', { state: okEnvelope.state, sharedClean: true });
        ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: 2, costUsd: 0, timeMs: Math.max(1, Date.now() - started) });
        return { ok: true };
      } catch (error) {
        return simWorldFailure('CONNECT-SUBAGENT-MAKE-L2B-REST-OPEN threw', String(error));
      } finally {
        for (const [k, v] of Object.entries(envBackup)) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
      }
    },
  },
];
