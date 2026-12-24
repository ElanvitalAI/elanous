// CAPSULE-ISOLATION-LADDER-V2 — Parent resolves one isolation level per work item and enforces it at the body
import { execFileSync } from 'node:child_process';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentRegistry } from '../../../agent/registry.js';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import {
  isolationCatalog,
  isolationLedgerReader,
  isolationTags,
  resolveCapsuleIsolation,
  validateSubagentWorkspace,
  type CapsuleWorkspace,
} from '../../../worker/capsule-isolation.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import type { ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { createSubagentCapsuleFleetDriver } from '../../../worker/fleet-subagent-capsule.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import { testFakeLlmProvider } from '../../fake-llm.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CAPSULE-ISOLATION-LADDER-V2',
    title: 'Parent resolves one isolation level per work item and enforces it at the body',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'capsule-isolation-v2');
      const stateRoot = join(root, 'state');
      const repo = join(root, 'repo');
      mkdirSync(stateRoot, { recursive: true });
      mkdirSync(repo, { recursive: true });

      // 1. Ops-value floor resolution + clamping on read + unknown fail-closed to L3.
      const setMake = await setOpsValue({
        key: 'capsule-isolation.yaml#capsule.isolation.floor.verb.make',
        value: 3, // raises verb:make from L2a (2) to L2b (3)
        by: 'OP',
        why: 'Sim verb.make floor',
      }, { stateRoot });
      const setLong = await setOpsValue({
        key: 'capsule-isolation.yaml#capsule.isolation.long_minutes',
        value: 10,
        by: 'OP',
        why: 'Sim duration threshold',
      }, { stateRoot });
      if (!setMake.ok || !setLong.ok) {
        return simWorldFailure('setOpsValue failed', JSON.stringify({ setMake, setLong }));
      }

      const read = isolationLedgerReader(stateRoot);
      const ledgerMake = resolveCapsuleIsolation(['verb:make'], read);
      const clampedHigh = resolveCapsuleIsolation(['verb:watch'], () => 99);
      const clampedLow = resolveCapsuleIsolation(['verb:make'], () => -5);
      const kindCode = resolveCapsuleIsolation(['verb:decide', 'kind:code'], read);
      const sizeLarge = resolveCapsuleIsolation(['verb:decide', 'size:large'], read);
      const pathSrc = resolveCapsuleIsolation(isolationTags({ isolationTags: ['verb:verify'], files: ['src/app.ts'] }, read), read);
      const pathHost = resolveCapsuleIsolation(isolationTags({ isolationTags: ['verb:verify'], files: ['/etc/passwd'] }, read), read);
      const sec4 = resolveCapsuleIsolation(isolationTags({ isolationTags: ['verb:verify'], security4: 'high' }, read), read);
      const sec4None = resolveCapsuleIsolation(isolationTags({ isolationTags: ['verb:verify'], security4: 'none' }, read), read);
      const longRun = resolveCapsuleIsolation(isolationTags({ isolationTags: ['verb:verify'], expectedMinutes: 11 }, read), read);
      const unknown = resolveCapsuleIsolation(['verb:verify', 'custom:unknown-tag'], read);
      const empty = resolveCapsuleIsolation([], read);

      const resolutionChecks: Array<[string, CapsuleWorkspace, CapsuleWorkspace]> = [
        ['ledgerMake', ledgerMake, { level: 'L2b', tag: 'verb:make' }],
        ['clampedHigh', clampedHigh, { level: 'L3', tag: 'verb:watch' }],
        ['clampedLow', clampedLow, { level: 'L2a', tag: 'verb:make' }],
        ['kindCode', kindCode, { level: 'L2b', tag: 'kind:code' }],
        ['sizeLarge', sizeLarge, { level: 'L3', tag: 'size:large' }],
        ['pathSrc', pathSrc, { level: 'L2b', tag: 'path:src' }],
        ['pathHost', pathHost, { level: 'L3', tag: 'risk:host-env' }],
        ['sec4', sec4, { level: 'L3', tag: 'risk:security4' }],
        ['sec4None', sec4None, { level: 'L1', tag: 'verb:verify' }],
        ['longRun', longRun, { level: 'L3', tag: 'risk:long' }],
        ['unknown', unknown, { level: 'L3', tag: 'unknown:custom:unknown-tag' }],
        ['empty', empty, { level: 'L3', tag: 'missing-tags' }],
      ];
      for (const [label, actual, expected] of resolutionChecks) {
        if (actual.level !== expected.level || actual.tag !== expected.tag) {
          return simWorldFailure(`${label} mismatch`, JSON.stringify({ actual, expected }));
        }
      }

      // 2. Body catalog enforcement: L0 has no tools; L1 is read-only rooted at snapshot; L2+ keeps writable tools.
      const snapshot = join(root, 'snapshot');
      mkdirSync(snapshot, { recursive: true });
      writeFileSync(join(root, 'secret.txt'), 'secret');
      writeFileSync(join(snapshot, 'public.txt'), 'hello-snapshot');
      symlinkSync(join(root, 'secret.txt'), join(snapshot, 'escape-link'));

      const baseCatalog = { definition: { name: 'body', systemPrompt: '', tools: ['Read', 'Write', 'Bash'] } };
      const l0Catalog = isolationCatalog(baseCatalog, { level: 'L0', tag: 'verb:decide' }, '');
      const l0Refusal = await l0Catalog.dispatchTool!('Read', { file_path: 'public.txt' });
      const l1Catalog = isolationCatalog(baseCatalog, { level: 'L1', tag: 'repo:read' }, snapshot);
      const l1ReadOk = await l1Catalog.dispatchTool!('Read', { file_path: 'public.txt' });
      const l1WriteRefusal = await l1Catalog.dispatchTool!('Write', { file_path: 'public.txt', content: 'x' });
      const l1TraversalRefusal = await l1Catalog.dispatchTool!('Read', { file_path: '../secret.txt' });
      const l1SymlinkRefusal = await l1Catalog.dispatchTool!('Read', { file_path: 'escape-link' });

      if (l0Catalog.tools?.length !== 0) {
        return simWorldFailure('L0 catalog must have no tools', JSON.stringify(l0Catalog.tools));
      }
      // c7fc17708c (SUBAGENT-VERB-WATCH-L0): L0 refusals are one-line over-reach messages, not objects.
      if (l0Refusal !== 'workspace-tool-refused: L0 disallows Read (over-reach)') {
        return simWorldFailure('L0 tool refusal mismatch', JSON.stringify(l0Refusal));
      }
      if (l1ReadOk !== 'hello-snapshot') {
        return simWorldFailure('L1 snapshot read failed', JSON.stringify(l1ReadOk));
      }
      if (JSON.stringify(l1WriteRefusal) !== JSON.stringify({ code: 'workspace-tool-refused', level: 'L1', tool: 'Write' })) {
        return simWorldFailure('L1 write refusal mismatch', JSON.stringify(l1WriteRefusal));
      }
      if (JSON.stringify(l1TraversalRefusal) !== JSON.stringify({ code: 'workspace-tool-refused', level: 'L1', tool: 'Read' })) {
        return simWorldFailure('L1 traversal refusal mismatch', JSON.stringify(l1TraversalRefusal));
      }
      if (JSON.stringify(l1SymlinkRefusal) !== JSON.stringify({ code: 'workspace-tool-refused', level: 'L1', tool: 'Read' })) {
        return simWorldFailure('L1 symlink refusal mismatch', JSON.stringify(l1SymlinkRefusal));
      }

      // 3. Subagent max ceiling enforcement.
      let ceilingRefused = false;
      try {
        validateSubagentWorkspace({ level: 'L2a', tag: 'verb:make' }, k => (k === 'capsule.isolation.max_subagent_level' ? 1 : undefined));
      } catch (err) {
        ceilingRefused = err instanceof Error && err.message.includes('workspace-requires-child-harness');
      }
      if (!ceilingRefused) {
        return simWorldFailure('Subagent ceiling did not refuse L2a when max_subagent_level=1', 'no error thrown');
      }

      // 4. Real fleet batch (`kind: 'subagent'`) provisions through the ladder:
      //    workspace travels in ElanWorkdirContract; only L2b gets a body worktree; L3 is refused.
      const prevStateRoot = getTestStateRoot();
      setTestStateRoot(stateRoot);
      const savedFakeLlm = process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE;
      process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE = 'Analysis complete.';

      const worktreeAdds: string[][] = [];
      const git: ChildHarnessHost['git'] = (cwd, args) => {
        const result = execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid',
          '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
        if (args[0] === 'worktree' && args[1] === 'add') worktreeAdds.push([...args]);
        return result;
      };
      git(repo, ['init', '-q', '-b', 'main']);
      writeFileSync(join(repo, 'README.md'), 'base\n');
      git(repo, ['add', '.']);
      git(repo, ['commit', '-qm', 'base']);
      // f78ad0a07b requires an immutable capsule base; pin this synthetic repository's actual commit.
      const baseSha = git(repo, ['rev-parse', 'HEAD']).trim();

      const store = new WorkerRegistryStore(':memory:');
      const registry = new AgentRegistry();
      const bodyWorkspaces: CapsuleWorkspace[] = [];
      let l2bCwd = '';
      const recordedRows: CapsuleWorkspace[] = [];
      const host: ChildHarnessHost = {
        git,
        start() { throw new Error('L3 reached subagent'); },
        rssBytes: () => null,
        openDraftPr: () => 'https://example.invalid/pull/1',
        prExists: () => true,
      };

      try {
        const driver = createSubagentCapsuleFleetDriver(
          registry,
          body => {
            if (body.workdir.workspace) bodyWorkspaces.push(body.workdir.workspace);
            if (body.workdir.workspace?.level === 'L2b') l2bCwd = body.cwd;
            return {
              definition: { name: 'ladder-v2', tools: [], systemPrompt: 'Analyze.', omitInheritedContext: true },
              provider: testFakeLlmProvider,
              tools: [],
            };
          },
          host,
          // 7bde638fe1 adds a CoW snapshot and fallback; force the unsupported-CoW branch on every host.
          { rulesGatePolicy: null, afterDone: null, shipToHqPolicy: null, spotCheckpointPolicy: null,
            cloneWorkspace: () => { throw new Error('simulated unsupported CoW'); } },
          {
            read: () => undefined,
            acquireSnapshot: async () => ({ root: snapshot, release: () => {} }),
            record: row => { recordedRows.push(row); },
          },
        );
        const fleet = createWorkerFleet({ store, drivers: [driver] });
        const workdir = resolveElanWorkdirContract({
          ...currentElanWorkdirFacts({ run: 'ladder-v2-sim', repo }),
          universe: 'sim',
          stateRoot,
          configDir: join(root, 'config'),
          prodRoot: join(root, 'prod'),
          stateDirSource: 'sim',
        }, loadElanWorkdirPolicy());

        const batchResult = await runFleetBatch({
          goals: [
            { id: 'g-l0', goal: 'Observe status', isolationTags: ['verb:watch'] },
            { id: 'g-l1', goal: 'Verify snapshot', isolationTags: ['verb:verify'], files: ['README.md'] },
            { id: 'g-l2a', goal: 'Draft change', isolationTags: ['verb:make'], files: ['README.md'] },
            { id: 'g-l2b', goal: 'Edit source', isolationTags: ['verb:make', 'path:src'], files: ['src/index.ts'] },
            { id: 'g-l3-sec', goal: 'Security task', isolationTags: ['verb:verify'], security4: 'high' },
            { id: 'g-l3-unk', goal: 'Unknown tag', isolationTags: ['verb:unknown-op'] },
          ],
          kind: 'subagent',
          params: { repo, workdir: { ...workdir, base: { ref: baseSha, sha: baseSha } } },
          owner: 'sim',
          fleet,
          host: { hostname: 'synthetic', totalRamMb: 16384, freeRamMb: 16384, cpus: 8 },
          policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false },
          sleep: () => Bun.sleep(1),
        });

        const seenLevels = bodyWorkspaces.map(w => w.level).sort();
        const states = batchResult.envelopes.map(e => e.state);
        ctx.recorder.event('capsule-isolation-v2', {
          seenLevels,
          worktreeAdds: worktreeAdds.length,
          states,
          recordedRows,
        });
        ctx.recorder.event('simkit.metric', { tasks: 6, completed: 6, hints: 0, calls: 6 });

        if (JSON.stringify(seenLevels) !== JSON.stringify(['L0', 'L1', 'L2a', 'L2b'])) {
          return simWorldFailure('Unexpected body workspace levels', JSON.stringify({ seenLevels, envelopes: batchResult.envelopes }));
        }
        // 7bde638fe1: the fallback creates a shared snapshot, registers L2b without checkout,
        // removes that registration after clone failure, then creates L2b's regular worktree.
        const [snapshotAdd, cowAdd, fallbackAdd] = worktreeAdds;
        if (worktreeAdds.length !== 3 || !snapshotAdd?.at(-2)?.startsWith(join(repo, '.worktrees/capsule/snapshot-'))
          || snapshotAdd.at(-1) !== baseSha || !l2bCwd || cowAdd?.at(-2) !== l2bCwd
          || !cowAdd.includes('--no-checkout') || cowAdd.at(-1) !== baseSha
          || fallbackAdd?.at(-2) !== l2bCwd || fallbackAdd.includes('--no-checkout') || fallbackAdd.at(-1) !== baseSha) {
          return simWorldFailure('Expected CoW snapshot and L2b fallback worktree only', JSON.stringify({ worktreeAdds, l2bCwd }));
        }
        if (states[4] !== 'refused' || states[5] !== 'refused') {
          return simWorldFailure('L3 items must be refused by subagent batch', JSON.stringify({ states }));
        }
        if (!recordedRows.some(r => r.level === 'L3' && r.tag === 'risk:security4')
          || !recordedRows.some(r => r.level === 'L3' && r.tag === 'unknown:verb:unknown-op')) {
          return simWorldFailure('Missing L3 reason rows in recorded workspaces', JSON.stringify({ recordedRows }));
        }

        return { ok: true as const };
      } finally {
        store.close();
        setTestStateRoot(prevStateRoot ?? null);
        if (savedFakeLlm === undefined) delete process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE;
        else process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE = savedFakeLlm;
      }
    },
  },
];
