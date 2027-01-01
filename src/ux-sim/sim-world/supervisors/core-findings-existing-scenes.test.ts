import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';

// Keep the four pre-existing contracts live through the same CLI the fleet uses.
test('existing core finding scenes still pass through SimKit', async () => {
  const scenes = [
    'supervisors/GOAL-OP-DECIDE-VALUES-IN-LEDGER-PROOF',
    'ops/IMMUNE-STALE-CLAMP-HEAL',
    'supervisors/GOAL-FAIL-STRUCT-332D5C4357B7E9E429A7-265-PROOF',
    'supervisors/GOAL-MISSION-AUTO-HARVEST-PROOF',
  ];
  const home = mkdtempSync(join(tmpdir(), 'core-finding-scenes-'));
  try {
    for (const scene of scenes) {
      const result = await simCli(['sim', 'run', scene, '--seeds', '1'], { mode: 'spawn', stateRoot: home, allowPaths: [['sim', 'run']], timeoutMs: 60_000 }); // not-policy: bounded test CLI
      const output = `${result.stdout}\n${result.stderr}`;
      if (result.exitCode !== 0) throw new Error(`${scene}: ${output}`);
      expect({ scene, exit: result.exitCode, green: output.includes('pass 1/1') }).toEqual({ scene, exit: 0, green: true });
    }
  } finally { rmSync(home, { recursive: true, force: true }); }
}, 240_000);
