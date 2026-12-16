import { test, expect } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { dispatchOnce, fileDeskStore, parseJobKinds, submit } from '../../kit/gate-desk/index.js';

test('a running job before 1.5 times its declared ceiling is not reaped', () => {
  const root = mkdtempSync(join(tmpdir(), 'overrun-'));
  try {
    const kinds = parseJobKinds(readFileSync(resolve(import.meta.dir, '../../../graphs/policies/job-kinds.yaml'), 'utf8'));
    const store = fileDeskStore(root);
    const j = submit(store, kinds, { kind: 'pregate-light', by: 'test', params: { pr: '1', head: 'abc' } }, 0).job;
    store.write({ ...j, status: 'running', startedAt: new Date(0).toISOString(), runner: { host: 'runner', pid: 123 } });
    const cap = kinds.kinds.get(j.kind)!.timeoutMin;
    const report = dispatchOnce(store, kinds, { nowMs: cap * 1.4 * 60_000, runnerHost: 'runner', alive: () => true, kill: () => {}, launch: () => null, room: () => [] });
    expect(report.reaped).toEqual([]);
    expect(store.read(j.key)?.status).toBe('running');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
