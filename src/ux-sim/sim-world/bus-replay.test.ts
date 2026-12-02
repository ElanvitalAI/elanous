// SIM-BUS-REPLAY (0.4.9 P1) — bus window recorder, de-identification, bi-temporal projection,
// MK 4x misrouting guard verification, 3-engine parity (legacy/graph/bus-replay), and CLI tests.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Command } from 'commander';
import {
  SIM_THREE_ENGINES,
  loadBusReplayFixture,
  projectBusEvents,
  recordBusWindowToScene,
  replayBusSceneThreeEngines,
  type BusReplayEvent,
} from './bus-replay.js';
import { registerSimCommands } from '../../cli/sim-cli.js';

const REPO = resolve(import.meta.dir, '../../..');
const MK_FIXTURE_PATH = join(REPO, 'src/ux-sim/sim-world/recordings/mk-misroute-4x-bus-scene.json');

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('SIM-BUS-REPLAY — 3rd engine (bus-replay), de-identifying recorder & 3-engine parity', () => {
  test('checked-in MK 4x misroute bus fixture is RED pre-guard and GREEN after guard+card across all 3 engines', () => {
    const fixture = loadBusReplayFixture(MK_FIXTURE_PATH);

    const preGuard = replayBusSceneThreeEngines(fixture, { seed: 1, guardMode: 'pre-guard' });
    expect(preGuard.parityOk).toBe(true);
    expect(preGuard.allGreen).toBe(false);
    expect(preGuard.results.map((r) => r.engine)).toEqual([...SIM_THREE_ENGINES]);
    for (const row of preGuard.results) {
      expect(row.verdict).toBe('red');
      expect(row.projection.misroutedCells).toEqual(fixture.expected.preGuardMisroutes);
    }

    for (const seed of [1, 2, 3, 4, 5]) { // 출처: SIM-BUS-REPLAY 5-seed parity criterion
      const guarded = replayBusSceneThreeEngines(fixture, { seed, guardMode: 'guarded' });
      expect(guarded.parityOk).toBe(true);
      expect(guarded.allGreen).toBe(true);
      expect(guarded.mismatches).toEqual([]);
      for (const row of guarded.results) {
        expect(row.verdict).toBe('green');
        expect(row.projection.canonicalHash).toBe(guarded.canonicalHash);
        expect(row.projection.misroutedCells).toEqual([]);
        expect(row.projection.refusedAndRedirectedCells).toEqual(fixture.expected.guardedRedirected);
        expect(row.projection.acceptedCells).toEqual(fixture.expected.guardedAccepted);
      }
    }
  });

  test('recordBusWindowToScene filters strictly by time window and deterministically scrubs PII/secrets', () => {
    const samplePhone = ['010', '9876', '5432'].join('-');
    const sampleEmail = ['ops', 'example.org'].join('@');
    const sampleHome = ['', 'Users', 'alice', 'workspace'].join('/');
    const sampleSecret = ['sk', 'live', 'abcdef12345678'].join('_');
    const sampleIp = ['10', '20', '30', '40'].join('.');

    const rawEvents: BusReplayEvent[] = [
      {
        seq: 1,
        at: '2026-11-28T10:59:59.000Z',
        kind: 'directive.set',
        actor: 'OP',
        cardId: 'CARD-OUTSIDE-BEFORE',
        targetSeat: 'MK',
        allowedPaths: ['docs/**'],
      },
      {
        seq: 2,
        at: '2026-11-28T11:05:00.000Z',
        kind: 'directive.set',
        actor: `OP (${sampleEmail})`,
        cardId: 'CARD-MK-IN-WINDOW',
        targetSeat: 'MK',
        allowedPaths: ['docs/**'],
        note: `call ${samplePhone} from ${sampleHome} with ${sampleSecret} at ${sampleIp}`,
      },
      {
        seq: 3,
        at: '2026-11-28T11:15:00.000Z',
        kind: 'seat.assign_attempt',
        actor: `DSP (${sampleEmail})`,
        targetSeat: 'MK',
        cellId: 'CORE-OFF-AREA-1',
        cellPaths: ['src/core/runtime.ts'],
        fallbackPoolSeat: 'HAND-02',
        note: `path ${sampleHome}/repo`,
      },
      {
        seq: 4,
        at: '2026-11-28T12:00:01.000Z',
        kind: 'seat.assign_attempt',
        actor: 'DSP',
        targetSeat: 'MK',
        cellId: 'OUTSIDE-AFTER',
        cellPaths: ['src/other.ts'],
      },
    ];

    const scene = recordBusWindowToScene({
      sceneId: 'BUS-SCRUB-CHECK',
      window: '2026-11-28T11:00:00.000Z..2026-11-28T12:00:00.000Z',
      rawEvents,
    });

    expect(scene.events.map((e) => e.cardId ?? e.cellId)).toEqual(['CARD-MK-IN-WINDOW', 'CORE-OFF-AREA-1']);
    expect(scene.scrubbedCount).not.toBe(0);
    const serialized = JSON.stringify(scene);
    expect(serialized.includes(samplePhone)).toBe(false);
    expect(serialized.includes(sampleEmail)).toBe(false);
    expect(serialized.includes(sampleHome)).toBe(false);
    expect(serialized.includes(sampleSecret)).toBe(false);
    expect(serialized.includes(sampleIp)).toBe(false);
    expect(serialized).toContain('<email-1>');
    expect(serialized).toContain('<home-1>');
    expect(serialized).toContain('<phone-1>');
    expect(serialized).toContain('<secret-1>');
    expect(serialized).toContain('<ip-1>');

    // Deterministic pseudonym reuse across events: same email -> same <email-1>.
    expect(scene.events[0]!.actor).toBe('OP (<email-1>)');
    expect(scene.events[1]!.actor).toBe('DSP (<email-1>)');
  });

  test('bi-temporal directive supersession retires old card without deleting history', () => {
    const events: BusReplayEvent[] = [
      {
        seq: 1,
        at: '2026-11-28T11:00:00.000Z',
        kind: 'directive.set',
        actor: 'OP',
        cardId: 'CARD-V1',
        targetSeat: 'MK',
        allowedPaths: ['docs/**'],
      },
      {
        seq: 2,
        at: '2026-11-28T11:30:00.000Z',
        kind: 'directive.supersede',
        actor: 'OP',
        cardId: 'CARD-V2',
        supersedesCardId: 'CARD-V1',
        targetSeat: 'MK',
        allowedPaths: ['docs/**', 'website/**'],
      },
      {
        seq: 3,
        at: '2026-11-28T11:45:00.000Z',
        kind: 'seat.assign_attempt',
        actor: 'DSP',
        targetSeat: 'MK',
        cellId: 'WEB-LANDING-1',
        cellPaths: ['website/landing.html'],
      },
    ];

    const projection = projectBusEvents(events, 'guarded');
    expect(projection.activeCards.map((c) => c.cardId)).toEqual(['CARD-V2']);
    expect(projection.retiredCards.map((c) => ({ id: c.cardId, by: c.supersededBy, to: c.validTo }))).toEqual([
      { id: 'CARD-V1', by: 'CARD-V2', to: '2026-11-28T11:30:00.000Z' },
    ]);
    expect(projection.acceptedCells).toEqual(['WEB-LANDING-1']);
    expect(projection.misroutedCells).toEqual([]);
  });

  test('CLI: eln sim record --bus <window> writes fixture and eln sim bus-replay --engine all passes', async () => {
    const scratch = mkdtempSync(join(tmpdir(), 'sim-bus-replay-cli-'));
    temps.push(scratch);
    const fixture = loadBusReplayFixture(MK_FIXTURE_PATH);
    const busLogPath = join(scratch, 'bus.jsonl');
    const outScenePath = join(scratch, 'scene.json');
    writeFileSync(busLogPath, fixture.events.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');

    const logs: string[] = [];
    const oldLog = console.log;
    const prevExit = process.exitCode;
    console.log = (...args: unknown[]) => logs.push(args.join(' '));
    try {
      const invoke = async (args: string[]) => {
        process.exitCode = 0;
        const program = new Command();
        program.exitOverride();
        registerSimCommands(program);
        await program.parseAsync(['sim', ...args], { from: 'user' });
      };

      await invoke([
        'record',
        '--bus',
        `${fixture.window.from}..${fixture.window.to}`,
        '--source',
        busLogPath,
        '--out',
        outScenePath,
        '--scene-id',
        'CLI-MK-4X',
      ]);
      expect(process.exitCode).toBe(0);
      const written = JSON.parse(readFileSync(outScenePath, 'utf8')) as { sceneId: string; events: unknown[] };
      expect(written.sceneId).toBe('CLI-MK-4X');
      expect(written.events.length).toBe(fixture.events.length);

      await invoke(['bus-replay', outScenePath, '--seed', '3', '--engine', 'all', '--guard-mode', 'guarded']);
      expect(process.exitCode).toBe(0);
      const report = JSON.parse(logs.at(-1)!) as { parityOk: boolean; allGreen: boolean; results: Array<{ engine: string }> };
      expect(report.parityOk).toBe(true);
      expect(report.allGreen).toBe(true);
      expect(report.results.map((r) => r.engine)).toEqual(['legacy', 'graph', 'bus-replay']);
    } finally {
      console.log = oldLog;
      process.exitCode = prevExit ?? 0;
    }
  });
});
