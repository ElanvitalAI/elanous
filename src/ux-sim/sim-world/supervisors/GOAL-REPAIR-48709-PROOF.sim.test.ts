import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dispatchOnce, submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveDispatchRoom, loadJobKinds } from '../../../kit/gate-desk/live.js';

test('e4-evidence placement counts missing required and present excluded judge fleet tags', () => {
  const root = mkdtempSync(join(tmpdir(), 'judge-tags-'));
  try {
    const now = Date.now(), store = liveDeskStore(root), kinds = loadJobKinds();
    const { job } = submit(store, kinds, { kind: 'e4-evidence', by: 'OP',
      params: { cell: 'test', build: 'a'.repeat(40) } }, now);
    const bodies = [
      { host: 'missing', free: 1, tags: [] },
      { host: 'excluded', free: 1, tags: ['capability:userns', 'capability:no-userns'] },
    ];
    const report = dispatchOnce(store, kinds, { ...liveDispatchRoom(root, now, store), room: () => [],
      judgeFleet: () => ({ cap: bodies.length, bodies }), registryHosts: () => new Set(bodies.map(b => b.host)),
      nowMs: now, runnerHost: 'caller', alive: () => true, kill() {}, launch: () => 1 });
    expect(report.launched).toHaveLength(0);
    const row = readFileSync(join(root, 'gate-desk/events.jsonl'), 'utf8').trim().split('\n')
      .map(line => JSON.parse(line)).find(e => e.ev === 'placement' && e.key === job.key);
    expect(row.skipped).toEqual({ missing: 'tag-mismatch', excluded: 'tag-mismatch' });
    expect(row.skipReasonCounts).toEqual({ 'tag-mismatch': 2 });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
