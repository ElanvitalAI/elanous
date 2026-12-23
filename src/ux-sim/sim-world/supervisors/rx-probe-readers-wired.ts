// Partial evidence: file probes through the real liaison sweep; other readers remain to be wired.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendRx, loadElanLedgerPolicy, readRx, rxPath, rxRow } from '../../../kit/elan-ledger/index.js';
import { unmeasuredKpiRx } from '../../../kit/liaison/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RX-PROBE-READERS-WIRED', title: 'File probe through the liaison sweep',
  async run(ctx) {
    const root = ctx.universeRoot;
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
      rows.find(r => r.id === 'unknown')?.why?.includes('probe door-ran unmeasured')];
    ctx.recorder.event('partial-file-probe', { got });
    if (JSON.stringify(got) !== JSON.stringify(['verified', 'handoff', true])) return simWorldFailure('partial-file-probe', JSON.stringify(got));
    return { ok: true };
  },
}];
