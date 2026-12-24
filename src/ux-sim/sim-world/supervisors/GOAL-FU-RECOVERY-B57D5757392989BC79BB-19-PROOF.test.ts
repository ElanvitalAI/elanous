import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-FU-RECOVERY-B57D5757392989BC79BB-19-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

test('first capsule failure triggers replacement and an open PR is harvested', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'recovery-proof-'));
  try {
    const events: Array<{ kind: string; data: unknown }> = [];
    await simWorldScenarios[0]!.run({ universeRoot, recorder: { event(kind: string, data: unknown) { events.push({ kind, data }); } } } as unknown as SimWorldScenarioContext);
    expect(events.map(event => event.kind)).toEqual(['steward-restart', 'first-capsule', 'replacement-capsule', 'recovery-retry']);
    expect(events).toContainEqual({ kind: 'steward-restart', data: { before: '2026-12-21T08:06:17.686Z', starts: ['steward-mail condition', 'steward-mail max-wait'], after: '2026-12-21T08:31:00.000Z' } });
    expect(events).toContainEqual({ kind: 'first-capsule', data: { state: 'refused', launches: 1 } });
    expect(events).toContainEqual({ kind: 'replacement-capsule', data: { outcome: 'placed', launches: 2, id: 'FU-RECOVERY-B57D5757392989BC79BB-19' } });
    expect(events).toContainEqual({ kind: 'recovery-retry', data: { launches: 2, pr: 424, goalStatus: 'done', pregateState: 'queued', prState: 'OPEN' } });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
