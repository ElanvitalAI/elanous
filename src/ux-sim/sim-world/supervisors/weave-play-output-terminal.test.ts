import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './weave-play-output-terminal.js';

test('WEAVE-PLAY-OUTPUT-TERMINAL: empty → «No output» · ANSI-stripped tail · [전체] · Workbench cell = panel view', async () => {
  const events: Array<{ kind: string; data: unknown }> = [];
  const ctx = { recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } } } as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events.map((e) => e.kind)).toEqual(['policy', 'empty', 'empty', 'empty', 'tail', 'full', 'workbench-cell']);
  expect(events[1]?.data).toMatchObject({ view: { lines: ['No output'], empty: true } });
});
