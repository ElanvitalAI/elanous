import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const SHARD_YAML = join(PACK_ROOT, 'packs/supervisors/fu-webchat-legacy-session-owner.yaml');
const SHARD_EXPECT = join(PACK_ROOT, 'expect/supervisors/fu-webchat-legacy-session-owner.json');

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('FU-WEBCHAT-LEGACY-SESSION-OWNER sim-world conformance', () => {
  for (const seed of [1, 2, 3, 4, 5]) { // 출처: 내부 문서 `GRAPH-SCHEDULER` (5-seed sim requirement)
    test(`seed ${seed} passes on legacy and graph engines`, async () => {
      const runDir = mkdtempSync(join(tmpdir(), `sim-legacy-webchat-s${seed}-`));
      temps.push(runDir);
      const out = await runSimWorldPackInProcess({
        world: 'supervisors',
        packRoot: PACK_ROOT,
        only: 'SUP-FU-WEBCHAT-LEGACY-SESSION-OWNER',
        seed,
        engine: 'both',
        expectFile: SHARD_EXPECT,
        expectBaseFile: null,
        runDir,
      });
      expect(out.rows.map((r) => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual([
        'legacy:pass:pass',
        'graph:pass:pass',
      ]);
    });
  }

  test('SUP-FU-WEBCHAT-LEGACY-SESSION-OWNER is registered green in standalone pack & expect shard', () => {
    expect(readFileSync(SHARD_YAML, 'utf8')).toContain('SUP-FU-WEBCHAT-LEGACY-SESSION-OWNER');
    const expectJson = JSON.parse(readFileSync(SHARD_EXPECT, 'utf8')) as {
      entries?: Record<string, { expect?: string }>;
    };
    expect(expectJson.entries?.['supervisors/SUP-FU-WEBCHAT-LEGACY-SESSION-OWNER']?.expect).toBe('green');
  });
});
