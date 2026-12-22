// SIX-BODIES-ONE-REPO: the first live batch of code subagents (12-22 14:22, six goals, one host, one GLM brain) wrote nothing: five were told
// that the GLM model cannot run on the GLM provider, one lost the race for the lock of the shared git config.
// Real: runFleetBatch, the subagent driver, the live body options, the runner, git worktrees and their push hook on a bare repository.
// Synthetic: the model's words.
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveBrain } from '../../../kit/brain-supply/live.js';
import { AgentRegistry } from '../../../agent/registry.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { createSubagentCapsuleFleetDriver, liveCapsuleAgentOptions } from '../../../worker/fleet-subagent-capsule.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import type { SimWorldScenario } from '../types.js';


const GOALS = ['one', 'two', 'three', 'four', 'five', 'six'];

export async function sixBodiesScene(root: string) {
  const previous = getTestStateRoot(); setTestStateRoot(join(root, 'state'));
  const seed = join(root, 'seed'), bare = join(root, 'repo.git'), repo = join(root, 'checkout'); mkdirSync(seed, { recursive: true });
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { stdio: 'pipe' });
  git(seed, 'init', '-q', '-b', 'main'); writeFileSync(join(seed, 'part'), 'base\n'); git(seed, 'add', '.'); git(seed, 'commit', '-qm', 'base');
  git(root, 'clone', '-q', '--bare', seed, bare); git(bare, 'worktree', 'add', '-q', '-b', 'seat', repo, 'main');
  // Someone else holds the shared config for a moment, as six bodies starting together do to each other.
  // It is freed by another process: the spawn waits on this one's own thread.
  const lock = join(bare, 'config.lock'); writeFileSync(lock, ''); const freed = spawn('sh', ['-c', 'sleep 0.4; rm -f "$0"', lock], { stdio: 'ignore' });
  const glm = resolveBrain('glm'); if (!glm) throw new Error('no glm route');
  const brainEnv = { ELANOUS_LLM_MODEL: glm.model, ELANOUS_LLM_PROVIDER: 'glm' }, started = new Set<string>(), live = await liveCapsuleAgentOptions();
  const store = new WorkerRegistryStore(':memory:');
  try {
    const driver = createSubagentCapsuleFleetDriver(new AgentRegistry(), body => { const options = live(body); started.add(`${body.cwd} ${options.provider?.name}`); return options; }, { ...realChildHarnessHost, prExists: () => true },
      { rulesGatePolicy: null, afterDone: null, shipToHqPolicy: null, spotCheckpointPolicy: null, salvagePushPolicy: null }, { read: () => undefined });
    const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: 'six', repo }), universe: 'sim',
      stateRoot: join(root, 'state'), configDir: join(root, 'config'), prodRoot: join(root, 'prod'), stateDirSource: 'sim' }, loadElanWorkdirPolicy());
    const result = await runFleetBatch({ goals: GOALS.map(id => ({ id, goal: `Make ${id}.`, isolationLevel: 'L2b', isolationTags: ['verb:make'], files: [`src/${id}.ts`], brainEnv })),
      kind: 'subagent', params: { repo, workdir }, owner: 'sim', fleet: createWorkerFleet({ store, drivers: [driver] }),
      host: { hostname: 'synthetic', totalRamMb: 65536, freeRamMb: 65536, cpus: 32 }, policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false }, sleep: () => Bun.sleep(5) });
    const text = result.envelopes.map(e => `${e.id} ${e.state} ${e.summary}`);
    return { started: started.size, glm: [...started].every(s => s.endsWith(' glm')), max: result.maxConcurrent, wrongPair: text.filter(t => t.includes('cannot run on')).length,
      lockLost: text.filter(t => t.includes('could not lock config')).length, text: text.map(t => t.slice(0, 220)) };
  } finally { freed.kill(); store.close(); setTestStateRoot(previous ?? null); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-BODIES-ONE-REPO', title: 'Six code subagents with a GLM brain start together in one repository and all of them begin to think',
  async run(ctx) {
    const got = await sixBodiesScene(ctx.universeRoot);
    const ok = got.started === 6 && got.glm && !got.wrongPair && !got.lockLost;
    return ok ? { ok: true as const } : { ok: false as const, reason: 'a body ended before it could think', diff: JSON.stringify(got) };
  },
}];
