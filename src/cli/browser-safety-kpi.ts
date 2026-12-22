import type { Command } from 'commander';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { browserTokenKpi } from './browser-kpi.js';

// Count-only telemetry: never persist page text, credentials, URLs or canary values.
export const safetyKinds = ['injection-attempt', 'blocked', 'card', 'canary-appearance'] as const;
type Kind = typeof safetyKinds[number];
type Observation = { kind: Kind; count: number; at: string };
const validCount = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
const validKind = (k: unknown): k is Kind => safetyKinds.includes(k as Kind);
const ledgerPath = (root: string) => join(root, 'browser-safety', 'observations.jsonl');

export function recordBrowserSafety(root: string, kind: Kind, count: number): void {
  if (!validKind(kind) || !validCount(count)) throw new Error('Invalid safety observation');
  mkdirSync(join(root, 'browser-safety'), { recursive: true });
  appendFileSync(ledgerPath(root), JSON.stringify({ kind, count, at: new Date().toISOString() }) + '\n');
}

export function browserSafetyKpi(root: string) {
  let text: string;
  try { text = readFileSync(ledgerPath(root), 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('Cannot read safety observations');
    text = '';
  }
  const totals = new Map<Kind, { count: number; observations: number }>();
  let invalidRows = 0;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let row: Observation;
    try { row = JSON.parse(line); } catch { invalidRows++; continue; }
    if (!row || !validKind(row.kind) || !validCount(row.count) || typeof row.at !== 'string'
      || !Number.isFinite(Date.parse(row.at))) { invalidRows++; continue; }
    const old = totals.get(row.kind) ?? { count: 0, observations: 0 };
    if (!Number.isSafeInteger(old.count + row.count)) throw new Error('Safety count exceeds exact integer range');
    totals.set(row.kind, { count: old.count + row.count, observations: old.observations + 1 });
  }
  return {
    ok: invalidRows === 0, scope: 'recorded-observations', window: 'all-time', invalidRows,
    rows: safetyKinds.map(kind => ({ kind, count: totals.get(kind)?.count ?? null,
      observations: totals.get(kind)?.observations ?? 0,
      status: invalidRows ? 'incomplete' : totals.has(kind) ? 'measured' : 'unmeasured' })),
  };
}

/** Start-token group of `browser kpi`: catalog estimates; a failed estimate is «unmeasured», never zero. */
export function browserStartTokens(): ReturnType<typeof browserTokenKpi> | { status: 'unmeasured'; reason: string } {
  try { return browserTokenKpi(); }
  catch (error) { return { status: 'unmeasured', reason: error instanceof Error ? error.message : 'Start-token estimate unavailable' }; }
}

export function registerBrowserSafetyKpi(browser: Command, log: (s: string) => void,
  exit: (n: number) => void, root: () => string = getElanousConfigDir): void {
  const fail = (message: string, json?: boolean) => {
    log(json ? JSON.stringify({ ok: false, reason: message }) : message);
    exit(1);
  };
  browser.command('safety-record').description('Append a safety observation count (zero means checked; no secret values)')
    .requiredOption('--kind <kind>', safetyKinds.join(' | '))
    .requiredOption('--count <n>', 'Nonnegative integer count for this observation; additive, not a cumulative total')
    .option('--json', 'Machine-readable result')
    .action((o: { kind: string; count: string; json?: boolean }) => {
      if (!validKind(o.kind) || !/^\d+$/.test(o.count) || !validCount(Number(o.count)))
        return fail('Use a known safety kind and a nonnegative safe integer count', o.json);
      try {
        recordBrowserSafety(root(), o.kind, Number(o.count));
        log(o.json ? JSON.stringify({ ok: true }) : 'Safety observation recorded');
      } catch { fail('Cannot record safety observation', o.json); }
    });
  browser.command('kpi').description('Browser KPIs: safety observations and startup token estimates; missing measurements are not zero')
    .option('--safety', 'Show injection attempts, blocks, cards and canary appearances (always included)')
    .option('--json', 'Machine-readable result')
    .action((o: { json?: boolean }) => {
      try {
        const report = browserSafetyKpi(root());
        const startTokens = browserStartTokens();
        const tokenLines = 'bundles' in startTokens ? [
          `Browser startup tokens (estimated) — reference: ${startTokens.baseline.name} ${startTokens.baseline.startTokens}`,
          'Bundle\tExposure\tTools\tStart tokens\tReference ratio',
          ...startTokens.bundles.map(row => `${row.bundle}\t${row.exposure}\t${row.toolCount}\t${row.startTokens}\t${row.baselineRatio.toFixed(4)}`),
          startTokens.scope, startTokens.comparison,
        ] : [`Browser startup tokens: unmeasured — ${startTokens.reason}`];
        log(o.json ? JSON.stringify({ ...report, startTokens }) : ['Browser safety · recorded observations · all time',
          'Kind\tCount\tStatus', ...report.rows.map(r => `${r.kind}\t${r.count ?? 'unknown'}\t${r.status}`),
          ...(report.invalidRows ? [`Invalid observations: ${report.invalidRows}. Repair the ledger before interpreting totals.`] : []),
          '', ...tokenLines].join('\n'));
        if (!report.ok) exit(1);
      } catch { fail('Cannot read safety observations', o.json); }
    });
}
