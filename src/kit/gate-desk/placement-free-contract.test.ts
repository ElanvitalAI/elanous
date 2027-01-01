import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, parseJobKinds, submit, type DeskDeps } from './index.js';

test('desk placement receives measured free slots on each candidate', () => {
  const root = mkdtempSync(join(tmpdir(), 'desk-placement-free-'));
  try {
    const kinds = parseJobKinds(readFileSync(new URL('../../../graphs/policies/job-kinds.yaml', import.meta.url), 'utf8'));
    const store = fileDeskStore(root, () => 1000);
    submit(store, kinds, { kind: 'pregate-light', by: 'test', params: { pr: '1', head: 'a'.repeat(40) } }, 0);
    const seen: Array<{ host: string; free: number }> = [];
    const deps: DeskDeps = {
      nowMs: 1000, runnerHost: 'hq', alive: () => true, kill: () => {}, launch: () => 42,
      registryHosts: () => new Set(['worker']), room: () => [{ host: 'worker', free: 2 }],
      place: request => {
        for (const { host, free } of request.candidates) seen.push({ host, free });
        return request.candidates.map(candidate => candidate.host);
      },
    };
    const report = dispatchOnce(store, kinds, deps);
    expect(seen).toEqual([{ host: 'worker', free: 2 }]);
    expect(report.launched.map(job => job.host)).toEqual(['worker']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
