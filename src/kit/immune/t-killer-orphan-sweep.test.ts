// GUARDIAN-ORPHAN-SWEEP scenes — 12-10 msb1: 275 orphan sim sidecars (ppid 1 · /tmp/simkit universe · a hand worktree ·
// 6 h · 1~3% CPU each) held load 80~160. The t-killer now takes them (orphan-sim-child) on every reachable host, keeps a
// live hand's children and our own daemons, and the per-host bun/node census raises one alarm per window.
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import type { Proc, Registration } from '../reap/index.js';
import { failures } from '../failure-inbox/index.js';
import { censusMemoryPath, judgeCensus, planKill, runHostKillerPatrol, runHostOrphanSweep, type KillerPolicy } from './t-killer.js';

const policies = resolve(import.meta.dir, '../../../graphs/policies');
const killer = parse(readFileSync(join(policies, 'immune-killer.yaml'), 'utf8')) as KillerPolicy;
const treg = parse(readFileSync(join(policies, 'immune.yaml'), 'utf8')) as unknown;
const H = 3_600_000;
const now = Date.parse('2026-12-10T10:00:00.000Z');
const BUN = '/Users/u/.bun/bin/bun';
const SIDECAR = `${BUN} /Users/u/hq/hands/HAND-AGY-10/worktrees/SIDECAR-X/src/kit/homeostasis/scene-respawn-sidecar.ts /tmp/simkit/simkit-1/sim-world/u/seed-5 guardian /private/tmp/simkit/x 0`;
const p = (pid: number, ppid: number, ageH: number, cpu: number, command: string, pgid = pid): Proc => ({ pid, ppid, pgid, ageMs: ageH * H, cpu, command });

test('orphan sim sidecar (ppid 1 · 6 h · 2% CPU · worktree ⊕ /tmp/simkit) is planned · live-parent child · daemon · young · registered are kept', () => {
  const procs = [
    p(500, 1, 0, 1, `${BUN} /Users/u/hq/seats/HAND-100/.hq-bin/eln`), // stands in as a live parent
    p(100, 1, 6, 2, SIDECAR), // the 12-10 leak shape
    p(101, 500, 6, 2, SIDECAR), // same shape, parent alive (a running scene)
    p(102, 1, 0.2, 2, SIDECAR), // orphan but young (inside max_age_min)
    p(103, 1, 6, 2, `${BUN} /Users/u/.local/share/elanous/versions/v/node_modules/elanous/src/els/holder-main.ts --pane p1 --cwd /Users/u/hq/worktrees/x`), // els holder (fed-daemon)
    p(104, 1, 6, 2, SIDECAR, 900), // group held by a live reaper registration
    p(105, 1, 6, 2, `${BUN} /Users/u/.local/share/elanous/current/node_modules/elanous/bin/elanous.mjs hq lease status --json`), // not a worktree/sim path
  ];
  const registry: Registration[] = [{ host: 'h', pid: 104, pgid: 900, cmd: 'scene', at: new Date(now - 60_000).toISOString(), ttlMs: H, by: 'SIMKIT' } as Registration];
  const d = planKill({ procs, registry, nowMs: now, policy: killer, tregPolicy: treg, host: 'h' });
  expect(d.plans.map(x => x.pid)).toEqual([100]);
  expect(d.plans[0]!.signature.cause).toBe('orphan-sim-child');
  expect(d.refused.find(r => r.pid === 101)?.reason).toBe('parent-alive');
  expect(d.refused.some(r => r.pid === 103)).toBe(true); // tolerated (fed-daemon), never planned
  expect(d.ownerSignals.map(o => o.pid)).toEqual([104]);
});

test('the old orphan-bun-test target still holds its caps (idle 12 h bun test outside a worktree is not killed)', () => {
  const d = planKill({ procs: [p(1, 0, 0, 0, 'launchd'), p(200, 1, 12, 2, 'bun test src/kit/idle.test.ts'), p(201, 1, 12, 99, 'bun test src/kit/hot.test.ts')], registry: [], nowMs: now, policy: killer, tregPolicy: treg, host: 'h' });
  expect(d.plans.map(x => x.pid)).toEqual([201]);
});

test('per-target cap: orphan-sim-child takes 100 a tick · the old bun-test target keeps the shared 10 in the same tick', () => {
  const sims = Array.from({ length: 150 }, (_, i) => p(4000 + i, 1, 6, 2, SIDECAR));
  const tests = Array.from({ length: 30 }, (_, i) => p(5000 + i, 1, 12, 99, `bun test src/kit/hot${i}.test.ts`));
  const d = planKill({ procs: [p(1, 0, 0, 0, 'launchd'), ...sims, ...tests], registry: [], nowMs: now, policy: killer, tregPolicy: treg, host: 'h' });
  const pids = d.plans.map(x => x.pid);
  expect(pids.filter(x => x >= 4000 && x < 5000).length).toBe(100);
  expect(pids.filter(x => x >= 5000).length).toBe(10);
});

test('census: high count and a jump alarm · a small rise does not', () => {
  const many = Array.from({ length: 160 }, (_, i) => p(1000 + i, 1, 1, 1, `${BUN} x`));
  expect(judgeCensus('h', many, 150, killer.census)?.alarm).toBe('high');
  const seventy = many.slice(0, 70);
  expect(judgeCensus('h', seventy, 5, killer.census)?.alarm).toBe('spike');
  expect(judgeCensus('h', many.slice(0, 15), 5, killer.census)?.alarm).toBeNull();
  expect(judgeCensus('h', seventy, null, killer.census)?.alarm).toBeNull();
});

test('unconfirmed host treatment still records the failure after a retry', () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'orphan-unconfirmed-'));
  try {
    const run = () => runHostKillerPatrol({
      stateRoot, now: new Date(now), by: 'GUARDIAN', host: 'hand-a',
      procs: () => [p(1, 0, 100, 0, 'launchd'), p(100, 1, 6, 2, SIDECAR)],
      registry: () => [], kill: () => ({ killed: [], skipped: [100] }),
    });
    expect(run().killed).toEqual([]);
    expect(run().killed).toEqual([]);
    const rows = failures(stateRoot).filter(row => row.line === 'Host immune treatment not confirmed');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'host', ref: 'hand-a', by: 'GUARDIAN' });
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});

test('sweep over hosts: synthetic orphans on a remote host are killed by exact pid (own cap 100 per tick) · one census alarm per window', () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'orphan-sweep-'));
  try {
    const remote = [p(1, 0, 100, 0, 'launchd'), ...Array.from({ length: 160 }, (_, i) => p(2000 + i, 1, 6, 2, SIDECAR))];
    const local = [p(1, 0, 100, 0, 'launchd'), p(3000, 1, 1, 1, `${BUN} /x/bin/elanous.mjs nexus serve`)];
    const kills: Array<[string, number[]]> = [];
    const posted: string[] = [];
    const run = (t: number) => runHostOrphanSweep({
      stateRoot, now: new Date(t), by: 'GUARDIAN', local: 'hq', hosts: ['hq', 'hand-a'],
      procs: h => h === 'hand-a' ? remote : local, registry: () => [],
      kill: (h, c) => { kills.push([h, c.map(x => x.pid)]); return { killed: c.map(x => x.pid), skipped: [] }; },
      alert: (key, body) => posted.push(`${key} ${body}`),
    });
    const r1 = run(now);
    expect(kills.length).toBe(1);
    expect(kills[0]![0]).toBe('hand-a');
    expect(kills[0]![1].length).toBe(100); // immune-killer.yaml orphan-sim-child per_tick_max (OP 12-10 19:5x)
    expect(r1.results.find(x => x.host === 'hq')!.killed).toEqual([]);
    expect(posted.length).toBe(1);
    expect(posted[0]).toContain('orphan-census:hand-a');
    expect(JSON.parse(readFileSync(censusMemoryPath(stateRoot), 'utf8'))['hand-a'].count).toBe(160);
    run(now + 5 * 60_000); // same window → no second alarm
    expect(posted.length).toBe(1);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});
