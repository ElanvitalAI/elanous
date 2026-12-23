import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

const TARGET_SCENARIOS = [
  'E-REMOTE-LIVE-TURN', 'E-REMOTE-TIMEOUT', 'E-HOST-SNAPSHOT-BOUND',
  // #39526 registered the busy-seat OP-decision steer scenario in the els world.
  'E-SEAT-STEER-BUSY-SHELL', 'E-LIVE-CWD-OSC7',
  // ELS-SHORTCUTS-POPUP: the ctrl+b ? popup scenario.
  'E-SHORTCUTS-POPUP',
  // REMOTE-UPDATE-TRANSPORT: seatless remote tabs migrate · herdr skipped · a failed remote host is a guardian incident.
  'E-REMOTE-SEATLESS-MIGRATE', 'E-REMOTE-FAIL-INCIDENT',
] as const;

test('ELS remote live-turn, silent-host, busy-seat steer and shortcuts-popup scenarios run through the kernel expectation table', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-world-els-'));
  try {
    const verdicts: [string, string][] = [];
    for (const only of TARGET_SCENARIOS) {
      const result = await runSimWorlds({ worldId: 'els', seed: 33, engine: 'legacy', only,
        stateRoot: root, runId: `els-remote-live-${only}`, expectBaseFile: null, isolate: 'inline' });
      expect(result.ok).toBe(true);
      for (const row of result.scenarios) {
        verdicts.push([row.scenario, row.verdict]);
        expect(existsSync(join(row.dir, 'events.jsonl'))).toBe(true);
        expect(existsSync(join(row.dir, 'verdict.json'))).toBe(true);
      }
    }
    expect(verdicts).toEqual(TARGET_SCENARIOS.map(id => [id, 'pass']));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
