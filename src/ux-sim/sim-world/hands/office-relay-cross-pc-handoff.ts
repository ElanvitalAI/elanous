import assert from 'node:assert/strict';
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { GrantFiles } from '../../../kit/compute-grant/files.js';
import { createOfficeRelayJobEntry, handoffCard, type OfficeRelayPort } from '../../../office-job/relay.js';
import type { SimWorldScenario } from '../types.js';

// SHA-256 known-answer vector for the producer's three bytes.
const digest = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OFFICE-RELAY-CROSS-PC-HANDOFF',
  title: 'One verified grant artifact starts one unit on the authorized receiving PC',
  async run(ctx) {
    const db = new Database(join(ctx.universeRoot, 'owner.sqlite'));
    const other = new Database(join(ctx.universeRoot, 'other.sqlite'));
    let now = 0;
    const starts: string[][] = [];
    const files = new GrantFiles(db, join(ctx.universeRoot, 'grant'), () => ({
      keep: { fixture: 'artifact' }, maxBytes: 1024, timeoutMs: 1000, retainDays: 1,
    }), { now: () => now });
    try {
      await files.keep({ grant: 'grant_fixture1', seat: 'seat_fixture1', run: 'run_fixture1', job: 'fixture',
        output: { artifact: new TextEncoder().encode('abc'), format: 'bin' }, base: 'https://relay.invalid' }, () => {});
      assert.equal(files.row('run_fixture1')?.sha256, digest);
      const port: OfficeRelayPort = {
        async receive(job) {
          if (job.id === 'offline') return { kind: 'offline' };
          const response = files.serve(job.artifact, 'seat_fixture1');
          assert.equal(response.status, 200);
          const bytes = new Uint8Array(await response.arrayBuffer());
          if (job.id === 'corrupt') bytes[0] = 0;
          return { kind: 'artifact', bytes };
        },
        async startUnit(job, bytes) {
          starts.push([job.id, job.source, job.target, job.unit, createHash('sha256').update(bytes).digest('hex')]);
          return 'started';
        },
      };
      const entry = createOfficeRelayJobEntry(db, port, () => now);
      const manifest = { source: 'pc_a', target: 'pc_b', artifact: 'run_fixture1', unit: 'review', sha256: digest };
      entry.enqueue({ ...manifest, id: 'authorized' });
      assert.equal(files.serve('run_fixture1', 'seat_fixture2').status, 403);
      await assert.rejects(createOfficeRelayJobEntry(other, port).run('authorized'), /Unknown handoff/);

      entry.enqueue({ ...manifest, id: 'corrupt' });
      const rejected = await entry.run('corrupt');
      assert.equal(rejected.state, 'hash-mismatch');
      assert.equal(handoffCard(rejected).color, 'red');

      entry.enqueue({ ...manifest, id: 'offline' });
      const parked = handoffCard(await entry.run('offline'));
      assert.deepEqual(parked, { id: 'offline', state: 'parked', color: 'amber', expires: 300000 });

      assert.equal((await entry.run('authorized')).state, 'started');
      await entry.run('authorized');
      now = 300000;
      assert.equal((await entry.run('offline')).state, 'expired');
      assert.deepEqual(starts, [['authorized', 'pc_a', 'pc_b', 'review', digest]]);
      ctx.recorder.event('office-relay.receipt', { starts: starts.length, sha256: starts[0]![4],
        mismatch: rejected.state, parkedUntil: parked.expires });
      return { ok: true };
    } finally {
      other.close();
      db.close();
    }
  },
}];
