import { readTriggerDecl } from '../../../loops/trigger-declaration.js';
import { parse } from 'yaml';
import { runDesktopDailyRegression } from '../../../land-graph/desktop-daily-regression.js';
import { desktopAtCut } from '../../../land-graph/desktop-scenario-suite.js';
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const packRoot = resolve(import.meta.dir, '../../worlds');

test('Daily desktop regression runs once and hands failures to repair cells', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'sim-desktop-daily-'));
  try {
    const out = await runSimWorldPackInProcess({
      world: 'supervisors',
      packRoot,
      only: 'GOAL-RTCU-DESKTOP-SCENARIO-SUITE-NEXT-PROOF',
      seed: 1,
      engine: 'both',
      expectFile: join(packRoot, 'expect/supervisors/rtcu-desktop-scenario-suite-next.json'),
      expectBaseFile: null,
      runDir,
    });
    expect(out.rows.map((row) => [row.engine, row.actual, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', 'pass', null],
      ['graph', 'pass', 'pass', null],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 30_000);

// The shipped scheduler must discover the graph and resolve its real command recipe.
test('daily graph has a scheduled production entry point', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  const file = 'graphs/desktop-daily-regression/graph.yaml';
  const decl = readTriggerDecl(file, root);
  expect(decl).toMatchObject({ graphId: 'desktop-daily-regression', cron: '0 9 * * *' });
  const recipes = parse(readFileSync(join(root, 'graphs/desktop-daily-regression/recipes.yaml'), 'utf8'));
  expect(recipes.run.command).toContain('desktop-daily-regression.ts');
  expect(recipes.run.command).toContain('desktopDailyMain()');
});

test('an outage across midnight retains the original board and blocks concurrent runs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'desktop-midnight-'));
  let runs = 0;
  const boards: string[] = [];
  const run = async (cut: string, ledger: string) => { runs++; return desktopAtCut(cut, ledger, []); };
  const base = { dir, now: new Date('2026-12-20T23:59:00Z'), cut: 'abcdef1', version: '9.9.9', run };
  try {
    await expect(runDesktopDailyRegression({ ...base, handoff: async () => { throw Error('board down'); } })).rejects.toThrow('board down');
    let concurrentRejected = false;
    const result = await runDesktopDailyRegression({ ...base, version: '9.9.10', now: new Date('2026-12-21T09:00:00Z'),
      handoff: async (board) => {
        boards.push(board);
        if (concurrentRejected) return;
        await expect(runDesktopDailyRegression({ ...base, handoff: async () => {} })).rejects.toThrow('Desktop regression is locked');
        concurrentRejected = true;
      },
    });
    expect(runs).toBe(2);
    expect(result.verdict).toBe('missing');
    expect(boards).toEqual([...Array(16).fill('9.9.9'), ...Array(16).fill('9.9.10')]);
    expect(result.cells).toHaveLength(16);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
