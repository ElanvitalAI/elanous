// A failed worker-side check must not become a shipped relay mission or publish any branch.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { shipRelayMissionOnHq } from '../../../agent-mission/hq-relay-mission.js';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { RelayAdmission } from '../../../llm/brain-relay/admission.js';
import { makeMissionShipper } from '../../../llm/brain-relay/mission-shipping.js';
import { RELAY_OFF } from '../../../llm/brain-relay/policy.js';
import { makeBrainRelayHandler, type RelayAuditRow } from '../../../llm/brain-relay/server.js';
import { loadShipToHqPolicy } from '../../../worker/capsule-ship-to-hq.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-REPAIR-50760A7A-12949-1-REST-W2',
  title: 'A refused shipment is never reported shipped',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'shipping');
    const worker = join(root, 'worker'), hq = join(root, 'hq'), remote = join(root, 'remote.git'), bin = join(root, 'bin');
    for (const dir of [root, worker, hq, bin]) mkdirSync(dir, { recursive: true });
    const git = (cwd: string, ...args: string[]) => {
      const result = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });
      assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
      return result.stdout.trim();
    };
    git(root, 'init', '--bare', remote);
    git(worker, 'init', '-b', 'main');
    git(worker, 'config', 'user.name', 'Sim'); git(worker, 'config', 'user.email', 'sim@example.invalid');
    writeFileSync(join(worker, 'base'), 'base'); git(worker, 'add', '.'); git(worker, 'commit', '-m', 'base');
    git(root, '--git-dir', remote, 'fetch', worker, 'HEAD:refs/heads/main');
    git(worker, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    const goalId = '4576da44-46b9-4e63-a97b-34aeef980a12';
    const branch = loadShipToHqPolicy(join(import.meta.dir, '../../../../graphs/policies/worker-fleet.yaml')).branchPrefix + goalId;
    git(worker, 'checkout', '-b', branch); writeFileSync(join(worker, 'work.ts'), 'work');
    git(worker, 'add', '.'); git(worker, 'commit', '-m', 'work');
    const head = git(worker, 'rev-parse', 'HEAD');
    git(hq, 'init'); git(hq, 'remote', 'add', 'origin', remote);
    const ssh = join(bin, 'ssh');
    writeFileSync(ssh, '#!/bin/sh\nwhile [ "$1" = "-o" ]; do shift 2; done\nshift\nexec sh -c "$1"\n', { mode: 0o755 });
    writeFileSync(join(bin, 'bun'), '#!/bin/sh\necho "work.ts(1,1): error TS2322: fixture type error"\nexit 1\n', { mode: 0o755 });
    const alias = mkdtempSync(join(tmpdir(), 'shipment-scene-'));
    const safeWorker = join(alias, 'worker');
    symlinkSync(worker, safeWorker);
    const previousPath = process.env.PATH;
    process.env.PATH = `${bin}:${previousPath}`;
    try {
      const loaded = loadFleetConductorPolicy();
      const policy = { ...loaded, ship: { ...loaded.ship, gitSsh: ssh } };
      let created = 0;
      const gh = ((args: string[]) => {
        if (args[0] === 'pr' && args[1] === 'create') created++;
        return { ok: true, stdout: Buffer.from('[]'), stderr: Buffer.alloc(0) };
      }) as typeof import('../../../git-fs/gh-cli.js').runGhCliWithResult;
      const shipMission = makeMissionShipper({
        peers: async () => [{ hostName: 'worker-one', ips: ['100.64.0.7'], dnsName: 'worker-one', online: true }],
        hosts: () => [{ host: 'worker-one', state: 'active', hq: false }], spots: () => [],
        launch: async input => {
          try { return await shipRelayMissionOnHq({ input, policy, cwd: hq, gh }); }
          catch (error) { return { detail: String((error as Error).message) }; }
        },
      });
      const relayPolicy = { ...RELAY_OFF, enabled: true };
      const audit: RelayAuditRow[] = [];
      const handler = makeBrainRelayHandler({ policy: () => relayPolicy, admission: new RelayAdmission(relayPolicy), token: () => 'relay-only', tailnetPeer: () => '100.64.0.7', refOf: () => null, provider: () => { throw Error('unexpected provider'); }, endSession: () => 0, record: row => audit.push(row), shipMission });
      const response = await handler.handle(new Request('http://hq.invalid/v1/brain/relay/ship-mission', {
        method: 'POST', headers: { authorization: 'Bearer relay-only' },
        body: JSON.stringify({ capsule: 'worker-one', host: 'worker-one', goalId, branch, expectedHead: head, repo: safeWorker, title: 'Finished', body: 'Evidence', missionCheck: false }),
      }));
      const result = await response.json() as { error?: { code?: string; detail?: string } };
      assert.equal(response.status, 502, `refused shipment remains failed: ${response.status} ${JSON.stringify(result)}`);
      assert.equal(result.error?.code, 'shipment-worker-failed');
      assert.match(result.error?.detail ?? '', /error TS2322/, `the required worker check still runs: ${JSON.stringify(result)}`);
      assert.deepEqual(audit.map(row => [row.outcome, row.code]), [['error', 'shipment-worker-failed']], 'no part of this attempt is reported shipped');
      assert.equal(git(root, '--git-dir', remote, 'for-each-ref', '--format=%(refname)', 'refs/heads'), 'refs/heads/main', 'no branch is published');
      assert.equal(created, 0, 'no pull request is created');
      ctx.recorder.event('refused-shipment', { status: response.status, audit: audit.map(row => row.code) });
      return { ok: true };
    } finally { process.env.PATH = previousPath; rmSync(alias, { recursive: true, force: true }); }
  },
}];
