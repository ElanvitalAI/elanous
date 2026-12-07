import { expect, setSystemTime, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { blockClockRelease, syncBlockClock } from '../../../fed-state/block-clock.js';
import { appendBlockAnswer } from '../../../kit/work-pull/block-answers.js';
import { closeCellBlock, withCellBlockLedger } from '../../../kit/work-pull/block-close.js';
import { addItem, listChecklist, setWriterIf, swapOwnerIf } from '../../../release-loop/checklist.js';
import { openBlocks, readCellBlockRows, workBlock, type CellBlockRow } from '../../../steward/space/cell-block.js';

test('BLOCK-RELEASE-CLEARS-OP-OWNER clears a parked owner and protects reassigned cells', () => {
  const root = mkdtempSync(join(tmpdir(), 'block-pool-return-'));
  setElanousConfigDir(root);
  try {
    const version = '0.4.7';
    const available = 'SYNTHETIC-BLOCK';
    const reassigned = 'SYNTHETIC-REASSIGNED';
    const answered = 'SYNTHETIC-ANSWERED';
    const sameMillisecond = 'SYNTHETIC-SAME-MILLISECOND';
    const cells = [available, reassigned, answered, sameMillisecond];
    for (const id of cells) addItem(version, { id, title: 'Parked work', owner: 'OP' });
    expect(swapOwnerIf(version, sameMillisecond, {
      expectedOwner: 'OP', to: 'TC', actor: 'OP', reason: 'Owner reassigned',
    }).outcome).toBe('swapped');
    const reassignedAt = listChecklist(version).items.find((item) => item.id === sameMillisecond)!.updatedAt;
    const at = new Date(Date.parse(reassignedAt) + 1).toISOString();
    const blocks = cells.map((cell) => ({
      op: 'block', version, cell, at: cell === sameMillisecond ? reassignedAt : at, by: 'HAND-1', on: 'REVIEWER',
    } satisfies CellBlockRow));
    const path = join(root, 'cell-blocks.jsonl');
    writeFileSync(path, blocks.map((block) => JSON.stringify(block)).join('\n') + '\n');
    expect(setWriterIf(version, reassigned, {
      expectedOwner: 'OP', expectedWriter: null, to: 'HAND-2', actor: 'OP', reason: 'New assignment',
    }).outcome).toBe('swapped');

    const now = new Date(Date.parse(at) + 120 * 60_000);
    const clock = { answerMin: 45, escalateMin: 65, releaseMin: 90, escalateTo: 'OP', escalateLadder: ['OP'], sender: 'BLOCK-CLOCK' };
    const result = syncBlockClock(blocks.map((block) => ({
      ...block, answered: block.cell === answered, answeredAtMs: block.cell === answered ? Date.parse(at) : undefined,
    })), {
      stateRoot: root, now, clock,
      isCoordinator: () => false, coordinatorOf: () => 'OP', post: () => null,
      release: blockClockRelease(path, now, clock.sender), note: () => true,
    });

    expect(result.released).toHaveLength(2);
    expect(result.closed).toHaveLength(1);
    const board = listChecklist(version);
    expect(board.items.find((item) => item.id === available)?.owner).toBeUndefined();
    expect(board.items.find((item) => item.id === reassigned)).toMatchObject({ owner: 'OP', writer: { seat: 'HAND-2' } });
    expect(board.items.find((item) => item.id === answered)?.owner).toBe('OP');
    expect(board.items.find((item) => item.id === sameMillisecond)?.owner).toBe('TC');
    const ambiguous = openBlocks(readCellBlockRows(path), version).get(sameMillisecond);
    expect(ambiguous?.at).toBe(reassignedAt);
    expect(swapOwnerIf(version, sameMillisecond, {
      expectedOwner: 'TC', to: null, actor: 'OP', reason: 'Resolve ambiguous legacy pool return',
    }).outcome).toBe('swapped');
    expect(blockClockRelease(path, now, clock.sender)({ ...ambiguous!, answered: false }, 'clock-release')).toBe(true);
    expect(openBlocks(readCellBlockRows(path), version).size).toBe(0);
  } finally {
    resetElanousConfigDir();
    rmSync(root, { recursive: true, force: true });
  }
});

test('a live block revision orders ownership writes within one millisecond', () => {
  const root = mkdtempSync(join(tmpdir(), 'block-pool-revision-'));
  const version = '0.4.7';
  const path = join(root, 'cell-blocks.jsonl');
  const at = new Date();
  setElanousConfigDir(root);
  setSystemTime(at);
  try {
    const parked = 'SYNTHETIC-PARKED';
    const assigned = 'SYNTHETIC-ASSIGNED';
    const legacy = 'SYNTHETIC-LEGACY-PARKED';
    addItem(version, { id: parked, title: 'Owned work', owner: 'HAND-1' });
    addItem(version, { id: assigned, title: 'Writer work', owner: 'OP' });
    addItem(version, { id: legacy, title: 'Legacy work', owner: 'HAND-1' });
    expect(setWriterIf(version, assigned, {
      expectedOwner: 'OP', expectedWriter: null, to: 'HAND-1', actor: 'OP', reason: 'Assign writer',
    }).outcome).toBe('swapped');
    for (const cell of [parked, assigned, legacy]) {
      const result = withCellBlockLedger(path, (record) => workBlock('HAND-1', cell, { on: 'TC', reason: 'Waiting for review' }, {
        version, now: () => Date.now(), scopeOf: () => 'OP', hq: 'OP', mail: () => undefined,
        record: (row) => record(cell === legacy ? { ...row, parkedRevision: undefined } : row),
        cells: () => listChecklist(version).items, blocks: () => readCellBlockRows(path),
        swap: (id, input) => swapOwnerIf(version, id, { ...input, captureParkedRevision: true }),
        setWriter: (id, input) => setWriterIf(version, id, { ...input, captureParkedRevision: true }),
      }));
      expect(result.code).toBe(0);
    }
    expect(swapOwnerIf(version, assigned, { expectedOwner: 'OP', to: 'TC', actor: 'OP', reason: 'Reassign owner' }).outcome).toBe('swapped');
    const release = blockClockRelease(path, at, 'BLOCK-CLOCK');
    for (const block of openBlocks(readCellBlockRows(path), version).values()) {
      expect(block.at).toBe(at.toISOString());
      expect(release({ ...block, answered: false }, 'clock-release')).toBe(true);
    }
    const board = listChecklist(version);
    expect(board.items.find((item) => item.id === parked)?.owner).toBeUndefined();
    expect(board.items.find((item) => item.id === assigned)?.owner).toBe('TC');
    expect(board.items.find((item) => item.id === legacy)?.owner).toBeUndefined();
  } finally {
    setSystemTime();
    resetElanousConfigDir();
    rmSync(root, { recursive: true, force: true });
  }
});

test('a stale block close cannot consume a replacement block', () => {
  const root = mkdtempSync(join(tmpdir(), 'block-close-replay-'));
  try {
    const path = join(root, 'cell-blocks.jsonl');
    const block = { op: 'block', at: new Date(0).toISOString(), version: '0.4.7', cell: 'SYNTHETIC-BLOCK', by: 'HAND-1', on: 'REVIEWER' } as const;
    const row = { ...block, op: 'resume', at: new Date(1).toISOString(), by: 'BLOCK-CLOCK' } as const;
    const close = (blockAt: string) => closeCellBlock(path, { blockAt, row, disposition: 'close-only' });
    withCellBlockLedger(path, (append) => append(block));
    expect(close(block.at)).toBe(true);

    const replacement = { ...block, at: new Date(2).toISOString() };
    withCellBlockLedger(path, (append) => append(replacement));
    expect(close(block.at)).toBe(true);
    expect(close(new Date(1).toISOString())).toBe(false);
    const rows = readCellBlockRows(path);
    expect(rows).toHaveLength(3);
    expect(openBlocks(rows, block.version).get(block.cell)).toEqual(replacement);

    appendBlockAnswer(join(root, 'block-answers.jsonl'), {
      op: 'answer', version: block.version, cell: block.cell, blockAt: replacement.at,
      at: new Date(3).toISOString(), on: block.on, by: block.on, pattern: 'manual',
      action: 'release', auto: false, source: 'work-answer', releaseNotice: { to: block.by, body: 'Return to pool.' },
    });
    expect(close(replacement.at)).toBe(false);
    expect(openBlocks(readCellBlockRows(path), block.version).get(block.cell)).toEqual(replacement);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
