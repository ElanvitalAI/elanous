import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('RELEASE-NO-FREEZE-GUARD-3 lands on main during the cut and preserves the release pin', async () => {
  const stateRoot = mkdtempSync('/tmp/release-no-freeze-guard-');
  try {
    const summary = await runSimWorlds({
      worldId: 'release',
      only: 'RELEASE-NO-FREEZE-GUARD-3',
      seed: 1,
      engine: 'graph',
      runId: 'test-release-no-freeze-guard',
      stateRoot,
      isolate: 'inline',
      expectBaseFile: null,
    });
    expect(summary.scenarios).toHaveLength(1);
    const [row] = summary.scenarios;
    expect(row?.verdict).toBe('pass');
    const events = readFileSync(join(row!.dir, 'events.jsonl'), 'utf8')
      .trim().split('\n').map((line) => JSON.parse(line));
    expect(events).toContainEqual(expect.objectContaining({
      kind: 'main-landed-during-cut',
      data: expect.objectContaining({ landed: true, releaseRefAbsent: true, devVersion: '0.4.7-dev.1' }),
    }));
    expect(events).toContainEqual(expect.objectContaining({
      kind: 'release-identity-checked',
      data: expect.objectContaining({ reused: true, refused: true, pinPreserved: true, mainPreserved: true }),
    }));
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
