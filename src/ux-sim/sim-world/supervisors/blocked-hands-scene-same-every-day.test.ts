import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';

test('blocked hands stay the same ten machine days later', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'blocked-hands-scene-'));
  const previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
  const runnerRoot = join(stateRoot, 'runner-config');
  setElanousConfigDir(runnerRoot, 'flag');
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: 'BLOCKED-HANDS-SCENE-SAME-EVERY-DAY', stateRoot,
      runId: 'proof', seed: 1, engine: 'both', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(s => [s.verdict, s.diffFirstLine])).toEqual([['pass', null], ['pass', null]]);
    for (const row of result.scenarios) {
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      expect(events.filter(e => e.kind === 'stuck-tally').map(e => [e.data.machineDayOffset, e.data.tally.count])).toEqual([[0, 0], [0, 8], [10, 0], [10, 8]]);
      expect(events.filter(e => e.kind === 'open-eight-observe').map(e => e.data.incidents.length)).toEqual([1, 1]);
    }
    expect(getElanousConfigDirOverride()).toBe(runnerRoot);
    expect(getElanousConfigDirOverrideSource()).toBe('flag');
  } finally {
    if (previous === undefined) resetElanousConfigDir(); else setElanousConfigDir(previous, source);
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 60_000);
