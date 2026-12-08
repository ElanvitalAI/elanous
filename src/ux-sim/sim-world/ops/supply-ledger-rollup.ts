import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { dispatchDeclaredGraphExternalEvent } from '../../../graph-runner/graph-events.js';
import { appendReceiptRow, readReceiptRows } from '../../../kit/receipt/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const graphPath = resolve(import.meta.dir, '../../../../graphs/triggers/receipt-ledger-rollup.yaml');
const modulePath = resolve(import.meta.dir, '../../../graph-runner/graph-events.ts');

async function run(ctx: SimWorldScenarioContext, interrupted: boolean): Promise<SimWorldScenarioOutcome> {
  const root = ctx.universeRoot;
  const ledgerDir = join(root, 'land-graph');
  mkdirSync(ledgerDir, { recursive: true });
  const file = join(ledgerDir, 'receipts.jsonl');
  appendReceiptRow(file, { at: '2020-01-01T12:00:00Z', kind: 'land', pr: ctx.seed });
  appendReceiptRow(file, { at: new Date().toISOString(), kind: 'land', pr: ctx.seed + 100 });
  const raw = readFileSync(file, 'utf8');
  const old = raw.split('\n')[0];
  const archive = `${file}.d/20200101.jsonl.gz`;
  if (interrupted) {
    const childSource = `import { dispatchDeclaredGraphExternalEvent } from ${JSON.stringify(modulePath)};
      const root = ${JSON.stringify(root)};
      await dispatchDeclaredGraphExternalEvent(${JSON.stringify(graphPath)}, { eventId: 'crash', type: 'ledger.rollup.tick', dedupeKey: 'crash', at: new Date().toISOString(), sequence: 0, payload: {} },
        { registryRoot: root, stateRoot: root, runRoot: root, graphRunOptions: { quiet: true, deps: { root, toolNode: { receiptRollupAfterArchive() { process.exit(73); } } } } });`;
    const child = spawnSync(process.execPath, ['-e', childSource], { encoding: 'utf8' });
    if (child.status !== 73 || !existsSync(archive) || readFileSync(file, 'utf8') !== raw) return { ok: false, reason: 'interrupt', diff: `archive interruption failed: ${child.status} ${child.stderr}` };
  }
  const dispatch = async (sequence: number) => dispatchDeclaredGraphExternalEvent(graphPath, {
    eventId: `rollup-${ctx.seed}-${sequence}`, type: 'ledger.rollup.tick', dedupeKey: `rollup-${ctx.seed}-${sequence}`,
    at: new Date().toISOString(), sequence, payload: {},
  }, { registryRoot: root, stateRoot: root, runRoot: root, graphRunOptions: { quiet: true, deps: { root } } });
  const first = await dispatch(1);
  const second = interrupted ? await dispatch(2) : undefined;
  if (first.disposition !== 'started' || first.state?.status !== 'done' || (second && (second.disposition !== 'started' || second.state?.status !== 'done'))) {
    return { ok: false, reason: 'dispatch', diff: JSON.stringify({ first, second }) };
  }
  if (!existsSync(archive)) return { ok: false, reason: 'archive', diff: `missing archive: ${JSON.stringify(first)}` };
  const uncompressed = gunzipSync(readFileSync(archive)).toString('utf8');
  const rows = readReceiptRows<{ kind: string; day?: string; count?: number }>(file);
  const summaries = rows.filter(row => row.kind === 'ledger.rollup.summary' && row.day === '2020-01-01');
  const checks: Array<[string, boolean]> = [
    ['original rows preserved', readFileSync(file, 'utf8').startsWith(raw)],
    ['archive exact old row', uncompressed === `${old}\n`],
    ['summary exactly once with matching count', summaries.length === 1 && summaries[0]?.count === 1],
    ['recent date not archived', !existsSync(`${file}.d/${new Date().toISOString().slice(0, 10).replaceAll('-', '')}.jsonl.gz`)],
  ];
  for (const [name, ok] of checks) {
    ctx.recorder.event('ledger.rollup.check', { name, ok });
    if (!ok) return { ok: false, reason: name, diff: name };
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'LEDGER-ROLLUP-CORE', title: 'Old receipts are compressed without losing raw rows', run: ctx => run(ctx, false) },
  { id: 'LEDGER-ROLLUP-EDGE', title: 'Restart after archive produces no duplicate summary', run: ctx => run(ctx, true) },
];
