// JUD-GREEN-CREDENTIAL-E4 (0.4.9 P2) — E4 sim/test-universe verification:
//   1. Runs J-JUD-GREEN-CREDENTIAL through the real sim-world kernel across seeds 1..5 × legacy/graph.
//   2. Verifies isolated `bun bin/elanous.mjs --test=<root>` CLI flows for:
//        - ELANOUS_TRACK=JUD: green, HOLD (hold ledger + checklist block), and veto -> each rc=0 + `by=JUD` history rows
//        - ELANOUS_SEAT=JUD fallback (without ELANOUS_TRACK/els) -> rc=0 + `by=JUD`
//        - non-JUD hand seat (ELANOUS_TRACK=HAND-SIM-9 and ELANOUS_SEAT=HAND-SIM-9) -> refused (rc!=0, judge-only)
//        - `release checklist history <id> --json` returns exact `by === 'JUD'` audit rows
//   3. Verifies `bun bin/elanous.mjs --test=<root> sim world run judging --seed 1 --engine both --only J-JUD-GREEN-CREDENTIAL`
//      writes a passing summary.json with runId, seed 1, and rc 0.
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readHoldEvents } from '../../../hold-ledger/hold-ledger.js';
import { runSimWorlds } from '../kernel.js';
import { runIsolatedElanousCli, seedIsolatedChecklist } from './jud-green-credential.js';

setDefaultTimeout(120_000);

const REPO = resolve(import.meta.dir, '../../../..');
const tmpDirs: string[] = [];
afterEach(() => {
  for (const dir of tmpDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('JUD-GREEN-CREDENTIAL-E4: isolated --test universe & sim-world kernel proof', () => {
  test('runSimWorlds(judging, J-JUD-GREEN-CREDENTIAL) passes across seeds 1..5 on both engines with independent literal checks', async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'jud-green-cred-kernel-'));
    tmpDirs.push(stateRoot);
    const packsDir = join(REPO, 'src/ux-sim/worlds');
    const expectFile = join(packsDir, 'sim-world-expect.json');
    const observed: string[] = [];

    for (const seed of [1, 2, 3, 4, 5]) {
      const runId = `jud-green-cred-e4-s${seed}`;
      const summary = await runSimWorlds({
        worldId: 'judging',
        seed,
        engine: 'both',
        only: 'J-JUD-GREEN-CREDENTIAL',
        expectBaseFile: null,
        runId,
        stateRoot,
        packRoot: packsDir,
        expectFile,
        isolate: 'inline',
      });

      expect(summary.ok).toBe(true);
      expect(existsSync(summary.summaryPath)).toBe(true);
      const persisted = JSON.parse(readFileSync(summary.summaryPath, 'utf8')) as {
        runId: string;
        ok: boolean;
        scenarios: Array<{ scenario: string; engine: string; expected: string | null; actual: string; verdict: string; dir: string }>;
      };
      expect(persisted.runId).toBe(runId);
      expect(persisted.ok).toBe(true);
      expect(persisted.scenarios.map((row) => [row.scenario, row.engine, row.expected, row.actual, row.verdict])).toEqual([
        ['J-JUD-GREEN-CREDENTIAL', 'legacy', 'green', 'pass', 'pass'],
        ['J-JUD-GREEN-CREDENTIAL', 'graph', 'green', 'pass', 'pass'],
      ]);
      for (const row of persisted.scenarios) {
        expect(existsSync(join(row.dir, 'verdict.json'))).toBe(true);
        expect(existsSync(join(row.dir, 'events.jsonl'))).toBe(true);
        observed.push(`${row.engine}:${seed}:${row.verdict}`);
      }
    }

    expect(observed).toEqual([
      'legacy:1:pass', 'graph:1:pass',
      'legacy:2:pass', 'graph:2:pass',
      'legacy:3:pass', 'graph:3:pass',
      'legacy:4:pass', 'graph:4:pass',
      'legacy:5:pass', 'graph:5:pass',
    ]);
  });

  test('isolated --test CLI records by=JUD audit history for green, HOLD, veto and ELANOUS_SEAT=JUD, while refusing hand green writes', () => {
    const root = mkdtempSync(join(tmpdir(), 'jud-green-cred-cli-'));
    tmpDirs.push(root);
    const version = '9.4.9';
    seedIsolatedChecklist(root, version, [
      { id: 'CELL-GREEN', title: 'green write', status: 'yellow', owner: 'OP' },
      { id: 'CELL-HOLD', title: 'hold write', status: 'yellow', owner: 'OP', disposition: 'known-issue' },
      { id: 'CELL-VETO', title: 'veto write', status: 'green', owner: 'OP' },
      { id: 'CELL-SEAT-JUD', title: 'ELANOUS_SEAT=JUD write', status: 'yellow', owner: 'OP' },
      { id: 'CELL-DENIED-TRACK', title: 'hand track denied', status: 'yellow', owner: 'OP' },
      { id: 'CELL-DENIED-SEAT', title: 'hand seat denied', status: 'yellow', owner: 'OP' },
    ]);

    const green = runIsolatedElanousCli(
      root,
      ['release', 'checklist', 'set', 'CELL-GREEN', '--status', 'green', '--evidence', 'E4 receipt pass', '--version', version],
      { env: { ELANOUS_TRACK: 'JUD' } },
    );
    expect(green.status, green.stderr).toBe(0);

    const holdAdd = runIsolatedElanousCli(
      root,
      ['hold', 'add', '--cells', 'CELL-HOLD', '--reason', 'E4 HOLD check', '--unlock', 'JUD lifts', '--json'],
      { env: { ELANOUS_TRACK: 'JUD' } },
    );
    expect(holdAdd.status, holdAdd.stderr).toBe(0);
    expect(readHoldEvents(root).map((ev) => [ev.op, ev.by])).toEqual([['add', 'JUD']]);

    const holdCell = runIsolatedElanousCli(
      root,
      ['release', 'checklist', 'set', 'CELL-HOLD', '--disposition', 'block', '--evidence', 'HOLD: E4 block', '--version', version],
      { env: { ELANOUS_TRACK: 'JUD' } },
    );
    expect(holdCell.status, holdCell.stderr).toBe(0);

    const veto = runIsolatedElanousCli(
      root,
      ['release', 'checklist', 'set', 'CELL-VETO', '--status', 'yellow', '--evidence', 'JUD veto: E4 unmet', '--version', version],
      { env: { ELANOUS_TRACK: 'JUD' } },
    );
    expect(veto.status, veto.stderr).toBe(0);

    // ELANOUS_SEAT=JUD fallback with NO ELANOUS_TRACK / ELANOUS_ELS_*
    const seatJudGreen = runIsolatedElanousCli(
      root,
      ['release', 'checklist', 'set', 'CELL-SEAT-JUD', '--status', 'green', '--evidence', 'ELANOUS_SEAT=JUD fallback', '--version', version],
      { env: { ELANOUS_SEAT: 'JUD' } },
    );
    expect(seatJudGreen.status, seatJudGreen.stderr).toBe(0);

    // Non-JUD hand refusals (both ELANOUS_TRACK and ELANOUS_SEAT)
    const deniedTrack = runIsolatedElanousCli(
      root,
      ['release', 'checklist', 'set', 'CELL-DENIED-TRACK', '--status', 'green', '--version', version],
      { env: { ELANOUS_TRACK: 'HAND-SIM-9' } },
    );
    expect(deniedTrack.status).not.toBe(0);
    expect(`${deniedTrack.stderr}\n${deniedTrack.stdout}`).toContain('judge-only');

    const deniedSeat = runIsolatedElanousCli(
      root,
      ['release', 'checklist', 'set', 'CELL-DENIED-SEAT', '--status', 'green', '--version', version],
      { env: { ELANOUS_SEAT: 'HAND-SIM-9' } },
    );
    expect(deniedSeat.status).not.toBe(0);
    expect(`${deniedSeat.stderr}\n${deniedSeat.stdout}`).toContain('judge-only');

    // Readback via `release checklist history <id> --json` for each audited cell
    const readHistory = (id: string) => {
      const res = runIsolatedElanousCli(root, ['release', 'checklist', 'history', id, '--version', version, '--json']);
      expect(res.status, res.stderr).toBe(0);
      return JSON.parse(res.stdout) as Array<{ id: string; field: string; from: unknown; to: unknown; by: string }>;
    };

    expect(readHistory('CELL-GREEN').filter((row) => row.field === 'status').map((row) => [row.by, row.from, row.to])).toEqual([
      ['JUD', 'yellow', 'green'],
    ]);
    expect(readHistory('CELL-HOLD').filter((row) => row.field === 'disposition').map((row) => [row.by, row.from, row.to])).toEqual([
      ['JUD', 'known-issue', 'block'],
    ]);
    expect(readHistory('CELL-VETO').filter((row) => row.field === 'status').map((row) => [row.by, row.from, row.to])).toEqual([
      ['JUD', 'green', 'yellow'],
    ]);
    expect(readHistory('CELL-SEAT-JUD').filter((row) => row.field === 'status').map((row) => [row.by, row.from, row.to])).toEqual([
      ['JUD', 'yellow', 'green'],
    ]);
    expect(readHistory('CELL-DENIED-TRACK')).toEqual([]);
    expect(readHistory('CELL-DENIED-SEAT')).toEqual([]);
  });

  test('CLI `--test=<root> sim world run judging --seed 1 --engine both --only J-JUD-GREEN-CREDENTIAL` exits 0 and persists summary.json', () => {
    const root = mkdtempSync(join(tmpdir(), 'jud-green-cred-simcli-'));
    tmpDirs.push(root);
    const runId = 'jud-green-cred-cli-s1';
    const res = runIsolatedElanousCli(
      root,
      ['sim', 'world', 'run', 'judging', '--seed', '1', '--engine', 'both', '--only', 'J-JUD-GREEN-CREDENTIAL', '--run-id', runId],
      { cwd: REPO },
    );
    expect(res.status, `${res.stderr}\n${res.stdout}`).toBe(0);

    const summaryPath = join(root, 'sim-world', runId, 'summary.json');
    expect(existsSync(summaryPath)).toBe(true);
    const summary = JSON.parse(readFileSync(summaryPath, 'utf8')) as {
      runId: string;
      seed: number;
      ok: boolean;
      counts: { pass: number; regression: number };
      scenarios: Array<{ scenario: string; engine: string; verdict: string }>;
    };
    expect(summary.runId).toBe(runId);
    expect(summary.seed).toBe(1);
    expect(summary.ok).toBe(true);
    expect(summary.counts.pass).toBe(2);
    expect(summary.counts.regression).toBe(0);
    expect(summary.scenarios.map((row) => [row.scenario, row.engine, row.verdict])).toEqual([
      ['J-JUD-GREEN-CREDENTIAL', 'legacy', 'pass'],
      ['J-JUD-GREEN-CREDENTIAL', 'graph', 'pass'],
    ]);
  });
});
