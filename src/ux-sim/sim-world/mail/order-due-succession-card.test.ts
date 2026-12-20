import { expect, spyOn, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { parse } from 'yaml';
import { PACKAGE_ROOT } from '../../../kit/mail-route/system-senders.js';
import { createBody, liveDeps } from '../../../loop-agent/bodies/silence-watch.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { graphBodyTick, readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { MsgStore } from '../../../msg/msg-store.js';

test('ORDER-DUE-SUCCESSION-CARD through the live silence-watch graph', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'order-due-'));
  try {
    const result = await runSimWorlds({
      worldId: 'mail', only: 'ORDER-DUE-SUCCESSION-CARD', stateRoot, runId: 'order-due',
      engine: 'graph', seed: 1, expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios, JSON.stringify(result.scenarios)).toMatchObject([{ verdict: 'pass' }]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});

for (const fault of ['failed', 'held'] as const) {
  test(`succession retries a ${fault} post on the first recovered graph tick`, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'order-retry-'));
    const path = join(stateRoot, 'messages.db');
    const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 0, minute));
    const store = new MsgStore(path, { now: () => at(0) });
    try {
      const graph = 'silence-watch-agent';
      const { card } = readGraphBody(graph);
      const ladder = { parentOf: () => 'TC' };
      const body = createBody({ card, stateRoot }, {
        ...liveDeps(stateRoot, card.address, path, ladder),
        readers: () => new Map(), stalled: () => [], releasePhase: () => null, mainRed: () => null,
        post: () => null, ring: () => false,
      });
      const ports = { memory: fileAgentMemory(stateRoot, card.id, card.supervisor), post: () => null, beat: () => {} };
      const tick = async (minute: number) => (await graphBodyTick(graph, { stateRoot, body, ports, now: at(minute) })).report.due_cards;
      const policy = parse(readFileSync(join(PACKAGE_ROOT, 'graphs/policies/order-receipt.yaml'), 'utf8'));
      const request = (name: string) => store.post({
        from: 'OP', to: 'TRAIN-MANAGER', body: name, intent: 'request', kind: 'request',
        needsAck: true, deadlineAt: at(60).toISOString(), refs: [policy.act_ref_prefixes[0] + name],
      }).id;
      const pending = request('pending');
      const ledger = () => store.db.query('SELECT message_id, alert_id FROM msg_sla_alerts ORDER BY message_id').all();
      const original = MsgStore.prototype.post;
      let attempts = 0;
      const ticks = fault === 'failed' ? 3 : 1;
      const counts = [];
      const spy = spyOn(MsgStore.prototype, 'post').mockImplementation(function (this: MsgStore, input, options) {
        if (input.from !== 'MSG-SLA') return original.call(this, input, options);
        attempts++;
        if (fault === 'failed') throw new Error('delivery unavailable');
        return { ...input, id: 0, createdAt: at(61).toISOString() };
      });
      try {
        for (let i = 1; i <= ticks; i++) counts.push(await tick(60 + i));
      } finally { spy.mockRestore(); }
      const during = ledger();
      const expected = fault === 'failed' ? [pending, request('new')] : [pending];
      const recovered = await tick(61 + ticks);
      expect({ counts, during, attempts, recovered }).toEqual({
        counts: Array(ticks).fill(0), during: [], attempts: ticks, recovered: expected.length,
      });
      expect(await tick(62 + ticks)).toBe(0);
      expect(ledger()).toEqual(expected.map(message_id => ({ message_id, alert_id: expect.any(Number) })));
      expect(store.db.query('SELECT id FROM msg_messages WHERE sender = ?').all('MSG-SLA')).toHaveLength(expected.length);
    } finally {
      store.close();
      rmSync(stateRoot, { recursive: true, force: true });
    }
  });
}
