// PROMISE-KEPT-BROWSER-COMPLETION-NO-HINT-KPI — Daily browser completion KPI row and synthetic benchmark event and table with site-skip and model-limit retry
import { strict as assert } from 'node:assert';
import { Command } from 'commander';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { registerBrowserCompletionKpi, type SyntheticBenchmarkEvent } from '../../../browser-world/completion-kpi.js';
import { parseWorldPolicy } from '../../../browser-world/policy.js';
import { StepLedger } from '../../../browser-world/receipts.js';
import { detectorOwnerRefusal, readTriggerDecl } from '../../../loops/trigger-registry.js';
import { type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-BROWSER-COMPLETION-NO-HINT-KPI',
    title: 'Daily browser completion KPI row and synthetic benchmark event and table with site-skip and model-limit retry',
    async run(ctx) {
      const policy = parseWorldPolicy();
      const dir = join(ctx.universeRoot, 'browser-kpi-promise');
      let now = new Date('2026-12-20T23:59:00Z');
      const repo = resolve(import.meta.dir, '../../../..');

      const decl = readTriggerDecl('graphs/triggers/browser-completion-kpi-daily.yaml', repo);
      assert.equal(detectorOwnerRefusal(decl, join(repo, 'graphs/loop-agents')), null);
      const recipes = parse(readFileSync(join(repo, 'graphs/triggers/recipes.yaml'), 'utf8')) as Record<string, { command: string }>;
      const dailyCommand = recipes['browser-completion-kpi-daily']?.command ?? '';

      const ledger = new StepLedger(dir, policy, () => now);
      const step = (run: string, action = 'click', actorId: string | undefined = 'actor', status: 'ok' | 'failed' = 'ok', card?: string) =>
        ledger.record({ run, actorId, action, status, card, surface: 'desktop', kind: 'act', url: 'https://task.example/', title: '', input: '', result: '', ms: 10 });

      // Reproduce every cohort edge from GOAL-BROWSER-COMPLETION-NO-HINT-KPI-PROOF:
      // overnight cohort, duplicate completion, CLI hint, handoff, decision card, failed, unfinished, reopened, other-actor, marker-only, legacy uncorrelated step.
      step('overnight');
      now = new Date('2026-12-21T01:00:00Z');
      ledger.completeRun('overnight', 'actor', 'https://task.example/');
      step('clean');
      ledger.completeRun('clean', 'actor', 'https://task.example/');
      ledger.completeRun('clean', 'actor', 'https://task.example/');
      step('hinted');
      step('handoff', 'handoff');
      ledger.completeRun('handoff', 'actor', 'https://task.example/');
      step('card', 'click', 'actor', 'ok', 'decision');
      ledger.completeRun('card', 'actor', 'https://task.example/');
      step('failed', 'click', 'actor', 'failed');
      step('unfinished');
      step('reopened');
      ledger.completeRun('reopened', 'actor', 'https://task.example/');
      step('reopened', 'click', 'actor', 'failed');
      step('clean', 'click', 'other-actor');
      ledger.completeRun('marker-only', 'actor', 'https://task.example/');
      ledger.record({ run: 'legacy', surface: 'desktop', kind: 'act', action: 'click', url: '', title: '', input: '', result: '', status: 'ok', ms: 0 });

      const seenModels: Array<{ taskId: string; model: string }> = [];
      const makeWorld = () => {
        const world = new Command('world').exitOverride();
        registerBrowserCompletionKpi(world, () => new StepLedger(dir, policy, () => now), {
          now: () => now,
          models: ['glm-flash', 'or-glm-flash'],
          tasks: [
            { id: 'form-submit', title: 'Form submit', url: 'https://bench.example/form', goal: 'Submit form' },
            { id: 'table-filter', title: 'Table filter', url: 'https://down.example/table', goal: 'Filter table' },
          ],
          checkSite: async (url) => url.includes('down.example')
            ? { ok: false, reason: 'site-unavailable: ECONNREFUSED' }
            : { ok: true },
          runTask: async (task, model) => {
            seenModels.push({ taskId: task.id, model });
            if (model === 'glm-flash') throw new Error('model-limit: 429 quota exceeded');
            return { completed: true, hintUsed: false, ms: 120, tokens: 450 };
          },
        });
        return world;
      };

      const lines: string[] = [];
      const kpiRows: unknown[] = [];
      let tableLine = '';
      let rejectsInvalidDay = false;
      const origLog = console.log;
      try {
        console.log = (s: string) => { lines.push(s); };
        await makeWorld().parseAsync(['hint', 'actor', 'hinted'], { from: 'user' });
        ledger.completeRun('hinted', 'actor', 'https://task.example/');

        // C1: Daily production seals exactly one row per UTC day even on repeated + concurrent calls.
        await Promise.all([
          makeWorld().parseAsync(['daily', '2026-12-21'], { from: 'user' }),
          makeWorld().parseAsync(['daily', '2026-12-21'], { from: 'user' }),
        ]);
        await makeWorld().parseAsync(['daily', '2026-12-21'], { from: 'user' });
        const jsonlPath = join(ledger.dir, 'daily-kpi.jsonl');
        assert.equal(readFileSync(jsonlPath, 'utf8').split('\n').filter(Boolean).length, 1);

        // Simulate mid-cut recovery: daily-kpi.jsonl truncated while daily-kpi/2026-12-21.json exists.
        writeFileSync(jsonlPath, '', 'utf8');
        await makeWorld().parseAsync(['daily', '2026-12-21'], { from: 'user' });
        await makeWorld().parseAsync(['daily', '2026-12-22'], { from: 'user' });

        // E1: Existing GOAL-BROWSER-COMPLETION-NO-HINT-KPI-PROOF kpi contract + invalid-day refusal.
        for (const day of ['2026-12-21', '2026-12-21', '2026-12-20', '2026-12-22']) {
          const before = lines.length;
          await makeWorld().parseAsync(['kpi', '--day', day, '--json'], { from: 'user' });
          kpiRows.push(JSON.parse(lines[before] ?? '{}'));
        }
        try {
          await makeWorld().parseAsync(['kpi', '--day', '2026-02-30'], { from: 'user' });
        } catch {
          rejectsInvalidDay = true;
        }

        // U1 + E1: Synthetic benchmark runs without shadow mode, skips unavailable site, retries on model-limit.
        const beforeBench = lines.length;
        await makeWorld().parseAsync(['benchmark'], { from: 'user' });
        tableLine = lines[beforeBench] ?? '';
      } finally {
        console.log = origLog;
      }

      const dailyRows = readFileSync(join(ledger.dir, 'daily-kpi.jsonl'), 'utf8')
        .split('\n').filter(Boolean).map(l => JSON.parse(l) as { day: string; tasks: number; completed: number; completedWithoutHint: number; assisted: number; uncorrelatedSteps: number; rate: number | null });

      // C1 proof: daily UTC trigger schedule + exactly 1 sealed KPI row per UTC day with date, completedWithoutHint, and rate.
      assert.deepEqual(
        { cron: decl.cron, timeZone: decl.timeZone, hasDailyCmd: /work browser world daily$/.test(dailyCommand), dailyRows },
        {
          cron: '15 0 * * *',
          timeZone: 'UTC',
          hasDailyCmd: true,
          dailyRows: [
            { day: '2026-12-21', tasks: 8, completed: 4, completedWithoutHint: 1, assisted: 3, uncorrelatedSteps: 1, rate: 0.125 },
            { day: '2026-12-22', tasks: 0, completed: 0, completedWithoutHint: 0, assisted: 0, uncorrelatedSteps: 0, rate: null },
          ],
        },
      );

      const benchEventsPath = join(ledger.dir, 'benchmark-events.jsonl');
      assert.equal(existsSync(benchEventsPath), true);
      const benchEvents = readFileSync(benchEventsPath, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as SyntheticBenchmarkEvent);
      assert.equal(benchEvents.length, 1);
      const ev = benchEvents[0]!;
      const tableRows = tableLine.split('\n');

      // E1 proof: every GOAL-BROWSER-COMPLETION-NO-HINT-KPI-PROOF cohort check + invalid-day refusal + benchmark event/retry/site-skip/table.
      assert.deepEqual(
        {
          kpiRows,
          rejectsInvalidDay,
          seenModels,
          benchSummary: { type: ev.type, shadowMode: ev.shadowMode, tasks: ev.tasks, completed: ev.completed, skipped: ev.skipped, failed: ev.failed },
          tableHeader: tableRows[0],
        },
        {
          kpiRows: [
            { day: '2026-12-21', tasks: 8, completed: 4, completedWithoutHint: 1, assisted: 3, uncorrelatedSteps: 1, rate: 0.125 },
            { day: '2026-12-21', tasks: 8, completed: 4, completedWithoutHint: 1, assisted: 3, uncorrelatedSteps: 1, rate: 0.125 },
            { day: '2026-12-20', tasks: 1, completed: 1, completedWithoutHint: 1, assisted: 0, uncorrelatedSteps: 0, rate: 1 },
            { day: '2026-12-22', tasks: 0, completed: 0, completedWithoutHint: 0, assisted: 0, uncorrelatedSteps: 0, rate: null },
          ],
          rejectsInvalidDay: true,
          seenModels: [
            { taskId: 'form-submit', model: 'glm-flash' },
            { taskId: 'form-submit', model: 'or-glm-flash' },
          ],
          benchSummary: { type: 'browser.benchmark.executed', shadowMode: false, tasks: 2, completed: 1, skipped: 1, failed: 0 },
          tableHeader: 'taskId\tstatus\tcompletionRate\tms\ttokens\tmodel\tskipReason',
        },
      );

      // U1 proof: UTC daily production + synthetic benchmark execution event (no shadowMode) + per-task completion, time, and token table output.
      assert.deepEqual(
        {
          dailyDays: dailyRows.map(r => r.day),
          timeZone: decl.timeZone,
          type: ev.type,
          shadowMode: ev.shadowMode,
          completedRow: { taskId: ev.rows[0]?.taskId, status: ev.rows[0]?.status, completionRate: ev.rows[0]?.completionRate, ms: ev.rows[0]?.ms, tokens: ev.rows[0]?.tokens, model: ev.rows[0]?.model, attempts: ev.rows[0]?.attempts },
          skippedRow: { taskId: ev.rows[1]?.taskId, status: ev.rows[1]?.status, completionRate: ev.rows[1]?.completionRate, tokens: ev.rows[1]?.tokens, skipReason: ev.rows[1]?.skipReason },
          tableCompletedLine: tableRows[1],
          tableSkippedMatches: /^table-filter\tskipped\tnull\t\d+\t0\t-\tsite-unavailable: ECONNREFUSED$/.test(tableRows[2] ?? ''),
        },
        {
          dailyDays: ['2026-12-21', '2026-12-22'],
          timeZone: 'UTC',
          type: 'browser.benchmark.executed',
          shadowMode: false,
          completedRow: { taskId: 'form-submit', status: 'completed', completionRate: 1, ms: 120, tokens: 450, model: 'or-glm-flash', attempts: 2 },
          skippedRow: { taskId: 'table-filter', status: 'skipped', completionRate: null, tokens: 0, skipReason: 'site-unavailable: ECONNREFUSED' },
          tableCompletedLine: 'form-submit\tcompleted\t1\t120\t450\tor-glm-flash\t-',
          tableSkippedMatches: true,
        },
      );

      ctx.recorder.event('browser.kpi.daily', { dailyRows, benchEvent: ev });
      ctx.recorder.event('simkit.metric', { tasks: ev.tasks, completed: ev.completed, skipped: ev.skipped, tokens: ev.rows[0]?.tokens ?? 0 });
      return { ok: true };
    },
  },
];
