// SUBAGENT-VERB-MAKE-L2A — L2a edit-only subagent make connects virtual write layer to patch and commit
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentRegistry } from '../../../agent/registry.js';
import { buildCliAgentTools } from '../../../cli/agent-cli.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { capsuleWorkspaceRows } from '../../../worker/capsule-snapshot-pool.js';
import { acquireLiveSnapshot } from '../../../worker/capsule-snapshot-live.js';
import { CapsuleView } from '../../../worker/capsule-workspace-view.js';
import { loadBatchBodyKinds, loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import type { ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { createSubagentCapsuleFleetDriver, liveCapsuleAgentOptions } from '../../../worker/fleet-subagent-capsule.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PREFIX = 'ELANOUS_TEST_FAKE_LLM';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUBAGENT-VERB-MAKE-L2A',
    title: 'L2a edit-only subagent make connects virtual write layer to patch and commit',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'l2a-make');
      const state = join(root, 'state');
      const repo = join(root, 'repo');
      mkdirSync(join(repo, 'docs'), { recursive: true });
      mkdirSync(join(repo, 'src'), { recursive: true });
      mkdirSync(join(repo, 'dep'), { recursive: true });
      const git = (cwd: string, args: readonly string[]) => execFileSync('git', ['-C', cwd,
        '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

      writeFileSync(join(repo, 'dep', 'package.json'), '{"name":"dep","version":"1.0.0"}');
      writeFileSync(join(repo, 'package.json'), '{"name":"scene","dependencies":{"dep":"file:./dep"}}');
      writeFileSync(join(repo, '.gitignore'), 'node_modules\n');
      writeFileSync(join(repo, 'docs', 'guide.md'), '# Guide\n\nInitial text.\n');
      writeFileSync(join(repo, 'src', 'app.ts'), 'export const app = 1;\n');
      execFileSync('bun', ['install'], { cwd: repo, stdio: 'pipe' });
      git(repo, ['init', '-q', '-b', 'main']);
      git(repo, ['add', '.']);
      git(repo, ['commit', '-qm', 'base']);
      const baseSha = git(repo, ['rev-parse', 'HEAD']);
      const remote = join(root, 'remote.git');
      git(repo, ['init', '-q', '--bare', remote]);
      git(repo, ['remote', 'add', 'origin', remote]);
      git(repo, ['push', '-qu', 'origin', 'main']);

      const previous = getTestStateRoot();
      setTestStateRoot(state);
      const envKeys = ['ELANOUS_LLM_MODE', `${PREFIX}_RESPONSE`, `${PREFIX}_TOOL_CALL`];
      const saved = Object.fromEntries(envKeys.map(k => [k, process.env[k]]));
      const store = new WorkerRegistryStore(':memory:');
      const host: ChildHarnessHost = {
        git,
        start() { throw new Error('L3 child harness must not start for L2a'); },
        rssBytes: () => null,
        openDraftPr: () => 'https://example.invalid/repo/pull/1',
        prExists: () => true,
      };

      try {
        const agentOpts = await liveCapsuleAgentOptions();
        const driver = createSubagentCapsuleFleetDriver(
          new AgentRegistry(),
          agentOpts,
          host,
          { rulesGatePolicy: null, afterDone: null, shipToHqPolicy: null, spotCheckpointPolicy: null },
          { acquireSnapshot: (r, base, s) => acquireLiveSnapshot(r, base, 'fleet-subagent', s, (c, a) => git(c, a)) },
        );
        const fleet = (await import('../../../worker/fleet.js')).createWorkerFleet({ store, drivers: [driver] });
        const workdir = resolveElanWorkdirContract({
          ...currentElanWorkdirFacts({ run: 'subagent-verb-make-l2a', repo }),
          universe: 'sim', stateRoot: state, configDir: join(root, 'config'), prodRoot: join(root, 'prod'), stateDirSource: 'sim',
        }, loadElanWorkdirPolicy());

        // C1: live L2a edit-only make -> virtual write layer -> patch -> plumbing commit -> disk KB recorded
        process.env.ELANOUS_LLM_MODE = 'fake';
        process.env[`${PREFIX}_RESPONSE`] = 'Updated docs/guide.md.';
        process.env[`${PREFIX}_TOOL_CALL`] = JSON.stringify({
          when: 'Update docs/guide.md',
          name: 'Write',
          args: { file_path: 'docs/guide.md', content: '# Guide\n\nL2a virtual write layer.\n' },
        });
        const bodyKinds = await loadBatchBodyKinds();
        const liveRun = await runFleetBatch({
          goals: [{ id: 'make-l2a-doc', goal: 'Update docs/guide.md', verb: 'make', files: ['docs/guide.md'] }],
          bodyKinds,
          kind: 'subagent',
          params: { repo, workdir, allowedPaths: ['docs/**'] },
          owner: 'sim',
          fleet,
          host: { hostname: 'synthetic', totalRamMb: 16384, freeRamMb: 16384, cpus: 8 },
          policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false },
          sleep: () => Bun.sleep(1),
        });
        ctx.recorder.event('l2a-live-run', { state: liveRun.envelopes[0]?.state, summary: liveRun.envelopes[0]?.summary });

        const outcomesFile = join(state, 'capsule-workspace-outcomes.jsonl');
        if (!existsSync(outcomesFile)) {
          return simWorldFailure('Missing outcomes file', JSON.stringify({ envelope: liveRun.envelopes[0], plan: liveRun.plan }));
        }
        const outcomes = readFileSync(outcomesFile, 'utf8').trim().split('\n').map(l => JSON.parse(l));
        const c1 = outcomes[0];
        ctx.recorder.event('l2a-commit-outcome', c1);
        if (liveRun.envelopes[0]?.state !== 'done' || !c1 || c1.level !== 'L2a' || c1.outcome !== 'committed'
          || !/^[a-f0-9]{40}$/.test(c1.commit) || !c1.branch || !(c1.diskKb >= 1) || !(c1.patchBytes > 0)) {
          return simWorldFailure('C1 L2a live make outcome mismatch', JSON.stringify({ envelope: liveRun.envelopes[0], c1 }));
        }
        const committedContent = git(repo, ['show', `${c1.commit}:docs/guide.md`]);
        const branchHead = git(repo, ['rev-parse', '--verify', `refs/heads/${c1.branch}`]);
        const overlayDirs = readdirSync(join(state, 'capsule-overlays'));
        const patchDiff = readFileSync(join(state, 'capsule-overlays', overlayDirs[0]!, 'patch.diff'), 'utf8');
        if (committedContent !== '# Guide\n\nL2a virtual write layer.' || branchHead !== c1.commit
          || !patchDiff.includes('+L2a virtual write layer.')
          || readFileSync(join(repo, 'docs', 'guide.md'), 'utf8') !== '# Guide\n\nInitial text.\n') {
          return simWorldFailure('C1 commit/patch/isolation mismatch', JSON.stringify({ committedContent, branchHead, c1 }));
        }

        // E1: edit outside allowed paths -> refused
        const rows = capsuleWorkspaceRows(state);
        const snapTree = rows[0]!.path;
        const restrictedView = new CapsuleView(snapTree, join(root, 'e1', 'upper'), ['docs/**']);
        const restrictedTools = buildCliAgentTools(undefined, undefined, snapTree, undefined, { view: restrictedView });
        const outsideWrite = await restrictedTools.dispatch('Write', { file_path: 'src/app.ts', content: 'hacked' });
        const escapeWrite = await restrictedTools.dispatch('Write', { file_path: '../escape.txt', content: 'hacked' });
        ctx.recorder.event('l2a-refusals', { outsideWrite, escapeWrite });
        if (!JSON.stringify(outsideWrite).includes('workspace-refused:outside-allowed-paths')
          || !JSON.stringify(escapeWrite).includes('workspace-refused:path-escape')
          || existsSync(join(root, 'e1', 'upper', 'src', 'app.ts'))) {
          return simWorldFailure('E1 outside-allowed-paths refusal failed', JSON.stringify({ outsideWrite, escapeWrite }));
        }

        // E2: empty patch -> no commit, outcome row
        delete process.env[`${PREFIX}_TOOL_CALL`];
        process.env[`${PREFIX}_RESPONSE`] = 'No changes required.';
        const emptyRun = await runFleetBatch({
          goals: [{ id: 'make-l2a-empty', goal: 'Inspect docs/guide.md without edits', verb: 'make', files: ['docs/guide.md'] }],
          bodyKinds,
          kind: 'subagent',
          params: { repo, workdir, allowedPaths: ['docs/**'] },
          owner: 'sim',
          fleet,
          host: { hostname: 'synthetic', totalRamMb: 16384, freeRamMb: 16384, cpus: 8 },
          policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false },
          sleep: () => Bun.sleep(1),
        });
        const allOutcomes = readFileSync(outcomesFile, 'utf8').trim().split('\n').map(l => JSON.parse(l));
        const e2 = allOutcomes[1];
        const snapRows = capsuleWorkspaceRows(state);
        ctx.recorder.event('l2a-empty-outcome', { e2, snapStates: snapRows.map(r => r.state) });
        if (emptyRun.envelopes[0]?.state !== 'done' || !e2 || e2.outcome !== 'no-change' || e2.commit !== null
          || e2.branch !== null || e2.diskKb !== 0 || e2.patchBytes !== 0
          || !snapRows.every(r => r.state === 'released')) {
          return simWorldFailure('E2 empty patch outcome mismatch', JSON.stringify({ envelope: emptyRun.envelopes[0], e2, snapRows }));
        }

        ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, diskKb: c1.diskKb });
        return { ok: true };
      } finally {
        store.close();
        setTestStateRoot(previous ?? null);
        for (const [k, v] of Object.entries(saved)) {
          if (v === undefined) delete process.env[k]; else process.env[k] = v;
        }
      }
    },
  },
];
