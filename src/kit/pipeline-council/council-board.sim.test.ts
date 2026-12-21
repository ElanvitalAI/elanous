// CORE4-COUNCIL-WHOLE-BOARD · #47072 r1 m4 · r1b — each meeting keeps ITS board: one directory per graph run id. A detached
// `eln fed board --write` (shared cos/board/board.json) or a second meeting started between this meeting's nodes never changes the
// board its core4 rows cite · a foreign pinned board = fail · the real graph run twice at once keeps minutes ⊕ core4 per board.
import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runGraph } from '../../graph-runner/runner.js';
import { councilReadings, world } from '../../ux-sim/sim-world/supervisors/CORE4-COUNCIL-WHOLE-BOARD-PROOF.js';
import { councilHome, liveIo, meetingDir, runCouncilNode } from './node.js';

const rowsOf = (root: string) => readFileSync(join(councilHome(root), 'core4.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { board: string });

test('interleaved meetings A and B (in-process) · a swapped shared board · each core4 cites its own board · a foreign pin fails', async () => {
  const root = mkdtempSync(join(tmpdir(), 'council-board-'));
  try {
    writeFileSync(join(root, 'readings.json'), JSON.stringify(councilReadings()));
    writeFileSync(join(root, 'a.json'), JSON.stringify([world(1), world(1)]));
    writeFileSync(join(root, 'b.json'), JSON.stringify([world(3), world(3)]));
    const io = { ...liveIo, capacity: () => [], post: () => {} };
    const meeting = (runId: string, file: string) => {
      const outputs: Record<string, Record<string, unknown>> = {};
      const vars = { stateRoot: root, readingsFile: join(root, 'readings.json'), boardInputsFile: join(root, file) };
      return async (operation: string) => (outputs[operation] = await runCouncilNode({ runId, nodeInput: { operation }, input: { vars }, outputs } as never, io) as Record<string, unknown>);
    };
    const A = meeting('run-A', 'a.json'); const B = meeting('run-B', 'b.json');
    // a dead meeting (no node touched it for a day) is pruned · a meeting whose last node ran minutes ago is kept
    const dead = meetingDir(root, { runId: 'run-dead' }); const slow = meetingDir(root, { runId: 'run-slow' });
    mkdirSync(dead, { recursive: true }); mkdirSync(slow, { recursive: true });
    const day = new Date(Date.now() - 86_400_000); utimesSync(dead, day, day);
    const recent = new Date(Date.now() - 10 * 60_000); utimesSync(slow, recent, recent);
    expect((await A('board')).judgement).toBe(3);   // refused-while-idle · organs-disagree · per-host-slot-cap
    expect([existsSync(dead), existsSync(slow)]).toEqual([false, true]);   // refused-while-idle · organs-disagree · per-host-slot-cap
    await B('board');                                   // meeting B starts while A is between nodes
    const b = await B('board-recheck');
    const a = await A('board-recheck');
    expect(a.id).not.toBe(b.id);
    writeFileSync(join(root, 'cos/board/board.json'), JSON.stringify({ id: 'board-someoneelse', core4: { board: 'board-someoneelse', rows: [], escalations: [] } }));
    expect((await B('core4')).outcome).toBe('ok');
    expect((await A('core4')).outcome).toBe('ok');
    const rows = rowsOf(root);
    expect(new Set(rows.map(r => r.board))).toEqual(new Set([String(a.id), String(b.id)]));
    // a pinned board that is not this meeting's is a failure, never an empty success
    writeFileSync(join(meetingDir(root, { runId: 'run-A' }), 'meeting-board.json'), JSON.stringify({ id: 'board-x', core4: { board: 'board-x', rows: [], escalations: [] } }));
    expect((await A('core4')).outcome).toBe('fail');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('the real council graph run twice at once — minutes and core4 rows stay with each run\'s board', async () => {
  const root = mkdtempSync(join(tmpdir(), 'council-board-graph-'));
  try {
    writeFileSync(join(root, 'readings.json'), JSON.stringify(councilReadings()));
    writeFileSync(join(root, 'a.json'), JSON.stringify([world(1), world(1)]));
    writeFileSync(join(root, 'b.json'), JSON.stringify([world(3), world(3)]));
    const run = (file: string) => runGraph(resolve(import.meta.dir, '../../../graphs/triggers/pipeline-council.yaml'), {
      input: { vars: { stateRoot: root, readingsFile: join(root, 'readings.json'), boardInputsFile: join(root, file) } }, deps: { root }, pinChildUniverse: true, quiet: true,
    } as never) as Promise<{ status: string }>;
    const [ra, rb] = await Promise.all([run('a.json'), run('b.json')]);
    expect([ra.status, rb.status]).toEqual(['done', 'done']);
    const minutes = readFileSync(join(councilHome(root), 'minutes.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { board: string; core4: string });
    expect(minutes).toHaveLength(2);
    expect(new Set(minutes.map(m => m.board)).size).toBe(2);
    for (const m of minutes) expect(m.core4.startsWith(m.board)).toBe(true);
    const rows = rowsOf(root);
    for (const m of minutes) expect(rows.some(r => r.board === m.board)).toBe(true);
    expect(rows.every(r => minutes.some(m => m.board === r.board))).toBe(true);
    expect(existsSync(join(councilHome(root), 'meetings', 'local'))).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
