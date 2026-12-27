// Done-when: a batch result names the brain that really answered, not the one asked for, for a light body and a worktree body.
import { addLocalOrigin } from './local-origin.js';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentRegistry } from '../../../agent/registry.js';
import type { LLMProvider } from '../../../llm.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { realChildHarnessHost, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { createSubagentCapsuleFleetDriver } from '../../../worker/fleet-subagent-capsule.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUBAGENT-ANSWERED-BRAIN',
  title: 'A subagent result names the brain that answered, also when a relay used another one',
  async run(ctx) {
    const previous = getTestStateRoot(), root = ctx.universeRoot; setTestStateRoot(join(root, 'state'));
    const git: ChildHarnessHost['git'] = (cwd, args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid',
      '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const repo = join(root, 'repo'); mkdirSync(repo, { recursive: true });
    git(repo, ['init', '-q', '-b', 'main']); writeFileSync(join(repo, 'note'), 'base'); git(repo, ['add', '.']); git(repo, ['commit', '-qm', 'base']);
    addLocalOrigin(repo, root);
    const store = new WorkerRegistryStore(':memory:');
    try {
      const answer = async (tag: string, relay: boolean) => {
        const provider: LLMProvider = { name: relay ? 'acp:hq' : 'direct', defaultModel: 'asked-model', available: () => true,
          async *streamChat(_messages, opts) { if (relay) opts?.onResolvedProvider?.('acp:hq', 'answered-model'); yield { type: 'text', delta: 'The note says base.' }; },
          async *chat() { /* unused */ } };
        const driver = createSubagentCapsuleFleetDriver(new AgentRegistry(), () => ({
          definition: { name: 'brain', tools: [], systemPrompt: 'Read.', omitInheritedContext: true }, provider, tools: [],
        }), { ...realChildHarnessHost, git }, { rulesGatePolicy: null, afterDone: null, shipToHqPolicy: null, spotCheckpointPolicy: null, salvagePushPolicy: null }, { read: () => undefined });
        const base = git(repo, ['rev-parse', 'HEAD']).trim();
        const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: 'brain', repo, base: { ref: base, sha: base } }), universe: 'sim',
          stateRoot: join(root, 'state'), configDir: join(root, 'config'), prodRoot: join(root, 'prod'), stateDirSource: 'sim' }, loadElanWorkdirPolicy());
        const batch = await runFleetBatch({ goals: [{ id: `${tag}-${relay}`, goal: 'Read the note.', isolationTags: [tag] }], kind: 'subagent',
          params: { repo, workdir }, owner: 'sim', fleet: createWorkerFleet({ store, drivers: [driver] }),
          host: { hostname: 'synthetic', totalRamMb: 16384, freeRamMb: 16384, cpus: 8 },
          policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false, pollMs: 1 }, sleep: () => Bun.sleep(1) });
        return batch.envelopes[0]?.answeredBy ?? null;
      };
      const got = [await answer('verb:decide', true), await answer('verb:make', true), await answer('verb:make', false)];
      const relayed = [{ provider: 'acp:hq', model: 'answered-model' }];
      const want = [relayed, relayed, [{ provider: 'direct', model: 'asked-model' }]];
      ctx.recorder.event('answered-brain', { got });
      return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'the result does not name the brain that answered', diff: JSON.stringify({ got, want }) };
    } finally { store.close(); setTestStateRoot(previous ?? null); }
  },
}];
