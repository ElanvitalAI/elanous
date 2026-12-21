import { expect, test } from 'bun:test';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { admittedWorkers } from '../fleet/admitted-workers.js';
import { basePorts, goalRow } from '../fleet/fleet-place-spot-eligible-first.js';
import { liveShipToHq, loadFleetConductorPolicy, nodeHarvest, nodePlace, readLedger,
  type ConductorDeps } from '../../../kit/fleet-conductor/graph-nodes.js';
import { fetchFleetSource } from '../../../kit/compute-grant/spot-fleet.js';
import { gatewayInput } from '../../../kit/fleet-conductor/spot-repair.js';
import { harvestGateway } from '../../../kit/fleet-conductor/spot-harvest.js';
import { gitText, bundleHash, type SpotResult } from '../../../kit/compute-grant/spot-hq.js';
import { loadGrantPolicy, sha256 } from '../../../kit/compute-grant/policy.js';
import { pullPolicy, spotJobs } from '../../../kit/compute-grant/spot-jobs.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { expectSpot } from '../../../kit/compute-grant/spot.js';

// Process lifecycle (setsid, double-fork, sync-busy, reaper, Windows, inherited-fd) is outside this envelope contract.
for (const outcome of ['publish', 'moved', 'receipt', 'fork', 'foreign']) {
  test('supervisors/GOAL-SPOT-GW-REPAIR-ENVELOPE-PROOF · ' + outcome, async () => {
    const root = mkdtempSync(join(tmpdir(), 'repair-scene-'));
    const store = new GrantStore(':memory:');
    try {
      const dir = join(root, 'loop-agents', 'fleet-conductor'), origin = join(root, 'forge');
      const policy = loadFleetConductorPolicy(), { remote, base } = policy.ship;
      const git = (...args: string[]) => gitText(root, args);
      const pr = 42, id = 'LAND-REPAIR-' + pr, host = 'worker';
      const branch = outcome === 'foreign' ? 'other/topic' : 'fleet/topic';
      const commit = (change: string, repo = root) => {
        const git = (...args: string[]) => gitText(repo, args);
        writeFileSync(join(repo, 'input'), change);
        git('add', 'input');
        git('-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-m', change);
        return git('rev-parse', 'HEAD');
      };
      git('init', '-b', base);
      const main = commit('main');
      git('init', '--bare', origin);
      git('remote', 'add', remote, origin);
      git('push', remote, base);
      git('switch', '-c', branch);
      const head = commit('broken');
      git('push', remote, branch);
      const grant = loadGrantPolicy(), p = grant.spot!, now = Date.now();
      const jobs = spotJobs(store.db, pullPolicy(p), () => now);
      const instanceId = 'i-' + '1'.repeat(8), token = 'est_' + sha256(instanceId);
      expectSpot(store.db, p, { instanceId, pool: 'sim', region: Object.keys(p.certificates)[0]!,
        accountId: '1'.repeat(12), roles: ['hand'] }, now);
      store.db.run('UPDATE expected_cells SET token_sha256=?,expires=?,document=? WHERE instance=?',
        [sha256(token), now + p.ttl, sha256(instanceId), instanceId]);
      const relay = makeGrantRelay({ store, policy: () => grant, adapters: {}, keyFor: async () => null,
        peer: () => 'sim', record: () => {}, now: () => now });
      const call = (action: string, body?: object) => relay.handle(new Request('https://relay.invalid/v1/spot/' + action, {
        headers: { authorization: 'Bearer ' + token }, method: body ? 'POST' : 'GET', body: JSON.stringify(body) }));
      const worker = join(root, 'worker'), source = join(root, 'source.bundle');
      let lane = '';
      const file = join(root, 'result.bundle');
      const d: ConductorDeps = { dir, policy, now: new Date(now), runId: 'sim', ports: basePorts({
        hosts: admittedWorkers([host]), gateway: () => true, preemptible: () => true,
        hqLaneText: () => lane,
        prView: () => ({ state: 'OPEN', isDraft: true, title: 'Sim', branch, head, isCrossRepository: outcome === 'fork' }),
        launch(h, batch, goals) {
          const job = gatewayInput(root, policy, batch, h, instanceId, goals[0]!, undefined);
          const refs = [job.main, job.input.head].map(sha => {
            const ref = 'refs/spot/' + batch + '/' + sha;
            git('update-ref', ref, sha);
            return ref;
          });
          git('bundle', 'create', source, ...refs);
          const envelope = { ...job.input, main: job.main, deadline: now + p.ttl, sha256: sha256('source'),
            policyHash: sha256('policy'), bundle_url: 'https://storage.invalid/source', version: 'sim' };
          jobs.admin('enqueue', envelope);
          return { ok: true, detail: 'queued' };
        },
        readBatch: (h, batch) => harvestGateway(root, batch, h, {
          result: key => jobs.admin('result', { id: key }) as SpotResult,
          download: (_, dest) => copyFileSync(file, dest),
        }),
        shipToHq: input => liveShipToHq(input, policy, root, () => { throw Error('Unexpected PR creation'); }),
      }) };
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ batches: {}, pregates: {},
        goals: { [id]: goalRow(id, 'land-repair', 0) } }));
      nodePlace(d);
      if (outcome === 'fork' || outcome === 'foreign') {
        expect(Object.keys(readLedger(d).batches)).toHaveLength(0);
        expect(readLedger(d).goals[id]?.status).toBe('verified');
        return;
      }
      expect(Object.keys(readLedger(d).batches)).toHaveLength(1);
      const lease = await (await call('lease')).json() as { id: string; main: string; head: string; lease: string; steps: object[]; brainToken: string };
      expect(lease).toMatchObject({ kind: 'land-repair', head, ref: 'refs/heads/' + branch });
      expect(head).not.toBe(main);
      expect(lease.brainToken).toStartWith('ebt_');
      expect(lease.steps[0]).toMatchObject({ id, files: ['input'] });
      expect(lease.steps[0]).not.toHaveProperty('pr');
      git('init', worker);
      fetchFleetSource(worker, source, lease);
      const work = (...args: string[]) => gitText(worker, args);
      expect(work('rev-parse', 'origin/main')).toBe(main);
      expect(work('rev-parse', 'refs/spot/base')).toBe(head);
      expect(work('remote')).toBe('');
      work('switch', '-c', 'spot-result', lease.head);
      const tip = commit('fixed', worker);
      work('bundle', 'create', file, 'refs/heads/spot-result', '^' + head);
      const result = { id: lease.id, lease: lease.lease, receipt: { id, head: tip } };
      expect((await call('result', result)).status).toBe(409);
      expect((await call('result', { ...result, artifact: { sha256: bundleHash(file) } })).ok).toBe(true);
      let expected = head;
      if (outcome === 'receipt') lane = pr + '| head=' + head + ' receipt=green';
      if (outcome === 'moved') {
        git('switch', branch);
        expected = commit('owner update');
        git('push', remote, branch);
      }
      nodeHarvest(d);
      const ledger = readLedger(d);
      expect(gitText(origin, ['rev-parse', 'refs/heads/' + branch])).toBe(outcome === 'publish' ? tip : expected);
      expect(gitText(origin, ['rev-parse', 'refs/heads/' + base])).toBe(main);
      if (outcome === 'publish') {
        expect(ledger.pregates[pr]?.state).toBe('queued');
        expect(ledger.batches[lease.id]?.produced?.[id]).toBe('head:' + pr + ':' + tip);
      } else expect(ledger.goals[id]?.ship?.why).toContain('head-moved');
    } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
  });
}
