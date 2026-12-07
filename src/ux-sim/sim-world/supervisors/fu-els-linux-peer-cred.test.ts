import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { loadElsLinuxPeerCredPolicy } from '../../../els/linux-peer-cred.js';
import { loadSimWorldPack, runSimWorldPackInProcess } from '../kernel.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const SHARD_YAML = join(PACK_ROOT, 'packs/supervisors/fu-els-linux-peer-cred.yaml');
const SHARD_EXPECT = join(PACK_ROOT, 'expect/supervisors/fu-els-linux-peer-cred.json');

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('FU-ELS-LINUX-PEER-CRED sim-world conformance', () => {
  test('Linux credential policy is present and enforces the security settings', () => {
    const path = join(REPO, 'graphs/policies/els-linux-peer-cred.yaml');
    const raw = parseYaml(readFileSync(path, 'utf8'));
    expect(raw.linux).toMatchObject({
      sol_socket: 1, so_peercred: 17, so_peerpidfd: 77, ucred_bytes: 12,
      require_controlling_tty_for_read_ancestry: true, reject_zombie_or_dead: true,
      require_boot_id: true, require_boot_time: true, fail_closed_on_unreadable_proc: true,
    });
    expect(loadElsLinuxPeerCredPolicy(path)).toMatchObject({
      solSocket: 1, soPeercred: 17, soPeerpidfd: 77, ucredBytes: 12,
      requireControllingTtyForReadAncestry: true, rejectZombieOrDead: true,
      requireBootId: true, requireBootTime: true, failClosedOnUnreadableProc: true,
    });
  });
  for (const seed of [1, 2, 3, 4, 5]) { // 출처: 내부 문서 `GRAPH-SCHEDULER` (5-seed sim requirement)
    for (const engine of ['legacy', 'graph'] as const) {
      test(`seed ${seed} passes on ${engine} engine`, async () => {
        const runDir = mkdtempSync(join(tmpdir(), `sim-linux-peer-cred-s${seed}-${engine}-`));
        temps.push(runDir);
        const out = await runSimWorldPackInProcess({
          world: 'supervisors',
          packRoot: PACK_ROOT,
          only: 'SUP-FU-ELS-LINUX-PEER-CRED',
          seed,
          engine,
          expectFile: SHARD_EXPECT,
          expectBaseFile: null,
          runDir,
        });
        expect(out.rows.map((r) => ({ engine: r.engine, actual: r.actual, verdict: r.verdict, diff: r.diffFirstLine }))).toEqual([
          { engine, actual: 'pass', verdict: 'pass', diff: null },
        ]);
      });
    }
  }

  test('SUP-FU-ELS-LINUX-PEER-CRED is registered green in standalone pack & expect shard', () => {
    const entry = { id: 'SUP-FU-ELS-LINUX-PEER-CRED', module: 'src/ux-sim/sim-world/supervisors/fu-els-linux-peer-cred.ts' };
    expect(parseYaml(readFileSync(SHARD_YAML, 'utf8'))).toEqual({ schema: 1, world: 'supervisors', scenarios: [entry] });
    expect(loadSimWorldPack('supervisors', PACK_ROOT).scenarios).toContainEqual(entry);
    const expectJson = JSON.parse(readFileSync(SHARD_EXPECT, 'utf8')) as {
      entries?: Record<string, { expect?: string }>;
    };
    expect(expectJson.entries?.['supervisors/SUP-FU-ELS-LINUX-PEER-CRED']?.expect).toBe('green');
  });
});
