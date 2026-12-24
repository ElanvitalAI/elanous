// Real fleet batch entry; only provider/network transport is synthetic. Git worktrees remain real.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { AgentRegistry } from '../../../agent/registry.js';
import { testFakeLlmProvider } from '../../fake-llm.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import { type BatchGoal, loadBatchBodyKinds, loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { currentElanWorkdirFacts, resolveElanWorkdirContract, loadElanWorkdirPolicy } from '../../../worker/workdir-contract.js';
import { createSubagentCapsuleFleetDriver, type CapsuleAgentOptions } from '../../../worker/fleet-subagent-capsule.js';
import { isolationCatalog, resolveCapsuleIsolation, type IsolationReader, type CapsuleWorkspace } from '../../../worker/capsule-isolation.js';
import type { ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import type { SimWorldScenario } from '../types.js';

const mixed = ['watch', 'decide', 'remember', 'research', 'watch', 'decide', 'remember', 'research',
  'research,repo:read', 'research,repo:read', 'verify', 'verify', 'make', 'make', 'make',
  'make,path:src', 'make,path:src', 'execute', 'make,risk:security4', 'make,risk:host-env'];
export const ladderCases = ['mixed', 'concurrent', 'missing-values', 'unknown'] as const;
type Case = typeof ladderCases[number];
export async function ladderScene(root: string, name: Case, mutate = false) {
  const tags = name === 'mixed' ? mixed : name === 'unknown' ? ['', 'make,unrecognized:x']
    : name === 'concurrent' ? ['make,path:src', 'make,path:src', 'watch'] : ['make,path:src', 'watch'];
  const { result, levels, folders, rows, repo } = await runLadderBatch(root, tags.map((tag, i) => ({ id: `item-${i}`, goal: 'Analyze the work item.',
    isolationTags: tag ? tag.split(',').map((t, n) => n === 0 ? `verb:${t}` : t) : [],
    files: [name === 'concurrent' && i < 2 ? 'src/shared.ts' : `file-${i}`] })),
    key => mutate && key.includes('.floor.') ? 2 : name === 'missing-values' ? (key.endsWith('path.src') ? -100 : undefined) : undefined);
  const expected = name === 'mixed' ? [8, 4, 3, 2] : name === 'unknown' ? [0, 0, 0, 0] : name === 'concurrent' ? [1, 0, 0, 2] : [1, 0, 0, 1];
  const counts = ['L0', 'L1', 'L2a', 'L2b'].map(level => levels.filter(l => l === level).length);
  const readOnly = isolationCatalog({ definition: { name: 'research', tools: ['Write'], systemPrompt: '' } }, { level: 'L1', tag: 'repo:read' }, repo);
  const refusal = await readOnly.dispatchTool!('Write', { file_path: 'note', content: 'unsafe' });
  const ok = JSON.stringify(refusal) === JSON.stringify({ code: 'workspace-tool-refused', level: 'L1', tool: 'Write' })
    && JSON.stringify(counts) === JSON.stringify(expected) && !levels.includes('L3')
    && folders.length === expected[3]! // an L2a body writes to an overlay on the shared snapshot, only L2b gets a folder
    && (name !== 'mixed' || rows.some(r => r.level === 'L3' && r.tag === 'risk:security4'))
    && (name !== 'unknown' || rows.map(r => r.tag).join(',') === 'missing-tags,unknown:unrecognized:x')
    && resolveCapsuleIsolation(['verb:watch'], () => 100).level === 'L3'
    && (name !== 'concurrent' || result.plan.lanes.some(l => l.goals.includes('item-0') && l.goals.includes('item-1')));
  return { ok, counts, folders: folders.length, states: result.envelopes.map(e => e.state) };
}

export async function runLadderBatch(root: string, goals: readonly BatchGoal[], read: IsolationReader, options?: CapsuleAgentOptions, registry = new AgentRegistry()) {
  const previous = getTestStateRoot(); setTestStateRoot(join(root, 'state'));
  const saved = process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE;
  process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE = 'Analysis complete.';
  const repo = join(root, 'repo'); mkdirSync(repo, { recursive: true });
  const folders: string[] = [], levels: string[] = []; const rows: (CapsuleWorkspace & { goal: string })[] = [];
  let snapshots = 0;
  const git: ChildHarnessHost['git'] = (cwd, args) => {
    const result = execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid',
      '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    // The workspace ladder may create a shared snapshot or retry an unsupported CoW clone.
    // Count only successfully registered capsule folders, not internal allocation attempts.
    if (args[0] === 'worktree' && args[1] === 'add' && !basename(args.at(-2)!).startsWith('snapshot-')) {
      const folder = args.at(-2)!;
      if (!folders.includes(folder)) folders.push(folder);
    }
    return result;
  };
  git(repo, ['init', '-q', '-b', 'main']); writeFileSync(join(repo, 'note'), 'base');
  git(repo, ['add', '.']); git(repo, ['commit', '-qm', 'base']);
  git(repo, ['init', '-q', '--bare', join(root, 'remote.git')]);
  git(repo, ['remote', 'add', 'origin', join(root, 'remote.git')]); git(repo, ['push', '-qu', 'origin', 'main']);
  const store = new WorkerRegistryStore(':memory:');
  const host: ChildHarnessHost = { git, start() { throw new Error('L3 reached subagent'); }, rssBytes: () => null,
    openDraftPr: () => 'https://example.invalid/pull/1', prExists: () => true };
  try {
    const driver = createSubagentCapsuleFleetDriver(registry, body => {
      levels.push(body.workdir.workspace!.level);
      // Verb batches require an artifact from the synthetic writer before collection can succeed.
      if (goals.some(g => g.verb) && body.workdir.body?.worktree) {
        const dir = body.workdir.body.artifactsDir;
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'note.md'), 'Analysis complete.');
        writeFileSync(join(dir, 'matrix.note.artifact.json'), JSON.stringify({
          apiVersion: 'elanous/elan-artifact@1', id: 'matrix.note', kind: 'doc', title: 'Note', path: 'note.md',
          producedBy: { elan: 'sim', template: 'sim', role: 'writer' }, version: 1, facts: {},
        }));
      }
      return options?.(body) ?? { definition: { name: 'ladder-proof', tools: [], systemPrompt: 'Analyze.', omitInheritedContext: true },
        provider: testFakeLlmProvider, tools: [] };
    }, host, { env: { ...process.env, ELANOUS_UNIVERSE_HEAD_SHA: undefined, ELANOUS_UNIVERSE_PATCH_HASH: undefined }, rulesGatePolicy: null, afterDone: null, shipToHqPolicy: null, spotCheckpointPolicy: null }, {
      read,
      acquireSnapshot: async () => { snapshots++; return { root: repo, release: () => {} }; }, record: row => { rows.push(row); },
    });
    const fleet = createWorkerFleet({ store, drivers: [driver] });
    const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: 'ladder-proof', repo }),
      universe: 'sim', stateRoot: join(root, 'state'), configDir: join(root, 'config'), prodRoot: join(root, 'prod'),
      stateDirSource: 'sim' }, loadElanWorkdirPolicy());
    const result = await runFleetBatch({ goals, bodyKinds: goals.some(g => g.verb) ? await loadBatchBodyKinds() : undefined,
      kind: 'subagent', params: { repo, workdir }, owner: 'sim', fleet,
      host: { hostname: 'synthetic', totalRamMb: 16384, freeRamMb: 16384, cpus: 8 },
      policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false }, sleep: () => Bun.sleep(1) });
    return { result, levels, folders, rows, repo, snapshots };
  } finally { store.close(); setTestStateRoot(previous ?? null);
    if (saved === undefined) delete process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE; else process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE = saved; }
}
export const simWorldScenarios: readonly SimWorldScenario[] = ladderCases.map(name => ({
  id: name === 'mixed' ? 'GOAL-CAPSULE-ISOLATION-LADDER-V2-PROOF' : `CAPSULE-ISOLATION-LADDER-${name.toUpperCase()}`,
  title: `Fleet isolation ladder: ${name}`,
  async run(ctx) { const r = await ladderScene(join(ctx.universeRoot, name), name); ctx.recorder.event('isolation', r);
    return r.ok ? { ok: true as const } : { ok: false as const, reason: 'isolation mismatch', diff: JSON.stringify(r) }; },
}));
