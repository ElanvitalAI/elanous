import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { gateDeskScaleWith } from '../../loop-agent/v3/kind-runners.js';
import { defaultMsgStorePath, openMsgStore } from '../../msg/msg-store.js';
import { liveDeskStore } from './live.js';
import { gateDeskMailboxScene } from '../../ux-sim/sim-world/supervisors/gate-desk-mailbox-read.js';

test('gate-desk tick acknowledges its mail, queues one job per PR/head and replies once per request', async () => {
  const { first, second, requestIds, params } = await gateDeskMailboxScene();
  const expected = { unread: [], jobs: [params], replies: requestIds };
  expect(first).toEqual(expected);
  expect(second).toEqual(expected);
});

test('an ack failure preserves the reply and retry acknowledges without resubmitting a removed job', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'gate-desk-mailbox-retry-'));
  const store = openMsgStore(defaultMsgStorePath(stateRoot));
  try {
    const body = `pregate PR #123 head ${'b'.repeat(40)}`;
    const request = store.post({ from: 'TC', to: 'GATE-DESK', kind: 'request', body });
    const jobs = liveDeskStore(stateRoot);
    const replies = () => store.list('TC').filter(m => m.replyTo === request.id);
    const runTick = gateDeskScaleWith({ boundary: { room: () => [], laneCap: () => null, launch: () => null } });
    const tick = () => runTick({ stateRoot });
    store.db.exec(`CREATE TRIGGER fail_ack BEFORE INSERT ON msg_message_acks
      BEGIN SELECT RAISE(ABORT, 'injected ack failure'); END`);

    const failed = await tick();
    expect(failed.summary).toMatchObject({ inbox: { failed: [{ id: request.id, error: 'injected ack failure' }] } });
    expect(store.list('GATE-DESK').map(m => m.id)).toEqual([request.id]);
    expect(replies()).toHaveLength(1);
    expect(jobs.list()).toHaveLength(1);

    jobs.remove(jobs.list()[0]!.key);
    store.db.exec('DROP TRIGGER fail_ack');
    await tick();
    expect(store.list('GATE-DESK')).toEqual([]);
    expect(replies()).toHaveLength(1);
    expect(jobs.list()).toEqual([]);
  } finally {
    store.close();
    rmSync(stateRoot, { recursive: true, force: true });
  }
});

test('mailbox scenarios separately cover TC and DESK-REQUESTER', async () => {
  const { simWorldScenarios } = await import('../../ux-sim/sim-world/supervisors/gate-desk-mailbox-read.js');
  expect(simWorldScenarios.map(s => s.id)).toEqual(['GATE-DESK-MAILBOX-READ', 'GATE-DESK-MAILBOX-READ-INDEPENDENT']);
});
