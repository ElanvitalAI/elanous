import { Command } from 'commander';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import {
  formatSyntheticBenchmarkTable,
  registerBrowserCompletionKpi,
  runSyntheticBrowserBenchmark,
  type SyntheticBenchmarkEvent,
} from '../../../browser-world/completion-kpi.js';
import { parseWorldPolicy } from '../../../browser-world/policy.js';
import { StepLedger } from '../../../browser-world/receipts.js';
import { registerBrowserWorkerCommands } from '../../../cli/browser-worker-cli.js';
import {
  getElanousConfigDirOverride,
  getElanousConfigDirOverrideSource,
  resetElanousConfigDir,
  setElanousConfigDir,
} from '../../../elanous-config-dir.js';
import { detectorOwnerRefusal, readTriggerDecl } from '../../../loops/trigger-registry.js';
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
    if (!ok) {
      return { ok: false, diff: `expected ${JSON.stringify(expected)} and invalid-day refusal; observed ${JSON.stringify(rows)}, refusal=${rejectsInvalidDay}` };
    }

    // Real CLI wiring in src/cli/browser-worker-cli.ts (C1): kpi + daily sealing + trigger/recipe alignment.
    const repo = resolve(import.meta.dir, '../../../..');
    const decl = readTriggerDecl('graphs/triggers/browser-completion-kpi-daily.yaml', repo);
    const ownerRefusal = detectorOwnerRefusal(decl, join(repo, 'graphs/loop-agents'));
    if (ownerRefusal !== null) {
      return { ok: false, diff: `expected trigger owner refusal=null; observed ${JSON.stringify(ownerRefusal)}` };
    }
    const recipes = parse(readFileSync(join(repo, 'graphs/triggers/recipes.yaml'), 'utf8')) as Record<string, { command: string }>;
    const dailyCommand = recipes['browser-completion-kpi-daily']?.command ?? '';
    if (decl.cron !== '15 0 * * *' || decl.timeZone !== 'UTC' || !/work browser world daily$/.test(dailyCommand)) {
      return {
        ok: false,
        diff: `expected cron="15 0 * * *" timeZone="UTC" recipe ending with "work browser world daily"; observed cron=${JSON.stringify(decl.cron)} timeZone=${JSON.stringify(decl.timeZone)} cmd=${JSON.stringify(dailyCommand)}`,
      };
    }

    const prevConfigDir = getElanousConfigDirOverride();
    const prevConfigSource = getElanousConfigDirOverrideSource();
    setElanousConfigDir(dir, 'programmatic');
    const cliRows: unknown[] = [];
    let cliRejectsInvalidDay = false;
    try {
      const makeCli = () => {
        const root = new Command('elanous').exitOverride();
        const work = root.command('work');
        registerBrowserWorkerCommands(work);
        return root;
      };
      const origLog = console.log;
      try {
        console.log = (line: string) => { cliRows.push(JSON.parse(line)); };
        for (const day of ['2026-12-21', '2026-12-21', '2026-12-20', '2026-12-22']) {
          await makeCli().parseAsync(['work', 'browser', 'world', 'kpi', '--day', day, '--json'], { from: 'user' });
        }
        await Promise.all([
          makeCli().parseAsync(['work', 'browser', 'world', 'daily', '2026-12-21'], { from: 'user' }),
          makeCli().parseAsync(['work', 'browser', 'world', 'daily', '2026-12-21'], { from: 'user' }),
        ]);
        await makeCli().parseAsync(['work', 'browser', 'world', 'daily', '2026-12-21'], { from: 'user' });
        await makeCli().parseAsync(['work', 'browser', 'world', 'daily', '2026-12-22'], { from: 'user' });
      } finally {
        console.log = origLog;
      }
      try {
        await makeCli().parseAsync(['work', 'browser', 'world', 'kpi', '--day', '2026-02-30'], { from: 'user' });
      } catch {
        cliRejectsInvalidDay = true;
      }
    } finally {
      if (prevConfigDir !== undefined) setElanousConfigDir(prevConfigDir, prevConfigSource ?? 'programmatic');
      else resetElanousConfigDir();
    }

    const cliKpiObserved = cliRows.slice(0, 4);
    if (JSON.stringify(cliKpiObserved) !== JSON.stringify(expected) || !cliRejectsInvalidDay) {
      return {
        ok: false,
        diff: `expected real CLI kpi ${JSON.stringify(expected)} and invalid-day refusal; observed ${JSON.stringify(cliKpiObserved)}, refusal=${cliRejectsInvalidDay}`,
      };
    }

    const dailyJsonlPath = join(ledger.dir, 'daily-kpi.jsonl');
    if (!existsSync(dailyJsonlPath)) {
      return { ok: false, diff: `expected ${dailyJsonlPath} to exist; observed missing` };
    }
    const sealedDailyRows = readFileSync(dailyJsonlPath, 'utf8')
      .split('\n').filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>);
    const expectedDailyRows = [expected[0], expected[3]];
    if (JSON.stringify(sealedDailyRows) !== JSON.stringify(expectedDailyRows)) {
      return {
        ok: false,
        diff: `expected 1 sealed KPI row per UTC day ${JSON.stringify(expectedDailyRows)}; observed ${JSON.stringify(sealedDailyRows)}`,
      };
    }

    // E1 + U1: Synthetic benchmark execution event (no shadow mode), per-task table, site outage skip reason, and model-limit brain fallback.
    const seenModels: Array<{ taskId: string; model: string }> = [];
    const benchEvent = await runSyntheticBrowserBenchmark(ledger, {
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

    const benchEventsPath = join(ledger.dir, 'benchmark-events.jsonl');
    if (!existsSync(benchEventsPath)) {
      return { ok: false, diff: `expected ${benchEventsPath} to exist; observed missing` };
    }
    const persistedBenchEvents = readFileSync(benchEventsPath, 'utf8')
      .split('\n').filter(Boolean).map(l => JSON.parse(l) as SyntheticBenchmarkEvent);
    const persistedEv = persistedBenchEvents.at(-1);
    const expectedSeenModels = [
      { taskId: 'form-submit', model: 'glm-flash' },
      { taskId: 'form-submit', model: 'or-glm-flash' },
    ];
    if (JSON.stringify(seenModels) !== JSON.stringify(expectedSeenModels)) {
      return {
        ok: false,
        diff: `expected model-limit brain fallback ${JSON.stringify(expectedSeenModels)}; observed ${JSON.stringify(seenModels)}`,
      };
    }

    const expectedSummary = { type: 'browser.benchmark.executed', shadowMode: false, tasks: 2, completed: 1, skipped: 1, failed: 0 };
    const observedSummary = persistedEv
      ? { type: persistedEv.type, shadowMode: persistedEv.shadowMode, tasks: persistedEv.tasks, completed: persistedEv.completed, skipped: persistedEv.skipped, failed: persistedEv.failed }
      : null;
    if (JSON.stringify(observedSummary) !== JSON.stringify(expectedSummary)) {
      return {
        ok: false,
        diff: `expected benchmark event ${JSON.stringify(expectedSummary)}; observed ${JSON.stringify(observedSummary)}`,
      };
    }

    const completedRow = benchEvent.rows[0];
    const skippedRow = benchEvent.rows[1];
    if (
      completedRow?.taskId !== 'form-submit' ||
      completedRow.status !== 'completed' ||
      completedRow.completionRate !== 1 ||
      completedRow.ms !== 120 ||
      completedRow.tokens !== 450 ||
      completedRow.model !== 'or-glm-flash' ||
      completedRow.attempts !== 2
    ) {
      return {
        ok: false,
        diff: `expected completed benchmark row with fallback model or-glm-flash, rate=1, ms=120, tokens=450, attempts=2; observed ${JSON.stringify(completedRow)}`,
      };
    }
    if (
      skippedRow?.taskId !== 'table-filter' ||
      skippedRow.status !== 'skipped' ||
      skippedRow.completionRate !== null ||
      skippedRow.tokens !== 0 ||
      skippedRow.skipReason !== 'site-unavailable: ECONNREFUSED'
    ) {
      return {
        ok: false,
        diff: `expected skipped benchmark row with reason="site-unavailable: ECONNREFUSED", rate=null, tokens=0; observed ${JSON.stringify(skippedRow)}`,
      };
    }

    const tableLines = formatSyntheticBenchmarkTable(benchEvent).split('\n');
    const expectedHeader = 'taskId\tstatus\tcompletionRate\tms\ttokens\tmodel\tskipReason';
    const expectedCompletedLine = 'form-submit\tcompleted\t1\t120\t450\tor-glm-flash\t-';
    const skippedLineOk = /^table-filter\tskipped\tnull\t\d+\t0\t-\tsite-unavailable: ECONNREFUSED$/.test(tableLines[2] ?? '');
    if (tableLines[0] !== expectedHeader || tableLines[1] !== expectedCompletedLine || !skippedLineOk) {
      return {
        ok: false,
        diff: `expected benchmark table [${expectedHeader}, ${expectedCompletedLine}, table-filter\\tskipped...]; observed ${JSON.stringify(tableLines)}`,
      };
    }

    ctx.recorder.event('browser.benchmark.executed', { benchEvent, sealedDailyRows });
    return { ok: true };
  },
}];
