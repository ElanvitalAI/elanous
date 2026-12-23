// WAITING-IS-NOT-DOWN: from 12-22 23:17 KST the CEO tick «revived» RUN-DOCTOR every 30 minutes. It had ended every tick well; its next run
// waited about 68 minutes for a slot.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ceoTick, loadMandate, type CeoFacts } from '../../../kit/op-mandate/index.js';
import { triggerRegistryPath, waitingTriggers } from '../../../loops/trigger-ledger-read.js';
import { claimLaunch, finishLaunch } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

const NOW = Date.parse('2026-12-23T02:16:00+09:00'); const ago = (min: number): string => new Date(NOW - min * 60_000).toISOString();
const healthy: CeoFacts = {
  guardianDiagnosisAgeMin: 0, opThinkAgeMin: 0, guardian: { brainExhausted: false, turns: null, acts: null, harmful: null, ledgerSplit: null },
  hq: { loadPerCpu: 0, rebooting: false }, elans: [], kpis: [], patterns: [], budgetOverrun: null,
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WAITING-IS-NOT-DOWN',
  title: 'An Elan whose next run waits for a slot is recorded as waiting · a stopped, failed, never started or unreadable one is still down',
  async run(ctx) {
    const mandate = loadMandate(); const graph = mandate.revival.triggers!['RUN-DOCTOR']!; const seen: Record<string, unknown> = {};
    for (const [name, last, waits, corrupt] of [
      ['waits', 'done', true, false],
      ['stopped', 'done', false, false],
      ['failed', 'failed', true, false],
      ['never ran', null, true, false],
      ['unreadable', null, false, true],
    ] as const) {
      const root = join(ctx.universeRoot, name.replace(' ', '-')); mkdirSync(root, { recursive: true });
      if (corrupt) {
        writeFileSync(triggerRegistryPath(root), 'not a database');
      } else {
        const db = openTriggerRegistry(root);
        try {
          db.exec('CREATE TABLE tick_waits (graph TEXT PRIMARY KEY, since TEXT NOT NULL)');
          if (waits) db.query('INSERT INTO tick_waits VALUES (?, ?)').run(graph, ago(35));
          if (last) {
            claimLaunch(db, { runId: 'r1', graphId: graph, graphPath: 'x', window: 'w', attempt: 1, launchKey: 'k', timeoutSec: 60, startedAt: ago(42), inputJson: '{}' });
            finishLaunch(db, 'r1', last, ago(40), last === 'done' ? null : 'boom');
          }
        } finally { db.close(); }
      }
      const waitingSince = waitingTriggers(root, [graph]).get(graph);
      const row = ceoTick({ facts: { ...healthy, elans: [{ address: 'RUN-DOCTOR', tickAgeMin: 40, freshMin: 15, ...(waitingSince ? { waitingSince } : {}) }] }, mandate, prev: [], nowMs: NOW, version: 'sim' });
      seen[name] = { down: row.deviations.map(d => d.symptom), waiting: row.waiting ?? null };
    }
    ctx.recorder.event('op.waiting', seen);
    const down = { down: ['elans-down'], waiting: null };
    const want = { waits: { down: [], waiting: { 'RUN-DOCTOR': ago(35) } }, stopped: down, failed: down, 'never ran': down, unreadable: down };
    return JSON.stringify(seen) === JSON.stringify(want) ? { ok: true } : { ok: false, diff: JSON.stringify({ seen, want }) };
  },
}];
