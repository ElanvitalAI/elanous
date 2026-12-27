// SUBAGENT-MEMORY-IN-ENVELOPE: a subagent shares the batch process, so a finished goal reports that process's peak RSS.
import { addLocalOrigin } from './local-origin.js';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentRegistry } from '../../../agent/registry.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { realChildHarnessHost, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { createSubagentCapsuleFleetDriver } from '../../../worker/fleet-subagent-capsule.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import type { LLMProvider, LLMStreamEvent } from '../../../llm.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { createSubagentFleetDriver } from '../../../worker/fleet-subagent.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import type { SimWorldScenario } from '../types.js';

const PEAK_BYTES = 256 * 1024 * 1024;
const LATER_BYTES = 128 * 1024 * 1024;

export async function subagentMemoryEnvelope() {
  const samples = [PEAK_BYTES, LATER_BYTES];
  const original = process.memoryUsage;
  let i = 0;
  process.memoryUsage = (() => ({
    rss: samples[Math.min(i++, samples.length - 1)]!,
    heapTotal: 0, heapUsed: 0, external: 0, arrayBuffers: 0,
  })) as typeof process.memoryUsage;
  const store = new WorkerRegistryStore(':memory:');
  try {
    let release: () => void = () => {};
    const hold = new Promise<void>((resolve) => { release = resolve; });
    const driver = createSubagentFleetDriver({
      spawn: () => ({
        id: 'env-1',
        done: hold.then(() => ({ ok: true, text: 'goal finished' })),
      }),
      steer: () => '',
      abort: () => true,
    });
    setTimeout(release, 30);
    const fleet = createWorkerFleet({ store, drivers: [driver], now: () => new Date('2026-12-22T00:00:00.000Z') });
    const batch = await runFleetBatch({
      goals: [{ id: 'mem', goal: 'report shared process memory' }],
      kind: 'subagent',
      fleet,
      policy: { ...loadFleetBatchPolicy(), pollMs: 1 },
      host: { hostname: 'synthetic', cpus: 4, load1: 0, freeRamMb: 8192, totalRamMb: 16384 },
      spotHost: () => false,
    });
    const measurement = batch.envelopes[0]?.measurement;
    const rss = measurement?.rss_mb;
    const ok = batch.envelopes[0]?.state === 'done'
      && rss === 256
      && measurement?.source === 'shared process'
      && Number.isFinite(measurement?.minutes);
    return { ok, state: batch.envelopes[0]?.state ?? null, rss_mb: rss ?? null, source: measurement?.source ?? null };
  } finally {
    process.memoryUsage = original;
    store.close();
  }
}

/** A code goal runs in a git worktree through the child-harness lifecycle, but its body still thinks in this process: no child pid. */
export async function worktreeMemoryEnvelope(root: string) {
  const previous = getTestStateRoot(); setTestStateRoot(join(root, 'state'));
  const repo = join(root, 'repo'); mkdirSync(repo, { recursive: true });
  const git: ChildHarnessHost['git'] = (cwd, args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid',
    '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const origin = join(root, 'origin.git');
  git(repo, ['init', '-q', '-b', 'main']); writeFileSync(join(repo, 'note'), 'base'); git(repo, ['add', '.']); git(repo, ['commit', '-qm', 'base']);
  // The subagent now resolves remote main before opening a worktree: supply a local origin, not a network remote.
  addLocalOrigin(repo, root);
  if (!git(repo, ['remote']).split(/\s+/).includes('origin')) {
    git(root, ['clone', '-q', '--bare', repo, origin]); git(repo, ['remote', 'add', 'origin', origin]);
  }
  const provider: LLMProvider = { name: 'fake', defaultModel: 'fake', available: () => true,
    async *streamChat() { await Bun.sleep(60); yield { type: 'text', delta: 'read the note' } as LLMStreamEvent; }, async *chat() { /* unused */ } };
  const store = new WorkerRegistryStore(':memory:');
  try {
    const driver = createSubagentCapsuleFleetDriver(new AgentRegistry(), () => ({
      definition: { name: 'memory', tools: [], systemPrompt: 'Read.', omitInheritedContext: true }, provider, tools: [],
    }), { ...realChildHarnessHost, git }, { rulesGatePolicy: null, afterDone: null, shipToHqPolicy: null, spotCheckpointPolicy: null, salvagePushPolicy: null }, { read: () => undefined });
    const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: 'memory', repo }), universe: 'sim',
      stateRoot: join(root, 'state'), configDir: join(root, 'config'), prodRoot: join(root, 'prod'), stateDirSource: 'sim' }, loadElanWorkdirPolicy());
    const batch = await runFleetBatch({ goals: [{ id: 'code', goal: 'Read the note.', isolationTags: ['verb:make'] }], kind: 'subagent',
      params: { repo, workdir }, owner: 'sim', fleet: createWorkerFleet({ store, drivers: [driver] }),
      host: { hostname: 'synthetic', totalRamMb: 16384, freeRamMb: 16384, cpus: 8 },
      policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false, pollMs: 1 }, sleep: () => Bun.sleep(1) });
    const m = batch.envelopes[0]?.measurement;
    return { ok: m?.source === 'shared process' && Number.isFinite(m.rss_mb) && m.rss_mb! > 0, source: m?.source ?? null, measured: typeof m?.rss_mb === 'number',
      state: batch.envelopes[0]?.state ?? null, summary: batch.envelopes[0]?.summary ?? null };
  } finally { store.close(); setTestStateRoot(previous ?? null); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUBAGENT-MEMORY-IN-ENVELOPE',
  title: 'A finished subagent goal reports the shared batch process peak RSS',
  async run(ctx) {
    const r = await subagentMemoryEnvelope();
    ctx.recorder.event('subagent-memory', r);
    return r.ok ? { ok: true as const } : { ok: false as const, reason: 'shared process rss missing', diff: JSON.stringify(r) };
  },
}, {
  id: 'SUBAGENT-MEMORY-WORKTREE-BODY',
  title: 'A subagent code goal in a worktree reports the shared batch process memory too',
  async run(ctx) {
    const r = await worktreeMemoryEnvelope(join(ctx.universeRoot, 'worktree'));
    ctx.recorder.event('subagent-memory-worktree', r);
    return r.ok ? { ok: true as const } : { ok: false as const, reason: 'worktree subagent memory missing', diff: JSON.stringify(r) };
  },
}];
