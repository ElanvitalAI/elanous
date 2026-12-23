import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseTrainSituations } from '../../../land-graph/train/adapt.js';
import { superviseRefusals, type Row } from '../../../land-graph/train/refusals.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

export async function runSizeWaitScene(ctx: SimWorldScenarioContext) {
  const table = parseTrainSituations(readFileSync(new URL('../../../../graphs/land/train-situations.yaml', import.meta.url), 'utf8')).refusals!;
  const now = Date.parse('2026-12-22T18:00:00Z');
  const prs = [48856, 49043, 49067, 49072, 49105, 49278, 49304, 49359, 49392, 49400, 49403, 49449];
  const ledger = join(ctx.universeRoot, 'train.jsonl');
  const rows: Row[] = Array.from({ length: 44 }, (_, i) => ({
    at: new Date(now - (44 - i) * 1000).toISOString(), event: 'train.intake-skip',
    skipped: [{ pr: prs[i % 12], kind: 'defer', reason: 'size', why: 'train composition: size' }],
  }));
  writeFileSync(ledger, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  const input = readFileSync(ledger, 'utf8').trim().split('\n').map(line => JSON.parse(line) as Row);
  const supervise = (t: typeof table) => superviseRefusals({ rows: input, history: [], t, nowMs: now, accountable: 'TRAIN-MANAGER', upOf: () => null });
  const actual = supervise(table);
  // Disable just the repair's size classification; the identical scene must expose the old incident.
  const disabled = { ...table, waits: { ...table.waits!, rules: table.waits!.rules.map(rule => ({ ...rule, match: rule.match.filter(m => m.code !== 'size') })) } };
  const control = supervise(disabled);
  const wait = actual.now.waits.find(w => w.id === 'train-queue');
  const good = actual.now.total === 0 && actual.acts.length === 0 && wait?.count === 12 && wait.owner === 'TRAIN-MANAGER';
  const redControl = control.now.total === 44 && control.now.top[0]?.code === 'size' && control.now.top[0]?.prs === 12 && control.acts.some(a => a.category === 'unclassified-refusal' && a.code === 'size');
  ctx.recorder.event('size-wait-regression', { total: actual.now.total, acts: actual.acts.length, wait, control: control.now.top, controlActs: control.acts });
  return good && redControl ? { ok: true as const } : simWorldFailure(JSON.stringify({ good, redControl, actual: actual.now, control: control.now }), 'size wait classification regression');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FAIL-STRUCT-25A803640E1B0DC5D559-1422',
  title: 'Train size waits do not become refusal incidents',
  run: runSizeWaitScene,
}];
