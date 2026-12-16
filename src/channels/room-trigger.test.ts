import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { triggerEventLedgerPath } from '../loops/trigger-events.js';
import { createNexusRoomsApi } from '../rooms/rooms-nexus.js';
import { runSimKit } from '../ux-sim/simkit/run.js';

test('Rooms records a posted message in the trigger registry', async () => {
  const root = mkdtempSync(join(tmpdir(), 'room-trigger-'));
  try {
    const deps = {
      dir: root, triggerEventLedger: triggerEventLedgerPath(root),
      isOwner: () => true, decisions: { list: () => [], decide: () => { throw new Error('unexpected decision'); } },
    };
    const api = createNexusRoomsApi(deps);
    const post = async (path: string, body: unknown) => {
      const res = await api.handle(new Request(new URL(path, 'http://localhost'), {
        method: 'POST', body: JSON.stringify(body),
      }));
      expect(res?.status).toBe(200);
      return res!.json();
    };
    const { room } = await post('/v1/rooms', { space: 'personal:owner', title: 'Trigger test' });
    const { message } = await post(`/v1/rooms/${room.id}/messages`, { body: 'Run the graph' });
    const rows = readFileSync(deps.triggerEventLedger, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(rows).toEqual([expect.objectContaining({
      topic: 'surface.room.message', roomId: room.id, messageId: message.id, threadId: message.id,
    })]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

for (const ref of ['ops/ROOM-EVENT-TRIGGER-ROW', 'ops/BUILD-SIM-DEVICE']) {
  test(`${ref} passes on both engines`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'room-trigger-scene-'));
    try {
      const { receipt } = await runSimKit({
        ref, seeds: [1, 2, 3], engine: 'both', isolate: 'inline', parent: root,
        // These scenes don't open sockets, and the test runner may prohibit bind.
        isolationDeps: { lockParent: root, portFree: async () => true },
      });
      if (receipt.verdict !== 'green') throw new Error(receipt.why.join('\n'));
      expect(receipt.totals.runs).toBe(3);
      expect(receipt.totals.pass).toBe(receipt.totals.runs);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);
}
