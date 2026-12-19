// HOST-READINESS-GATE — the ops scene runs green and is registered (the 12-18 node-less spot replay).
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { hostReadinessUnmeasurable, simWorldScenarios } from './host-readiness-gate.js';

// The GATE scene needs this machine's real node ⊕ a loading node-pty (no stand-in). Without them it is unmeasurable here — skipped
// with the reason printed, never counted as a pass (the SWEEP-CUT scene needs neither and always runs).
const UNMEASURABLE = hostReadinessUnmeasurable(loadReadinessPolicy().nodeMinMajor);
if (UNMEASURABLE) console.log(`[HOST-READINESS-GATE] unmeasurable here — skipped: ${UNMEASURABLE}`);

test('the scenes are registered green', () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/ops/host-readiness-gate.yaml'), 'utf8')).toContain('id: HOST-READINESS-GATE');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/ops/host-readiness-gate.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['ops/HOST-READINESS-GATE']?.expect).toBe('green');
  expect(doc.entries?.['ops/HOST-READINESS-SWEEP-CUT']?.expect).toBe('green');
  expect(simWorldScenarios.map(x => x.id)).toEqual(['HOST-READINESS-GATE', 'HOST-READINESS-SWEEP-CUT']);
});

// fallback 0: no scene module carries a stand-in node or an empty node-pty package (r1f) — only this machine's real ones, or unmeasurable
test('fallback 0', () => expect(['core', 'gate', 'sandbox', 'edges', 'cut'].map(m => readFileSync(join(import.meta.dir, `host-readiness-${m}.ts`), 'utf8')).join('\n')).not.toMatch(/node-standin|bun-standin|vendor-standin|0\.0\.0-sim|module\.exports = \{\}|exec .*execPath/u));

test.skipIf(!!UNMEASURABLE)('ops/HOST-READINESS-GATE passes (real node ⊕ real node-pty)', () => runScene(0), 300_000);
test('ops/HOST-READINESS-SWEEP-CUT passes', () => runScene(1), 60_000);

async function runScene(i: number): Promise<void> {
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-host-readiness-'));
  try {
    const events: unknown[] = [];
    const ctx = {
      world: 'ops', scenarioId: simWorldScenarios[i]!.id, seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (_k: string, v: unknown) => { events.push(v); } }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    const r = await simWorldScenarios[i]!.run(ctx);
    if (!r.ok) console.error(JSON.stringify(r).slice(0, 4000));
    console.log(JSON.stringify(events[0]));
    expect(r).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}
