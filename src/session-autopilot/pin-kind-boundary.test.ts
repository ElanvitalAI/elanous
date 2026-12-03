import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAutopilot } from './autopilot.js';

const root = mkdtempSync(join(tmpdir(), 'pin-kind-boundary-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const now = Date.parse('2026-11-25T03:00:00Z');

function pilot(name: string) {
  return createAutopilot({ file: join(root, name, 'state.json'), now: () => now,
    log: () => {}, raiseDecision: () => 'D-x', postProgress: () => {} });
}

test('task completion without pins does not close an autopilot goal', () => {
  const p = pilot('empty');
  p.set({ on: true, goal: 'release goal', kind: 'autopilot' }, 'slash');
  const before = p.state().goal;
  expect(p.set({ goalDone: true, kind: 'task' }, 'tool').ok).toBe(false);
  expect(p.state().goal).toBe(before);
});

test('explicit autopilot completion does not unpin a matching task', () => {
  const p = pilot('same');
  p.set({ on: true, goal: 'shared goal', kind: 'autopilot' }, 'slash');
  p.noteTurnStart('human', '이거 골로 잡아');
  expect(p.set({ explicitAsk: '골로 잡아', on: true, goal: 'shared goal', kind: 'task', doneCriterion: 'done', deadline: '2026-11-26T03:00:00Z', expectedTurns: 3 }, 'tool').ok).toBe(true);
  expect(p.pins().map(x => x.text)).toEqual(['shared goal']);
  expect(p.set({ goalDone: true, kind: 'autopilot', goal: 'shared goal' }, 'tool').ok).toBe(true);
  expect(p.state().goal).not.toBe('shared goal');
  expect(p.pins().map(x => x.text)).toEqual(['shared goal']);
});
