import { createRelayTrafficMeter } from '../../../relay/relay-server.js';
import { enforceOverCapSocketGate, OverCapTransportGuard } from '../../../relay/over-cap-transport-guard.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APP-TRAFFIC-CAP-TRANSPORT-FU',
  title: 'Traffic-cap refusals trigger a bounded transport cooldown',
  async run(ctx) {
    let now = 0;
    const meter = createRelayTrafficMeter({ free: { memberBytesPerMinute: 10, connectionBytesPerMinute: 10 } }, () => now);
    const guard = new OverCapTransportGuard({ dropThreshold: 2, windowMs: 1000, cooldownMs: 2000, maxTrackedKeys: 4 });
    const key = 'app:example';
    let destroyed = 0;
    const socket = { destroy() { destroyed++; } };
    const events: Record<string, unknown> = {};
    events.atCap = meter.charge('member', 'conn', 10);
    // Model the relay's over-cap 429 hook only when the traffic meter refuses.
    const overCap = () => {
      const result = meter.charge('member', 'conn', 1);
      if (result === 'limited') guard.recordOverCap429(key, now);
      return result;
    };
    events.first429 = overCap();
    events.beforeThreshold = enforceOverCapSocketGate(guard, key, socket, now).blocked;
    events.second429 = overCap();
    events.otherApp = enforceOverCapSocketGate(guard, 'app:other', socket, now).blocked;
    events.blocked = enforceOverCapSocketGate(guard, key, socket, now).blocked;
    events.destroyed = destroyed;
    now = 1999;
    events.beforeExpiry = guard.checkTransportDrop(key, now).blocked;
    now = 2000;
    events.atExpiry = guard.checkTransportDrop(key, now).blocked;
    now = 60000;
    events.nextMinute = meter.charge('member', 'conn', 10);
    const expected = { atCap: 'allowed', first429: 'limited', beforeThreshold: false, second429: 'limited', otherApp: false, blocked: true, destroyed: 1, beforeExpiry: true, atExpiry: false, nextMinute: 'allowed' };
    ctx.recorder.event('relay.traffic-cap-transport', { scenario: ctx.scenarioId, events, expected });
    return JSON.stringify(events) === JSON.stringify(expected) ? { ok: true }
      : simWorldFailure('Traffic cap or transport boundary differed', JSON.stringify({ events, expected }));
  },
}];
