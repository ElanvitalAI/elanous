import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const only of ['SUBAGENT-RELAY-LIVE-HANDS-OVER', 'SUBAGENT-RELAY-LIVE-TOOL-RUNNING', 'SUBAGENT-RELAY-LIVE-OTHER-PROCESS', 'SUBAGENT-RELAY-LIVE-OFF', 'SUBAGENT-RELAY-LIVE-ESCALATES', 'SUBAGENT-RELAY-LIVE-UNSAFE-PARK', 'SUBAGENT-RELAY-LIVE-UNSAFE-RESTORE']) test(`${only} passes in both SimKit engines`, async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'relay-live-'));
  try {
    const result = await runSimWorlds({ worldId: 'fleet', seed: 1, engine: 'both', only, stateRoot, runId: 'relay-live', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(s => s.verdict), JSON.stringify(result.scenarios).slice(0, 3000)).toEqual(['pass', 'pass']);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 120_000);

// source: src/ux-sim/sim-world/fleet/subagent-relay-live.test.ts — same scene timeout as the fleet proofs above.
test('the supervisor relay escalation proof passes in both SimKit engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'relay-supervisor-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: 'GOAL-CASE-REPAIR-8EC85858-4058-2-PROOF', stateRoot, runId: 'relay-supervisor', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(s => s.verdict), JSON.stringify(result.scenarios).slice(0, 3000)).toEqual(['pass', 'pass']);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 120_000);
