import { test, expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { createOfficeRelayJobEntry, loadRelayPolicy, type OfficeRelayPort } from './relay.js';

const bytes = new Uint8Array([1, 2, 3]);
const job = { id: 'fixture', source: 'source_fixture', target: 'target_fixture', artifact: 'artifact_fixture',
  sha256: createHash('sha256').update(bytes).digest('hex'), unit: 'unit_fixture' };

test('concurrent entries and replays dispatch once; conflicting identity is refused', async () => {
  const db = new Database(':memory:');
  let starts = 0;
  const port: OfficeRelayPort = { receive: async () => ({ kind: 'artifact', bytes }),
    startUnit: async () => { starts++; return 'started'; } };
  try {
    const a = createOfficeRelayJobEntry(db, port), b = createOfficeRelayJobEntry(db, port);
    a.enqueue(job);
    await Promise.all([a.run(job.id), b.run(job.id)]);
    await b.run(job.id);
    expect(starts).toBe(1);
    expect(() => b.enqueue({ ...job, target: 'other_fixture' })).toThrow('identity conflict');
  } finally { db.close(); }
});

test.each(['expired-during-receive', 'offline-recover', 'empty', 'oversized', 'uncertain-start', 'secure-desktop'])(
  '%s does not dispatch an unsafe or repeated unit', async mode => {
    const db = new Database(':memory:');
    let clock = 0, starts = 0, offline = mode === 'offline-recover';
    const port: OfficeRelayPort = {
      async receive() {
        if (offline) return { kind: 'offline' };
        if (mode === 'expired-during-receive') clock = loadRelayPolicy().parkTtlMs;
        return { kind: 'artifact', bytes: mode === 'empty' ? new Uint8Array() : mode === 'oversized'
          ? new Uint8Array(loadRelayPolicy().maxArtifactBytes + 1) : bytes };
      },
      async startUnit() {
        starts++;
        if (mode === 'uncertain-start') throw new Error('Synthetic lost acknowledgement');
        return mode === 'secure-desktop' ? 'needs-human' : 'started';
      },
    };
    try {
      const entry = createOfficeRelayJobEntry(db, port, () => clock);
      entry.enqueue(job);
      await entry.run(job.id);
      offline = false;
      const result = await entry.run(job.id);
      expect(result.state).toBe(mode === 'offline-recover' ? 'started' : mode === 'expired-during-receive' ? 'expired' : 'needs-human');
      expect(starts).toBe(['offline-recover', 'uncertain-start', 'secure-desktop'].includes(mode) ? 1 : 0);
    } finally { db.close(); }
  });
