import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { releaseLedgerRoot } from '../../../instance/resolve.js';
import { applyBlockAnswer } from '../../../kit/mail-route/block-answer.js';
import { liveApplyDeps, retryBlockReleaseNotices } from '../../../kit/mail-route/block-answer-live.js';
import { readStage, stageLedgerPath } from '../../../kit/stage-ledger/index.js';
import { ASSIGN_STAGE } from '../../../kit/stage-ledger/assign.js';
import { blockAnswersPath, pendingBlockReleaseNotices, readBlockAnswers } from '../../../kit/work-pull/block-answers.js';
import { closeCellBlock, withCellBlockLedger } from '../../../kit/work-pull/block-close.js';
import { liveBlockView } from '../../../kit/work-pull/block-view.js';
import { addItem, listChecklist } from '../../../release-loop/checklist.js';
import { cellBlocksPath, openBlocks, readCellBlockRows } from '../../../steward/space/cell-block.js';

test('release retries partial writes and notifies once without closing a later block', () => {
  const root = mkdtempSync(join(tmpdir(), 'block-release-answer-retry-'));
  setElanousConfigDir(root);
  try {
    const version = '0.4.7';
    const cell = 'SYNTHETIC-RELEASE-ANSWER';
    addItem(version, { id: cell, title: 'Parked work', owner: 'OP' });
    const item = () => listChecklist(version).items.find((entry) => entry.id === cell)!;
    const parkedAt = new Date(Date.parse(item().updatedAt) + 1);
    const block = { op: 'block', version, cell, at: parkedAt.toISOString(), by: 'HAND-1', on: 'REVIEWER' } as const;
    const path = cellBlocksPath(root);
    const answerPath = blockAnswersPath(root);
    withCellBlockLedger(path, (append) => append(block));
    const open = () => openBlocks(readCellBlockRows(path), version).get(cell);
    const now = new Date(parkedAt.getTime() + 60_000);
    const live = liveApplyDeps(now, 'OP', true, 'steward:mail', root);
    const manualLive = liveApplyDeps(now, 'OP', false, 'work-answer', root);
    const posted = new Set<string>();
    const deps = { ...live, post: (key: string) => { posted.add(key); return 1; } };
    const decision = { verdict: 'answer', pattern: 'A', action: 'release', text: 'Return this cell to the pool.', rule: 0 } as const;

    mkdirSync(answerPath);
    expect(applyBlockAnswer(block, decision, deps).written).toBe(false);
    expect(open()?.at).toBe(block.at);
    expect(item().owner).toBe('OP');
    expect(posted.size).toBe(0);
    rmdirSync(answerPath);

    expect(applyBlockAnswer(block, decision, { ...deps, resume: () => false }).written).toBe(false);
    expect(open()?.at).toBe(block.at);
    expect(pendingBlockReleaseNotices(answerPath)).toHaveLength(1);
    const view = liveBlockView(version, { parentOf: () => 'OP' }, [], root, null, true);
    expect(view.answeredAt(item())).toBeUndefined();
    expect(closeCellBlock(path, {
      disposition: 'close-only', blockAt: block.at, row: { ...block, op: 'resume', at: now.toISOString() },
    })).toBe(false);

    const stageRoot = releaseLedgerRoot();
    const stagePath = stageLedgerPath(stageRoot, ASSIGN_STAGE);
    expect(stagePath.startsWith(`${root}/`)).toBe(true);
    const backup = `${stagePath}.test-backup`;
    mkdirSync(dirname(stagePath), { recursive: true });
    if (existsSync(stagePath)) renameSync(stagePath, backup);
    mkdirSync(stagePath);
    expect(retryBlockReleaseNotices(root, deps, () => true)[0]?.written).toBe(false);
    expect(posted.size).toBe(0);
    expect(open()).toBeUndefined();
    expect(item().owner).toBeUndefined();
    expect(pendingBlockReleaseNotices(answerPath)).toHaveLength(1);
    rmdirSync(stagePath);
    if (existsSync(backup)) renameSync(backup, stagePath);

    const newer = { ...block, at: new Date(now.getTime() + 1).toISOString() };
    withCellBlockLedger(path, (append) => append(newer));
    expect(retryBlockReleaseNotices(root, { ...deps, post: () => null }, () => true)[0]?.written).toBe(false);
    expect(retryBlockReleaseNotices(root, deps, () => true)[0]?.written).toBe(true);
    expect(retryBlockReleaseNotices(root, deps, () => true)).toHaveLength(0);
    expect(open()?.at).toBe(newer.at);
    expect(readBlockAnswers(answerPath)).toHaveLength(1);
    expect(posted.size).toBe(1);

    expect(deps.answer(newer, { pattern: 'B', action: 'proceed', text: 'Proceed.' })).toBe(true);
    const manual = { pattern: 'manual', action: 'release', text: 'Return to the pool.', releaseNotice: { to: newer.by, body: 'Return to the pool.' } } as const;
    expect(manualLive.answer(newer, manual)).toBe(true);
    expect(readBlockAnswers(answerPath).map((row) => row.action)).toEqual(['release', 'proceed']);
    expect(retryBlockReleaseNotices(root, deps, () => true)[0]?.written).toBe(true);
    expect(open()).toBeUndefined();
    expect(posted.size).toBe(2);
    const returns = readStage(stageRoot, ASSIGN_STAGE).filter((row) =>
      row.subject === cell && row.phase === 'request' && row.meta?.field === 'writer' && row.meta?.to === null);
    expect(returns).toHaveLength(1);
    expect(returns[0]?.meta?.from).toBe(block.by);
    live.close();
    manualLive.close();
  } finally {
    resetElanousConfigDir();
    rmSync(root, { recursive: true, force: true });
  }
});
