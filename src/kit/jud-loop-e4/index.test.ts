import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  emptyJudLoopE4State,
  judLoopE4Paths,
  loadJudLoopE4Policy,
  readJudLoopE4State,
  runJudLoopE4Tick,
  type E4CellCandidate,
  type OwnerFailureCard,
} from './index.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeFiveCandidates(): E4CellCandidate[] {
  return [
    { cellId: 'E4-CELL-1', owner: 'OWNER-ALPHA', prNumber: 42001, headSha: 'a1'.repeat(20), command: 'bun test e4-1.test.ts', version: '0.4.2' },
    { cellId: 'E4-CELL-2', owner: 'OWNER-BETA', prNumber: 42002, headSha: 'b2'.repeat(20), command: 'bun test e4-2.test.ts', version: '0.4.2' },
    { cellId: 'E4-CELL-3', owner: 'OWNER-GAMMA', prNumber: 42003, headSha: 'c3'.repeat(20), command: 'bun test e4-3.test.ts', version: '0.4.2' },
    { cellId: 'E4-CELL-4', owner: 'OWNER-DELTA', prNumber: 42004, headSha: 'd4'.repeat(20), command: 'bun test e4-4.test.ts', version: '0.4.2' },
    { cellId: 'E4-CELL-5', owner: 'OWNER-EPSILON', prNumber: 42005, headSha: 'e5'.repeat(20), command: 'bun test e4-5.test.ts', version: '0.4.2' },
  ];
}

test('JUD-LOOP-E4: 5 synthetic E4 cells -> 5 commands executed, receipts bound, failed cell sends 1 owner card, 0 hand tabs, 0 false signs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'jud-loop-e4-unit-'));
  dirs.push(root);
  const policy = loadJudLoopE4Policy();
  const now = new Date('2026-12-01T00:00:00.000Z');
  const candidates = makeFiveCandidates();
  const executedCommands: string[] = [];
  const attached: Array<{ cellId: string; line: string }> = [];
  const cards: OwnerFailureCard[] = [];

  const res = await runJudLoopE4Tick(
    {
      stateRoot: root,
      state: emptyJudLoopE4State(now),
      candidates,
      buildSha: 'f0'.repeat(20),
      policy,
      now,
      seedTag: 'u1',
    },
    {
      runCommand(input) {
        executedCommands.push(`${input.cellId}:${input.command}`);
        if (input.cellId === 'E4-CELL-3') {
          return { rc: 1, stdout: '0 pass / 1 fail', stderr: 'assertion mismatch in E4-CELL-3' };
        }
        return { rc: 0, stdout: '3 pass / 0 fail', stderr: '' };
      },
      attachEvidence(cellId, line) {
        attached.push({ cellId, line });
        return true;
      },
      sendOwnerCard(card) {
        cards.push(card);
        return true;
      },
    },
  );

  expect(res.executed).toBe(5);
  expect(res.passed).toBe(4);
  expect(res.failed).toBe(1);
  expect(res.handTabsOpened).toBe(0);
  expect(executedCommands).toHaveLength(5);
  expect(res.receipts).toHaveLength(5);
  for (const r of res.receipts) {
    expect(existsSync(r.receiptPath)).toBe(true);
    expect(existsSync(r.rawOutputPath)).toBe(true);
    expect(readFileSync(r.rawOutputPath, 'utf8')).toContain(r.command);
  }
  expect(attached).toHaveLength(4);
  expect(res.signingEligibleCells).toEqual(['E4-CELL-1', 'E4-CELL-2', 'E4-CELL-4', 'E4-CELL-5']);
  expect(res.signingEligibleCells).not.toContain('E4-CELL-3');
  expect(cards).toHaveLength(1);
  expect(cards[0]?.to).toBe('OWNER-GAMMA');
  expect(cards[0]?.cellId).toBe('E4-CELL-3');
  expect(cards[0]?.rc).toBe(1);

  // Repeat tick on same build inside cooldown: 0 duplicate executions and 0 duplicate owner cards
  const res2 = await runJudLoopE4Tick(
    {
      stateRoot: root,
      state: res.state,
      candidates,
      buildSha: 'f0'.repeat(20),
      policy,
      now: new Date(now.getTime() + 10 * 60_000),
      seedTag: 'u2',
    },
    {
      runCommand() { throw new Error('must not re-execute inside dedupe/cooldown'); },
      attachEvidence() { return true; },
      sendOwnerCard() { throw new Error('must not resend owner card'); },
    },
  );
  expect(res2.executed).toBe(0);
  expect(res2.ownerCards).toHaveLength(0);
  expect(res2.skipped).toHaveLength(5);

  const reloaded = readJudLoopE4State(root);
  expect(reloaded.ok).toBe(true);
  if (reloaded.ok) expect(reloaded.state.seq).toBe(5);
});

test('JUD-LOOP-E4: fail-closed on unknown buildSha, blank command, runner throw, and corrupt state', async () => {
  const root = mkdtempSync(join(tmpdir(), 'jud-loop-e4-faults-'));
  dirs.push(root);
  const policy = loadJudLoopE4Policy();
  const now = new Date('2026-12-01T01:00:00.000Z');
  const cards: OwnerFailureCard[] = [];

  // Unknown buildSha refuses execution
  const noBuild = await runJudLoopE4Tick(
    {
      stateRoot: root,
      state: emptyJudLoopE4State(now),
      candidates: makeFiveCandidates(),
      buildSha: null,
      policy,
      now,
    },
    {
      runCommand() { throw new Error('must not run without buildSha'); },
      attachEvidence() { return true; },
      sendOwnerCard() { return true; },
    },
  );
  expect(noBuild.executed).toBe(0);
  expect(noBuild.skipped).toHaveLength(5);

  // Blank command skipped; throwing runner produces owner card and 0 false signs
  const faultRun = await runJudLoopE4Tick(
    {
      stateRoot: root,
      state: emptyJudLoopE4State(now),
      candidates: [
        { cellId: 'E4-BLANK', owner: 'OP', prNumber: 42010, headSha: '11'.repeat(20), command: '   ', version: '0.4.2' },
        { cellId: 'E4-THROW', owner: 'OWNER-THROW', prNumber: 42011, headSha: '22'.repeat(20), command: 'bun test explode.test.ts', version: '0.4.2' },
      ],
      buildSha: '99'.repeat(20),
      policy,
      now,
    },
    {
      runCommand() { throw new Error('synthetic spawn crash'); },
      attachEvidence() { throw new Error('must never attach pass on throw'); },
      sendOwnerCard(card) { cards.push(card); return true; },
    },
  );
  expect(faultRun.executed).toBe(1);
  expect(faultRun.failed).toBe(1);
  expect(faultRun.signingEligibleCells).toEqual([]);
  expect(cards).toHaveLength(1);
  expect(cards[0]?.to).toBe('OWNER-THROW');

  // Corrupt state fails closed
  writeFileSync(judLoopE4Paths(root).statePath, '{corrupt', 'utf8');
  const bad = readJudLoopE4State(root);
  expect(bad.ok).toBe(false);
  if (!bad.ok) expect(bad.missing).toBe(false);
});
