import { test, expect } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { autopsyCause, verifyStep } from './host-reconcile.js';

test('judge fails closed for a blind provider, missing or mismatched inventory', () => {
  const root = mkdtempSync(join(tmpdir(), 'inventory-judge-'));
  try {
    const dir = join(root, 'host-registry', 'reconcile');
    mkdirSync(dir, { recursive: true });
    const at = '2026-12-11T01:00:00.000Z';
    writeFileSync(join(dir, 'pools.json'), JSON.stringify({ at, results: [] }));
    const report = (measured: string[]) => writeFileSync(join(dir, 'last.json'), JSON.stringify({ at, measured, unavailable: [], applied: [], drift: [], escalationFailures: [] }));
    report(['aws']);
    expect(autopsyCause(root)).toEqual({ cls: 'census-unavailable:gcp', detail: 'required census incomplete: gcp' });
    report(['aws', 'gcp']);
    expect(verifyStep(root, 0).outcome).toBe('fail');
    expect(autopsyCause(root).cls).toBe('inventory-report-invalid');
    const put = (value: unknown) => writeFileSync(join(dir, 'inventory.json'), JSON.stringify(value));
    put({ at, incidents: [{ kind: 'census-blind', provider: 'gcp' }] });
    expect(verifyStep(root, 0)).toMatchObject({ outcome: 'fail', why: 'cloud census incomplete for reconcile providers: gcp' });
    expect(autopsyCause(root)).toEqual({ cls: 'census-unavailable:gcp', detail: 'cloud census blind: gcp' });
    put({ at: 'old', incidents: [{ kind: 'census-blind', provider: 'gcp' }] });
    expect(autopsyCause(root).cls).toBe('inventory-report-invalid');
    put({ at: 'old', incidents: [] });
    expect(verifyStep(root, 0).outcome).toBe('fail');
    put({ at, incidents: [] });
    expect(verifyStep(root, 0).outcome).toBe('ok');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
