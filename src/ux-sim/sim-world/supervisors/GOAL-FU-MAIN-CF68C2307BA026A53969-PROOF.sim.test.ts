import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { simWorldScenarios } from './GOAL-FU-MAIN-CF68C2307BA026A53969-PROOF.js';

const repo = resolve(import.meta.dir, '../../../..');

test('recovery proof runs the real test and detects the original overflow regression', async () => {
  const pack = readFileSync(join(repo, 'src/ux-sim/worlds/packs/supervisors/goal-fu-main-cf68c2307ba026a53969-proof.yaml'), 'utf8');
  const expected = JSON.parse(readFileSync(join(repo, 'src/ux-sim/worlds/expect/supervisors/goal-fu-main-cf68c2307ba026a53969-proof.json'), 'utf8'));
  expect(pack).toContain('id: GOAL-FU-MAIN-CF68C2307BA026A53969-PROOF');
  expect(expected.entries['supervisors/GOAL-FU-MAIN-CF68C2307BA026A53969-PROOF'].expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'reflex-proof-'));
  const events: { name: string; status: number | null; output: string }[] = [];
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot: root, recorder: { event: (_: string, data: typeof events[number]) => events.push(data) } } as never);
    expect(result).toEqual({ ok: true });
    expect(events.map(event => [event.name, event.status])).toEqual([['fixed', 0], ['mutant', 1]]);
    expect(events[0]!.output).toContain('2 pass');
    expect(events[1]!.output).toContain('1 fail');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
