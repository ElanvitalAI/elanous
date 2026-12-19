import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { accountPinFor, loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { resolveFacts } from '../../../kit/resource-facts/index.js';
import { decideOwner, loadRepairOwnerPolicy } from '../../../land-graph/review-reject-owner.js';
import { repairAttemptOf, ROUND_FREE } from '../../../land-graph/repair-attempt.js';
import { batchNeedsPrAccess, batchRemoteRoom, liveBatchRemote } from '../../../worker/fleet-batch-remote.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { createChildHarnessFleetDriver, realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import type { SimWorldScenario } from '../types.js';

const id = 'GOAL-SPOT-REPAIR-VIA-HQ-SHIP-PROOF';
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', ...args], { cwd, encoding: 'utf8' }).trim();

// The synthetic worker replaces only the model turn. The actual driver selects graph-repair and commits its dirty checkout.
export async function worker() {
  const [goal] = JSON.parse(await Bun.stdin.text());
  assert(!goal.brainEnv && !goal.brainReceipt);
  assert.equal(process.env.ELANOUS_CAPSULE_SHIP, 'hq');
  assert.equal(process.env.ELANOUS_LLM_MODEL, 'hq:codex');
  assert.equal(process.env.ELANOUS_BRAIN_RELAY_FALLBACK_MODEL, 'sim/model');
  assert.equal(Object.keys(process.env).some(k => /^(GH_|GITHUB_)/.test(k)), false);
  const forbidden = (): never => { throw new Error('GitHub on spot'); };
  const driver = createChildHarnessFleetDriver({ ...realChildHarnessHost, prHead: forbidden, prExists: forbidden, openDraftPr: forbidden,
    start(argv, cwd, env) {
      assert(argv.includes('--no-open-pr') && argv.includes('capsule-base/' + process.env.ELANOUS_REPAIR_HEAD));
      assert.equal(git(cwd, 'rev-parse', 'HEAD'), process.env.ELANOUS_REPAIR_HEAD);
      assert(!env.GITHUB_TOKEN && !env.GH_TOKEN);
      return realChildHarnessHost.start(['sh', '-ec', `echo fixed >> repair.txt
grep -q fixed repair.txt
echo '{"stage":"worktree-completed","ok":true}'`], cwd, env);
    },
  }, { spotCheckpointPolicy: null, graphTerminals: { 'worktree-completed': 'done' }, graphNodeKinds: {} });
  const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
  const capsule = await driver.spawn({ owner: 'sim', goal: goal.goal, params: { repo: process.cwd(), repairPr: goal.pr, goalId: goal.id } }, policy, () => {});
  await driver.cleanup!(capsule.ref, policy);
  const { result } = await driver.collect(capsule.ref, policy, 'done');
  console.log(JSON.stringify({ envelopes: [{ id: goal.id, workerId: capsule.ref, state: result?.ok ? 'done' : 'failed', summary: result?.summary, left: [] }] }));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'HQ ships a credential-free spot repair only at the bundled PR head',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), 'spot-repair-'));
    try {
      const origin = join(root, 'origin.git'), repo = join(root, 'hq'), spot = join(root, 'spot');
      git(root, 'init', '-q', '--bare', '-b', 'main', origin);
      git(root, 'init', '-q', '-b', 'main', repo);
      git(repo, 'remote', 'add', 'origin', origin);
      git(repo, 'commit', '-qm', 'main', '--allow-empty');
      git(repo, 'push', '-q', 'origin', 'main');
      git(root, 'clone', '-q', origin, spot);
      git(repo, 'checkout', '-qb', 'topic');
      git(repo, 'commit', '-qm', 'PR', '--allow-empty');
      git(repo, 'push', '-q', 'origin', 'topic');
      const tip = () => git(origin, 'rev-parse', 'topic');
      const now = new Date('2026-12-19T00:00:00Z');
      const world = (busy: boolean) => resolveFacts({ now, ledger: null, policy: null, actors: ['hand', 'spot'].map(host => ({
        id: 'host:' + host, kind: 'host', host, declaredState: 'active', state: 'active', reason: null,
        meta: { roles: ['hand'], health: 'healthy', ncpu: 16, load1: busy && host === 'hand' ? 32 : 0, memAvailGb: 64, preemptible: host === 'spot', factsAt: now.toISOString() },
      })) });
      const goalPr = 42;
      const goals = [{ id: 'repair', pr: goalPr, goal: 'Fix repair.txt and run focused tests', brainEnv: { GH_TOKEN: 'synthetic-canary' }, brainReceipt: 'hq-only' }];
      const policy = loadFleetBatchPolicy();
      const facts = world(true);
      const options = { stateRoot: root, now, prAccess: batchNeedsPrAccess(goals), repairViaHq: true };
      assert.deepEqual(Object.keys(batchRemoteRoom('hq', policy, { ...options, facts: world(false) }).slots), ['hand']);
      const remoteRoom = batchRemoteRoom('hq', policy, { ...options, facts });
      assert.deepEqual(Object.keys(remoteRoom.slots), ['spot'], JSON.stringify(remoteRoom));
      const p = loadFleetConductorPolicy();
      const hop = join(root, 'hop');
      writeFileSync(hop, '#!/bin/sh\nfor cmd do :; done\nexec sh -c "$cmd"\n', { mode: 0o700 });
      writeFileSync(join(root, 'eln'), `#!/bin/sh\nexec "${process.execPath}" "${root}/worker.ts"\n`, { mode: 0o700 });
      writeFileSync(join(root, 'worker.ts'), `import { worker } from ${JSON.stringify(import.meta.path)}; await worker();`);
      for (const move of [false, true]) {
        const original = tip();
        let moved = '';
        const remote = liveBatchRemote(origin, 30_000, {
          policy: { ...p, placement: { ...p.placement, remoteRepo: spot }, ship: { ...p.ship, gitSsh: hop } },
          repoDir: spot, artifactRoot: root,
          pin: () => accountPinFor(true, p.placement.account, provider => ({ verdict: 'picked', provider, account: null, model: 'sim/model', why: 'sim' }),
            undefined, { url: 'http://hq', backend: 'codex', why: 'sim' }),
          readPr: () => ({ branch: 'topic', head: tip(), state: 'OPEN', crossRepository: false }),
          exec(argv) {
            const script = argv.at(-1)!.replace('bash -lc', 'bash -c').replace(/ &\nbatch=[\s\S]*/, "'");
            if (move && script.includes('--goals-file')) {
              git(repo, 'fetch', '-q', 'origin', 'topic');
              git(repo, 'checkout', '-q', '--detach', 'FETCH_HEAD');
              git(repo, 'commit', '-qm', 'concurrent edit', '--allow-empty');
              git(repo, 'push', '-q', 'origin', 'HEAD:topic');
              moved = tip();
            }
            return spawn('sh', ['-c', script], { env: { NODE_ENV: 'test' as const, HOME: root, PATH: root + ':' + process.env.PATH }, stdio: 'pipe' });
          },
        }, { facts, repo, runId: 'sim' });
        const never = async (): Promise<never> => { throw new Error('local execution'); };
        const batch = await runFleetBatch({ goals, kind: 'child-harness', policy, remoteRoom, remote,
          host: { hostname: 'hq', cpus: 16, load1: 0, totalRamMb: 65536, freeRamMb: 32768 }, hqHost: 'hq', hqIdentity: 'hq',
          fleet: { spawn: never, collect: never, stop: never }, sleep: async () => {} });
        const attempt = repairAttemptOf('batch-sim', JSON.stringify(batch));
        ctx.recorder.event('spot.repair', { move, kind: attempt.kind });
        assert.equal(attempt.kind, move ? 'stranded' : 'done', batch.envelopes[0]?.summary);
        if (move) {
          assert.match(attempt.detail, /head-moved/);
          const retry = decideOwner({ repair: { pr: goalPr, head: original, failAt: '2026-01-01T00:00:00Z', reasons: ['core'],
            info: { number: goalPr, head: original, headRef: 'fleet/topic', title: 'test', author: 'sim', files: ['repair.txt'], base: 'main', state: 'OPEN', draft: false } },
            cells: [], cellStatus: {}, liveHolder: null, card: null, rounds: 1, gateOpen: true,
            request: { batch: attempt.batch, launched: true, last: attempt } }, loadRepairOwnerPolicy(), now);
          assert.equal(retry.kind, 'assign');
          assert.equal(retry.stranded?.stranded?.commit, attempt.stranded?.commit);
          assert(moved && tip() === moved && ROUND_FREE.has(attempt.kind));
          assert.equal(git(spot, 'rev-parse', attempt.stranded!.branch), attempt.stranded!.commit);
        } else {
          assert.equal(git(origin, 'rev-parse', 'topic~2'), original);
          assert.equal(git(origin, 'show', 'topic:repair.txt'), 'fixed');
          assert(tip().startsWith(attempt.newHead!));
        }
      }
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
