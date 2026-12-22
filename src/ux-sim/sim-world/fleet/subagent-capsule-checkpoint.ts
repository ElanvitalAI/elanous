// SUBAGENT-CAPSULE-CHECKPOINT: a code capsule whose host goes away leaves a checkpoint another host can continue from.
// The batch, git worktrees and checkpoint refs are real; the model reply and the host's interruption notice are synthetic.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentRegistry } from '../../../agent/registry.js';
import { testFakeLlmProvider } from '../../fake-llm.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { currentElanWorkdirFacts, resolveElanWorkdirContract, loadElanWorkdirPolicy } from '../../../worker/workdir-contract.js';
import { createSubagentCapsuleFleetDriver } from '../../../worker/fleet-subagent-capsule.js';
import { realChildHarnessHost, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { loadSpotCheckpointPolicy, spotCheckpointPolicyPath } from '../../../worker/spot-checkpoint.js';
import type { SimWorldScenario } from '../types.js';

export async function capsuleCheckpointScene(root: string, kind: 'reclaimed' | 'finished' | 'last-file') {
  const previous = getTestStateRoot(); setTestStateRoot(join(root, 'state'));
  const git: ChildHarnessHost['git'] = (cwd, args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid',
    '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const repo = join(root, 'host-a'), next = join(root, 'host-b'); mkdirSync(repo, { recursive: true });
  git(repo, ['init', '-q', '-b', 'main']); writeFileSync(join(repo, 'part'), 'base\n'); git(repo, ['add', '.']); git(repo, ['commit', '-qm', 'base']);
  git(root, ['clone', '-q', repo, next]);
  const shipped = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(join(import.meta.dir, '../../../..')));
  const policy = { ...shipped, capsule: { ...shipped.capsule, everyMin: kind === 'last-file' ? 60 : 0.0005, interruption: { ...shipped.capsule.interruption, pollS: 0.01 } } };
  const ref = `${policy.capsule.refPrefix}member`;
  const hasRef = () => { try { return git(repo, ['rev-parse', '--verify', '-q', ref]).trim(); } catch { return ''; } };
  const store = new WorkerRegistryStore(':memory:'); let wrote = false, seen = false, folder = '';
  try {
    const driver = createSubagentCapsuleFleetDriver(new AgentRegistry(), body => {
      folder = body.cwd; writeFileSync(join(folder, 'part'), 'base\nhalf done\n'); wrote = true;
      return { definition: { name: 'member', tools: [], systemPrompt: 'Make.', omitInheritedContext: true }, tools: [],
        provider: { ...testFakeLlmProvider, async *streamChat(...args: Parameters<NonNullable<typeof testFakeLlmProvider.streamChat>>) {
          const signal = args[1]?.signal;
          for (let i = 0; kind !== 'last-file' && i < 500 && !signal?.aborted && !(kind === 'finished' && hasRef()); i++) await Bun.sleep(10);
          seen ||= !!hasRef();
          if (kind === 'last-file') { writeFileSync(join(folder, 'part.test'), 'new file\n'); throw new Error('limit reached'); }
          if (signal?.aborted) throw new Error('aborted');
          yield* testFakeLlmProvider.streamChat!(...args);
          yield { type: 'text', delta: ' https://example.invalid/repo/pull/1' };
        } } };
    }, { ...realChildHarnessHost, git, prExists: () => true }, { rulesGatePolicy: null, afterDone: null, shipToHqPolicy: null, salvagePushPolicy: null,
      spotCheckpointPolicy: policy, interruptionPoll: async () => kind === 'reclaimed' && wrote ? { action: 'terminate', time: new Date().toISOString() } : null }, { read: () => undefined });
    const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: 'checkpoint', repo }), universe: 'sim',
      stateRoot: join(root, 'state'), configDir: join(root, 'config'), prodRoot: join(root, 'prod'), stateDirSource: 'sim' }, loadElanWorkdirPolicy());
    const result = await runFleetBatch({ goals: [{ id: 'member', goal: 'Make the part.', isolationTags: ['verb:make'] }], kind: 'subagent', params: { repo, workdir },
      owner: 'sim', fleet: createWorkerFleet({ store, drivers: [driver] }), host: { hostname: 'synthetic', totalRamMb: 16384, freeRamMb: 16384, cpus: 8 },
      policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false }, sleep: () => Bun.sleep(1) });
    const envelope = result.envelopes[0]!, checkpoint = hasRef();
    if (kind === 'finished') return { ok: envelope.state === 'done' && seen && !checkpoint, seen, state: envelope.state, checkpoint, summary: envelope.summary };
    if (!checkpoint) return { ok: false, state: envelope.state, checkpoint, summary: envelope.summary };
    // Host B receives only the checkpoint commit, never the folder.
    git(next, ['fetch', '-q', repo, `${ref}:refs/elanous-resume/member`]); git(next, ['merge', '-q', '--ff-only', 'refs/elanous-resume/member']);
    return { ok: envelope.state !== 'done' && readFileSync(join(next, 'part'), 'utf8') === 'base\nhalf done\n' && existsSync(join(next, 'part.test')) === (kind === 'last-file') && readFileSync(join(repo, 'part'), 'utf8') === 'base\n',
      state: envelope.state, checkpoint, folderKept: existsSync(folder), summary: envelope.summary };
  } finally { store.close(); setTestStateRoot(previous ?? null); }
}
export const simWorldScenarios: readonly SimWorldScenario[] = (['reclaimed', 'finished', 'last-file'] as const).map(kind => ({
  id: ({ reclaimed: 'GOAL-SUBAGENT-CAPSULE-CHECKPOINT-PROOF', finished: 'SUBAGENT-CAPSULE-CHECKPOINT-FINISHED', 'last-file': 'SUBAGENT-CAPSULE-CHECKPOINT-LAST-FILE' })[kind],
  title: `Code capsule checkpoint: ${kind}`,
  async run(ctx) {
    const r = await capsuleCheckpointScene(join(ctx.universeRoot, kind), kind); ctx.recorder.event('capsule-checkpoint', r);
    return r.ok ? { ok: true as const } : { ok: false as const, reason: 'checkpoint mismatch', diff: JSON.stringify(r) };
  },
}));
