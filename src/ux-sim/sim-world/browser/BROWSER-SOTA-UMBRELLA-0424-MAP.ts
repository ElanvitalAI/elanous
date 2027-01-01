// BROWSER-SOTA-UMBRELLA-0424-MAP — Prove BROWSER-SOTA-UMBRELLA-0424-MAP map routes and synthetic browser benchmark
import { Command } from 'commander';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  registerBrowserCompletionKpi,
  type SyntheticBenchmarkEvent,
} from '../../../browser-world/completion-kpi.js';
import { parseWorldPolicy } from '../../../browser-world/policy.js';
import { StepLedger } from '../../../browser-world/receipts.js';
import { verifyDocumentaryAcceptanceContract } from '../supervisors/LANDED-SCENE-WRITE.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const DOCS_DIR = join(REPO_ROOT, 'docs', 'conductor');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'BROWSER-SOTA-UMBRELLA-0424-MAP',
    title: 'Prove BROWSER-SOTA-UMBRELLA-0424-MAP map routes and synthetic browser benchmark',
    async run(ctx) {
      // C1: Verify ELANOUS-BROWSER.md §8.1 map routes, documentary acceptance contract, and live targets.
      const mapCheck = verifyDocumentaryAcceptanceContract(DOCS_DIR);
      if (!mapCheck.ok || mapCheck.routeCount !== 5 || mapCheck.linkCount !== 13 || mapCheck.missingTargets.length !== 0) {
        return simWorldFailure(
          'ELANOUS-BROWSER.md §8.1 map contract failed',
          JSON.stringify(mapCheck),
        );
      }

      // Disabling mutation check on an isolated copy of docs/conductor inside ctx.universeRoot:
      // removing §8.1 must fail the documentary contract check rather than passing silently.
      const mutatedDocsRoot = join(ctx.universeRoot, 'mutated-repo');
      const mutatedDocsDir = join(mutatedDocsRoot, 'docs', 'conductor');
      mkdirSync(mutatedDocsDir, { recursive: true });
      cpSync(join(DOCS_DIR, 'ELANOUS-BROWSER.md'), join(mutatedDocsDir, 'ELANOUS-BROWSER.md'));
      cpSync(join(DOCS_DIR, 'BROWSER-SOTA-UMBRELLA-0424-MAP-evidence.md'), join(mutatedDocsDir, 'BROWSER-SOTA-UMBRELLA-0424-MAP-evidence.md'));
      const originalMap = readFileSync(join(mutatedDocsDir, 'ELANOUS-BROWSER.md'), 'utf8');
      const strippedMap = originalMap.replace('### 8.1 0.4.24 browser SOTA map (BROWSER-SOTA-UMBRELLA-0424-MAP)', '### 8.1 removed');
      writeFileSync(join(mutatedDocsDir, 'ELANOUS-BROWSER.md'), strippedMap, 'utf8');
      const mutatedCheck = verifyDocumentaryAcceptanceContract(mutatedDocsDir);
      rmSync(mutatedDocsRoot, { recursive: true, force: true });
      if (mutatedCheck.ok !== false) {
        return simWorldFailure(
          'disabling mutation on ELANOUS-BROWSER.md §8.1 did not fail',
          JSON.stringify(mutatedCheck),
        );
      }

      // E1 + U1: Drive the real CLI benchmark entry point (`world benchmark`) with synthetic events:
      // - no shadow mode (`shadowMode: false`)
      // - per-task completionRate, ms, tokens table
      // - unavailable site -> skipped with skipReason
      // - model limit -> retries same task on fallback model
      // - non-limit failure -> fails without switching model (failure is not a success)
      const now = new Date('2026-12-22T10:49:17Z');
      const ledgerDir = join(ctx.universeRoot, 'browser-sota-bench-ledger');
      const ledger = new StepLedger(ledgerDir, parseWorldPolicy(), () => now);
      const seenCalls: Array<{ taskId: string; model: string }> = [];

      const runBenchmarkCli = async (
        tasks: Array<{ id: string; title: string; url: string; goal: string }>,
        checkSite: (url: string) => Promise<{ ok: boolean; reason?: string }>,
      ): Promise<{ table: string; event: SyntheticBenchmarkEvent }> => {
        const world = new Command('world');
        registerBrowserCompletionKpi(world, () => ledger, {
          now: () => now,
          models: ['primary-brain', 'fallback-brain'],
          tasks,
          checkSite,
          runTask: async (task, model) => {
            seenCalls.push({ taskId: task.id, model });
            if (task.id === 'broken-read') {
              throw new Error('selector-not-found');
            }
            if (model === 'primary-brain') {
              throw new Error('model-limit: 429 quota exceeded');
            }
            return { completed: true, hintUsed: false, resultOnPage: true, ms: 120, tokens: 450 };
          },
        });
        const captured: string[] = [];
        const origLog = console.log;
        try {
          console.log = (line: string) => { captured.push(String(line)); };
          await world.parseAsync(['benchmark'], { from: 'user' });
        } finally {
          console.log = origLog;
        }
        return {
          table: captured[0] ?? '',
          event: JSON.parse(captured[1] ?? '{}') as SyntheticBenchmarkEvent,
        };
      };

      const first = await runBenchmarkCli(
        [
          { id: 'form-submit', title: 'Form submit', url: 'https://bench.local/form', goal: 'Submit synthetic form' },
          { id: 'table-filter', title: 'Table filter', url: 'https://down.local/table', goal: 'Filter table' },
          { id: 'broken-read', title: 'Broken read', url: 'https://bench.local/broken', goal: 'Read missing selector' },
        ],
        async (url) => url.includes('down.local')
          ? { ok: false, reason: 'site-unavailable: ECONNREFUSED' }
          : { ok: true },
      );

      const second = await runBenchmarkCli(
        [{ id: 'blank-reason-site', title: 'Blank reason', url: 'https://blank.local/', goal: 'Check blank skip reason' }],
        async () => ({ ok: false, reason: '   ' }),
      );

      const event = first.event;
      const completedRow = event.rows.find(r => r.taskId === 'form-submit');
      const skippedRow = event.rows.find(r => r.taskId === 'table-filter');
      const failedRow = event.rows.find(r => r.taskId === 'broken-read');
      const blankSkippedRow = second.event.rows[0];

      if (
        event.type !== 'browser.benchmark.executed' ||
        event.shadowMode !== false ||
        event.day !== '2026-12-22' ||
        event.tasks !== 3 ||
        event.completed !== 1 ||
        event.skipped !== 1 ||
        event.failed !== 1
      ) {
        return simWorldFailure(
          'benchmark execution event summary mismatch',
          JSON.stringify(event),
        );
      }

      if (
        completedRow?.status !== 'completed' ||
        completedRow.completionRate !== 1 ||
        completedRow.ms !== 120 ||
        completedRow.tokens !== 450 ||
        completedRow.model !== 'fallback-brain' ||
        completedRow.attempts !== 2 ||
        completedRow.skipReason !== null
      ) {
        return simWorldFailure(
          'model-limit fallback benchmark row mismatch',
          JSON.stringify(completedRow),
        );
      }

      if (
        skippedRow?.status !== 'skipped' ||
        skippedRow.completionRate !== null ||
        skippedRow.tokens !== 0 ||
        skippedRow.model !== null ||
        skippedRow.attempts !== 0 ||
        skippedRow.skipReason !== 'site-unavailable: ECONNREFUSED'
      ) {
        return simWorldFailure(
          'unavailable site skip row mismatch',
          JSON.stringify(skippedRow),
        );
      }

      if (
        failedRow?.status !== 'failed' ||
        failedRow.completionRate !== 0 ||
        failedRow.model !== null ||
        failedRow.attempts !== 1 ||
        failedRow.skipReason !== 'selector-not-found'
      ) {
        return simWorldFailure(
          'non-limit failed task row mismatch',
          JSON.stringify(failedRow),
        );
      }

      if (blankSkippedRow?.status !== 'skipped' || blankSkippedRow.skipReason !== 'site-unavailable') {
        return simWorldFailure(
          'blank skip reason did not fall back to site-unavailable',
          JSON.stringify(blankSkippedRow),
        );
      }

      const tableLines = first.table.split('\n');
      const expectedHeader = 'taskId\tstatus\tcompletionRate\tms\ttokens\tmodel\tskipReason';
      const expectedCompletedLine = 'form-submit\tcompleted\t1\t120\t450\tfallback-brain\t-';
      const skippedLineOk = /^table-filter\tskipped\tnull\t\d+\t0\t-\tsite-unavailable: ECONNREFUSED$/.test(tableLines[2] ?? '');
      const failedLineOk = /^broken-read\tfailed\t0\t\d+\t0\t-\tselector-not-found$/.test(tableLines[3] ?? '');
      if (tableLines[0] !== expectedHeader || tableLines[1] !== expectedCompletedLine || !skippedLineOk || !failedLineOk) {
        return simWorldFailure(
          'benchmark table format mismatch',
          JSON.stringify(tableLines),
        );
      }

      const eventsJsonl = readFileSync(join(ledger.dir, 'benchmark-events.jsonl'), 'utf8')
        .split('\n')
        .filter(Boolean)
        .map(line => JSON.parse(line) as SyntheticBenchmarkEvent);
      if (eventsJsonl.length !== 2 || eventsJsonl[0]?.shadowMode !== false || eventsJsonl[1]?.shadowMode !== false) {
        return simWorldFailure(
          'benchmark-events.jsonl persistence mismatch',
          JSON.stringify({ count: eventsJsonl.length }),
        );
      }

      ctx.recorder.event('simkit.metric', {
        tasks: event.tasks,
        completed: event.completed,
        hints: 0,
        calls: seenCalls.length,
        costUsd: 0,
        timeMs: 120,
      });
      ctx.recorder.event('browser.sota.umbrella.0424.map', {
        routeCount: mapCheck.routeCount,
        linkCount: mapCheck.linkCount,
        shadowMode: event.shadowMode,
        completedModel: completedRow.model,
        skippedReason: skippedRow.skipReason,
      });

      return { ok: true };
    },
  },
];
