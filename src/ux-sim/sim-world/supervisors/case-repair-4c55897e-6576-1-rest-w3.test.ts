import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './case-repair-4c55897e-6576-1-rest-w3.js';

test('both incident resolution scenarios and the expectation row remain valid', async () => {
  const row = JSON.parse(readFileSync(join(import.meta.dir, '../../worlds/expect/supervisors/case-repair-4c55897e-6576-1-rest-w3.json'), 'utf8'));
  expect(row.entries['supervisors/CASE-REPAIR-4C55897E-6576-1-REST-W3'].expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'resolution-w3-'));
  const events: Array<{ kind: string; data?: Record<string, unknown> }> = [];
  try {
    const ctx = { universeRoot, recorder: { event: (kind: string, data?: Record<string, unknown>) => events.push({ kind, data }) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events.map(event => event.kind)).toEqual(expect.arrayContaining(['incident-resolution-obligation', 'incident-resolution-deadline', 'incident-resolution-controls']));
    expect(events.find(event => event.kind === 'incident-resolution-obligation')?.data).toMatchObject({
      requiredOutcome: 'opened',
      repeatedOutcome: 'merged',
      requiredAction: true,
      requiredOwner: 'OP',
      requiredDecision: 'op',
      requiredDue: undefined,
      resolutionCards: [],
      intakeRows: 2,
    });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
