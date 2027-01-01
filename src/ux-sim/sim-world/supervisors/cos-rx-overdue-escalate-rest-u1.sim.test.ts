import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readBoardChecked } from '../../../coordination/board-live.js';
import { simWorldScenarios } from './cos-rx-overdue-escalate-rest-u1.js';
import type { SimWorldScenarioContext } from '../types.js';

test('overdue prescription scene preserves escalation and replay behavior', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'cos-overdue-'));
  try {
    const events: string[] = [];
    const result = await simWorldScenarios[0]!.run({
      universeRoot, seed: 1, recorder: { event: (name: string) => events.push(name) },
    } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
    expect(events).toContain('rx-overdue-escalated');
    const boardRoot = join(universeRoot, 'board', 'loop-agents');
    const cos = JSON.parse(readFileSync(join(boardRoot, 'steward-mail', 'board-card.json'), 'utf8'));
    const tc = JSON.parse(readFileSync(join(boardRoot, 'tc-super-agent', 'board-card.json'), 'utf8'));
    const council = JSON.parse(readFileSync(join(universeRoot, 'cos', 'council', 'state.json'), 'utf8'));
    expect(cos.rows.filter((row: { kind: string; evidence: string[] }) => row.kind === 'rx-overdue' && row.evidence.includes('rx:judge-greens'))).toHaveLength(1);
    expect(tc.escalations.filter((row: { evidence: string[] }) => row.evidence.includes('rx:judge-greens'))).toHaveLength(1);
    expect(council.rx[0]).toMatchObject({ step: 3, holder: 'DIRECTOR', status: 'escalated' });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 120_000);

test('overdue live council row stays overdue across the board re-read', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'cos-overdue-reread-'));
  try {
    const result = await simWorldScenarios[0]!.run({
      universeRoot, seed: 2, recorder: { event: () => undefined },
    } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });

    const live = await readBoardChecked({
      stateRoot: join(universeRoot, 'cos-live-u1-s2'),
      seatState: join(universeRoot, 'cos-live-u1-s2', 'seat-state'),
      now: new Date('2026-12-26T01:00:00.001Z'),
    });
    expect(live.board.rx.find((row) => row.id === 'judge-greens')).toMatchObject({ overdue: true, ownerAlive: true });
    expect(live.tick.escalations.filter((row) => row.evidence.includes('rx:judge-greens'))).toHaveLength(1);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 120_000);
