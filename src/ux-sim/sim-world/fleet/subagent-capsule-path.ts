import { buildCliAgentTools } from '../../../cli/agent-cli.js';
// Done-when: real batch → fleet → AgentRegistry → isolated worktrees → shared salvage/cleanup.
// Edge scenes: overlapping writers; dirty completion. Provider and PR transport are synthetic, git is real.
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
import type { ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import type { SimWorldScenario } from '../types.js';

export async function capsuleScene(root: string, overlap: boolean, scale?: { count: number; serial?: boolean }, overlay = false) {
  const env: Record<string, string | undefined> = {
    ELANOUS_LLM_MODE: 'fake', ELANOUS_TEST_FAKE_LLM_TOOL_CALL: JSON.stringify({ when: 'Update', name: 'Write', args: {} }),
    ELANOUS_TEST_FAKE_LLM_RESPONSE: 'The requested change is complete and ready for handoff.',
    ELANOUS_TEST_FAKE_LLM_RESPONSE_RULES: undefined, ELANOUS_TEST_FAKE_LLM_SCRIPT: undefined,
  };
  const saved = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
  for (const [k, v] of Object.entries(env)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  const previous = getTestStateRoot();
  setTestStateRoot(join(root, 'state'));
  const repo = join(root, 'repo'); mkdirSync(repo, { recursive: true });
  const git = (cwd: string, args: readonly string[]) => execFileSync('git', ['-C', cwd,
    '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args],
  { encoding: 'utf8', env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
  git(repo, ['init', '-q', '-b', 'main']);
  writeFileSync(join(repo, 'shared.txt'), 'base\n');
  git(repo, ['add', '.']); git(repo, ['commit', '-qm', 'base']);
  const snapshot = join(root, 'snapshot');
  if (overlay) { mkdirSync(snapshot); writeFileSync(join(snapshot, 'shared.txt'), 'base\n'); git(repo, ['config', 'user.name', 'sim']); git(repo, ['config', 'user.email', 'sim@example.invalid']); }
  const remote = join(root, 'remote.git'); git(repo, ['init', '-q', '--bare', remote]);
  git(repo, ['remote', 'add', 'origin', remote]); git(repo, ['push', '-qu', 'origin', 'main']);
  const store = new WorkerRegistryStore(':memory:');
  const registry = new AgentRegistry();
  const worktrees: string[] = []; const artifacts: string[] = []; const timeline: string[] = []; const drafts: string[] = [];
  let childStarts = 0;
  let active = 0; let peak = 0;
  let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  // Safety drain only; the verdict measures simultaneous tool entries, never elapsed time.
  const drain = scale ? setTimeout(release, 5_000) : undefined;
  const host: ChildHarnessHost = {
    git,
    start() { childStarts++; throw new Error('In-process capsule must not start a child harness'); },
    rssBytes: () => null,
    openDraftPr(cwd, pr) {
      const head = overlay ? pr.head : 'HEAD';
      const file = scale ? git(cwd, ['diff-tree', '--no-commit-id', '--name-only', '-r', head]).trim() : 'shared.txt';
      drafts.push(git(cwd, ['show', `${head}:${file}`]).trim()); timeline.push(`draft:${drafts.at(-1)}`); return `https://example.invalid/repo/pull/${drafts.length}`; },
    prExists: () => true,
  };
  try {
    const driver = createSubagentCapsuleFleetDriver(registry, body => {
      const id = String(worktrees.length + 1);
      worktrees.push(body.cwd); artifacts.push(body.workdir.body!.artifactsDir); timeline.push(`start:${id}`);
      return { definition: { name: 'capsule-proof', tools: ['Write'], systemPrompt: 'Perform the requested edit.', omitInheritedContext: true },
        provider: testFakeLlmProvider, tools: [{ name: 'Write', description: 'Write the requested file', parameters: { type: 'object', properties: {} } }],
        dispatchTool: async () => {
          if (scale) {
            active++; peak = Math.max(peak, active);
            if (active === scale.count || scale.serial) release();
            await barrier;
            active--;
          }
          const file = scale && !scale.serial ? `result-${Number(id) - 1}.txt` : 'shared.txt';
          if (body.overlay) return buildCliAgentTools(undefined, undefined, body.cwd, undefined, body.overlay).dispatch('Write', { file_path: file, content: `agent-${id}\n` });
          writeFileSync(join(body.cwd, file), `agent-${id}\n`); return 'written'; } };
    }, host, { rulesGatePolicy: null, afterDone: null, shipToHqPolicy: null, spotCheckpointPolicy: null }, overlay ? { acquireSnapshot: async () => ({ root: snapshot, release() {} }) } : {});
    const fleet = createWorkerFleet({ store, drivers: [driver] });
    const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: 'capsule-proof', repo }),
      universe: 'sim', stateRoot: join(root, 'state'), configDir: join(root, 'config'), prodRoot: join(root, 'prod'),
      stateDirSource: 'sim' }, loadElanWorkdirPolicy());
    const result = await runFleetBatch({
      goals: scale ? Array.from({ length: scale.count }, (_, i) => ({ id: `task-${i}`, goal: `Update result ${i}`, files: [scale.serial ? 'shared.txt' : `result-${i}.txt`] })) : [{ id: 'first', goal: 'Update shared.txt', files: ['shared.txt'] },
        ...(overlap ? [{ id: 'second', goal: 'Update shared.txt again', files: ['shared.txt'] },
          { id: 'independent', goal: 'Update a separate checkout', files: ['other.txt'] }] : [])],
      kind: 'subagent', params: { repo, workdir, isolationTags: ['verb:make'] }, owner: 'sim', fleet,
      host: { hostname: 'synthetic', totalRamMb: scale ? 65536 : 16384, freeRamMb: scale ? 65536 : 16384, cpus: 8 },
      policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false }, sleep: () => Bun.sleep(1),
    });
    return { peak, result, timeline, worktrees, artifacts, drafts, childStarts,
      left: worktrees.filter(existsSync), original: readFileSync(join(repo, 'shared.txt'), 'utf8'),
      agents: registry.list().map(t => ({ cwd: t.cwd, state: t.state })) };
  } finally {
    if (drain) clearTimeout(drain);
    release();
    store.close(); setTestStateRoot(previous ?? null);
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [false, true].map(overlap => ({
  id: overlap ? 'FLEET-SUBAGENT-CAPSULE-CONCURRENT-WRITERS' : 'FLEET-SUBAGENT-CAPSULE-DIRTY-SALVAGE',
  title: overlap ? 'Overlapping subagents serialize through the real batch lane' : 'Uncommitted subagent output is salvaged to a draft PR',
  async run(ctx) {
    const r = await capsuleScene(join(ctx.universeRoot, 'capsule'), overlap);
    const count = overlap ? 3 : 1;
    const ok = r.childStarts === 0 && r.agents.length === count && r.agents.every(t => t.state === 'done')
      && new Set(r.worktrees).size === count && new Set(r.artifacts).size === count
      && r.drafts.length === count && r.original === 'base\n' && r.left.length === 0
      && r.result.envelopes.every(e => e.state === 'done' && e.summary?.includes('/pull/'))
      && (!overlap || (r.result.plan.lanes.some(l => l.goals.join(',') === 'first,second') && r.timeline.indexOf('draft:agent-1') < r.timeline.indexOf('start:3')));
    return ok ? { ok: true as const } : { ok: false as const, reason: 'capsule lifecycle mismatch', diff: JSON.stringify(r) };
  },
}));
