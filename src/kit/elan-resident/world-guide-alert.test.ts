import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { guardianDef } from '../../guardian-agent/def.js';
import { contractKpiReadings } from '../../loop-agent/v3/listed.js';
import { refreshWorldGuide, writeGuideSnapshot } from '../../nexus/world/guide/live.js';
import { runPulseElan } from './pulse.js';
import { writeContractFile } from './contract.js';

test('refresh failure reaches contract receipt and alert; recovery clears the defect', async () => {
  const root = mkdtempSync(join(tmpdir(), 'guide-alert-'));
  try {
    const now = new Date('2026-12-03T08:00:00Z');
    const refreshed = refreshWorldGuide(root, { adapter: 'single-pc', now: () => now, io: null });
    expect(refreshed.ok).toBe(false);
    const home = join(root, 'loop-agents', 'guardian');
    const kpi = guardianDef({ fresh: true }).compiled!.kpis.find(k => k.name === 'world_guide_age_min')!;
    const read = () => contractKpiReadings([kpi], home, now.getTime(), 60)[0]!;
    expect(read().observationDefect).toBe(true);
    // A failed refresh can retain a recent last-good age, which must not mask the error.
    writeGuideSnapshot(root, { at: now.toISOString(), ageMin: 1, error: 'signature refused' });
    expect(read().reading).toEqual({ kind: 'unobservable', reason: 'world-guide.json: refresh failed: signature refused' });
    writeGuideSnapshot(root, { at: now.toISOString(), ageMin: 1, error: '' });
    expect(read().reading).toEqual({ kind: 'unobservable', reason: 'world-guide.json: refresh failed: unknown error' });
    writeGuideSnapshot(root, { at: now.toISOString(), ageMin: 1, error: 'signature refused' });
    const bus: string[] = [];
    const pulse = async () => runPulseElan(
      { brain: null, selfCheck: { afterMin: 10 }, contract: { organs: {}, silenceBusEveryMin: 60, activationGraceMin: 20, repairTo: 'RUN-DOCTOR' } },
      { agentId: 'guardian', existence: 'test', brain: () => null, contract: { write: f => writeContractFile(root, f), bus: (_key, line) => bus.push(line) } },
      { agentId: 'guardian', address: 'GUARDIAN', supervisor: 'OP', kpi: { name: 'primary', target: 0, dir: 'at_most', unit: '' }, value: 0, facts: [], facet: { demand: 0, demandLine: '', choices: [], kpis: [read()] }, acted: {}, actions: [], now }, root,
    );
    const failed = await pulse();
    expect(failed.incidents[0]?.detail).toContain('world_guide_age_min 관측원 장애: world-guide.json: refresh failed: signature refused');
    expect(bus[0]).toContain('signature refused');
    const receipt = JSON.parse(readFileSync(join(home, 'elan-contract.json'), 'utf8'));
    expect(receipt.kpi.observation_defects).toBe(1);
    expect(receipt.kpi.defects).toBe(1);
    writeGuideSnapshot(root, { at: now.toISOString(), ageMin: 0 });
    expect(read().reading).toEqual({ kind: 'value', value: 0 });
    await pulse();
    expect(JSON.parse(readFileSync(join(home, 'elan-contract.json'), 'utf8')).kpi.defects).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
