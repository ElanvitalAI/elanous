import { test, expect } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { DEFAULT_HOSTS } from '../../../kit/resource-facts/defaults.js';

const kinds = parseJobKinds(readFileSync('graphs/policies/job-kinds.yaml', 'utf8'));
const hosts = DEFAULT_HOSTS.filter(h => h.roles.includes('gate')).map(h => h.host);

test('synthetic changed_files docs input should be selected ahead of eight heavy jobs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gate-desk-lanes-'));
  try {
    const store = fileDeskStore(dir, () => 0);
    // Eight queued heavy jobs are the count specified by CONTRACT C1.
    for (let i = 0; i < 8; i++) submit(store, kinds, { kind: 'pregate-light', by: 'SIM', params: { pr: String(i + 1), head: 'heavy', changed_files: 'src/index.ts' } }, i);
    const docs = submit(store, kinds, { kind: 'pregate-light', by: 'SIM', params: { pr: '9', head: 'docs', changed_files: 'docs/FAQ.md' } }, 8).job;
    const result = dispatchOnce(store, kinds, {
      nowMs: 9, runnerHost: hosts[1]!, alive: () => true, kill: () => {}, launch: () => 1,
      room: () => [{ host: hosts[0]!, free: 1 }], registryHosts: () => new Set(hosts),
    });
    expect(result.launched[0]?.key).toBe(docs.key);
    expect(store.read(docs.key)?.status).toBe('running');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('newline-terminated scene-only file list uses express ahead of heavy jobs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gate-desk-lanes-'));
  try {
    const store = fileDeskStore(dir, () => 0);
    for (let i = 0; i < 8; i++) submit(store, kinds, { kind: 'pregate-light', by: 'SIM', params: { pr: String(i + 1), head: 'heavy', changed_files: 'src/index.ts' } }, i);
    const scene = submit(store, kinds, { kind: 'pregate-light', by: 'SIM', params: { pr: '9', head: 'scene', changed_files: 'src/ux-sim/sim-world/gate-host/gate-desk-lanes.ts\n' } }, 8).job;
    const report = dispatchOnce(store, kinds, { nowMs: 9, runnerHost: hosts[1]!, alive: () => true, kill: () => {}, launch: () => 1, room: () => [{ host: hosts[0]!, free: 1 }], registryHosts: () => new Set(hosts) });
    expect(report.launched[0]?.key).toBe(scene.key);
    expect(store.read(scene.key)).toMatchObject({ status: 'running', slot: 'express' });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

for (const changedFiles of ['docs/FAQ.md,src/index.ts', '', 'docs/../src/index.ts']) test(`non-express input preserves FIFO: ${changedFiles}`, () => {
  const dir = mkdtempSync(join(tmpdir(), 'gate-desk-lanes-'));
  try {
    const store = fileDeskStore(dir, () => 0);
    const first = submit(store, kinds, { kind: 'pregate-light', by: 'SIM', params: { pr: '1', head: 'heavy', changed_files: 'src/index.ts' } }, 0).job;
    submit(store, kinds, { kind: 'pregate-light', by: 'SIM', params: { pr: '2', head: 'other', changed_files: changedFiles } }, 1);
    const result = dispatchOnce(store, kinds, { nowMs: 2, runnerHost: hosts[1]!, alive: () => true, kill: () => {}, launch: () => 1, room: () => [{ host: hosts[0]!, free: 1 }], registryHosts: () => new Set(hosts) });
    expect(result.launched[0]?.key).toBe(first.key);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('express host unavailable borrows standard room', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gate-desk-lanes-'));
  try {
    const store = fileDeskStore(dir, () => 0);
    const docs = submit(store, kinds, { kind: 'pregate-light', by: 'SIM', params: { pr: '1', head: 'docs', changed_files: 'docs/FAQ.md' } }, 0).job;
    const result = dispatchOnce(store, kinds, { nowMs: 1, runnerHost: hosts[1]!, alive: () => true, kill: () => {}, launch: () => 1, room: () => [{ host: hosts[1]!, free: 1 }], registryHosts: () => new Set(hosts) });
    expect(result.launched[0]).toMatchObject({ key: docs.key, host: hosts[1] });
    expect(readFileSync(join(dir, 'events.jsonl'), 'utf8')).toContain('express unavailable; borrowed standard');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a borrowed standard job does not occupy express after the express job finishes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gate-desk-lanes-'));
  try {
    const store = fileDeskStore(dir, () => 0);
    const add = (pr: string, now: number) => submit(store, kinds, { kind: 'pregate-light', by: 'SIM', params: { pr, head: 'docs', changed_files: 'docs/FAQ.md' } }, now).job;
    const a = add('1', 0);
    const b = add('2', 1);
    const deps = { nowMs: 2, runnerHost: hosts[1]!, alive: () => true, kill: () => {}, launch: () => 1, room: () => [{ host: hosts[0]!, free: 2 }], registryHosts: () => new Set(hosts) };
    dispatchOnce(store, kinds, deps);
    expect(store.read(a.key)).toMatchObject({ status: 'running', slot: 'express' });
    expect(store.read(b.key)).toMatchObject({ status: 'running', slot: 'standard' });
    store.write({ ...store.read(a.key)!, status: 'done', endedAt: new Date(3).toISOString() });
    const c = add('3', 4);
    dispatchOnce(store, kinds, { ...deps, nowMs: 5 });
    expect(store.read(b.key)).toMatchObject({ status: 'running', slot: 'standard' });
    expect(store.read(c.key)).toMatchObject({ status: 'running', slot: 'express', host: hosts[0] });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a full express slot cannot let new docs starve older standard work', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gate-desk-fair-'));
  try {
    const store = fileDeskStore(dir, () => 0);
    const add = (pr: string, head: string, changed_files: string, now: number) => submit(store, kinds, { kind: 'pregate-light', by: 'SIM', params: { pr, head, changed_files } }, now).job;
    const express = add('1', 'express', 'docs/FAQ.md', 0);
    const deps = { nowMs: 1, runnerHost: hosts[1]!, alive: () => true, kill: () => {}, launch: () => 1, room: () => [{ host: hosts[0]!, free: 1 }, { host: hosts[1]!, free: 1 }], registryHosts: () => new Set(hosts) };
    dispatchOnce(store, kinds, deps);
    expect(store.read(express.key)).toMatchObject({ status: 'running', slot: 'express' });
    const heavy = add('2', 'heavy', 'src/index.ts', 2);
    let first = '';
    for (let i = 0; i < 3; i++) {
      add(String(i + 3), `docs-${i}`, 'docs/FAQ.md', i + 3);
      const result = dispatchOnce(store, kinds, { ...deps, nowMs: i + 6 });
      const launched = result.launched[0];
      if (i === 0) first = launched?.key ?? '';
      if (launched && i < 2) store.write({ ...store.read(launched.key)!, status: 'done', endedAt: new Date(i + 6).toISOString() });
    }
    expect(first).toBe(heavy.key);
    expect(store.read(heavy.key)?.status).toBe('done');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('only available express entitlement may overtake heavy in one pass', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gate-desk-order-'));
  try {
    const store = fileDeskStore(dir, () => 0);
    const add = (pr: string, changed_files: string, now: number) => submit(store, kinds, { kind: 'pregate-light', by: 'SIM', params: { pr, head: pr, changed_files } }, now).job;
    const heavy = add('1', 'src/index.ts', 0);
    const first = add('2', 'docs/FAQ.md', 1);
    const second = add('3', 'docs/FAQ.md', 2);
    const report = dispatchOnce(store, kinds, { nowMs: 3, runnerHost: hosts[1]!, alive: () => true, kill: () => {}, launch: () => 1, room: () => [{ host: hosts[0]!, free: 1 }, { host: hosts[1]!, free: 1 }], registryHosts: () => new Set(hosts) });
    expect(report.launched.map(job => job.key)).toEqual([first.key, heavy.key]);
    expect(store.read(second.key)?.status).toBe('queued');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
