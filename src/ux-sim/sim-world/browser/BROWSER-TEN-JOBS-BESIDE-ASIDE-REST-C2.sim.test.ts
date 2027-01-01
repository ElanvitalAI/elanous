import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './browser-ten-jobs-beside-aside-rest-c2.js';
import { runSimWorlds } from '../kernel.js';

test('the registered scene exercises both comparison doors', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ten-jobs-merge-'));
  const events: string[] = [];
  try {
    const expectation = JSON.parse(readFileSync(join(import.meta.dir, '../../worlds/expect/browser/browser-ten-jobs-beside-aside-rest-c2.json'), 'utf8'));
    expect(expectation.entries['browser/BROWSER-TEN-JOBS-BESIDE-ASIDE-REST-C2'].expect).toBe('green');
    expect(simWorldScenarios).toHaveLength(1);
    expect(await simWorldScenarios[0]!.run({ universeRoot: root, seed: 1, recorder: { event: (name: string) => events.push(name) } } as never)).toEqual({ ok: true });
    expect(events).toContain('browser-comparison');
    expect(events).toContain('browser-ten-jobs-compare.both');
    expect(events).toContain('browser-ten-jobs-compare.missing-aside');
    expect(events).toContain('browser-ten-jobs-compare.missing-elanous');
    expect(events).toContain('browser-ten-jobs-compare.json');
    const result = await runSimWorlds({ worldId: 'browser', only: 'BROWSER-TEN-JOBS-BESIDE-ASIDE-REST-C2', seed: 1, engine: 'both', runId: 'merge-proof', stateRoot: join(root, 'state'), expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.diffFirstLine])).toEqual([['legacy', 'pass', null], ['graph', 'pass', null]]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 240000);
