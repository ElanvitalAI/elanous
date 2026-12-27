import { test, expect } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { landingFacts, type Landing } from './rail-landing.js';
import { simWorldScenarios } from '../ux-sim/sim-world/supervisors/rail-retry-while-it-installs.js';
import type { SimWorldScenarioContext } from '../ux-sim/sim-world/types.js';

test('real landing and trigger paths suppress active and installed retries but retry failed installs once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rail-real-path-'));
  try {
    const ctx = { universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('recovery timeout starts when the urgent authorization is delivered', () => {
  const root = mkdtempSync(join(tmpdir(), 'rail-authorization-'));
  try {
    const base = 'a'.repeat(40), urgent = 'b'.repeat(40);
    const start = Date.parse('2026-12-24T00:00:00Z');
    const at = (minutes: number) => new Date(start + minutes * 60_000).toISOString();
    const pair = `${base}..${urgent}`;
    const landing: Landing = { pair, batch: pair, shas: [urgent], oldest: start, due: start, risks: [], docs: false,
      candidates: [{ sha: urgent, at: start, stages: ['rail'] }], twice: [], securityChanges: [] };
    mkdirSync(join(root, 'loops'), { recursive: true });
    writeFileSync(join(root, 'loops/rail-on-condition.jsonl'), [
      { at: at(0), pair, batch: pair, urgent },
      { at: at(40), pair, batch: pair, urgent, delivered: true, authorized: true },
    ].map(row => JSON.stringify(row)).join('\n') + '\n');
    expect(landingFacts(landing, new Date(at(41)), root)['rail.recoveryDue']).toBeUndefined();
    expect(landingFacts(landing, new Date(at(59)), root)['rail.recoveryDue']).toBeUndefined();
    expect(landingFacts(landing, new Date(at(60)), root)['rail.recovery']).toBe('retry');
    expect(landingFacts(landing, new Date(at(60)), root)['rail.recovery']).toBe('retry');
    writeFileSync(join(root, 'loops/rail-on-condition.jsonl'), JSON.stringify({ at: 'unknown', pair, batch: pair, urgent, delivered: true, authorized: true }) + '\n');
    expect(landingFacts(landing, new Date(at(120)), root)['rail.recoveryDue']).toBeUndefined();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
