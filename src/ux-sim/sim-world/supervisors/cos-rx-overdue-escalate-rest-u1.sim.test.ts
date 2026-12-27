import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
});
