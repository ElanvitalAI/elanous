import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BodyObservation } from './bodies.js';
import {
  hscBodyLineageStatePath,
  loadBodyPolicy,
  runBodyLineageCycle,
} from './body-lineage-live.js';

const root = mkdtempSync(join(tmpdir(), 'hsc-body-lineage-test-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const policy = loadBodyPolicy();
const fleetHost = policy.bodies[0]!.hosts[0]!;
const hqHost = policy.bodies[0]!.refuse_hosts[0]!;

const makeBody = (id: string, patch: Partial<BodyObservation> = {}): BodyObservation => ({
  id,
  kind: 'capsule',
  host: fleetHost,
  status: 'idle',
  reset: 'success',
  reuse_count: 1,
  contaminated: false,
  orphan_minutes: 0,
  worktree: false,
  credentials: false,
  ...patch,
});

test('missing resetStep fails closed as reset-failed apoptosis and escalates to OP', () => {
  const dir = mkdtempSync(join(root, 'no-reset-'));
  const alerts: Array<{ to: string; key: string }> = [];
  const res = runBodyLineageCycle({
    stateRoot: dir,
    policy,
    now: new Date(1_800_000),
    demand: { queue: 0, stale: 0, review: 0, must_fix: 0, antigens: 0, zero_since: 0 },
    observed: [makeBody('fin-1', { status: 'finished', reset: 'none' })],
    alert: (to, _body, key) => alerts.push({ to, key }),
  });

  expect(res.retired.some(r => r.id === 'fin-1' && r.reason === 'reset-failed')).toBe(true);
  expect(res.bodies.find(b => b.id === 'fin-1')?.reset).toBe('failed');
  expect(res.escalatedTo).toContain('OP');
  expect(alerts.some(a => a.to === 'OP')).toBe(true);
});

test('invalid demand and invalid policy fail closed', () => {
  const dir = mkdtempSync(join(root, 'invalid-'));
  expect(() =>
    runBodyLineageCycle({
      stateRoot: dir,
      policy,
      now: new Date(1_800_000),
      demand: { queue: Number.NaN, stale: 0, review: 0, must_fix: 0, antigens: 0, zero_since: 0 },
    }),
  ).toThrow('Invalid cytokine demand.queue');

  const badPolicy = join(dir, 'bad.yaml');
  writeFileSync(badPolicy, 'schema: bad\n');
  expect(() => loadBodyPolicy(badPolicy)).toThrow('Invalid hsc-bodies policy');
});

test('edge values: empty observed, zero demand, reuse_max retirement, hq refusal, and idempotent repeat', () => {
  const dir = mkdtempSync(join(root, 'edges-'));
  const emptyRes = runBodyLineageCycle({
    stateRoot: dir,
    policy,
    now: new Date(1_800_000),
    demand: { queue: 0, stale: 0, review: 0, must_fix: 0, antigens: 0, zero_since: 0 },
    observed: [],
  });
  expect(emptyRes.bodies).toEqual([]);
  expect(emptyRes.differentiated).toEqual([]);

  const maxReuse = policy.bodies.find(b => b.kind === 'capsule')!.reuse_max;
  const first = runBodyLineageCycle({
    stateRoot: dir,
    policy,
    now: new Date(1_800_000),
    demand: { queue: 0, stale: 0, review: 0, must_fix: 0, antigens: 0, zero_since: 0 },
    observed: [
      makeBody('hq-1', { host: hqHost, reset: 'failed' }),
      makeBody('maxed-1', { reuse_count: maxReuse }),
      makeBody('fin-2', { status: 'finished', reset: 'none', reuse_count: 1 }),
    ],
    resetStep: () => {},
  });
  expect(first.retired.some(r => r.id === 'maxed-1' && r.reason === 'reuse-max')).toBe(true);
  expect(first.retired.some(r => r.id === 'hq-1')).toBe(false);
  expect(first.bodies.find(b => b.id === 'fin-2')?.reuse_count).toBe(2);

  // Repeat from persisted state without passing observed: fin-2 is now idle and not reset again.
  const second = runBodyLineageCycle({
    stateRoot: dir,
    policy,
    now: new Date(1_801_000),
    demand: { queue: 0, stale: 0, review: 0, must_fix: 0, antigens: 0, zero_since: 0 },
    resetStep: () => { throw new Error('should not reset idle body twice'); },
  });
  expect(second.bodies.find(b => b.id === 'fin-2')?.reuse_count).toBe(2);
  expect(JSON.parse(readFileSync(hscBodyLineageStatePath(dir), 'utf8')).bodies.length).toBe(2);
});
