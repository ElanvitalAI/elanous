import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { runSimWorldPackInProcess } from '../kernel.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const SCENES = [
  'SPOT-PREPARES-ITSELF',
  'SPOT-PROOF-EACH-IMAGE',
  'SPOT-DEMAND-COUNTS-WAITING-GOALS',
] as const;

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('SC-121 spot proof scenes', () => {
  for (const id of SCENES) {
    test(`${id} is registered in supervisors pack and green expectation`, () => {
      const ref = `supervisors/${id}`;
      expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
      expect(sceneModule('supervisors', id)).toBe(`src/ux-sim/sim-world/supervisors/${id}.ts`);
      const exp = JSON.parse(readFileSync(join(PACK_ROOT, 'expect/supervisors', `${id}.json`), 'utf8'));
      expect(exp.entries[ref]?.expect).toBe('green');
      const pack = parse(readFileSync(join(PACK_ROOT, 'packs/supervisors', `${id}.yaml`), 'utf8'));
      expect(pack.scenarios[0]?.id).toBe(id);
    });

    test(`${id} passes across 5 seeds`, async () => {
      for (const seed of [1, 2, 3, 4, 5]) {
        const runDir = mkdtempSync(join(tmpdir(), `sc121-${id.toLowerCase()}-s${seed}-`));
        temps.push(runDir);
        const out = await runSimWorldPackInProcess({
          world: 'supervisors',
          packRoot: PACK_ROOT,
          expectFile: join(PACK_ROOT, 'sim-world-expect.json'),
          expectBaseFile: null,
          only: id,
          seed,
          engine: 'both',
          runDir,
        });
        expect(out.rows.every(r => r.verdict === 'pass')).toBe(true);
      }
    }, 180_000);
  }
});
