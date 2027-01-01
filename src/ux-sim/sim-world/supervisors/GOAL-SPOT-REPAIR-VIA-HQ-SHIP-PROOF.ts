import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { accountPinFor, batchHostFromFact, loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { resolveFacts } from '../../../kit/resource-facts/index.js';
import { decideOwner, loadRepairOwnerPolicy } from '../../../land-graph/review-reject-owner.js';
import { repairAttemptOf, ROUND_FREE } from '../../../land-graph/repair-attempt.js';
import { batchNeedsPrAccess, batchRemoteRoom, liveBatchRemote } from '../../../worker/fleet-batch-remote.js';
import { withRemoteBatchRunRecord } from '../../../worker/fleet-batch-run-record.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { liveRelayPolicy, relayBrainFor } from '../../../llm/brain-relay/policy.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { loadSupplyContract } from '../../../kit/brain-supply/index.js';
import { liveBrainSupplyPort } from '../../../kit/brain-supply/live.js';
import { runSpotShipScene } from '../fleet/spot-ship-via-hq.js';
import { Command } from 'commander';
import { registerFleetCommands } from '../../../cli/fleet-cli.js';
import type { SimWorldScenario } from '../types.js';

const id = 'GOAL-SPOT-REPAIR-VIA-HQ-SHIP-PROOF';
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', ...args], { cwd, encoding: 'utf8' }).trim();

// Run the production Commander action in the isolated SSH process. Only the model turn is synthetic.
export async function runCli() {
  const start = realChildHarnessHost.start;
  realChildHarnessHost.start = (argv, cwd, env) => {
    // GH_CONFIG_DIR is the empty login folder every test runs with (test/github-block.ts); a key or a token is not.
    assert(!Object.keys({ ...process.env, ...env }).some(k => /^(GH_|GITHUB_)/.test(k) && k !== 'GH_CONFIG_DIR'));
    assert.equal(env.ELANOUS_LLM_MODEL, process.env.EXPECTED_MODEL);
    if (!process.env.ELANOUS_CAPSULE_SHIP) {
      assert(argv.includes('--open-pr'));
      return start(['echo', '{"stage":"no-changes","ok":true}'], cwd, env);
    }
    assert.equal(process.env.ELANOUS_CAPSULE_SHIP, 'hq');
    assert(argv.includes('--no-open-pr') && !argv.includes('--open-pr'));
    if (!process.env.ELANOUS_REPAIR_HEAD) {
      return start(['sh', '-ec', `echo implemented > repair.txt
grep -q implemented repair.txt
echo '{"stage":"worktree-completed","ok":true}'`], cwd, env);
    }
    assert(argv.includes('capsule-base/' + process.env.ELANOUS_REPAIR_HEAD));
    assert.equal(git(cwd, 'rev-parse', 'HEAD'), process.env.ELANOUS_REPAIR_HEAD);
    const scope = JSON.parse(readFileSync(join(env.TMPDIR!, 'repair-gate.json'), 'utf8'));
    assert.equal(scope.base, git(cwd, 'rev-parse', 'main'));
    assert.deepEqual([env.ELANOUS_PAID_FALLBACK, env.ELANOUS_BRAIN_RELAY_FALLBACK_MODEL], ['0', undefined]);   // told not to pay, and no paid spare named
    return start(['sh', '-ec', `echo fixed >> repair.txt
grep -q fixed repair.txt
echo '{"stage":"${process.env.SIM_STAGE}","ok":${process.env.SIM_STAGE === 'worktree-completed'}}'`], cwd, env);
  };
  const program = new Command();
  // Use the same measured world as placement, independent of load on the machine running SimKit.
  registerFleetCommands(program, JSON.parse(process.env.SIM_BATCH_HOST!));
  await program.parseAsync(process.argv);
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
      mkdirSync(join(repo, 'scripts'), { recursive: true });
      writeFileSync(join(repo, 'scripts', 'ci-typecheck-changed.ts'), 'process.exit(0);\n');
      git(repo, 'add', 'scripts/ci-typecheck-changed.ts');
      git(repo, 'commit', '-qm', 'main');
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
      const proof = { kind: 'sim', ref: 'supervisors/' + id, status: 'exists' } as const;
      const contract: GoalContract = { contract: 'goal-contract@1', goal: 'LAND-REPAIR-42', sim: { device: 'supervisors', status: 'exists' },
        core: [{ id: 'C1', claim: 'Ship the repair via HQ', security4: 'unknown', proof }],
        edges: [{ id: 'E1', case: 'Moved head', expect: 'pinned', proof }],
        universe: [{ id: 'U1', universe: 'test', event: 'Dispatch to a synthetic spot', proof }] };
      const relay = relayBrainFor(liveRelayPolicy().policy, 'spot-capsule', false).model!;
      assert(relay);
      const supply = liveBrainSupplyPort();
      const brain = supply.resolve(loadSupplyContract().shapes.code!.ladder[0]!)!;
      const direct = { brainEnv: supply.seed(brain), brainReceipt: 'hq-only' };
      const goals = [{ contract, id: 'LAND-REPAIR-42', indivisible: true, files: ['repair.txt', 'repair.test.ts'], pr: goalPr, goal: 'Fix repair.txt and run focused tests', ...direct }];
      const policy = loadFleetBatchPolicy();
      const facts = world(true);
      const options = { stateRoot: root, now, prAccess: batchNeedsPrAccess(goals), repairViaHq: true };
      assert.deepEqual(Object.keys(batchRemoteRoom('hq', policy, { ...options, facts: world(false) }).slots), ['hand']);
      const remoteRoom = batchRemoteRoom('hq', policy, { ...options, facts });
      assert.deepEqual(Object.keys(remoteRoom.slots), ['spot'], JSON.stringify(remoteRoom));
      const p = loadFleetConductorPolicy();
      const hop = join(root, 'hop');
      const ghTrap = join(root, 'unexpected-gh');
      writeFileSync(join(root, 'gh'), `#!/bin/sh\ntouch "${ghTrap}"\nexit 1\n`, { mode: 0o700 });
      writeFileSync(hop, '#!/bin/sh\nfor cmd do :; done\nexec sh -c "$cmd"\n', { mode: 0o700 });
      writeFileSync(join(root, 'eln'), `#!/bin/sh\ntee "${root}/wire" | "${process.execPath}" "${root}/cli.ts" "$@"\n`, { mode: 0o700 });
      writeFileSync(join(root, 'cli.ts'), `import { runCli } from ${JSON.stringify(import.meta.path)}; await runCli();`);
      const wire = () => JSON.parse(readFileSync(join(root, 'wire'), 'utf8'))[0];
      const normal = await runSpotShipScene(mkdtempSync(join(root, 'draft-')));
      assert(normal.harvest.originHead && normal.harvest.pr && normal.harvest.pregate === 'queued');
      // red: the repair's own tests failed (the policy still pushes that stage) · parked: a stage the policy never pushes
      for (const move of ['stable', 'red', 'parked', 'advance', 'reset']) {
        let output = '';
        if (move === 'reset') {
          // receive-pack runs after ls-remote, before push sees the advertised ref. A plain push would restore the old history.
          const receive = join(root, 'receive');
          writeFileSync(receive, '#!/bin/sh\nset -e\ngit -C "$1" update-ref refs/heads/topic refs/heads/main\nexec git-receive-pack "$1"\n', { mode: 0o700 });
          git(repo, 'config', 'remote.origin.receivepack', receive);
        }
        const original = tip();
        let moved = '';
        const calls: string[][] = [];
        const remote = withRemoteBatchRunRecord(liveBatchRemote(origin, 30_000, {
          policy: { ...p, placement: { ...p.placement, remoteRepo: spot }, ship: { ...p.ship, gitSsh: hop } },
          repoDir: spot, artifactRoot: root,
          pin: () => accountPinFor(true, p.placement.account, provider => ({ verdict: 'picked', provider, account: null, model: brain.model, why: 'sim' }),
            { url: 'http://hq', backend: relay.slice(3), why: 'sim' }),
          gh(args) {
            calls.push(args);
            return { ok: true, exitCode: 0, maybeTruncated: false, stderr: Buffer.alloc(0),
              stdout: Buffer.from(args[1] === 'list' ? '[]' : 'https://example.invalid/pull/73') };
          },
          readPr: () => ({ base: git(repo, 'rev-parse', 'main'), branch: 'topic', head: tip(), state: 'OPEN', crossRepository: false }),
          exec(argv) {
            const script = argv.at(-1)!.replace('bash -lc', 'bash -c').replace(/ &\nbatch=[\s\S]*/, "'");
            if (move === 'advance' && script.includes('--goals-file')) {
              git(repo, 'fetch', '-q', 'origin', 'topic');
              git(repo, 'checkout', '-q', '--detach', 'FETCH_HEAD');
              git(repo, 'commit', '-qm', 'concurrent edit', '--allow-empty');
              git(repo, 'push', '-q', 'origin', 'HEAD:topic');
              moved = tip();
            }
            const fact = world(false).hosts.find(h => h.host === argv.at(-2))!;
            const capacity = batchHostFromFact(fact);
            assert(capacity);
            const child = spawn('sh', ['-c', script], { env: { NODE_ENV: 'test' as const, HOME: root,
              ...(fact.preemptible ? { GH_TOKEN: 'trap', GITHUB_TOKEN: 'trap' } : {}),
              SIM_BATCH_HOST: JSON.stringify(capacity), SIM_STAGE: move === 'red' ? 'gate-failed' : move === 'parked' ? 'parked' : 'worktree-completed', EXPECTED_MODEL: fact.preemptible ? relay : direct.brainEnv.ELANOUS_LLM_MODEL,
              ELANOUS_BRAIN_RELAY_TOKEN: 'synthetic', PATH: root + ':' + process.env.PATH }, stdio: 'pipe' });
            if (script.includes('--goals-file')) {
              output = '';
              child.stdout.on('data', chunk => { output += chunk; });
            }
            return child;
          },
        }, { facts, repo, runId: 'sim', shipSpots: true }), { runId: 'sim', originHost: 'hq', ledgerDir: root });
        const never = async (): Promise<never> => { throw new Error('local execution'); };
        const common = { kind: 'child-harness' as const, policy, remote, spotHost: (host: string) => facts.hosts.some(f => f.host === host && !!f.preemptible),
          host: { hostname: 'hq', cpus: 16, load1: 0, totalRamMb: 65536, freeRamMb: 32768 }, hqHost: 'hq', hqIdentity: 'hq' as const,
          fleet: { spawn: never, collect: never, stop: never }, sleep: async () => {} };
        if (move === 'stable') {
          const ordinary = { ...goals[0]!, pr: undefined, id: 'ordinary', contract: { ...contract, goal: 'ordinary' } };
          const hand = await remote.run('hand', ordinary);
          assert(hand.state === 'finished', JSON.stringify(hand));
          assert.equal(hand.envelope.state, 'done', hand.envelope.summary);
          assert.deepEqual(wire().brainEnv, direct.brainEnv);
          assert.equal(wire().brainReceipt, direct.brainReceipt);
          assert(!hand.envelope.summary.includes('CAPSULE_SHIP'));
          const room = batchRemoteRoom('hq', policy, { ...options, facts, prAccess: batchNeedsPrAccess([ordinary]) });
          const implemented = await runFleetBatch({ ...common, goals: [ordinary], remoteRoom: room });
          const result = implemented.envelopes[0]!;
          assert.equal(result.state, 'done', result.summary);
          assert(!wire().brainEnv && !wire().brainReceipt);
          assert.deepEqual(calls.map(a => a[1]), ['list', 'create']);
          const create = calls[1]!;
          assert(create.includes('--draft'));
          const branch = create[create.indexOf('--head') + 1]!;
          const head = git(origin, 'rev-parse', branch);
          assert.equal(git(spot, 'rev-parse', branch), head);
          assert.equal(git(origin, 'show', branch + ':repair.txt'), 'implemented');
          assert(result.summary.includes('CHILD_RESULT ordinary pr=73 head=' + head));
          ctx.recorder.event('spot.implementation', { state: result.state });
        }
        const batch = await runFleetBatch({ ...common, goals, remoteRoom });
        assert.equal(calls.length, move === 'stable' ? 2 : 0);
        assert(output, batch.envelopes[0]?.summary);
        assert(!wire().brainEnv && !wire().brainReceipt);
        const envelope = JSON.parse(output).envelopes[0];
        if (move === 'parked') {
          assert.equal(envelope.state, 'failed', envelope.summary);
          assert.match(envelope.summary, /CAPSULE_KEPT/);
          assert.equal(repairAttemptOf('batch-sim', JSON.stringify(batch)).kind, 'failed');
          assert.equal(tip(), original);
          continue;
        }
        assert.equal(envelope.state, 'done', envelope.summary);
        assert.equal(envelope.id, goals[0]!.id);
        assert(envelope.workerId && !envelope.left.length);
        const ship = /CAPSULE_SHIP (\S+) branch=(\S+) head=([a-f0-9]{40}) original=(\S+)/.exec(envelope.summary);
        assert(ship && ship[1] === envelope.id && ship[4] === original, envelope.summary);
        const attempt = repairAttemptOf('batch-sim', JSON.stringify(batch));
        ctx.recorder.event('spot.repair', { move, kind: attempt.kind });
        const pushed = move === 'stable' || move === 'red';
        assert.equal(attempt.kind, pushed ? 'done' : 'stranded', batch.envelopes[0]?.summary);
        if (!pushed) {
          if (move === 'reset') moved = git(origin, 'rev-parse', 'main');
          assert.match(attempt.detail, move === 'reset' ? /push:/ : /head-moved/);
          assert.equal(attempt.stranded?.branch, ship[2]);
          assert.equal(attempt.stranded?.commit, ship[3]);
          const retry = decideOwner({ repair: { pr: goalPr, head: original, failAt: '2026-01-01T00:00:00Z', reasons: ['core'],
            info: { number: goalPr, head: original, headRef: 'fleet/topic', title: 'test', author: 'sim', files: ['repair.txt'], base: 'main', state: 'OPEN', draft: false } },
            cells: [], cellStatus: {}, liveHolder: null, card: null, rounds: 1, gateOpen: true,
            request: { batch: attempt.batch, launched: true, last: attempt } }, loadRepairOwnerPolicy(), now);
          assert.equal(retry.kind, 'assign');
          assert.equal(retry.stranded?.stranded?.commit, attempt.stranded?.commit);
          assert(moved && tip() === moved && ROUND_FREE.has(attempt.kind));
          assert.equal(git(spot, 'rev-parse', attempt.stranded!.branch), attempt.stranded!.commit);
        } else {
          assert.equal(tip(), ship[3]);
          assert.equal(git(origin, 'rev-parse', 'topic~2'), original);
          assert.match(git(origin, 'show', 'topic:repair.txt'), /fixed$/);
          assert(tip().startsWith(attempt.newHead!));
          // A red repair reaches the PR, and both the result and the pushed commit say the tests are red.
          assert.match(batch.envelopes[0]!.summary, move === 'red' ? /tests=red via HQ/ : /tests=gate via HQ/);
          assert.equal(/\(tests red\)/.test(git(origin, 'log', '-1', '--format=%s', 'topic')), move === 'red');
        }
      }
      assert(!existsSync(ghTrap), 'worker attempted a GitHub call');
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
