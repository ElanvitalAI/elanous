// Real fleet batch and Git worktrees with synthetic model, snapshot leases and ops values.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { AgentRegistry } from '../../../agent/registry.js';
import { testFakeLlmProvider } from '../../fake-llm.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import { type BatchGoal, loadBatchBodyKinds, loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { currentElanWorkdirFacts, resolveElanWorkdirContract, loadElanWorkdirPolicy } from '../../../worker/workdir-contract.js';
import { createSubagentCapsuleFleetDriver, liveCapsuleAgentOptions, type CapsuleAgentOptions } from '../../../worker/fleet-subagent-capsule.js';
import { isolationCatalog, recordCapsuleWorkspace, resolveCapsuleIsolation, type IsolationReader, type CapsuleWorkspaceRow } from '../../../worker/capsule-isolation.js';
import type { ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import type { LLMProvider } from '../../../llm/types.js';
import type { SimWorldScenario } from '../types.js';

const worktreeArtifactProvider: LLMProvider = {
  name: 'test-fake-llm',
  defaultModel: 'test-fake-llm',
  available: () => true,
  async *chat() { yield 'Analysis complete.'; },
  async *streamChat(messages) {
    const hasToolResult = messages.some(m => Array.isArray(m.content) && m.content.some(b => b.type === 'tool_result'));
    if (!hasToolResult) {
      yield {
        type: 'tool_call',
        id: 'call-artifact-1',
        name: 'Write',
        args: {
          file_path: 'artifacts/matrix.note.artifact.json',
          content: JSON.stringify({
            apiVersion: 'elanous/elan-artifact@1', id: 'matrix.note', kind: 'doc', title: 'Note', path: 'matrix.note.artifact.json',
            producedBy: { elan: 'sim', template: 'sim', role: 'writer' }, version: 1, facts: {},
          }),
        },
      };
      return;
    }
    yield { type: 'text', delta: 'Analysis complete.' };
  },
};

const scenes = {
  mixed: [
    ...['watch', 'decide', 'remember', 'research', 'watch', 'decide', 'remember', 'research'].map(verb => ({ verb })),
    { verb: 'research', files: ['note'] }, { verb: 'research', isolationTags: ['repo:read'] },
    { verb: 'verify' }, { verb: 'verify' }, { verb: 'make' }, { verb: 'make' }, { verb: 'make' },
    { verb: 'make', files: ['src/a.ts'] }, { verb: 'make', files: ['src/b.ts'] },
    { verb: 'execute' }, { verb: 'make', security4: 'unknown' }, { verb: 'make', isolationTags: ['risk:host-env'] },
  ],
  concurrent: [{ verb: 'make', files: ['src/shared.ts'] }, { verb: 'make', files: ['src/shared.ts'] }, { verb: 'watch' }],
  'missing-values': [{ isolationTags: ['verb:make', 'path:src'] }, { isolationTags: ['verb:watch'] }],
  unknown: [{ isolationTags: [] }, { isolationTags: ['verb:make', 'unrecognized:x'] }],
  'verb-risk': [
    { verb: 'execute', isolationTags: ['size:small'] },
    { verb: 'make', security4: 'authz' },
    { verb: 'make', files: ['.env.local'] },
    { verb: 'make', expectedMinutes: 31 },
    { verb: 'make', files: ['/etc/config'] },
    { verb: 'watch', isolationTags: ['constructor'] },
  ],
  'source-writer': [
    { verb: 'make', isolationTags: ['size:small'], files: ['./src/lib.ts'] },
    { verb: 'make', isolationTags: ['kind:doc'], expectedMinutes: 30 },
    { verb: 'research', files: ['src/lib.ts'] },
  ],
  'research-write': [{ verb: 'research', files: ['note'] }],
  'batch-risk': [{ verb: 'make', isolationTags: ['kind:doc'], security4: 'none' }],
  'batch-floor': [{ verb: 'watch' }, { verb: 'watch', isolationLevel: 'L0' as const }],
};
export const ladderCases = ['verb-risk', 'source-writer', 'research-write', 'batch-risk', 'batch-floor', 'mixed', 'concurrent', 'missing-values', 'unknown'] as const;
type Case = typeof ladderCases[number];
export async function ladderScene(rawRoot: string, name: Case, mutate: boolean | 'all-L3' = false) {
  mkdirSync(rawRoot, { recursive: true }); const root = realpathSync(rawRoot);   // overlay registry keys use real paths
  const capture = join(root, 'requests.jsonl');
  const saved = { ...process.env };
  if (name === 'research-write') {
    process.env.ELANOUS_TEST_FAKE_LLM_CAPTURE = capture;
    process.env.ELANOUS_TEST_FAKE_LLM_TOOL_CALL = JSON.stringify({ when: 'Analyze the work item', name: 'Write',
      args: { file_path: 'note', content: 'unsafe' } });
  }
  try {
    const goals = scenes[name].map((item, i) => ({ id: `item-${i}`, goal: `Analyze the work item.${'verb' in item && item.verb === 'make' ? ' [write artifact]' : ''}`, ...item }));
    const read: IsolationReader = key => mutate && key.includes('.floor.') ? (mutate === 'all-L3' ? 4 : 2)
      : name === 'missing-values' ? (key.endsWith('path.src') ? -100 : undefined) : undefined;
    const { result, levels, folders, rows, repo, leases, releases, events, artifactsDirs } = await runLadderBatch(root, goals, read,
      undefined, undefined, name === 'batch-risk' ? { security4: 'unknown' } : name === 'batch-floor' ? { isolationLevel: 'L3' } : undefined);
    const expected = {
      mixed: [8, 4, 3, 2], concurrent: [1, 0, 0, 2], 'missing-values': [1, 0, 0, 1], unknown: [0, 0, 0, 0],
      'source-writer': [0, 1, 1, 1], 'research-write': [0, 1, 0, 0], 'verb-risk': [0, 0, 0, 0], 'batch-risk': [0, 0, 0, 0], 'batch-floor': [0, 0, 0, 0],
    }[name];
    const counts = ['L0', 'L1', 'L2a', 'L2b'].map(level => levels.filter(l => l === level).length);
    const readOnly = isolationCatalog({ definition: { name: 'research', tools: ['Write'], systemPrompt: '' } }, { level: 'L1', tag: 'repo:read' }, repo);
    const refusal = await readOnly.dispatchTool!('Write', { file_path: 'note', content: 'unsafe' });
    const workspaceRows = rows.filter(r => !r.kind);
    const decisions = workspaceRows.map(r => `${r.level}/${r.tag}`).sort();
    const requests = existsSync(capture) ? readFileSync(capture, 'utf8') : '';
    const expectedNonL3 = expected[0]! + expected[1]! + expected[2]! + expected[3]!;
    const incompleteReviews = goals.filter(g => 'verb' in g && g.verb === 'verify').length;
    const nonL3Done = result.envelopes.filter(e => e.state === 'done').length === expectedNonL3 - incompleteReviews
      && result.envelopes.filter(e => e.state === 'failed' && e.summary.includes('\"verdict\":\"incomplete\"')).length === incompleteReviews
      && result.envelopes.filter(e => e.state === 'refused').length === goals.length - expectedNonL3;
    const artifactsOk = artifactsDirs.length === expected[3]!
      && artifactsDirs.every(dir => existsSync(join(dir, 'matrix.note.artifact.json')));
    const ok = JSON.stringify(refusal) === JSON.stringify({ code: 'workspace-tool-refused', level: 'L1', tool: 'Write' })
      && workspaceRows.length === goals.length && leases === expected[1]! + expected[2]! && releases === leases
      && (name !== 'verb-risk' || decisions.join() === ['L3/verb:execute', 'L3/risk:security4', 'L3/path:env',
        'L3/risk:long', 'L3/risk:host-env', 'L3/unknown:constructor'].sort().join())
      && (name !== 'batch-risk' || decisions.join() === 'L3/risk:security4')
      && (name !== 'batch-floor' || (workspaceRows.every(r => r.level === 'L3') && result.envelopes.every(e => e.state === 'refused')))
      && (name !== 'research-write' || (requests.includes('workspace-tool-refused') && requests.includes('Write')
        && result.envelopes[0]?.state === 'done' && readFileSync(join(repo, 'note'), 'utf8') === 'base'))
      && events.join() === decisions.filter(d => !d.startsWith('L3/')).join()
      && JSON.stringify(counts) === JSON.stringify(expected) && !levels.includes('L3')
      && folders.length === expected[3]!   // L2a uses overlay snapshots; only L2b creates a git worktree
      && (!goals.some(g => 'verb' in g && g.verb) || (nonL3Done && artifactsOk))
      && (name !== 'mixed' || workspaceRows.some(r => r.level === 'L3' && r.tag === 'risk:security4'))
      && (name !== 'unknown' || workspaceRows.map(r => r.tag).join(',') === 'missing-tags,unknown:unrecognized:x')
      && resolveCapsuleIsolation(['verb:watch'], () => 100).level === 'L3'
      && (name !== 'concurrent' || result.plan.lanes.some(l => l.goals.includes('item-0') && l.goals.includes('item-1')));
    return { ok, decisions, events, leases, releases, counts, folders: folders.length, states: result.envelopes.map(e => e.state), why: result.envelopes.filter(e => e.state !== 'done').map(e => e.id + ':' + e.summary) };
  } finally {
    for (const key of ['ELANOUS_TEST_FAKE_LLM_CAPTURE', 'ELANOUS_TEST_FAKE_LLM_TOOL_CALL']) {
      if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
    }
  }
}

export async function runLadderBatch(rawRoot: string, goals: readonly BatchGoal[], read: IsolationReader, options?: CapsuleAgentOptions, registry = new AgentRegistry(), extraParams?: Record<string, unknown>) {
  mkdirSync(rawRoot, { recursive: true }); const root = realpathSync(rawRoot);   // overlay registry keys use real paths
  const previous = getTestStateRoot(); setTestStateRoot(join(root, 'state'));
  const saved = { ...process.env };
  process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE = 'Analysis complete.';
  if (!process.env.ELANOUS_TEST_FAKE_LLM_TOOL_CALL && goals.some(g => g.goal.includes('[write artifact]'))) {
    process.env.ELANOUS_TEST_FAKE_LLM_TOOL_CALL = JSON.stringify({ when: '[write artifact]', name: 'Write',
      args: { file_path: 'artifacts/matrix.note.artifact.json', content: JSON.stringify({ apiVersion: 'elanous/elan-artifact@1',
        id: 'matrix.note', kind: 'doc', title: 'Note', path: 'matrix.note.artifact.json',
        producedBy: { elan: 'sim', template: 'sim', role: 'writer' }, version: 1, facts: {} }) } });
  }
  const repo = join(root, 'repo'); mkdirSync(repo, { recursive: true });
  let snapshots = 0, leases = 0, releases = 0;
  const artifacts: { goal: string; dir: string; level: string }[] = [];
  const folders: string[] = [], levels: string[] = [], artifactsDirs: string[] = []; const rows: CapsuleWorkspaceRow[] = [];
  const git: ChildHarnessHost['git'] = (cwd, args) => {
    const result = execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid',
      '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    // The workspace ladder may create a shared snapshot or retry an unsupported CoW clone.
    // Count only successfully registered capsule folders, not internal allocation attempts.
    if (args[0] === 'worktree' && args[1] === 'add' && !['snapshot-', 'push-check-'].some(prefix => basename(args.at(-2)!).startsWith(prefix))) {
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
    const liveOptions = await liveCapsuleAgentOptions();
    const driver = createSubagentCapsuleFleetDriver(registry, body => {
      levels.push(body.workdir.workspace!.level);
      artifacts.push({ goal: body.goal, dir: body.workdir.body!.artifactsDir, level: body.workdir.workspace!.level });
      // Verb batches require an artifact from the synthetic writer before collection can succeed.
      if (options) return options(body);
      const base = liveOptions(body);
      if (goals.some(g => g.verb) && body.workdir.workspace?.level === 'L2b' && body.workdir.body?.worktree) {
        artifactsDirs.push(body.workdir.body.artifactsDir);
        return { ...base, provider: worktreeArtifactProvider };
      }
      return { ...base, provider: testFakeLlmProvider };
    }, host, { env: { ...process.env, ELANOUS_UNIVERSE_HEAD_SHA: undefined, ELANOUS_UNIVERSE_PATCH_HASH: undefined }, rulesGatePolicy: null, afterDone: null, shipToHqPolicy: null, spotCheckpointPolicy: null }, {
      read,
      acquireSnapshot: async () => { snapshots++; leases++; return { root: repo, release() { releases++; } }; }, record: row => { rows.push(row); recordCapsuleWorkspace(join(root, 'state'), row); },
    });
    const fleet = createWorkerFleet({ store, drivers: [driver] });
    const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: 'ladder-proof', repo }),
      universe: 'sim', stateRoot: join(root, 'state'), configDir: join(root, 'config'), prodRoot: join(root, 'prod'),
      stateDirSource: 'sim' }, loadElanWorkdirPolicy());
    const result = await runFleetBatch({ goals, bodyKinds: goals.some(g => g.verb) ? await loadBatchBodyKinds() : undefined,
      kind: 'subagent', params: { repo, workdir, ...extraParams }, owner: 'sim', fleet,
      host: { hostname: 'synthetic', totalRamMb: 16384, freeRamMb: 16384, cpus: 8 },
      policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false }, sleep: () => Bun.sleep(1) });
    const events = result.envelopes.flatMap(e => {
      if (!e.workerId) return [];
      const observed = fleet.observe(e.workerId);
      if ('refused' in observed) return [];
      return observed.events.flatMap(({ event }) => {
        if (event.kind !== 'state' || !event.message?.startsWith('{"kind":"capsule-workspace"')) return [];
        const { level, tag } = JSON.parse(event.message);
        return [`${level}/${tag}`];
      });
    }).sort();
    return { result, levels, folders, rows, repo, snapshots, leases, releases, events, artifactsDirs, artifacts };
  } finally { store.close(); setTestStateRoot(previous ?? null);
    for (const key of ['ELANOUS_TEST_FAKE_LLM_RESPONSE', 'ELANOUS_TEST_FAKE_LLM_CAPTURE', 'ELANOUS_TEST_FAKE_LLM_TOOL_CALL']) {
      if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
    } }
}
export const simWorldScenarios: readonly SimWorldScenario[] = ([...ladderCases, 'proof'] as const).map(name => ({
  id: name === 'proof' ? 'GOAL-CAPSULE-ISOLATION-LADDER-PROOF' : name === 'mixed' ? 'GOAL-CAPSULE-ISOLATION-LADDER-V2-PROOF' : `CAPSULE-ISOLATION-LADDER-${name.toUpperCase()}`,
  title: `Fleet isolation ladder: ${name}`,
  async run(ctx) { const r = await ladderScene(join(ctx.universeRoot, name), name === 'proof' ? 'mixed' : name); ctx.recorder.event('isolation', r);
    return r.ok ? { ok: true as const } : { ok: false as const, reason: 'isolation mismatch', diff: JSON.stringify(r) }; },
}));
