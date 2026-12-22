import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { debug } from '../debug/log.js';
import { DeviceFanoutError, newRunId, runDeviceFanout } from './fanout.js';

/** Real runs, never copied receipts. Each attempt uses the ordinary ledger/transport entry point.
 * Observation: durable series + run cards. Judgment: complete runs on the same roster.
 * Recovery: stop on the first failure; retain run IDs for inspection before a fresh rehearsal.
 */
export async function runDeviceFanoutSeries(stateRoot: string, selector: string, sentence: string, repeat: string) {
  const policy = parse(readFileSync(join(import.meta.dir, '../../graphs/policies/rtcu-fanout.yaml'), 'utf8'));
  const configured = Number(policy?.max_repeat);
  if (!Number.isSafeInteger(configured) || configured < 1) throw new DeviceFanoutError('Invalid fanout repetition policy');
  const max = Math.min(configured, Number.MAX_SAFE_INTEGER);
  const requested = Number(repeat);
  if (!/^[1-9]\d*$/.test(repeat) || !Number.isSafeInteger(requested) || requested > max) {
    throw new DeviceFanoutError(`Repeat must be a whole number from 1 to ${max}`);
  }
  const series = {
    kind: 'device-receipt-series' as const, seriesId: newRunId(), requested,
    status: 'failed' as 'failed' | 'complete', reason: '',
    runIds: [] as string[], consecutive: 0,
  };
  const dir = join(stateRoot, 'els', 'device-fanout-series');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, `${series.seriesId}.json`);
  const save = () => {
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(series)}\n`, { mode: 0o600 });
    renameSync(tmp, path);
  };
  let roster: string | undefined;
  save();
  for (let attempt = 0; attempt < requested; attempt++) {
    try {
      const card = await runDeviceFanout(stateRoot, selector, sentence);
      const nextRoster = JSON.stringify(card.receipts.map(row => [row.host, row.os, row.route]).sort());
      series.runIds.push(card.runId);
      if (card.status !== 'complete') series.reason = 'incomplete-run';
      else if (roster !== undefined && roster !== nextRoster) series.reason = 'device-roster-changed';
      roster = nextRoster;
    } catch {
      // Transport/ledger details and the user's sentence never enter the receipt.
      series.reason = 'run-unavailable';
    }
    if (series.reason) { save(); break; }
    series.consecutive++;
    if (series.consecutive === requested) series.status = 'complete';
    save();
  }
  debug.log('els.fanout', 'series-completed', series);
  return series;
}
