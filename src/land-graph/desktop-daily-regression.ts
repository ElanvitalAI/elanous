// Daily real-host regression: persist evidence before handoff so a board outage never repeats desktop actions.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { desktopAtCut, defaultSuiteDir, readLedger, type GateTable } from './desktop-scenario-suite.js';
import type { ChecklistAddInput } from '../release-loop/checklist.js';

export type DailyDeps = {
  dir: string; now: Date; cut: string; version: string;
  run: (cut: string, dir: string) => Promise<GateTable>;
  handoff: (version: string, cell: ChecklistAddInput) => Promise<void>;
};
type DailyReceipt = { day: string; version: string; table: GateTable; handedOff: string[] };

export function failureCells(receipt: DailyReceipt): ChecklistAddInput[] {
  return receipt.table.rows.filter(row => row.result !== 'pass').map(row => ({
    id: `DESKTOP-REGRESSION-${receipt.day}-${row.os}-${row.slot}-${row.flow}`.toUpperCase(),
    title: `Repair desktop ${row.flow} on ${row.os} slot ${row.slot}`,
    dispatchKind: 'code', priority: 'P1', disposition: 'block', security4: 'unknown',
    origin: { by: 'generator', generator: 'desktop-daily-regression', purpose: 'work' },
    refs: ['graphs/policies/desktop-scenarios/suite.yaml', 'src/land-graph/desktop-scenario-suite.ts'],
    body: `Daily desktop regression: ${row.result}. Cut ${receipt.table.cut}; run ${receipt.table.runId}; step ${row.failedStep ?? 'host unavailable'}; frame ${row.lastFrameHash ?? 'unavailable'}. Inspect the receipt before dispatching a repair.`,
    doneCriterion: `The ${row.flow} flow on ${row.os} slot ${row.slot} passes a real-host desktop suite rerun.`,
  }));
}

export async function runDesktopDailyRegression(deps: DailyDeps) {
  const day = deps.now.toISOString().slice(0, 10);
  const dir = join(deps.dir, day);
  mkdirSync(dir, { recursive: true });
  const lock = join(deps.dir, 'daily.lock');
  try { mkdirSync(lock); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw Error('Desktop regression is locked; inspect the running graph before recovering daily.lock.');
    throw error;
  }
  try {
    writeFileSync(join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, at: deps.now.toISOString(), cut: deps.cut }));
    const save = (receipt: DailyReceipt) => {
      const file = join(deps.dir, receipt.day, 'daily.json');
      writeFileSync(`${file}.tmp`, JSON.stringify(receipt, null, 2) + '\n');
      renameSync(`${file}.tmp`, file);
    };
    const handoff = async (receipt: DailyReceipt) => {
      for (const cell of failureCells(receipt)) {
        if (receipt.handedOff.includes(cell.id)) continue;
        await deps.handoff(receipt.version, cell);
        receipt.handedOff.push(cell.id);
        save(receipt);
      }
    };
    // Recover pending handoffs even when the outage crossed UTC midnight.
    for (const priorDay of readdirSync(deps.dir).filter(name => /^\d{4}-\d{2}-\d{2}$/.test(name) && name < day).sort()) {
      const priorFile = join(deps.dir, priorDay, 'daily.json');
      if (existsSync(priorFile)) await handoff(JSON.parse(readFileSync(priorFile, 'utf8')));
    }
    const file = join(dir, 'daily.json');
    const reused = existsSync(file);
    const completed = readLedger(dir).filter((row): row is GateTable => row.kind === 'gate-table').at(-1);
    const receipt: DailyReceipt = reused ? JSON.parse(readFileSync(file, 'utf8')) : {
      day, version: deps.version, table: completed ?? await deps.run(deps.cut, dir), handedOff: [],
    };
    if (!reused) save(receipt);
    await handoff(receipt);
    writeFileSync(join(deps.dir, 'latest.json'), JSON.stringify(receipt) + '\n');
    return { day, reused, verdict: receipt.table.verdict, cells: receipt.handedOff, receipt: file };
  } finally { rmSync(lock, { recursive: true }); }
}

export async function desktopDailyMain() {
  const { resourceFacts } = await import('../kit/resource-facts/index.js');
  const { readBoardRecord } = await import('../release-loop/current-board.js');
  const { addItem, listChecklist } = await import('../release-loop/checklist.js');
  const version = readBoardRecord()?.current;
  if (!version) throw Error('No current board: restore the board record before running desktop regression.');
  const cut = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: resolve(import.meta.dir, '../..'), encoding: 'utf8' }).trim();
  const result = await runDesktopDailyRegression({
    dir: join(defaultSuiteDir(), 'daily'), now: new Date(), cut, version,
    run: (sha, dir) => desktopAtCut(sha, dir, resourceFacts({ fresh: true }).hosts),
    handoff: async (board, cell) => {
      if (!listChecklist(board).items.some(item => item.id === cell.id)) addItem(board, { ...cell, origin: cell.origin });
    },
  });
  console.log(JSON.stringify({ outcome: result.verdict === 'pass' ? 'ok' : 'fail', ...result }));
}
if (import.meta.main) await desktopDailyMain();
