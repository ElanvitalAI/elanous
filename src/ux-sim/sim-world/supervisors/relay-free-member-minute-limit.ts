// Partial evidence: a persisted connection cap remains in force across relay meters.
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { createRelayTrafficLedger } from '../../../relay/relay-traffic-ledger.js';
import { createRelayTrafficMeter } from '../../../relay/relay-server.js';
import type { SimWorldScenario } from '../types.js';
import { checkLegacyHost } from './relay-limit-slows-not-cuts.js';
import { RelaySceneProcesses } from './relay-scene-processes.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELAY-FREE-MEMBER-MINUTE-LIMIT',
  title: 'Relay connection limit survives a restart',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'traffic-private');
    mkdirSync(root, { mode: 0o700 });
    const path = join(root, 'relay', 'traffic.sqlite');
    const config = { free: { memberBytesPerMinute: 10, connectionBytesPerMinute: 6 } };
    const now = () => 120_000;
    const firstStore = createRelayTrafficLedger(path, root);
    try {
      const first = createRelayTrafficMeter(config, now, firstStore);
      if (first.charge('member-a', 'connection-a', 4) !== 'allowed') return { ok: false, diff: 'first charge was not accepted' };
    } finally { firstStore.close(); }
    const secondStore = createRelayTrafficLedger(path, root);
    try {
      const second = createRelayTrafficMeter(config, now, secondStore);
      if (second.charge('member-a', 'connection-a', 3) !== 'limited') return { ok: false, diff: 'restarted connection exceeded its limit' };
      if (second.charge('member-a', 'connection-a', 2) !== 'allowed') return { ok: false, diff: 'remaining connection capacity was not accepted' };
      if (second.charge('member-a', 'connection-b', 4) !== 'allowed') return { ok: false, diff: 'second connection could not use member capacity' };
      if (second.charge('member-a', 'connection-c', 1) !== 'limited') return { ok: false, diff: 'connections exceeded shared member limit' };
      if (second.usage('member-a').ingressBytes !== 10) return { ok: false, diff: 'incorrect persisted member total' };
      const processes = new RelaySceneProcesses();
      try {
        const failure = await checkLegacyHost(processes, ctx.universeRoot, false, undefined, true);
        if (failure) return { ok: false, diff: failure };
      } finally { await processes.close(); }
      return { ok: true };
    } finally { secondStore.close(); }
  },
}];
