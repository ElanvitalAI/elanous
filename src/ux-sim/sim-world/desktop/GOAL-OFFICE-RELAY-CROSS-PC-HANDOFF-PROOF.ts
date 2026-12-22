import assert from 'node:assert/strict';
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { GrantFiles } from '../../../kit/compute-grant/files.js';
import { createOfficeRelayJobEntry, handoffCard, type Handoff, type OfficeRelayPort } from '../../../office-job/relay.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GOAL-OFFICE-RELAY-CROSS-PC-HANDOFF-PROOF', title: 'Verified relay artifact starts the receiving unit once', mode: 'happy' },
  { id: 'OFFICE-RELAY-HASH-MISMATCH', title: 'L2: corrupt relay bytes produce a red row without starting the receiver', mode: 'corrupt' },
  { id: 'OFFICE-RELAY-OFFLINE-TTL', title: 'L2: offline receiver parks with an expiry card, then expires without dispatch', mode: 'offline' },
].map(({ id, title, mode }) => ({ id, title, async run(ctx) {
  const db = new Database(join(ctx.universeRoot, `${id}.sqlite`));
  const bytes = new TextEncoder().encode('synthetic spreadsheet artifact');
  const job: Handoff = { id: 'handoff_fixture', source: 'producer_fixture', target: 'receiver_fixture',
    artifact: 'run_fixture1', sha256: createHash('sha256').update(bytes).digest('hex'), unit: 'approval_fixture' };
  let clock = 0, starts = 0, receives = 0;
  let consumed: Uint8Array | undefined;
  const files = new GrantFiles(db, join(ctx.universeRoot, 'relay-files'), () => ({
    keep: { fixture: 'artifact' }, maxBytes: 1024, timeoutMs: 1000, retainDays: 1,
  }), { now: () => clock });
  try {
    await files.keep({ grant: 'grant_fixture1', seat: 'seat_fixture1', run: job.artifact, job: 'fixture',
      output: { artifact: bytes, format: 'bin' }, base: 'https://relay.invalid' }, () => {});
    assert.equal(files.row(job.artifact)?.sha256, job.sha256);
    const port: OfficeRelayPort = {
      async receive(request) {
        receives++;
        assert.equal(request.target, job.target);
        if (mode === 'offline') return { kind: 'offline' };
        // W77's authorized receiving-worker boundary; real grant store, synthetic worker connectivity.
        const response = files.serve(request.artifact, 'seat_fixture1');
        assert.equal(response.status, 200);
        const delivered = new Uint8Array(await response.arrayBuffer());
        if (mode === 'corrupt') delivered[0] = delivered[0]! ^ 1;
        return { kind: 'artifact', bytes: delivered };
      },
      async startUnit(request, verified) {
        starts++;
        assert.equal(request.target, job.target);
        consumed = verified;
        return 'started';
      },
    };
    const entry = createOfficeRelayJobEntry(db, port, () => clock);
    const queued = entry.enqueue(job);
    const result = await entry.run(job.id);
    if (mode === 'happy') {
      assert.equal(result.state, 'started');
      assert.deepEqual(consumed, bytes);
      await entry.run(job.id);
      assert.equal(starts, 1);
      assert.equal(handoffCard(result).color, 'green');
    } else if (mode === 'corrupt') {
      assert.equal(result.state, 'hash-mismatch');
      assert.equal(handoffCard(result).color, 'red');
      assert.equal(starts, 0);
    } else {
      assert.equal(result.state, 'parked');
      assert.deepEqual(handoffCard(result), { id: job.id, state: 'parked', expires: queued.expires, color: 'amber' });
      // Recreate the job entry to prove parking survives beyond one in-memory runner.
      const resumed = createOfficeRelayJobEntry(db, port, () => clock);
      clock = queued.expires;
      assert.equal(resumed.enqueue(job).expires, queued.expires);
      assert.equal((await resumed.run(job.id)).state, 'expired');
      assert.equal(starts, 0);
    }
    assert.equal(receives, 1);
    ctx.recorder.event('office-relay.receipt', { state: entry.row(job.id)!.state, starts, receives });
    return { ok: true as const };
  } finally { db.close(); }
} }));
