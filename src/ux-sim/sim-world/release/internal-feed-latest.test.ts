import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import type { InternalFeedUpdateReceipt } from './internal-feed-latest.js';

test('internal latest update emits one synthetic rc=0 receipt after activation', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'sim-internal-feed-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'release',
      only: 'INTERNAL-FEED-LATEST-FIX',
      runId: 'test-internal-feed-latest',
      seed: 1,
      engine: 'graph',
      stateRoot,
      isolate: 'inline',
      expectBaseFile: null,
    });
    expect(summary.scenarios.map(({ verdict, diffFirstLine }) => ({ verdict, diffFirstLine })))
      .toEqual([{ verdict: 'pass', diffFirstLine: null }]);
    const events = readFileSync(join(summary.scenarios[0]!.dir, 'events.jsonl'), 'utf8').trim().split('\n')
      .map((line) => JSON.parse(line) as { kind: string; data: InternalFeedUpdateReceipt });
    expect(events.filter(({ kind }) => kind === 'release.internal-feed-updated').map(({ data }) => data))
      .toEqual([{ synthetic: true, rc: 0, from: '0.4.6', installed: '0.4.7', source: expect.stringMatching(/\/latest\/download\/elanous\.tgz$/) }]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 60_000);
