import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsgStore } from '../../../msg/msg-store.js';
import { liveIncidentIo, postIncidentMail } from '../../../kit/incident/live.js';
import { readIntake } from '../../../kit/cos-capacity/live.js';
import { runCapacitySupervisor } from '../../../kit/cos-capacity/supervisor.js';

test('ownerless incident handling preserves the delivery and deadline contract', () => {
  const root = mkdtempSync(join(tmpdir(), 'ownerless-61379-'));
  let now = Date.parse('2026-12-28T10:00:00.000Z');
  const store = new MsgStore(join(root, 'msg', 'messages.db'), { now: () => new Date(now) });
  try {
    const io = liveIncidentIo(root, (key, to, body, meta) => postIncidentMail(store, { key, from: 'WATCH', to, body, meta }), { now: () => new Date(now) });
    expect(io?.notify).toBeDefined();
    io!.notify!({ kind: 'mail', to: 'OP', role: 'owner', key: 'unmapped:61379', body: 'Needs an owner', dedupeKey: 'incident-61379', mailKind: 'request', actionRequired: true, threadRef: 'incident:unmapped:61379' });
    const rows = readIntake(root);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.owner).toBe('ORG-SENSOR');
    expect(rows[0]?.reason).toBe('ownerless');
    const due = rows[0]?.due;
    expect(typeof due).toBe('number');
    const mail = store.list('ORG-SENSOR')[0];
    expect(mail).toBeDefined();
    expect(runCapacitySupervisor(root, 'verify', due! - 1).missing).toBe(0);
    expect(runCapacitySupervisor(root, 'verify', due!).missing).toBe(1);
    expect(runCapacitySupervisor(root, 'verify', due!).missing).toBe(1);
    now = due!;
    store.append({ from: 'ORG-SENSOR', to: 'WATCH', kind: 'reply', body: 'unknown', replyTo: mail!.id });
    expect(runCapacitySupervisor(root, 'verify', due!).missing).toBe(1);
    store.append({ from: 'ORG-SENSOR', to: 'WATCH', kind: 'reply', body: 'handled', replyTo: mail!.id, result: { state: 'done' } });
    expect(runCapacitySupervisor(root, 'verify', due!).missing).toBe(0);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
