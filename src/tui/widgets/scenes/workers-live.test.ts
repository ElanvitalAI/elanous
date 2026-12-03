import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultPaths, readWorkersSnapshot } from './workers-live.js';

describe('workers snapshot', () => {
  test('uses configured headquarters root for seat and roster paths', () => {
    expect(defaultPaths({ HOME: '/home/example', ELANOUS_HQ_ROOT: '/srv/custom-hq' })).toEqual({
      hqRoot: '/srv/custom-hq', seatState: '/srv/custom-hq/seat-state', msgDb: '/home/example/.elanous/msg/messages.db',
    });
  });
  test('missing sources are gaps, not a fabricated empty roster', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'workers-view-'));
    const snapshot = await readWorkersSnapshot({ paths: { seatState: dir, hqRoot: dir, msgDb: join(dir, 'missing.db') } });
    expect(snapshot.rows).toEqual([]);
    expect(snapshot.gaps.some(g => g.startsWith('seat-registry'))).toBe(true);
    expect(snapshot.gaps.some(g => g.startsWith('subagent roster'))).toBe(true);
  });
  test('registry array is read and roster definitions do not imply live workers', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'workers-view-'));
    mkdirSync(join(dir, 'src', 'agents'), { recursive: true });
    writeFileSync(join(dir, 'seat-registry.json'), JSON.stringify({ seats: [{ address: 'HAND-X', optIn: true, host: 'test-host', wake: 'manual' }] }));
    writeFileSync(join(dir, 'src', 'agents', 'example.md'), '---\nname: example\ndescription: test agent\n---\n');
    const snapshot = await readWorkersSnapshot({ paths: { seatState: dir, hqRoot: dir, msgDb: join(dir, 'missing.db') } });
    expect(snapshot.rows.find(r => r.name === 'HAND-X')?.state).toBe('unknown');
    expect(snapshot.rows.find(r => r.name === 'example')).toMatchObject({ state: 'unknown', host: 'unknown' });
    expect(snapshot.gaps.some(g => g.startsWith('asks HAND-X'))).toBe(true);
  });
});
