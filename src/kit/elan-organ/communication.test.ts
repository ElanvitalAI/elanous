import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openOrganCommunication, type OrganMessage } from './communication.js';
import { readOrganEvents } from './store.js';

test('a waking Elan accepts a retransmitted envelope once and records its acknowledgement', () => {
  const root = mkdtempSync(join(tmpdir(), 'organ-communication-'));
  const message: OrganMessage = {
    v: 1, organ: 'organ', gen: 1, seq: 1, at: '2026-12-04T00:00:00.000Z',
    type: 'comm.sent', from: 'sender', to: 'receiver', idem: 'organ:1:sender:1',
    verb: 'ask', body: { text: 'Check status' },
  };
  try {
    const sender = openOrganCommunication(root, message.organ, message.gen);
    sender.send(message);
    const replacement = openOrganCommunication(root, message.organ, message.gen);
    replacement.send(message);
    expect(replacement.pending('other')).toEqual([]);
    expect(replacement.receive('other', message.idem, message.at)).toBeUndefined();
    expect(replacement.pending(message.to)).toEqual([message]);
    expect(replacement.receive(message.to, message.idem, message.at)).toEqual(message);
    expect(replacement.receive(message.to, message.idem, message.at)).toBeUndefined();
    expect(replacement.pending(message.to)).toEqual([]);
    const rows = readOrganEvents(root, message.organ, message.gen);
    expect(rows).toEqual([message, expect.objectContaining({
      type: 'ack', ack: message.idem, from: message.to, to: message.from,
    })]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
