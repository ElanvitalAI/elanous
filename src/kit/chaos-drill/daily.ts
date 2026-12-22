// Observation: durable five-row daily report and the existing chaos timeline.
// Judgment: existing injector verdicts and MTTR budgets; no second failure taxonomy.
// Recovery/handoff: injector rollback, then the existing healer owner and gap in each row.
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import type { ChaosCatalog } from './catalog.js';
import { runDrill, type DrillResult } from './executor.js';

export interface LadderLevel { level: string; monkey: string }
export function loadImmuneLadder(catalog: ChaosCatalog): LadderLevel[] {
  const doc = parse(readFileSync(resolve(import.meta.dir, '../../../graphs/policies/immune-ladder.yaml'), 'utf8'));
  const levels: LadderLevel[] = doc?.levels;
  if (!Array.isArray(levels) || levels.length !== 5 || levels.some((r, i) =>
    r?.level !== `L${i + 1}` || !catalog.monkeys.some(m => m.id === r.monkey && m.universes.includes('sim')))) {
    throw new Error('Immune ladder must declare L1 through L5 with existing simulation injectors');
  }
  return levels;
}

export interface DailyDrillRow extends LadderLevel {
  owners: readonly string[];
  result: DrillResult | null;
  error: string | null;
}
export const dailyDrillPath = (root: string) => join(root, 'chaos/immune-ladder.json');

export async function runDailyLadder(catalog: ChaosCatalog, root: string, now = new Date()) {
  const levels = loadImmuneLadder(catalog);
  const rows: DailyDrillRow[] = [];
  for (const level of levels) {
    const owners = catalog.monkeys.find(m => m.id === level.monkey)!.expect.healBy;
    const universe = mkdtempSync(join(tmpdir(), 'immune-ladder-'));
    try {
      const result = await runDrill(catalog, level.monkey, { universe: 'sim', root: universe, ledgerRoot: root, now });
      rows.push({ ...level, owners, result, error: null });
    } catch (error) {
      // A broken injector must not suppress the remaining levels or masquerade as a green day.
      rows.push({ ...level, owners, result: null, error: error instanceof Error ? error.message : String(error) });
    } finally { rmSync(universe, { recursive: true, force: true }); }
  }
  const report = { at: now.toISOString(), day: now.toISOString().slice(0, 10), universe: 'sim',
    pass: rows.every(r => r.result?.verdict === 'PASS' && !r.error), rows };
  const path = dailyDrillPath(root);
  mkdirSync(dirname(path), { recursive: true });
  const staging = mkdtempSync(join(dirname(path), '.daily-'));
  try {
    writeFileSync(join(staging, 'report.json'), JSON.stringify(report, null, 2) + '\n');
    renameSync(join(staging, 'report.json'), path);
  } finally { rmSync(staging, { recursive: true, force: true }); }
  return { ok: report.pass, outcome: report.pass ? 'ok' : 'fail', result: report };
}
