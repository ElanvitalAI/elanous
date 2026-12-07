import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './gate-desk-tick-timeout-stall.js';
import type { SimWorldScenarioContext } from '../types.js';

test('gate-desk budget offloads a slow tick; a timeout is recorded and assignment still launches', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'gate-desk-tick-stall-'));
  const events: Array<{ kind: string; data: Record<string, unknown> }> = [];
  const ctx = { universeRoot, recorder: { step() {}, event(kind: string, data: Record<string, unknown>) { events.push({ kind, data }); } } } as unknown as SimWorldScenarioContext;
  try {
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events.find(e => e.kind === 'gate-desk.policy')?.data.policyOk).toBe(true);
    expect(events.find(e => e.kind === 'gate-desk.budget')?.data.budgetOk).toBe(true);
    expect(events.find(e => e.kind === 'gate-desk.timeout')?.data.timeoutOk).toBe(true);
    expect(events.find(e => e.kind === 'assignment.continues')?.data).toMatchObject({ assignmentOk: true, launched: ['assignment'] });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
