// SUBAGENT-CAPSULE-CLEANUP-RECEIPT: what a finished batch says about folders must match the disk.
// Only the model provider and the clock are synthetic; the batch, git worktrees and workspace collector are real.
import { addLocalOrigin } from './local-origin.js';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentRegistry } from '../../../agent/registry.js';
import { testFakeLlmProvider } from '../../fake-llm.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { fleetBatchEnvelopeLines } from '../../../worker/fleet-batch-cli-summary.js';
import { currentElanWorkdirFacts, resolveElanWorkdirContract, loadElanWorkdirPolicy, sweepElanAutopsy } from '../../../worker/workdir-contract.js';
import { createSubagentCapsuleFleetDriver } from '../../../worker/fleet-subagent-capsule.js';
import { realChildHarnessHost, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import type { SimWorldScenario } from '../types.js';

const HOUR = 3_600_000;
export async function cleanupReceiptScene(root: string, kind: 'light' | 'failed') {
  const previous = getTestStateRoot(); setTestStateRoot(join(root, 'state'));
  const repo = join(root, 'repo'); mkdirSync(repo, { recursive: true });
  const git: ChildHarnessHost['git'] = (cwd, args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid',
    '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git(repo, ['init', '-q', '-b', 'main']); writeFileSync(join(repo, 'note'), 'base');
  git(repo, ['add', '.']); git(repo, ['commit', '-qm', 'base']);
  addLocalOrigin(repo, root);
  const base = git(repo, ['rev-parse', 'HEAD']).trim();
  const store = new WorkerRegistryStore(':memory:'); const folders: string[] = [];
  const now = new Date('2026-12-22T00:00:00.000Z');
  try {
    // The enclosing fleet's dispatch pin belongs to another repository, not this synthetic local repo.
    const env = { ...process.env, ELANOUS_UNIVERSE_HEAD_SHA: undefined, ELANOUS_UNIVERSE_PATCH_HASH: undefined };
    const driver = createSubagentCapsuleFleetDriver(new AgentRegistry(), body => {
      if (body.workdir.body!.worktree) folders.push(body.cwd);
      if (kind === 'failed') throw new Error('synthetic body failure');
      return { definition: { name: 'receipt', tools: [], systemPrompt: 'Decide.', omitInheritedContext: true }, provider: testFakeLlmProvider, tools: [] };
    }, { ...realChildHarnessHost, git }, { rulesGatePolicy: null, afterDone: null, shipToHqPolicy: null, spotCheckpointPolicy: null, salvagePushPolicy: null, now: () => now, env }, { read: () => undefined });
    const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: 'receipt', repo }), universe: 'sim',
      stateRoot: join(root, 'state'), configDir: join(root, 'config'), prodRoot: join(root, 'prod'), stateDirSource: 'sim' }, loadElanWorkdirPolicy());
    const result = await runFleetBatch({ goals: [{ id: 'one', goal: 'Decide.', isolationTags: [kind === 'light' ? 'verb:decide' : 'verb:make'] }],
      kind: 'subagent', params: { repo, workdir, base }, owner: 'sim', fleet: createWorkerFleet({ store, drivers: [driver] }),
      host: { hostname: 'synthetic', totalRamMb: 16384, freeRamMb: 16384, cpus: 8 },
      policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false }, sleep: () => Bun.sleep(1) });
    const envelope = result.envelopes[0]!; const onDisk = folders.filter(f => existsSync(f)).length;
    const facts = { state: envelope.state, left: envelope.left, kept: envelope.kept ?? [], onDisk, summary: result.summary };
    if (kind === 'light') return { ok: envelope.state === 'done' && !envelope.left.length && !envelope.kept && onDisk === 0 && !/RED|kept/.test(result.summary), ...facts };
    const age = workdir.cleanup.autopsyMaxAgeH * HOUR; const expires = new Date(now.getTime() + age).toISOString();
    const sweep = (at: number) => sweepElanAutopsy(join(repo, '.worktrees', 'capsule-salvage'), at, (r, path) => { git(r, ['worktree', 'remove', '--force', path]); });
    const early = sweep(now.getTime() + age - 1); const stillThere = existsSync(folders[0]!);
    const due = sweep(now.getTime() + age);
    return { ok: envelope.state === 'failed' && onDisk === 1 && facts.kept.length === 1 && facts.kept[0]!.includes(folders[0]!)
      && facts.kept[0]!.includes('synthetic body failure') && facts.kept[0]!.includes(`expires ${expires}`)
      && result.summary.includes('worktrees left 0 · kept 1') && fleetBatchEnvelopeLines(result.envelopes)[0]!.includes(`expires ${expires}`)
      && early.length === 0 && stillThere && due.length === 1 && !existsSync(folders[0]!), ...facts, early, due };
  } finally { store.close(); setTestStateRoot(previous ?? null); }
}
export const simWorldScenarios: readonly SimWorldScenario[] = (['light', 'failed'] as const).map(kind => ({
  id: kind === 'failed' ? 'GOAL-SUBAGENT-CAPSULE-CLEANUP-RECEIPT-PROOF' : 'SUBAGENT-CAPSULE-CLEANUP-RECEIPT-LIGHT',
  title: `Subagent capsule folder receipt: ${kind} body`,
  async run(ctx) {
    const r = await cleanupReceiptScene(join(ctx.universeRoot, kind), kind); ctx.recorder.event('cleanup-receipt', r);
    return r.ok ? { ok: true as const } : { ok: false as const, reason: 'folder receipt mismatch', diff: JSON.stringify(r) };
  },
}));
