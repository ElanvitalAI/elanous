import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { spawnSync } from 'node:child_process';
import { parse } from 'yaml';
import { runHostAvailabilityPulse } from '../../../kit/resource-facts/availability-pulse.js';
import { liveAvailabilityPolicy } from '../../../kit/resource-facts/availability.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { withVoiceDoor } from '../../../kit/mail-door/voice-door.js';
import { loadReadinessPolicy, readinessBlocks, type ReadinessRow } from '../../../kit/host-readiness/index.js';
import { sweepReadiness } from '../../../kit/host-readiness/live.js';

const now = new Date('2026-12-20T02:00:00Z');
const old = new Date(+now - 6 * 86400000).toISOString();
const host = (name: string, factsAt?: string): HostFact => ({
  host: name, state: 'active', roles: ['gate'], hq: false, paid: false, paidApproved: false,
  priority: 1, ncpu: null, note: null, source: 'ledger', health: 'healthy', factsAt,
});
const fleet = [host('sim-current', now.toISOString()), { ...host('sim-local', old), hq: true },
  { ...host('sim-cloud'), paid: true, tags: ['os:windows'] }];

function scene(run: (tick: ReturnType<typeof world>) => void) {
  const root = mkdtempSync(join(process.cwd(), '.guardian-fresh-'));
  try { run(world(root)); } finally { rmSync(root, { recursive: true, force: true }); }
}

function world(root: string) {
  const ledger = join(root, 'events.jsonl');
  const cards: string[] = [];
  const door = parse(readFileSync(join(import.meta.dir, '../../../../graphs/loop-agents/guardian/agent.yaml'), 'utf8')).voice.door;
  const post = withVoiceDoor({ to: door.to, firstClass: door.first_class }, ['OP'],
    (key, to, body) => cards.push(`${to} ${key} ${body}`));
  return (hosts: HostFact[], minute = 0, hold: string | null = null, regular = false) => {
    const at = new Date(+now + minute * 60000);
    const rows: Record<string, unknown>[] = [];
    const probes: string[] = [];
    const timeouts: number[] = [];
    const ssh = ((_cmd: string, args: string[], opts: { timeout: number }) => {
      probes.push(args[4]!);
      timeouts.push(opts.timeout);
      return { status: 0, stdout: Buffer.from('8\n1.2\n8388608\n104857600\n') };
    }) as unknown as typeof spawnSync;
    runHostAvailabilityPulse(regular ? [{ host: hosts[0]!.host, reachable: true, load1: 1, ncpu: 8 }] : [], at, root, {
      hosts, probeDeps: { ssh, tailnetPresence: () => 'online' }, checkHq: () => hold, poolSize: () => hosts.length,
      publish: (kind, data) => { if (kind === 'facts-stale') rows.push(data); },
      card: (key, body) => post(key, 'OP', body),
    }, ledger);
    const actors = foldWorld(readResourceLedger(ledger), at).actors;
    return { rows, probes, timeouts, cards, actors, facts: resolveFacts({ actors, now: at, policy: null }).hosts };
  };
}

test('active HQ and Windows VM only, six days old and absent, clear after a real facts write', () => scene(tick => {
  const r = tick([...fleet, { ...host('sim-retired'), state: 'retired' }]);
  expect(r.rows).toEqual([
    { kind: 'facts-stale', host: 'sim-local', ageMin: 8640, lastFactsAt: old },
    { kind: 'facts-stale', host: 'sim-cloud', ageMin: 'Infinity', lastFactsAt: null },
  ]);
  expect(r.probes).toEqual(['sim-local', 'sim-cloud']);
  expect(r.timeouts.every(t => t > 0 && t <= liveAvailabilityPolicy().freshness!.timeoutMs)).toBe(true);
  expect(r.actors).toHaveLength(2);
  for (const a of r.actors) {
    expect(a.meta.factsAt).toBe(now.toISOString());
    expect(a.meta.health).toBeUndefined();
    expect(a.meta.registryHealth).toBeUndefined();
  }
  expect(r.cards).toEqual([]);
  const renewed = r.facts.filter(h => r.probes.includes(h.host));
  expect(renewed).toHaveLength(2);
  expect(tick(renewed, 1)).toMatchObject({ rows: [], probes: [] });
}));

test('one direct OP card per incident across restarts, no health changes under HQ hold', () => scene(tick => {
  const stale = fleet.map(h => ({ ...h, factsAt: old }));
  for (const minute of [0, 1, 2]) {
    const r = tick(stale, minute, 'tailnet ENOBUFS');
    expect(r.cards).toHaveLength(1);
    expect(r.cards[0]).toStartWith('OP guardian-facts-stall:');
    expect(r.cards[0]).toContain(old);
    expect(r.cards[0]).toContain('ENOBUFS');
    expect(r.actors).toHaveLength(0);
  }
  tick(stale, 3, null, true);
  tick(fleet.map(h => ({ ...h, factsAt: now.toISOString() })), 4);
  expect(tick(stale, 5).cards).toHaveLength(2);
}));

test('all missing raises immediately by share alone, including when there is no previous write', () => scene(tick => {
  const missing = fleet.map(h => ({ ...h, factsAt: undefined }));
  const r = tick(missing, 0, null, true);
  expect(r.cards).toHaveLength(1);
  expect(r.cards[0]).toContain('3/3 reachable hosts stale');
  expect(r.probes).toEqual(['sim-local', 'sim-cloud']); // the current lease answer was reused
}));

test('no writes across the policy window alarms even with no stale majority', () => scene(tick => {
  tick(fleet);
  const unchanged = fleet.map(h => ({ ...h, factsAt: now.toISOString() }));
  const before = tick(unchanged, 2, 'hold');
  expect(before.rows).toEqual([]);
  expect(before.cards).toHaveLength(0);
  const r = tick(unchanged, 3, 'hold');
  expect(r.rows).toEqual([]);
  expect(r.cards).toHaveLength(1);
  expect(r.cards[0]).toContain('Guardian facts stalled. Last successful facts write 2026-12-20T02:00:00.000Z.');
  expect(tick(unchanged, 3, 'hold').cards).toHaveLength(1);
}));

test('checkout 40 days behind loses gate purposes, unreadable HQ tip is explicitly unmeasured', async () => {
  const policy = loadReadinessPolicy();
  const epoch = +now / 1000;
  const rows: ReadinessRow[] = [];
  const sweep = (tipEpoch: number | null) => sweepReadiness({ policy, tipEpoch, done: null, hosts: [fleet[0]!], now: () => now,
    ssh: async (_, script) => {
      expect(script).toContain('git -C "$R" show -s --format=%ct HEAD');
      const stdout = ['tailnet=ok', 'bun=1', 'git=git', 'node=v26.0', 'repo=/test', 'native=ok', 'disk_free_kb=99999999',
        'root_free_kb=99999999', 'mem_total_kb=99999999', 'pty_spawn=ok', `epoch=${epoch}`, `head_epoch=${epoch - 40 * 86400}`].join('\n');
      return { stdout, status: 0, stderr: '', startMs: +now, endMs: +now };
    }, writeRows: rs => { rows.push(rs[0]!.row); return rs.length; } });
  const result = (await sweep(epoch)).results[0]!;
  expect(result.failed).toEqual(['repo_fresh']);
  expect(result.checks.find(c => c.id === 'repo_fresh')?.value).toContain('960.0 h');
  for (const purpose of policy.gate.purposes)
    expect(readinessBlocks({ ...fleet[0]!, readiness: rows[0] }, purpose, policy, null)).toContain('repo_fresh');
  const boundary = epoch - 40 * 86400 + policy.maxRepoLagH * 3600;
  expect((await sweep(boundary)).results[0]!.outcome).toBe('ready');
  expect((await sweep(boundary + 1)).results[0]!.outcome).toBe('not-ready');
  const unknown = (await sweep(null)).results[0]!;
  expect(unknown.outcome).toBe('ready');
  expect(unknown.checks.find(c => c.id === 'repo_fresh')?.value).toContain('unmeasured — HQ origin/main');
});
