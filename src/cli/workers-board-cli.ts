/**
 * `elanous workers-board` — the Agents/Workers Board in the current pane (DESKTOP-WORKERS-VIEW 워커 1단).
 *   (default)   live board: readWorkersSnapshot, redraw 2 s, re-read 30 s, q/esc quits
 *   --fixture <name>  print one snapshot and exit (empty|two-hands|ask-waiting|gaps)
 *   A board tab is read-only: it never assigns a cell, never spawns a worker (BURST-BOARD-GENERAL).
 */
import type { Command } from 'commander';
import { renderWorkersBoard, type WorkersSnapshot } from '../tui/widgets/scenes/workers-board.js';

const FIXTURES: Record<string, WorkersSnapshot> = {
  empty: { now: new Date('2026-12-03T00:00:00Z'), rows: [], gaps: [], parity: 'not-observed' },
  'two-hands': {
    now: new Date('2026-12-03T00:00:00Z'), rows: [
      { name: 'HAND-08', kind: 'fed', body: 'els agent', host: 'demo-host-1', state: 'busy', lastActMin: 12, msgs24h: 24, asksPending: 0 },
      { name: 'HAND-09', kind: 'fed', body: 'eln tab', host: 'demo-host-2', state: 'waiting', lastActMin: 3, msgs24h: 9, asksPending: 2 },
    ], gaps: [], parity: 'not-observed',
  },
  'ask-waiting': {
    now: new Date('2026-12-03T00:00:00Z'), rows: [
      { name: 'HAND-10', kind: 'fed', body: 'els agent', host: 'demo-host-3', state: 'waiting', lastActMin: 47, msgs24h: 18, msgs24hNote: 0, asksPending: 4 } as never,
    ], gaps: [], parity: 'not-observed',
  },
  gaps: { now: new Date('2026-12-03T00:00:00Z'), rows: [], gaps: ['seat-registry (no such file)', 'asks HAND-08 (db open failed)'], parity: 'not-observed' },
};

async function liveBoard(): Promise<void> {
  const { readWorkersSnapshot } = await import('../tui/widgets/scenes/workers-live.js');
  const out = process.stdout;
  const snapshot = async () => { try { return await readWorkersSnapshot({ env: process.env }); } catch { return null; } };
  let snap = await snapshot();
  let stop = false;
  const quit = () => { stop = true; };
  for (const sig of ['SIGHUP', 'SIGTERM'] as const) process.once(sig, quit);
  process.stdin.once('end', quit);
  let last = Date.now();
  let lastFrame = '';
  try {
    while (!stop) {
      if (Date.now() - last > 30_000) { last = Date.now(); snap = await snapshot(); }
      if (snap) {
        const lines = renderWorkersBoard(snap, out.columns ?? 120, 40);
        const frame = `\x1b[H${lines.map((l) => `${l}\x1b[K`).join('\n')}\x1b[J`;
        if (frame !== lastFrame) { out.write(frame); lastFrame = frame; }
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
  } finally {
    for (const sig of ['SIGHUP', 'SIGTERM'] as const) process.off(sig, quit);
    process.stdin.pause();
  }
}

export function registerWorkersBoardCommand(program: Command): void {
  const cmd = program.command('workers-board')
    .description('Agents/Workers Board — every worker: body · progress · asks pending (read-only)')
    .option('--fixture <name>', 'print one snapshot and exit (empty|two-hands|ask-waiting|gaps)')
    .option('--width <n>', 'render width for --fixture', '160')
    .action(async (opts: { fixture?: string; width: string }) => {
      const width = Number(opts.width) || 160;
      if (opts.fixture) {
        if (!FIXTURES[opts.fixture]) { console.error(`workers-board: unknown fixture «${opts.fixture}» — one of ${Object.keys(FIXTURES).join('|')}`); process.exitCode = 2; return; }
        console.log(renderWorkersBoard(FIXTURES[opts.fixture]!, width).join('\n'));
        return;
      }
      await liveBoard();
    });
}
