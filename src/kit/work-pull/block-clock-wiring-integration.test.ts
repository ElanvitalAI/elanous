import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveBlockView } from './block-view.js';
import { isAwaitingJudge, syncBlockClock } from '../../fed-state/block-clock.js';
import { liveCellLanes } from '../../steward/space/sources.js';
import { parseMergeLog } from '../../release-loop/green-triage.js';
import { workNext } from '../../steward/space/work-next.js';

test('real triage lanes protect clock sweep and assignment view, while ordinary blocks expire', () => {
  const root = mkdtempSync(join(tmpdir(), 'block-clock-wiring-'));
  try {
    const version = '0.3.39';
    const now = Date.parse('2026-12-01T03:00:00Z');
    const at = '2026-12-01T00:00:00Z';
    const clock = { answerMin: 45, escalateMin: 65, releaseMin: 90, escalateTo: 'OP', escalateLadder: ['OP'], sender: 'BLOCK-CLOCK' };
    const cells = [
      { id: 'MERGED', title: 'merged', status: 'yellow', updatedAt: at, evidence: 'PR #40000 merged · PREGATE-GREEN/40000-df730c26eafa-minim5' },
      { id: 'NORMAL', title: 'normal', status: 'yellow', updatedAt: at, evidence: 'work in progress' },
    ];
    const lanes = liveCellLanes(version, cells, { triage: { merged: parseMergeLog(`${'a'.repeat(40)}\tfix: merged (#40000)`), greenLanes: ['40000-df730c26eafa-minim5'] } }).cells;
    const blocks = cells.map((c) => ({ op: 'block' as const, at, version, cell: c.id, by: 'HAND-1', on: 'JUDGE-BUTLER' }));
    mkdirSync(join(root, 'steward'), { recursive: true });
    writeFileSync(join(root, 'steward', 'cell-blocks.jsonl'), blocks.map((b) => JSON.stringify(b)).join('\n') + '\n');
    const view = liveBlockView(version, { parentOf: () => 'TC' }, [], root, clock, true, () => lanes);
    const released: string[] = [];
    syncBlockClock(blocks.map((b) => ({ ...b, answered: false, awaitingJudge: isAwaitingJudge(b, lanes) })), {
      stateRoot: root, now: new Date(now), clock, isCoordinator: () => false, coordinatorOf: () => 'OP', post: () => null,
      release: (b) => { released.push(b.cell); return true; }, note: () => true,
    });
    expect(released).toEqual(['NORMAL']);
    expect(view.clockOf(cells[0]!, now)).toBe('unanswered');
    expect(view.stateOf(cells[0]!, 'HAND-1', now)).toBe('blocked');
    expect(view.stateOf(cells[1]!, 'HAND-1', now)).toBe('ready');
    const unknown = liveBlockView(version, { parentOf: () => 'TC' }, [], root, clock, true, () => null);
    expect(unknown.stateOf(cells[0]!, 'HAND-1', now)).toBe('blocked');
    let writes = 0;
    const result = workNext('HAND-1', {
      now: () => now, version, cells: () => [cells[0]!], scopeOf: () => 'TC', lastActiveMs: () => undefined,
      blockOf: (c) => view.stateOf(c, 'HAND-1', now), isCoordinator: () => false, isJudge: () => false,
      swap: () => { writes++; return { outcome: 'swapped' as const }; },
    });
    expect(result.code).not.toBe(0);
    expect(writes).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
