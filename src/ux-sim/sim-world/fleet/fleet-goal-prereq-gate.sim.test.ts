import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { settlePrereq } from '../../../kit/fleet-conductor/goal-prereq.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './fleet-goal-prereq-gate.js';

test('a goal waits for the earlier cell its brain named, at both doors, and comes back when it lands', async () => {
  const universeRoot = realpathSync(mkdtempSync(join(tmpdir(), 'fleet-prereq-')));
  const events: unknown[] = [];
  try {
    const ctx = { universeRoot, random: Math.random, recorder: { event: (_: string, data: unknown) => events.push(data), step() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx), JSON.stringify(events)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);

test('a predecessor somebody cleared is over, and one somebody else declared is left alone', () => {
  const facts = { met: () => false, known: () => true, cells: new Map() };
  const row = { version: '9.9.20', at: 'x', names: ['A-CELL'], written: ['A-CELL'] };
  expect(settlePrereq({ id: 'G', predecessors: [] }, row, facts)).toMatchObject({ predecessors: null, row: null, met: ['A-CELL'] });
  const theirs = settlePrereq({ id: 'G', predecessors: ['A-CELL'] }, { ...row, written: undefined }, facts);
  expect(theirs).toMatchObject({ predecessors: null, row: { names: ['A-CELL'], written: [] } });
  expect(settlePrereq({ id: 'G', predecessors: ['A-CELL'] }, theirs.row!, { ...facts, met: () => true })).toMatchObject({ predecessors: null, row: null });
});
