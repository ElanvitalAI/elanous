import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-FAIL-STRUCT-3E3C92793C4EC1EEA552-1342-PROOF.js';

test('3E exact Host transport failure stays one incident across five replays', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'fail-struct-3e-'));
  try {
    const scenario = simWorldScenarios[0]!;
    for (let seed = 1; seed <= 5; seed++) {
      const events: Array<{ kind: string; data: Record<string, unknown> }> = [];
      const ctx = { universeRoot: join(stateRoot, `seed-${seed}`),
        recorder: { event: (kind: string, data: Record<string, unknown>) => events.push({ kind, data }) } };
      expect(await scenario.run(ctx as Parameters<typeof scenario.run>[0])).toEqual({ ok: true });
      expect(events.find(event => event.kind === 'webchat-transport-repeat')).toMatchObject({ data: { checks: {
        oneRow: true, countOne: true, line: true, ref: true, fence: true, routedOnce: true, e1Red: true, mailedOnce: true,
      } } });
    }
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 120_000);
