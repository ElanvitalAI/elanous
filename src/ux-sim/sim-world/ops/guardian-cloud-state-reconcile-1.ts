import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { CloudHostSnapshot } from '../../../fleet/cloud-host-inventory.js';
import { runGuardianVmStopTick } from '../../../kit/elan-organ/guardian-vm-stop.js';
import { liveCloudStates } from '../../../kit/res-organs/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUARDIAN-CLOUD-STATE-RECONCILE-1',
  title: 'Close draining aws3 leases only on confirmed provider absence',
  async run(ctx) {
    const tools = join(ctx.universeRoot, 'OP', 'tools');
    mkdirSync(tools, { recursive: true });
    writeFileSync(join(tools, 'cloud-vm.sh'), '#!/bin/sh\n[ "$1" = map ]\n', { mode: 0o755 });

    const measured: CloudHostSnapshot = {
      hosts: [],
      providers: [{ provider: 'aws', status: 'measured' }, { provider: 'gcp', status: 'measured' }],
    };
    function observe(census: () => CloudHostSnapshot) {
      const cloud = liveCloudStates(ctx.universeRoot, ['aws3'], 1000, census);
      const calls: string[] = [];
      const tick = runGuardianVmStopTick({
        leases: [{ id: 'L-aws3', host: 'aws3', state: 'draining', requester: 'res-ready-pool',
          requestedAt: '2026-12-03T02:00:00Z', ttlMin: 90 }],
        cloud, nowMs: Date.parse('2026-12-03T02:40:00Z'), drainStaleMin: 30,
      }, {
        stopVm(host) { calls.push('stop ' + host); return { ok: false, line: 'unexpected stop' }; },
        closeLease(lease) { calls.push('close ' + lease.id); return { ok: true, line: 'closed' }; },
        recordAction() {},
        recordReceipt() {},
      });
      return { state: cloud?.get('aws3') ?? null, calls, closed: tick.closedLeases };
    }

    const actual = {
      absent: observe(() => measured),
      failed: observe(() => { throw new Error('census failed'); }),
      unavailable: observe(() => ({ hosts: [], providers: [
        { provider: 'aws', status: 'unavailable' }, { provider: 'gcp', status: 'measured' },
      ] })),
      present: liveCloudStates(ctx.universeRoot, ['aws3'], 1000, () => ({
        ...measured, hosts: [{ provider: 'aws', id: 'i-123', name: 'aws3', state: 'running', protected: null }],
      }))?.get('aws3'),
    };
    const expected = {
      absent: { state: 'absent', calls: ['close L-aws3'], closed: ['L-aws3'] },
      failed: { state: null, calls: [], closed: [] },
      unavailable: { state: null, calls: [], closed: [] },
      present: 'running',
    };
    ctx.recorder.event('guardian-cloud-state', actual);
    return isDeepStrictEqual(actual, expected) ? { ok: true }
      : { ok: false, diff: `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}` };
  },
}];
