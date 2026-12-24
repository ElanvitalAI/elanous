import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { deskHostSlots } from '../kit/gate-desk/host-slots.js';
import { KNOB, knobOf } from '../kit/resource-facts/cap-knobs.js';
import { resourceFacts } from '../kit/resource-facts/facts.js';
import type { HostFact } from '../kit/resource-facts/types.js';
import { writeHost } from '../resource-ledger/host-registry.js';
import { gateRemoteHostCap, MAX_HOST_CAP, resolveGateRemoteSettings } from '../self-implement/gate-remote.js';
import { loadSpotPolicy, spotOnboardSlotsCap } from './spot-workers.js';

describe('SPOT-HOSTCAP-FROM-POLICY', () => {
  test('spotOnboardSlotsCap derives slots from guardian-spot-workers demand.slots_per_worker bounded by RAM', () => {
    const policy = loadSpotPolicy();
    expect(policy.demand.slotsPerWorker).toBe(3);
    expect(spotOnboardSlotsCap(policy, 30)).toBe(3);
    expect(spotOnboardSlotsCap(policy, 61)).toBe(3);
    expect(spotOnboardSlotsCap(policy, 16)).toBe(2);
    expect(spotOnboardSlotsCap(policy, 8)).toBe(1);
    expect(spotOnboardSlotsCap(policy, 0)).toBe(2);
    expect(spotOnboardSlotsCap(policy, null)).toBe(2);
    expect(spotOnboardSlotsCap({ demand: { ...policy.demand, slotsPerWorker: 4 } }, 61)).toBe(4);
    expect(spotOnboardSlotsCap({ demand: { ...policy.demand, slotsPerWorker: 4 } }, 16)).toBe(2);
  });

  test('world ledger slots knob is validated by host-registry-capacity.yaml and read by gateRemoteHostCap and deskHostSlots', () => {
    const dir = mkdtempSync('/tmp/spot-hostcap-test-');
    try {
      const ledgerPath = join(dir, 'resource-ledger.jsonl');
      const now = new Date('2026-12-13T17:40:00Z');
      expect(writeHost({ op: 'add', host: 'spot-30g', kind: 'vm', by: 'GUARDIAN', health: 'ready', capacity: { slots: 3 }, reason: 'onboard' }, { ledgerPath, now }).result).toBe('applied');
      expect(writeHost({ op: 'add', host: 'spot-16g', kind: 'vm', by: 'GUARDIAN', health: 'ready', capacity: { slots: 2 }, reason: 'onboard' }, { ledgerPath, now }).result).toBe('applied');
      expect(writeHost({ op: 'set', host: 'spot-30g', kind: 'vm', by: 'GUARDIAN', capacity: { slots: 9 }, reason: 'out of range' }, { ledgerPath, now }).result).toBe('refused');
      expect(writeHost({ op: 'set', host: 'spot-30g', kind: 'vm', by: 'GUARDIAN', capacity: { slots: 0 }, reason: 'zero' }, { ledgerPath, now }).result).toBe('refused');

      const facts = resourceFacts({ ledgerPath, now, fresh: true }).hosts;
      const lookup = (h: string) => facts.find(f => f.host === h);
      expect(knobOf(lookup('spot-30g'), KNOB.slots)).toBe(3);
      expect(knobOf(lookup('spot-16g'), KNOB.slots)).toBe(2);

      const settings = resolveGateRemoteSettings(undefined, {});
      expect(gateRemoteHostCap(settings, 'spot-30g', lookup)).toBe(3);
      expect(gateRemoteHostCap(settings, 'ubuntu@spot-30g', lookup)).toBe(3);
      expect(gateRemoteHostCap(settings, 'spot-16g', lookup)).toBe(2);
      expect(gateRemoteHostCap(settings, 'unknown-host', lookup)).toBe(2);

      const override = resolveGateRemoteSettings({ hostCaps: { 'spot-30g': 5 } }, {});
      expect(gateRemoteHostCap(override, 'spot-30g', lookup)).toBe(5);
      expect(resolveGateRemoteSettings({ hostCap: 3 }, {}).hostCap).toBe(3);
      expect(resolveGateRemoteSettings({ hostCap: 99 }, {}).hostCap).toBe(MAX_HOST_CAP);

      const deskFacts: HostFact[] = [{
        host: 'spot-61g', ncpu: 8, spotProfile: { tailnetIp: null, ramGiB: 61 }, preemptible: true,
        roles: ['gate'], priority: 40, health: 'healthy', loadAt: now.toISOString(), paid: true, paidApproved: true, hq: false, source: 'ledger', note: null,
        guardian: { capacity: { cores: 8, memGb: 61, slots: 3 } },
      }];
      expect(deskHostSlots(settings, now.getTime(), undefined, deskFacts).capOf('spot-61g')).toBe(2);   // the knob is a ceiling: 61 GB hold two checks of 21 GB
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
