import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { dispatchOnce, fileDeskStore, finish, parseJobKinds, submit } from './index.js';

const kinds = parseJobKinds(readFileSync(resolve(import.meta.dir, '../../../graphs/policies/job-kinds.yaml'), 'utf8'));

test('queued after ordinary dispatch has an unknown cause, not an inline reservation', () => {
  const root = mkdtempSync(join(tmpdir(), 'desk-queue-reason-'));
  try {
    const store = fileDeskStore(root), at = Date.parse('2026-12-23T01:00:00Z');
    const job = submit(store, kinds, { kind: 'pregate-light', by: 'JUDGE', params: { pr: '44', head: 'a'.repeat(40), merged: 'true' } }, at).job;
    const report = dispatchOnce(store, kinds, { nowMs: at + 1000, runnerHost: 'hq', alive: () => true, kill: () => {},
      room: () => [{ host: 'vm1', free: 1, tags: [] }], registryHosts: () => new Set(['vm1']),
      launch: () => { store.write({ ...store.read(job.key)!, status: 'queued' }); return 7; } });
    expect(report.waiting?.map(w => w.why)).toEqual(['queue cause unknown']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('ASK-AGAIN-MOVES-THE-QUEUE: a waiting receipt asked again with p0 starts first; a running one and a plain re-ask change nothing', () => {
  const root = mkdtempSync(join(tmpdir(), 'desk-ask-again-'));
  try {
    const store = fileDeskStore(root), at = Date.parse('2026-12-23T01:00:00Z');
    const ask = (pr: number, more: Record<string, string> = {}) => submit(store, kinds, { kind: 'pregate-light', by: 'JUDGE',
      params: { pr: String(pr), head: String(pr).repeat(20), merged: 'true', ...more } }, at + pr);
    const next = (n: number) => dispatchOnce(store, kinds, { nowMs: at + n * 1000, runnerHost: 'hq', alive: () => true, kill: () => {}, launch: () => 7,
      room: () => [{ host: 'vm1', free: 1, tags: [] }], registryHosts: () => new Set(['vm1']) }).launched.map(l => store.read(l.key)!.params.pr);
    for (const pr of [11, 12, 13, 14]) ask(pr);
    const plain = ask(14), urgent = ask(13, { p0: '1' });
    expect(plain.reused).toBe(true);
    expect(plain.job.params.p0).toBeUndefined();
    expect(urgent.reused).toBe(true);
    expect(urgent.job.params.p0).toBe('1');
    expect(urgent.job.queuedAt).toBe(store.read(urgent.job.key)!.queuedAt); // the same request: no second run, and its age stays
    expect(next(1)).toEqual(['13']);
    // Running already: the hint is not written into it. A later ask without the hint does not take it away from a waiting one.
    expect(ask(13, { p0: '0' }).job.params.p0).toBe('1');
    ask(14, { p0: '1' });
    expect(ask(14).job.params.p0).toBe('1');
    finish(store, urgent.job.key, 1, { rc: 0 }, at + 1500);
    expect(next(2)).toEqual(['14']);
    expect(store.list().length).toBe(4);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
