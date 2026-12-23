import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './train-solo-tsc-any-code-error.js';

test('solo TS7053 ripple → culprit once; probe failures, a lost hold row and a re-offered culprit head are never read as success', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-train-solo-tsc-'));
  const events = new Map<string, Record<string, unknown>>();
  const done: Record<string, unknown>[] = [];
  const recorder = { event: (kind: string, data: Record<string, unknown>) => (kind === 'done-when' ? done.push(data) : events.set(kind, data)) };
  try {
    for (let seed = 1; seed <= 5; seed++) {
      done.length = 0;
      events.clear();
      expect(await simWorldScenarios[0]!.run({ universeRoot, seed, recorder } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
    }
    const seen = events.get('observed') as Record<string, Record<string, unknown>>;
    expect(seen.ts7).toMatchObject({ status: 'done', culprits: [46892], culpritRows: 1, culpritHeads: [[46892, '0bd17f10c304']], holds: 0 });
    expect(seen.ts18).toMatchObject({ status: 'done', culprits: [46892], culpritRows: 1, culpritHeads: [[46892, '0bd17f10c304']], holds: 0 });
    expect(seen.probeThrow).toMatchObject({ culprits: [], culpritRows: 0 });
    expect(seen.probeThrow!.status).not.toBe('done');
    expect(seen.probeUnmeasured).toMatchObject({ culprits: [], culpritRows: 0, holds: 1, classifyHolds: 1 });
    expect(seen.holdLost).toMatchObject({ status: 'failed', culprits: [], culpritRows: 0, holds: 0 });
    expect(seen.reride).toEqual({ concurrent: [true, true], restarted: true, newHead: false, rides: 0 });
    expect(done.length).toBe(8);
    expect(done.every((d) => d.pass === true)).toBe(true);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 120_000);
