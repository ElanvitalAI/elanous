import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadChaosCatalog } from '../../../kit/chaos-drill/catalog.js';
import { runDrill } from '../../../kit/chaos-drill/executor.js';

// 출처: chaos/monkeys.sim.test.ts — chaos drill execution budget (not a latency assertion).
const DRILL_TIMEOUT_MS = 120_000;

for (const stopFails of [false, true]) test(`cap starvation: exact-PID stop ${stopFails ? 'fails readback' : 'frees one slot'}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'immune-cap-proof-'));
  try {
    const result = await runDrill(loadChaosCatalog(), 'trigger.cap-starvation', {
      universe: 'test', root, now: new Date('2026-12-21T00:00:00Z'), overrides: { stop_fails: stopFails },
    });
    expect(result.detectedBy).toBe('IMMUNE');
    if (stopFails) {
      expect(result.verdict).toBe('FAIL');
      expect(result.reason).toBe('detected-not-healed');
      expect(result.healedBy).toBeNull();
    } else {
      expect(result.verdict).toBe('PASS');
      expect(result.healedBy).toBe('IMMUNE');
      expect(result.lastNote).toContain('stops=1; treatments=1; supervisor-running=true');
      expect(result.memoryUpdated).toBe(true);
      expect(result.reinject?.memoryUpdated).toBe(true);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, DRILL_TIMEOUT_MS);

test('partition starvation never sheds an ordinary run that cannot release a reserve slot', async () => {
  const root = mkdtempSync(join(tmpdir(), 'immune-partition-proof-'));
  try {
    const catalog = loadChaosCatalog();
    const policy = String(catalog.monkeys.find(m => m.id === 'trigger.cap-starvation')!.inject.policy)
      .replace('hq_max: 1', 'hq_max: 2').replace('mode: additive', 'mode: partition');
    const result = await runDrill(catalog, 'trigger.cap-starvation', {
      universe: 'test', root, now: new Date('2026-12-21T00:00:00Z'), overrides: { policy },
    });
    expect(result.reason).toBe('detected-not-healed');
    expect(result.lastNote).toContain('stops=0; treatments=0; supervisor-running=false');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, DRILL_TIMEOUT_MS);
