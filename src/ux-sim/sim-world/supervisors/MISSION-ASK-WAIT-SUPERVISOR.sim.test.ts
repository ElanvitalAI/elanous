import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './MISSION-ASK-WAIT-SUPERVISOR.js';

test('registered mission ask scene waits, receives reply and harvests timeout report', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  const id = 'MISSION-ASK-WAIT-SUPERVISOR';
  expect(readFileSync(join(root, `src/ux-sim/worlds/packs/supervisors/${id}.yaml`), 'utf8')).toContain(`id: ${id}`);
  const expected = JSON.parse(readFileSync(join(root, `src/ux-sim/worlds/expect/supervisors/${id}.json`), 'utf8'));
  expect(expected.entries[`supervisors/${id}`].expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-ask-wait-test-'));
  const events: unknown[] = [];
  try {
    const ctx = { world: 'supervisors', scenarioId: id, seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (name: string, value: unknown) => events.push({ name, value }) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual([{ name: 'mission.ask-wait', value: { waited: true, answer: 'feature', timeout: 'safe', firstLine: '질문 미응답 · 기본값 safe 로 진행', harvested: true } }]);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 20000);
