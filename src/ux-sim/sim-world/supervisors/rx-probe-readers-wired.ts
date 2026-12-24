// Partial evidence: file probes through the real liaison sweep; other readers remain to be wired.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendRx, loadElanLedgerPolicy, readRx, rxPath, rxRow } from '../../../kit/elan-ledger/index.js';
import { unmeasuredKpiRx } from '../../../kit/liaison/live.js';
import { liveHostHealthTick } from '../../../kit/host-liveness/observations.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RX-PROBE-READERS-WIRED', title: 'File probe through the liaison sweep',
  async run(ctx) {
    // TMPDIR and ctx.universeRoot may be inside production state in a capsule.
    const root = mkdtempSync('/tmp/rx-probe-readers-wired-');
    try {
    const now = new Date('2026-12-17T04:11:00.000Z');
    const p = loadElanLedgerPolicy();
    const file = rxPath(root, 'kpi-tree', {}, p);
    mkdirSync(join(root, 'stage-capacity'), { recursive: true });
    writeFileSync(join(root, 'stage-capacity/latest.json'), '{"met":{"x":1}}');
    const base = { elan: 'DOCTOR', kpi: 'x', symptom: 'x', actor: 'DSP', door: 'd', due: '2026-12-17T04:10:00.000Z' };
    appendRx(file, [rxRow({ ...base, id: 'file', verify: 'probe:file:stage-capacity/latest.json#met.x>=1' }, now, p),
      rxRow({ ...base, id: 'unknown', verify: 'probe:door-ran:d#x' }, now, p)]);
    unmeasuredKpiRx(root, {}, now);
    unmeasuredKpiRx(root, {}, now);
    const rows = readRx(file);
    const got = [rows.find(r => r.id === 'file')?.status, rows.find(r => r.id === 'unknown')?.status,
      rows.find(r => r.id === 'unknown')?.why?.includes('probe door-ran unmeasured'),
      rows.find(r => r.id === 'file')?.actor, rows.filter(r => r.id === 'file').length,
      rows.find(r => r.id === 'unknown')?.actor, rows.filter(r => r.id === 'unknown').length];
    ctx.recorder.event('partial-file-probe', { got });
    // The guardian's real tick performs one sweep over both rows and reads its real registry.
    const guardianRoot = join(root, 'guardian-case');
    const ledgerPath = join(guardianRoot, 'resource.jsonl');
    const added = writeHost({ op: 'add', host: 'sim-rx', kind: 'vm', by: 'GUARDIAN', reason: 'fixture', health: 'ready' }, { ledgerPath, now });
    const guardianFile = rxPath(guardianRoot, 'guardian', {}, p);
    appendRx(guardianFile, [
      rxRow({ ...base, id: 'host', verify: 'probe:host-health:sim-rx=ready' }, now, p),
      rxRow({ ...base, id: 'door', verify: 'probe:door-ran:d#x' }, now, p),
    ]);
    liveHostHealthTick(now, { ledgerPath, stateRoot: guardianRoot, leases: [], probe: () => [] });
    const guardianRows = readRx(guardianFile);
    const host = guardianRows.find(r => r.id === 'host');
    const door = guardianRows.find(r => r.id === 'door');
    ctx.recorder.event('guardian-probes', { added: added.result, host, door });
    // Preserve the original check, but report each measured promise separately in one first line.
    const cases = [
      { part: 'C1.3 host-health reader', event: [added.result, host?.status, host?.actor, guardianRows.filter(r => r.id === 'host').length], expect: ['applied', 'verified', 'DSP', 1] },
      { part: 'U1.1 host-health in one sweep', event: [added.result, host?.status, host?.actor, guardianRows.filter(r => r.id === 'host').length, guardianRows.filter(r => r.id === 'door').length], expect: ['applied', 'verified', 'DSP', 1, 1] },
      { part: 'C1.7 file reader', event: [got[0], got[3], got[4]], expect: ['verified', 'DSP', 1] },
      { part: 'E1.1 missing reader', event: [got[1], got[2], got[5], got[6]], expect: ['handoff', true, 'OP', 1] },
    ];
    const failures = cases.filter(c => JSON.stringify(c.event) !== JSON.stringify(c.expect))
      .map(c => `${c.part}: expected ${JSON.stringify(c.expect)}, observed ${JSON.stringify(c.event)}`);
    if (failures.length) return simWorldFailure(failures.join('\u2028'));
    return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
