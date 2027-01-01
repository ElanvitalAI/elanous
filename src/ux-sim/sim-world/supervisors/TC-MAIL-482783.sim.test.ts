import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './TC-MAIL-482783.js';

const id = 'TC-MAIL-482783';
const ref = `supervisors/${id}`;

test('TC-MAIL-482783 resolves in supervisors pack and green expectation', () => {
  const read = (path: string) => parse(readFileSync(resolve(import.meta.dir, '../../../..', path), 'utf8'));
  expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
  expect(sceneModule('supervisors', id)).toBe('src/ux-sim/sim-world/supervisors/TC-MAIL-482783.ts');
  expect(read('src/ux-sim/worlds/expect/supervisors/tc-mail-482783.json').entries[ref]?.expect).toBe('green');
  expect(simWorldScenarios.map((s) => s.id)).toEqual([id]);
});

for (const engine of ['legacy', 'graph'] as const) {
  test(`${id} · seeds 1..5 green · ${engine}`, async () => {
    const root = mkdtempSync(join(tmpdir(), `sim-tc-mail-482783-${engine}-`));
    try {
      for (const seed of [1, 2, 3, 4, 5]) {
        const events: Array<{ kind: string; data: unknown }> = [];
        const ctx = {
          world: 'supervisors',
          scenarioId: id,
          seed,
          engine,
          universeRoot: join(root, `s${seed}`),
          recorder: {
            event: (kind: string, data: unknown) => { events.push({ kind, data }); },
            wrapSeams: <T extends Record<string, unknown>>(s: T): T => s,
          },
          random: () => 0.5,
          device: () => { throw new Error('no device'); },
        } as unknown as SimWorldScenarioContext;
        expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
        expect(events.some((e) => e.kind === 'mail-intake')).toBe(true);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}
