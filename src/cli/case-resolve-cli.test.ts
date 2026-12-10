import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCaseResolve, resolveSyntheticIncident } from './case-resolve-cli.js';

describe('eln case resolve', () => {
  test('a synthetic false-readback incident writes resolved and is absent from the 60-minute CROWN climb', () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'case-resolve-'));
    const id = 'readback:false:synthetic-1';
    const evidence = 'probe re-read the source · the fault is gone';
    const sim = resolveSyntheticIncident({ stateRoot, id, evidence, by: 'HAND-05' });
    expect(sim.resolved).toBe(true);
    expect(sim.crownedAfter).toEqual([]);
    const ledger = readFileSync(join(stateRoot, 'cases', 'incident.jsonl'), 'utf8');
    const rows = ledger.trim().split('\n').map(line => JSON.parse(line) as { schema: string; id: string; state: string; why: string });
    expect(rows.some(row => row.schema === 'case-ledger/1' && row.id === id && row.state === 'resolved' && row.why === evidence)).toBe(true);
    const again = runCaseResolve([id, '--cause', evidence], { stateRoot, by: 'HAND-05' });
    expect(again.exitCode).toBe(1);
    expect(again.output).toContain('already resolved');
    const legacy = runCaseResolve([id, '--evidence', evidence], { stateRoot, by: 'HAND-05' });
    expect(legacy.exitCode).toBe(1);
    expect(legacy.output).toContain('already resolved');
  });
});
