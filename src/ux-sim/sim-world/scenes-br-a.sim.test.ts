import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './kernel.js';

const contracts = [
  ['browser', 'BROWSER-MAIL-OTP-LADDER'],
  ['browser', 'BROWSER-AGENT-PROFILE-ISOLATION-DEFAULT'],
  ['desktop', 'RTCU-APP-UPDATE-DRIFT-DETECT'],
] as const;
for (const [worldId, only] of contracts) for (const seed of [1, 2]) {
  test(`${worldId}/${only} seed=${seed}`, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'scenes-br-a-'));
    try {
      const result = await runSimWorlds({ worldId, only, seed, engine: 'graph',
        stateRoot, expectBaseFile: null, runId: `${only}-${seed}`, isolate: 'inline' });
      expect(result.scenarios.map(row => [row.scenario, row.verdict, row.diffFirstLine]))
        .toEqual([[only, 'pass', null]]);
    } finally { rmSync(stateRoot, { recursive: true, force: true }); }
  });
}
