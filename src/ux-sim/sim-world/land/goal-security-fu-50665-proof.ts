// #51060 fixed forward a documented #50665 gap: do not install a relay key on a reclaimed or returned spot.
// The original scored finding was not available in this checkout; this scene does not claim to identify it.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { issueStaticLease, readStaticLeaseRecords, type StaticLeaseDeps } from '../../../secret/static-lease.js';
import { resRoot } from '../../../res-graphs/burst.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SECURITY-FU-50665-PROOF',
  title: 'A returned spot gets no relay key; an ordinary host still does',
  async run(ctx) {
    const seat = join(ctx.universeRoot, `seat-${ctx.seed}`);
    const config = join(ctx.universeRoot, `config-${ctx.seed}`);
    const fleetDir = join(resRoot(seat), 'spot-workers');
    mkdirSync(fleetDir, { recursive: true });
    mkdirSync(config, { recursive: true });
    const before = process.env.ELANOUS_SEAT_STATE;
    process.env.ELANOUS_SEAT_STATE = seat;
    const writes: { op: string; value?: string }[] = [];
    const deps: StaticLeaseDeps = {
      configDir: () => config, retiredHost: () => false, log() {},
      policy: () => ({ allowedHosts: ['ordinary', 'rented'] }),
      spotKey: () => ({ backends: ['agy'], ttlMs: 3600000 }),
      readSourceValue: async () => 'synthetic-shared-value',
      tailnetStatus: () => ({ BackendState: 'Running', Peer: {
        rented: { HostName: 'rented', DNSName: 'rented.sim.invalid.', TailscaleIPs: ['100.64.0.1'], Online: true },
        ordinary: { HostName: 'ordinary', DNSName: 'ordinary.sim.invalid.', TailscaleIPs: ['100.64.0.2'], Online: true },
      } }),
      ssh: (_dest, _script, stdin) => { writes.push(JSON.parse(stdin)); return { status: 0 }; },
    };
    const put = (extra: object) => writeFileSync(join(fleetDir, 'fleet.json'), JSON.stringify({ workers: [{ host: 'rented', market: 'spot', state: 'ready', ...extra }] }));
    try {
      put({ notice: { noticeAt: '2026-12-22T09:00:00Z' } });
      const noticed = await issueStaticLease({ id: 'brain-relay', to: 'rented' }, deps);
      put({ endedAt: '2026-12-22T09:00:00Z' });
      const returned = await issueStaticLease({ id: 'brain-relay', to: 'rented' }, deps);
      const blockedWrites = writes.length;
      put({});
      const active = await issueStaticLease({ id: 'brain-relay', to: 'rented' }, deps);
      const ownValue = writes.at(-1)?.value;
      const records = readStaticLeaseRecords(config);
      const ordinary = await issueStaticLease({ id: 'brain-relay', to: 'ordinary' }, deps);
      const result = {
        noticed: !noticed.ok && noticed.reason === 'spot-host',
        returned: !returned.ok && returned.reason === 'spot-host',
        blockedWrites: blockedWrites === 0,
        active: active.ok && !!ownValue?.startsWith('esk_') && ownValue !== 'synthetic-shared-value',
        ledgerSafe: !!ownValue && !JSON.stringify(records).includes(ownValue),
        ordinary: ordinary.ok && writes.at(-1)?.value === 'synthetic-shared-value',
      };
      ctx.recorder.event('spot-lease-checks', result);
      return Object.values(result).every(Boolean) ? { ok: true } : { ok: false, reason: 'spot lease review checks failed', diff: JSON.stringify(result) };
    } finally {
      if (before === undefined) delete process.env.ELANOUS_SEAT_STATE; else process.env.ELANOUS_SEAT_STATE = before;
    }
  },
}];
