import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { createElanRemoteOutbox, type ElanRemoteEnvelope } from '../../../loop-agent/v5/remote-outbox.js';

test('a disconnected Elan displays pending writes and resends the same ids after restart', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'elan-outbox-'));
  const attempts: ElanRemoteEnvelope[] = [];
  let connected = false;
  const options = {
    directory,
    async send(envelope: ElanRemoteEnvelope) {
      attempts.push(envelope);
      if (!connected) throw new Error('synthetic disconnect');
    },
  };
  try {
    const remote = createElanRemoteOutbox(options);
    remote.enqueue({ kind: 'signal', signal: {
      seq: 1, at: new Date(0).toISOString(), kind: 'state.health', elan: 'worker', template: 'demo',
      body: 'synthetic signal', owner: null, subscribers: [], held: true, to: 'nexus',
    } });
    remote.enqueue({ kind: 'remember', key: 'episode', text: 'synthetic memory', forgetAfterD: 1, address: {
      template: 'demo', area: 'area', instance: 'worker',
    } });
    await expect(remote.flush()).rejects.toThrow('synthetic disconnect');
    expect(remote.status()).toEqual({ pending: 2, display: 'Nexus delivery pending (2)' });
    expect(attempts).toHaveLength(1);

    const restarted = createElanRemoteOutbox(options);
    expect(restarted.status()).toEqual(remote.status());
    connected = true;
    await restarted.flush();
    expect(attempts[1]).toEqual(attempts[0]);
    expect(attempts.slice(1).map(entry => entry.mutation.kind)).toEqual(['signal', 'remember']);
    expect(restarted.status()).toEqual({ pending: 0, display: null });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('ELAN-SIGNAL-REMOTE done-when is green on two seeds', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'simkit-elan-remote-'));
  try {
    const result = await runSimKit({
      ref: 'elan/elan-signal-remote', seeds: [1, 2], isolate: 'inline', parent,
      // This scene injects its transport and never binds a port.
      isolationDeps: { lockParent: parent, portFree: async () => true },
      publish: () => null, sourceHead: null,
    });
    if (result.graphStatus !== 'done') throw new Error(JSON.stringify(result.receipt));
    expect(result.receipt.scenes).toEqual(['ELAN-SIGNAL-REMOTE']);
    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.totals).toMatchObject({ runs: 2, pass: 2, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 120_000);
