// DESKTOP-AGENTS-ROUTE: what the Agents screen draws for the synthetic desktop world (SIM-DESKTOP-WORLD), from slice 1's model.
import { expect, test } from 'bun:test';
import { agentsListView } from '../../../../../src/els/agents-list-view.js';
import { SimDesktopFixture } from '../../../../../test/fixtures/sim-desktop-fixture.js';
import { ANSWER_NOTE, agentsViewItems } from './agents-list-view-items';

test('local · up · down ✕ hosts; ✋ asking row carries a disabled owner-key answer; ✉2 on the unread row; stop mode quit on local rows only', () => {
  const world = new SimDesktopFixture();
  world.approval('approval-1', 'echo safe');
  const items = agentsViewItems(agentsListView(world.federatedList()));
  expect(items.hosts).toEqual([
    { key: 'host-a', label: 'host-a', down: false },
    { key: 'host-b', label: 'host-b', down: false },
    { key: 'host-c', label: 'host-c ✕', down: true },
  ]);
  expect(items.rows).toEqual([
    { key: 'host-a\u0000pa1', marks: '⚪✋', label: 'SEAT-A1 · ask [build unknown]', host: 'host-a', muted: false, stop: { pane: 'pa1', mode: 'quit' }, answerNote: 'Answer this approval in its terminal' },
    { key: 'host-a\u0000pa2', marks: '🟢✉2', label: 'SEAT-A2 · build [build unknown]', host: 'host-a', muted: false, stop: { pane: 'pa2', mode: 'quit' } },
    { key: 'host-b\u0000host-b:wb/tb1/pb1', marks: '🟢', label: 'SEAT-B1 · review [build unknown]', host: 'host-b', muted: false },
  ]);
  expect(ANSWER_NOTE).toBe('Answer this approval in its terminal');
  expect(items.summary).toBe('live 3 · ✋1 · ✉2 · down 1');
});

test('a stopped pane is greyed with no buttons; a down host\'s last rows stay greyed stale history', () => {
  const world = new SimDesktopFixture();
  const before = agentsListView(world.federatedList());
  world.stop('pa1', 'quit');
  const lastKnown = [{ ...before.agents[2]!, pane: 'host-c:wc/tc1/pc1', host: 'host-c', seat: 'SEAT-C1', title: 'old [build unknown]' }];
  const items = agentsViewItems(agentsListView(world.federatedList(), { lastKnown }));
  expect(items.rows.map((row) => [row.marks, row.label, row.muted, row.stop ?? null, row.answerNote ?? null])).toEqual([
    ['✅', 'SEAT-A1 · ask [build unknown]', true, null, null],
    ['🟢✉2', 'SEAT-A2 · build [build unknown]', false, { pane: 'pa2', mode: 'quit' }, null],
    ['🟢', 'SEAT-B1 · review [build unknown]', false, null, null],
    ['🟢', 'SEAT-C1 · old [build unknown]', true, null, null],
  ]);
  expect(items.summary).toBe('live 2 · ✉2 · stale 1 · down 1');
});
