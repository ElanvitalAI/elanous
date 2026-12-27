import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldScenarios } from './GOAL-FU-MAIN-B7179EAD42ECE02FDA5D-PROOF.js';

const id = 'GOAL-FU-MAIN-B7179EAD42ECE02FDA5D-PROOF';

test('proof removes its private mutation copy after completion', async () => {
  const root = mkdtempSync(join(tmpdir(), 'browser-parity-cleanup-'));
  const previousTmpdir = process.env.TMPDIR;
  process.env.TMPDIR = root;
  try {
    const events: Array<{ name: string; data: unknown }> = [];
    const result = await simWorldScenarios[0].run({ universeRoot: root, recorder: { event(name: string, data: unknown) { events.push({ name, data }); } } } as any);
    expect(result.ok).toBe(true);
    expect(events).toEqual([
      { name: 'recovery.test', data: { checkout: 'current', name: 'all catalog verbs cross the real door with pinned cases and remote failure evidence', passed: true } },
      { name: 'recovery.test', data: { checkout: 'current', name: 'L2 recipe host-loss stays red while remaining catalog verbs execute', passed: true } },
      { name: 'recovery.test', data: { checkout: 'current', name: 'L2 recipe missing-success stays red while remaining catalog verbs execute', passed: true } },
      { name: 'recovery.mutation', data: { removed: 'upload fixture', failedAsExpected: true } },
    ]);
    expect(readdirSync(root).filter(name => name.startsWith('browser-parity-mutation'))).toEqual([]);
  } finally {
    if (previousTmpdir === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previousTmpdir;
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);

test('browser parity proof can repeat and run concurrently without sharing scratch state', async () => {
  const root = mkdtempSync(join(tmpdir(), 'browser-parity-repeat-'));
  try {
    const run = async () => {
      const events: string[] = [];
      const result = await simWorldScenarios[0].run({ universeRoot: root, recorder: { event(name: string) { events.push(name); } } } as any);
      expect(result.ok).toBe(true);
      expect(events).toEqual(['recovery.test', 'recovery.test', 'recovery.test', 'recovery.mutation']);
    };
    await run();
    await run();
    const target = join(import.meta.dir, 'GOAL-BROWSER-WIN-PARITY-SWEEP-PROOF.sim.test.ts');
    const children = Array.from({ length: 2 }, () => Bun.spawn([process.execPath, 'test', target, '-t', 'all catalog verbs cross the real door'], { stdout: 'pipe', stderr: 'pipe' }));
    const outcomes = await Promise.all(children.map(async child => ({
      status: await child.exited,
      output: await new Response(child.stderr).text(),
    })));
    for (const outcome of outcomes) {
      expect(outcome.status).toBe(0);
      expect(outcome.output).toContain('1 pass');
      expect(outcome.output).toContain('0 fail');
    }
    expect(readdirSync(root)).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 180_000);

test('browser parity recovery proof runs through both world engines', async () => {
  expect(loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios.some(row => row.id === id)).toBe(true);
  expect(readSimWorldExpectTable(join(SIM_WORLD_PACK_ROOT, 'sim-world-expect.json')).entries[`supervisors/${id}`]?.expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'browser-parity-recovery-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: id, engine: 'both', seed: 1, stateRoot: root, runId: 'browser-parity-recovery', expectBaseFile: null, isolate: 'sandbox' });
    expect(result.scenarios).toHaveLength(2);
    for (const row of result.scenarios) {
      if (row.actual !== 'pass') throw new Error(`${JSON.stringify(row)}\n${readFileSync(join(row.dir, 'events.jsonl'), 'utf8')}`);
      expect(row).toMatchObject({ scenario: id, actual: 'pass', verdict: 'pass' });
    }
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 180_000);
