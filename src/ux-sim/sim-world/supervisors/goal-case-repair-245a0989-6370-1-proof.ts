// GOAL-CASE-REPAIR-245A0989-6370-1-PROOF — Fleet canary head-mismatch diagnostics
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runGitCommand } from '../../../git-fs/runner.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import { closeRequest, loadRailPolicy, openRequest } from '../../../kit/stage-ledger/rail.js';
import { harvestCanary, type Ports } from '../../../worker/fleet-canary.js';
import { canaryLedger } from '../../../worker/fleet-canary-ledger.js';
import { capsule, type CapsuleDevice } from '../fleet/capsule-e2e-chain.js';
import { git } from '../fleet/spot-edge-conductor.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function hashBlob(repo: string, content: string): string {
  const r = runGitCommand(repo, ['hash-object', '-w', '--stdin'], { input: content });
  if (r.status !== 0) throw Error(`hash-object failed: ${r.stderr}`);
  return r.stdout.trim();
}

function commitWithProbe(repo: string, parent: string | null, files: Record<string, string>, message: string): string {
  git(repo, ['read-tree', '--empty']);
  if (parent) git(repo, ['read-tree', parent]);
  for (const [path, content] of Object.entries(files)) {
    const blob = hashBlob(repo, content);
    git(repo, ['update-index', '--add', '--cacheinfo', '100644', blob, path]);
  }
  const tree = git(repo, ['write-tree']).trim();
  const args = ['commit-tree', tree];
  if (parent) args.push('-p', parent);
  args.push('-m', message);
  return git(repo, args).trim();
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-CASE-REPAIR-245A0989-6370-1-PROOF',
    title: 'Fleet canary head-mismatch diagnostics',
    async run(ctx) {
      const checks: string[] = [];

      const runCase = async (
        name: string,
        opts: {
          beforeHarvest?: (d: CapsuleDevice, installSha: string, branch: string, goal: string, suffix: string) => void;
          onBatch?: (d: CapsuleDevice, installSha: string, goal: string, suffix: string) => { state: string; refusal?: string; summary: string };
        },
      ) => {
        const root = join(ctx.universeRoot, ctx.engine, name);
        mkdirSync(root, { recursive: true });
        const devices: CapsuleDevice[] = [];
        await capsule(root, 'implement', 'bash', '', { ready: d => devices.push(d) });
        const d = devices[0]!;
        git(d.hq, ['config', 'user.name', 'SimKit']);
        git(d.hq, ['config', 'user.email', 'sim@example.invalid']);
        const installSha = git(d.hq, ['rev-parse', 'HEAD']).trim();
        const io = { stateRoot: root, policy: loadRailPolicy().policy!, host: 'controller' };
        const req = { kind: 'rail', door: 'rail run', actor: 'graph:rail' };
        const opened = openRequest(io, { ...req, actor: { actor: req.actor, basis: 'sim' } });
        if (!opened.ok) throw Error(opened.reason);
        closeRequest(io, { ...req, id: opened.id }, { rc: 0, target: installSha });

        const suffix = `${installSha.slice(0, 12)}-1`;
        const branch = `canary/${suffix}`;
        const goal = `implement-${suffix}`;
        opts.beforeHarvest?.(d, installSha, branch, goal, suffix);

        const facts = {
          ...resourceFacts({ ledgerPath: join(root, 'world'), policyFile: join(root, 'policy') }),
          hosts: [{
            host: d.host, preemptible: true, source: 'ledger' as const, roles: ['hand' as const],
            readiness: { verdict: 'ready' as const, failed: [], passed: ['base', 'work_tree', 'git_identity', 'eln_version', 'gh', 'codex'], at: new Date().toISOString() },
            hq: false, paid: false, paidApproved: false, health: 'healthy' as const, priority: 0, ncpu: 8, note: null,
          }],
        } as unknown as Ports['facts'];

        const ports: Ports = {
          observe: async () => {},
          sleep: async () => {},
          facts,
          incident: { stateRoot: root, policy: loadIncidentPolicy().policy!, fanout: () => {} },
          device: () => ({
            repo: d.hq,
            seams: {
              ...d.seams,
              exec: (argv, signal) => {
                if ((argv.at(-1) ?? '').includes('fleet batch') && opts.onBatch) {
                  const env = opts.onBatch(d, installSha, goal, suffix);
                  const payload = JSON.stringify({ envelopes: [{ id: goal, goal, lane: '', workerId: null, left: [], ...env }] });
                  return spawn('sh', ['-c', 'printf %s "$OUT"'], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, OUT: payload } });
                }
                return d.seams.exec!(argv, signal);
              },
              readPr: () => ({ state: 'OPEN', branch, head: git(d.origin, ['rev-parse', branch]).trim(), base: installSha, crossRepository: false }),
            },
            gh: args => (args[1] === 'list' ? '' : args[1] === 'create' ? 'https://sim.invalid/pull/99' : ''),
          }),
        };

        await harvestCanary(root, opened.id, ports);
        const db = canaryLedger(root);
        try {
          const raw = db.query("SELECT row FROM results WHERE installSha=? AND coalesce(json_extract(row, '$.observed'), 0)=0").get(installSha) as { row: string } | null;
          assert(raw, `${name}: missing canary row`);
          return { installSha, row: JSON.parse(raw.row) as { stage: string; reason: string; detail: string } };
        } finally {
          db.close();
        }
      };

      // 1) Existing-draft check reports distinct check name & expected/observed comparison values.
      let existingCommit = '';
      let wantBlob = '';
      let staleBlob = '';
      const draftRes = await runCase('existing-draft', {
        beforeHarvest: (d, installSha, branch, goal, suffix) => {
          wantBlob = hashBlob(d.hq, `${suffix}\n`);
          staleBlob = hashBlob(d.hq, 'stale\n');
          existingCommit = commitWithProbe(d.hq, installSha, { '.fleet-canary/probe.txt': 'stale\n' }, `Fleet canary ${goal}`);
          git(d.hq, ['push', d.origin, `${existingCommit}:refs/heads/${branch}`]);
        },
      });
      assert.deepEqual([draftRes.row.stage, draftRes.row.reason], ['S9', 'pr/head-mismatch']);
      if (!draftRes.row.detail.includes('[existing-draft-verified-commit]') || !draftRes.row.detail.includes(`expectedBlob=${wantBlob}`) || !draftRes.row.detail.includes(`observedBlob=${staleBlob}`)) {
        return simWorldFailure('existing-draft mismatch detail must identify check and expected/observed blobs', draftRes.row.detail);
      }
      checks.push('existing-draft-verified-commit');
      ctx.recorder.event('canary.diagnostic', { check: 'existing-draft-verified-commit', detail: draftRes.row.detail });

      // 2) Harvested-head parent check reports distinct check name & expected/observed parents.
      let harvestedHead = '';
      let wrongParent = '';
      const parentRes = await runCase('harvested-parent', {
        onBatch: (d, installSha, goal, suffix) => {
          const workerRepo = d.seams.policy!.placement.remoteRepo;
          wrongParent = commitWithProbe(workerRepo, installSha, { 'other.txt': '1\n' }, 'other');
          harvestedHead = commitWithProbe(workerRepo, wrongParent, { '.fleet-canary/probe.txt': `${suffix}\n` }, `Fleet canary ${goal}`);
          const shipBranch = `canary-ship-${suffix}`;
          git(workerRepo, ['update-ref', `refs/heads/${shipBranch}`, harvestedHead]);
          return { state: 'done', summary: `CAPSULE_SHIP ${goal} branch=${shipBranch} head=${harvestedHead}` };
        },
      });
      assert.deepEqual([parentRes.row.stage, parentRes.row.reason], ['S9', 'pr/head-mismatch']);
      if (!parentRes.row.detail.includes('[harvested-parent]') || !parentRes.row.detail.includes(`expectedParent=${parentRes.installSha}`) || !parentRes.row.detail.includes(`observedParent=${wrongParent}`)) {
        return simWorldFailure('harvested-parent mismatch detail must identify check and expected/observed parents', parentRes.row.detail);
      }
      checks.push('harvested-parent');
      ctx.recorder.event('canary.diagnostic', { check: 'harvested-parent', detail: parentRes.row.detail });

      // 3) Harvested-head changed-paths check reports distinct check name & expected/observed paths.
      const pathsRes = await runCase('harvested-paths', {
        onBatch: (d, installSha, goal, suffix) => {
          const workerRepo = d.seams.policy!.placement.remoteRepo;
          const head = commitWithProbe(workerRepo, installSha, { '.fleet-canary/probe.txt': `${suffix}\n`, 'extra.txt': 'extra\n' }, `Fleet canary ${goal}`);
          const shipBranch = `canary-ship-${suffix}`;
          git(workerRepo, ['update-ref', `refs/heads/${shipBranch}`, head]);
          return { state: 'done', summary: `CAPSULE_SHIP ${goal} branch=${shipBranch} head=${head}` };
        },
      });
      assert.deepEqual([pathsRes.row.stage, pathsRes.row.reason], ['S9', 'pr/head-mismatch']);
      if (!pathsRes.row.detail.includes('[harvested-changed-paths]') || !pathsRes.row.detail.includes('expectedPaths=.fleet-canary/probe.txt') || !pathsRes.row.detail.includes('observedPaths=.fleet-canary/probe.txt,extra.txt')) {
        return simWorldFailure('harvested-changed-paths mismatch detail must identify check and expected/observed paths', pathsRes.row.detail);
      }
      checks.push('harvested-changed-paths');
      ctx.recorder.event('canary.diagnostic', { check: 'harvested-changed-paths', detail: pathsRes.row.detail });

      // 4) Non-done worker envelope summary is preserved without claiming a local check, and credentials are redacted.
      const nonDoneRes = await runCase('non-done', {
        onBatch: (_d, installSha) => ({
          state: 'refused',
          refusal: 'head-mismatch',
          summary: `head-mismatch: minim5 did not receive commit ${installSha} from https://user:secret-pass@example.invalid/repo.git ghp_abcdefghijklmnopqrstuvwxyz1234567890`,
        }),
      });
      assert.deepEqual([nonDoneRes.row.stage, nonDoneRes.row.reason], ['S9', 'pr/head-mismatch']);
      if (!nonDoneRes.row.detail.includes(`head-mismatch: minim5 did not receive commit ${nonDoneRes.installSha}`) ||
          nonDoneRes.row.detail.includes('[existing-draft-') || nonDoneRes.row.detail.includes('[harvested-') ||
          nonDoneRes.row.detail.includes('secret-pass') || nonDoneRes.row.detail.includes('ghp_abcdefghijklmnopqrstuvwxyz1234567890')) {
        return simWorldFailure('non-done worker summary must be preserved without local check label or exposed credentials', nonDoneRes.row.detail);
      }
      checks.push('non-done-preserved');
      ctx.recorder.event('canary.diagnostic', { check: 'non-done-preserved', detail: nonDoneRes.row.detail });

      ctx.recorder.event('simkit.metric', { tasks: 4, completed: checks.length, hints: 0, calls: 4 });
      return { ok: true };
    },
  },
];
