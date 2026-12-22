import { Command } from 'commander';
import { join } from 'node:path';
import { registerBrowserCompletionKpi } from '../../../browser-world/completion-kpi.js';
import { parseWorldPolicy } from '../../../browser-world/policy.js';
import { StepLedger } from '../../../browser-world/receipts.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BROWSER-COMPLETION-NO-HINT-KPI-PROOF',
  title: 'Daily browser KPI reads real receipts through the public command; hints and incomplete tasks reduce the rate',
  async run(ctx) {
    const policy = parseWorldPolicy();
    const dir = join(ctx.universeRoot, 'browser-kpi');
    let now = new Date('2026-12-20T23:59:00Z');
    const ledger = new StepLedger(dir, policy, () => now);
    const command = () => {
      const world = new Command('world');
      registerBrowserCompletionKpi(world, () => new StepLedger(dir, policy, () => now));
      return world;
    };
    const step = (run: string, action = 'click', actorId: string | undefined = 'actor', status: 'ok' | 'failed' = 'ok', card?: string) =>
      ledger.record({ run, actorId, action, status, card, surface: 'desktop', kind: 'act', url: 'https://task.example/', title: '', input: '', result: '', ms: 0 });
    step('overnight');
    now = new Date('2026-12-21T01:00:00Z');
    ledger.completeRun('overnight', 'actor', 'https://task.example/');
    step('clean'); ledger.completeRun('clean', 'actor', 'https://task.example/');
    ledger.completeRun('clean', 'actor', 'https://task.example/'); // duplicate completion, one task
    step('hinted');
    await command().parseAsync(['hint', 'actor', 'hinted'], { from: 'user' });
    ledger.completeRun('hinted', 'actor', 'https://task.example/');
    step('handoff', 'handoff'); ledger.completeRun('handoff', 'actor', 'https://task.example/');
    step('card', 'click', 'actor', 'ok', 'decision'); ledger.completeRun('card', 'actor', 'https://task.example/');
    step('failed', 'click', 'actor', 'failed');
    step('unfinished');
    step('reopened'); ledger.completeRun('reopened', 'actor', 'https://task.example/'); step('reopened', 'click', 'actor', 'failed');
    step('clean', 'click', 'other-actor'); // same run ID, different actor stays incomplete
    ledger.completeRun('marker-only', 'actor', 'https://task.example/');
    ledger.record({ run: 'legacy', surface: 'desktop', kind: 'act', action: 'click', url: '', title: '', input: '', result: '', status: 'ok', ms: 0 });
    const rows: unknown[] = [];
    const original = console.log;
    try {
      console.log = (line: string) => { rows.push(JSON.parse(line)); };
      for (const day of ['2026-12-21', '2026-12-21', '2026-12-20', '2026-12-22']) {
        await command().parseAsync(['kpi', '--day', day, '--json'], { from: 'user' });
      }
    } finally { console.log = original; }
    const expected = [
      { day: '2026-12-21', tasks: 8, completed: 4, completedWithoutHint: 1, assisted: 3, uncorrelatedSteps: 1, rate: 0.125 },
      { day: '2026-12-21', tasks: 8, completed: 4, completedWithoutHint: 1, assisted: 3, uncorrelatedSteps: 1, rate: 0.125 },
      { day: '2026-12-20', tasks: 1, completed: 1, completedWithoutHint: 1, assisted: 0, uncorrelatedSteps: 0, rate: 1 },
      { day: '2026-12-22', tasks: 0, completed: 0, completedWithoutHint: 0, assisted: 0, uncorrelatedSteps: 0, rate: null },
    ];
    let rejectsInvalidDay = false;
    try { await command().parseAsync(['kpi', '--day', '2026-02-30'], { from: 'user' }); } catch { rejectsInvalidDay = true; }
    const ok = JSON.stringify(rows) === JSON.stringify(expected) && rejectsInvalidDay;
    ctx.recorder.event('browser.kpi.daily', { rows, rejectsInvalidDay, ok });
    return ok ? { ok: true } : { ok: false, diff: `expected ${JSON.stringify(expected)} and invalid-day refusal; observed ${JSON.stringify(rows)}, refusal=${rejectsInvalidDay}` };
  },
}];
