import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { createHqMailStreamServer, HQ_MAIL_STREAM_PATH, readHqMailStreamHeartbeats } from '../../../kit/remote-hand/hq-mail-stream.js';
import { liveHqMailPolicy } from '../../../kit/remote-hand/hq-mail-policy.js';
import { startInboxHeartbeat } from '../../../loops/inbox-liveness.js';
import { buildHandPool, pickPoolHand } from '../../../seat/hand-pool.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HAND-STREAM-AS-HEARTBEAT',
  title: 'HQ mail stream presence reaches the hand pool and ends on disconnect',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'hand-stream-presence');
    const seat = 'TC-H-1';
    const failing = 'TC-H-2';
    const fixture = parse(readFileSync(
      new URL('../../worlds/packs/supervisors/HAND-STREAM-AS-HEARTBEAT.yaml', import.meta.url), 'utf8',
    )).fixture as { now: string; localIntervalMs: number };
    let now = Date.parse(fixture.now);
    let keepalive: (() => void) | undefined;
    const policy = liveHqMailPolicy();
    const server = createHqMailStreamServer({
      read: (id) => {
        if (id === failing) throw new Error('ledger unavailable');
        return { seat: id, messages: [] };
      },
      watchBell: () => () => {},
      policy: () => policy,
      presence: { root, now: () => now, authorize: (id) => id === seat || id === failing },
      schedule: {
        set: () => null, clear: () => {},
        every: (fn) => { keepalive = fn; return fn; }, cancel: () => {},
      },
    });
    const connect = (id: string) => {
      const url = new URL(HQ_MAIL_STREAM_PATH, 'http://localhost');
      url.searchParams.set('seat', id);
      return server.handle(new Request(url));
    };
    const presence = () => readHqMailStreamHeartbeats(root, now);
    const pool = () => buildHandPool({
      now, seats: new Set([seat]), cells: [], history: [], panes: new Map(), streamHeartbeats: presence(),
      ladder: { hq: 'OP', depthOf: () => 3, parentOf: () => 'TC' },
    });

    assert.equal(presence().size, 0);
    const unknown = connect('');
    assert.equal(unknown.status, 400);
    assert.match(await unknown.text(), /seat required/);
    const refused = connect('TC-H-3');
    assert.equal(refused.status, 403);
    assert.match(await refused.text(), /seat not authorized/);
    const unanswered = connect(failing).body!.getReader();
    const errorFrame = await unanswered.read();
    assert.match(new TextDecoder().decode(errorFrame.value), /ledger unavailable/);
    await unanswered.cancel();
    assert.equal(presence().size, 0);
    ctx.recorder.event('edge-refusals', { missingSeat: 400, unauthorizedSeat: 403, unreadableLedger: 0 });

    const stream = connect(seat).body!.getReader();
    try {
      const inbox = await stream.read();
      assert.match(new TextDecoder().decode(inbox.value), /event: inbox/);
      await server.presenceWritten();
      assert.equal(pool()[0]?.heartbeatAt, now);
      assert.equal(pickPoolHand(pool(), 'TC'), undefined);
      now += policy.keepaliveMs;
      keepalive!();
      const ping = await stream.read();
      assert.equal(new TextDecoder().decode(ping.value), ': ka\n\n');
      await server.presenceWritten();
      assert.equal(pool()[0]?.heartbeatAt, now);
      now += policy.silenceMs;
      assert.equal(pool()[0]?.heartbeatAt, undefined);
      keepalive!();
      await server.presenceWritten();
      assert.equal(pool()[0]?.heartbeatAt, now);
    } finally { await stream.cancel(); }
    await server.presenceWritten();
    assert.equal(pool()[0]?.heartbeatAt, undefined);

    let cadence: number | undefined;
    const local = startInboxHeartbeat(root, { pid: process.pid, host: 'synthetic', sessionId: seat }, {
      write: () => {}, schedule: (_tick, ms) => { cadence = ms; return 0 as unknown as ReturnType<typeof setInterval>; },
      cancel: () => {},
    });
    local.stop();
    assert.equal(cadence, fixture.localIntervalMs);
    ctx.recorder.event('stream-heartbeat', { seat, keepaliveMs: policy.keepaliveMs, localIntervalMs: cadence, closed: true });
    return { ok: true };
  },
}];
