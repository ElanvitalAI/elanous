// Changes: tests only — origin/main already contains split-pane behavior; this PR adds real CellShell and ACP scene evidence for both controls and both directions.
import { expect, test } from 'bun:test';
import { simWorldScenarios } from './terminals-split-simply-rest-u1-rest-u1.js';

test('split scene checks both synthetic layouts and server-backed shells', async () => {
  for (const seed of [1, 2]) {
    const events: { name: string; data: unknown }[] = [];
    const outcome = await simWorldScenarios[0]!.run({
      seed,
      universeRoot: '',
      recorder: { event: (name: string, data: unknown) => events.push({ name, data }) },
    } as never);
    expect(outcome).toEqual({ ok: true });
    expect(events.filter((event) => event.name === 'desktop.split.u1')).toHaveLength(4);
    expect(events.filter((event) => event.name === 'desktop.split.server-shells')).toHaveLength(4);
  }
}, 120_000);

test('server-backed split scene records each control and direction with shell output', async () => {
  const events: { name: string; data: any }[] = [];
  const outcome = await simWorldScenarios[0]!.run({
    seed: 3,
    universeRoot: '',
    recorder: { event: (name: string, data: unknown) => events.push({ name, data }) },
  } as never);
  expect(outcome).toEqual({ ok: true });
  expect(events.filter((event) => event.name === 'desktop.split.direction').map(({ data }) => [data.how, data.direction])).toEqual([
    ['button', 'right'], ['button', 'down'], ['key', 'right'], ['key', 'down'],
  ]);
  expect(events.filter((event) => event.name === 'desktop.split.server-shells').map(({ data }) => data)).toEqual([
    { count: 2, output: 'SHELL_731_OK' }, { count: 2, output: 'SHELL_731_OK' },
    { count: 2, output: 'SHELL_731_OK' }, { count: 2, output: 'SHELL_731_OK' },
  ]);
}, 120_000);

test('split scene remains registered as the server-backed U1 proof', () => {
  expect(simWorldScenarios).toHaveLength(1);
  expect(simWorldScenarios[0]!.id).toBe('TERMINALS-SPLIT-SIMPLY-REST-U1-REST-U1');
  expect(simWorldScenarios[0]!.title).toContain('server-backed');
  expect(typeof simWorldScenarios[0]!.run).toBe('function');
});

test('split scene exposes stable terminal pane identity at the CellArea boundary', async () => {
  const events: { name: string; data: any }[] = [];
  const outcome = await simWorldScenarios[0]!.run({
    seed: 4,
    universeRoot: '',
    recorder: { event: (name: string, data: unknown) => events.push({ name, data }) },
  } as never);
  expect(outcome).toEqual({ ok: true });
  expect(events.filter((event) => event.name === 'desktop.split.direction').every(({ data }) => data.paneIdentityReady)).toBe(true);
}, 120_000);
