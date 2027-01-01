import { expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { dispatchClaim, dispatchOnce, fileDeskStore, submit, type Job } from './index.js';
import { deskRoot, knownRunStates, liveDeskStore, liveDispatch, loadJobKinds } from './live.js';
import { verdictHolds } from './verdict-wait.js';

const kinds = loadJobKinds();
const at = Date.parse('2026-12-28T01:00:00Z');

function deps(room: readonly { host: string; free: number; tags?: readonly string[] }[], launch: (job: Job) => number | null = () => 7) {
  return {
    nowMs: at,
    runnerHost: 'hq',
    alive: () => true,
    kill: () => {},
    launch,
    room: () => room,
    registryHosts: () => new Set(room.map(host => host.host)),
  };
}

test('normal dispatch that queues a handled job again reports the queue change, not an inline claim', () => {
  const root = mkdtempSync(join(tmpdir(), 'desk-dispatch-waiting-normal-'));
  try {
    const store = fileDeskStore(root);
    const job = submit(store, kinds, { kind: 'pregate-light', by: 'JUDGE', params: { pr: '4762', head: 'a'.repeat(40), merged: 'true' } }, at).job;
    const report = dispatchOnce(store, kinds, deps([{ host: 'vm1', free: 1, tags: [] }], (running) => {
      const current = store.read(running.key)!;
      const { host: _host, runner: _runner, startedAt: _startedAt, ...queuedAgain } = current;
      store.write({ ...queuedAgain, status: 'queued', updatedAt: new Date(at).toISOString() });
      return 7;
    }));

    expect(report.waiting?.find(row => row.key === job.key)?.why).toBe('queue changed during dispatch');
    expect(report.waiting?.some(row => row.why === 'reserved by inline claim')).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('dispatchClaim reports a peer as reserved by inline claim only when it virtually places that peer', () => {
  const root = mkdtempSync(join(tmpdir(), 'desk-dispatch-waiting-inline-'));
  try {
    const store = fileDeskStore(root);
    const target = submit(store, kinds, { kind: 'sim-scene', by: 'JUDGE', params: { pr: '4762', head: 'd'.repeat(40), cell: 'cell', build: 'build', world: 'supervisors', scene: 'scene', required_tools: '' } }, at).job;
    const peer = submit(store, kinds, { kind: 'pregate-light', by: 'JUDGE', params: { pr: '4762', head: 'b'.repeat(40), merged: 'true' } }, at + 1).job;
    const report = dispatchClaim(store, kinds, deps([{ host: 'vm1', free: 1, tags: [] }]), target.key);

    expect(report.waiting?.find(row => row.key === peer.key)?.why).toBe('reserved by inline claim');
    expect(report.waiting?.find(row => row.key === target.key)?.why).not.toBe('reserved by inline claim');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a concrete hold reason survives the final queue snapshot', () => {
  const root = mkdtempSync(join(tmpdir(), 'desk-dispatch-waiting-held-'));
  try {
    const store = fileDeskStore(root);
    const job = submit(store, kinds, { kind: 'pregate-light', by: 'JUDGE', params: { pr: '4762', head: 'c'.repeat(40), merged: 'true' } }, at).job;
    const report = dispatchOnce(store, kinds, { ...deps([{ host: 'vm1', free: 1, tags: [] }]), held: () => 'waiting for the land check' });

    expect(report.waiting?.find(row => row.key === job.key)?.why).toBe('waiting for the land check');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('failed answered check retains its reason', () => {
  const root = mkdtempSync(join(tmpdir(), 'desk-answered-'));
  try {
    const base = fileDeskStore(root);
    const job = submit(base, kinds, { kind: 'pregate-light', by: 'JUDGE', params: { pr: '1', head: 'a'.repeat(40) } }, at).job;
    let checking = false;
    const store = { ...base, read: (key: string) => checking && key === job.key ? null : base.read(key), withLock: <T>(key: string, fn: () => T) => base.withLock(key, () => { checking = key === job.key; try { return fn(); } finally { checking = false; } }) };
    const report = dispatchOnce(store, kinds, { ...deps([{ host: 'vm1', free: 1 }]), answered: () => ({ receipt: 'receipt', why: 'found' }) });
    expect(report.waiting?.find(w => w.key === job.key)?.why).toBe('answered check failed: job missing');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('failed claim check retains its reason', () => {
  const root = mkdtempSync(join(tmpdir(), 'desk-claim-'));
  try {
    const store = fileDeskStore(root);
    const job = submit(store, kinds, { kind: 'pregate-light', by: 'JUDGE', params: { pr: '2', head: 'b'.repeat(40) } }, at).job;
    let checking = false;
    const wrapped = { ...store, withLock: <T>(key: string, fn: () => T) => store.withLock(key, () => { checking = key === job.key; try { return fn(); } finally { checking = false; } }) };
    const report = dispatchOnce(wrapped, kinds, { ...deps([{ host: 'vm1', free: 1 }]), spotSignal: () => checking ? 'rebalance' : undefined });
    expect(report.waiting?.find(w => w.key === job.key)?.why).toBe('claim check failed: host has spot signal');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('unaccounted queued job stays unknown to verdict consumer', () => {
  const root = mkdtempSync(join(tmpdir(), 'desk-unaccounted-'));
  try {
    const store = fileDeskStore(root);
    submit(store, kinds, { kind: 'pregate-light', by: 'JUDGE', params: { pr: '3', head: 'c'.repeat(40) } }, at);
    let added: Job | undefined;
    const report = dispatchOnce(store, kinds, { ...deps([{ host: 'vm1', free: 1 }]), room: () => { added ??= submit(store, kinds, { kind: 'pregate-light', by: 'JUDGE', params: { pr: '4', head: 'd'.repeat(40) } }, at).job; return [{ host: 'vm1', free: 1 }]; } });
    expect(report.waiting?.find(w => w.key === added?.key)?.why).toBe('dispatch outcome unknown');
    expect(verdictHolds([store.read(added!.key)!], report, [])).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a server with an unanswered run keeps that seat and gives out the others, in a pass and in a claim', () => {
  for (const claim of [false, true]) for (const [slots, answer, starts] of [[2, null, true], [1, null, false], [1, 'ended', true], [1, 'running', false]] as const) {
    const dir = mkdtempSync(join(tmpdir(), 'desk-unanswered-'));
    try {
      const store = fileDeskStore(dir, () => at), ask = (cell: string) => submit(store, kinds, { kind: 'e4-evidence', by: 'test', params: { cell, version: 'sim', build: 'sim' } }, at).job;
      const held = ask('held'); store.write({ ...held, status: 'running', host: 'vm1', startedAt: new Date(at).toISOString(), remoteRun: { id: 'r1', delta: null } });
      const next = ask('next');
      const d = { ...deps([]), room: () => [{ host: 'vm1', free: slots, slotCap: slots, tags: ['capability:userns'] }], registryHosts: () => new Set(['vm1']),
        runStates: () => new Map(answer ? [[held.key, answer] as const] : []), ...(claim ? {} : { poll: () => null }) };
      const report = claim ? dispatchClaim(store, kinds, d, next.key) : dispatchOnce(store, kinds, d);
      expect([claim, slots, answer, report.launched.map(j => j.key)]).toEqual([claim, slots, answer, starts ? [next.key] : []]);
      if (!starts) expect(report.waiting?.find(w => w.key === next.key)?.why).toContain(answer ? 'vm1 busy (1 slots' : 'vm1 seats unread');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test('a claim knows the answers of the last pass without asking a server', () => {
  const root = mkdtempSync(join(tmpdir(), 'desk-claim-asks-nobody-')), path = process.env.PATH;
  try {
    const asked = join(root, 'asked'), bin = join(root, 'bin');
    mkdirSync(bin); writeFileSync(join(bin, 'ssh'), `#!/bin/sh\ntouch ${asked}\n`); chmodSync(join(bin, 'ssh'), 0o755);
    process.env.PATH = `${bin}:${path}`;
    const job = (key: string, id: string) => ({ key, host: 'vm1', status: 'running', remoteRun: { id, delta: null } }) as unknown as Job;
    const [ended, busy, fresh] = ['a', 'b', 'c'].map(c => c.repeat(32)) as [string, string, string];
    expect([...knownRunStates(root, [job('one', ended)])]).toEqual([]);
    mkdirSync(deskRoot(root), { recursive: true });
    writeFileSync(join(deskRoot(root), 'asked-runs.json'), JSON.stringify({ [ended]: 'ended', [busy]: 'running' }));
    expect([...knownRunStates(root, [job('one', ended), job('two', busy), job('three', fresh)])]).toEqual([['one', 'ended'], ['two', 'running']]);
    expect(existsSync(asked)).toBe(false);
  } finally { process.env.PATH = path; rmSync(root, { recursive: true, force: true }); }
});

test('a claim does not end the silence of a server with an old answer', () => {
  const dir = mkdtempSync(join(tmpdir(), 'desk-claim-silence-'));
  try {
    const store = fileDeskStore(dir, () => at), ask = (cell: string) => submit(store, kinds, { kind: 'e4-evidence', by: 'test', params: { cell, version: 'sim', build: 'sim' } }, at).job;
    const held = ask('held'), silent = { sinceMs: at - 60_000, looks: 1 };
    store.write({ ...held, status: 'running', host: 'vm1', startedAt: new Date(at).toISOString(), remoteRun: { id: 'r1', delta: null, silent } });
    dispatchClaim(store, kinds, { ...deps([]), runStates: () => new Map([[held.key, 'running'] as const]) }, ask('next').key);
    expect(store.read(held.key)?.remoteRun).toEqual({ id: 'r1', delta: null, silent });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a pass asks its servers before it takes the lock the claims wait for, and keeps the answers by run', () => {
  const root = mkdtempSync(join(tmpdir(), 'desk-pass-asks-first-')), path = process.env.PATH, id = 'd'.repeat(32);
  try {
    const seen = join(root, 'seen'), bin = join(root, 'bin'), lock = join(deskRoot(root), 'locks', 'dispatch-pass.lock');
    mkdirSync(bin); writeFileSync(join(bin, 'ssh'), `#!/bin/sh\n[ -e ${lock} ] && echo held >> ${seen} || echo free >> ${seen}\necho ${id} running\n`); chmodSync(join(bin, 'ssh'), 0o755);
    process.env.PATH = `${bin}:${path}`;
    const now = Date.now(), store = liveDeskStore(root);
    const { job } = submit(store, kinds, { kind: 'e4-evidence', by: 'test', params: { cell: 'asked', version: 'sim', build: 'sim' } }, now);
    store.write({ ...job, status: 'running', host: 'vm1', startedAt: new Date(now).toISOString(), remoteRun: { id, delta: null } });
    liveDispatch(root, now);
    expect(readFileSync(seen, 'utf8')).toBe('free\n');
    expect(JSON.parse(readFileSync(join(deskRoot(root), 'asked-runs.json'), 'utf8'))).toEqual({ [id]: 'running' });
    expect(store.read(job.key)?.remoteRun?.lastConfirmedAt).toBe(new Date(now).toISOString());
  } finally { process.env.PATH = path; rmSync(root, { recursive: true, force: true }); }
}, 60_000);
