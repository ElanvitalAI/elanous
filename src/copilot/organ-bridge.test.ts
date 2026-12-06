// COPILOT-ABSORB ② — the organ sink never stops a run: a refused or throwing first append is retried with the project and the
// folder on the next line (the organ still belongs to the chat's project), and the bridge maps the conductor's lines.
import { expect, test } from 'bun:test';
import { copilotOrganSink } from '../nexus/api/copilot-route.js';
import { newOrganBridgeMemo, organLinesOf, COPILOT_CAPTAIN } from './organ-bridge.js';
import type { CopilotEvent } from './event-schema.js';

const ev = (seq: number, body: Record<string, unknown>): CopilotEvent => ({ v: 1, seq, at: '2026-12-06T09:00:00.000Z', run: 'copilot-t', ...body } as unknown as CopilotEvent);
const goal = ev(1, { type: 'goal', goal: 'g', workdir: '/w', git: false, mode: 'auto' });
const plan = ev(2, { type: 'plan', round: 1, parts: [{ id: 'p1', title: 'Part', kind: 'doc', brief: 'b', dependsOn: [], checks: ['c1'] }] });

for (const failure of ['refused', 'throws'] as const) {
  test(`a first append that ${failure} is retried with project and root; the run's callback never throws`, async () => {
    const calls: { lines: number; opts: Record<string, unknown>; types: string[] }[] = [];
    let n = 0;
    const store = {
      append: (_organ: string, lines: readonly unknown[], opts: Record<string, unknown> = {}) => {
        n += 1;
        if (n === 1) { if (failure === 'throws') throw new Error('disk full'); return { error: 'nope' }; }
        calls.push({ lines: lines.length, opts, types: (lines as { type: string }[]).map((l) => l.type) });
        return { appended: lines.length, lastSeq: n };
      },
    };
    const sink = await copilotOrganSink('/state', { runId: 'copilot-t', workdir: '/w', project: 'p-chat' }, store as never);
    expect(() => sink(goal)).not.toThrow();
    sink(plan);
    sink(ev(3, { type: 'done', verdict: 'done', rounds: 1, turns: 1, humanAsks: 0, artifacts: [], reason: 'ok' }));
    expect(calls.map((c) => c.opts)).toEqual([{ root: '/w', project: 'p-chat', reset: true }, {}]);
    // the refused goal line is not lost: it goes first, in order, with the next line
    expect(calls[0]!.types).toEqual(['goal.received', 'organ.formed', 'member.joined', 'captain.elected']);
  });
}

test('the bridge: plan forms the organ with the conductor as captain; a card keeps its decision id', () => {
  const memo = newOrganBridgeMemo();
  const formed = organLinesOf(plan, memo).map((l) => l.type);
  expect(formed).toEqual(['organ.formed', 'member.joined', 'captain.elected']);
  expect(organLinesOf(plan, memo).map((l) => l.type)).toEqual(['organ.formed']);
  const ask = organLinesOf(ev(4, { type: 'needs-you', card: 'dec-1', questions: ['Which date?'], why: 'w' }), memo)[0]!;
  expect([ask.type, ask.decisionId, ask.member]).toEqual(['human.needed', 'dec-1', COPILOT_CAPTAIN]);
});

test('a refused plan line is sent again, in order, with the next line (the stage never loses its captain or its end)', async () => {
  const written: string[][] = [];
  let n = 0;
  const store = { append: (_o: string, lines: readonly unknown[]) => { n += 1; if (n === 2) return { error: 'busy' }; written.push((lines as { type: string }[]).map((l) => l.type)); return { appended: lines.length, lastSeq: n }; } };
  const sink = await copilotOrganSink('/state', { runId: 'copilot-t', workdir: '/w', project: 'p' }, store as never);
  sink(goal);
  sink(plan); // refused
  sink(ev(5, { type: 'done', verdict: 'done', rounds: 1, turns: 1, humanAsks: 0, artifacts: [], reason: 'ok' }));
  expect(written).toEqual([['goal.received'], ['organ.formed', 'member.joined', 'captain.elected', 'organ.dissolved']]);
});

test('only the installed bodies become departments: Claude Code and Antigravity get no tile when they are not installed', () => {
  const memo = newOrganBridgeMemo();
  organLinesOf(ev(1, { type: 'goal', goal: 'g', workdir: '/w', git: false, mode: 'auto', bodies: ['codex'] }), memo);
  const formed = organLinesOf(plan, memo).find((l) => l.type === 'organ.formed')!;
  expect(Object.keys(formed.depts as Record<string, unknown>)).toEqual(['captain', 'codex']);
});
