// GUARDIAN-HOST-HEAL (CEO 12-17 03:0x «수호자의 로컬 머신 수리가 구멍이 있는 것은 아닌가요») — sim scenes with edges, no shadow mode:
// the same selfProbe / hostHealthTick / detectDrift the live guardian runs, with the network and the cloud census replaced.
//   S1 tailnet TCP blocked · LAN open (12-16 an office gate host) → classified · second path named · down ⊕ one repair Rx (GUARDIAN) per day
//   S2 stale / quiet down: a down row nobody can date is RED · a fresh one is not · the repair owner is named
//   S3 deleted / stopped VM behind an untagged row (12-17 the DR warm-standby VMs) → cloud tag restored (safe) → then judged missing → retire
//   S4 back to normal: two ok ticks → ready · nothing left in the down list
import { describe, expect, test } from 'bun:test';
import {
  classifyProbeFailure, failureClassOf, hostDownAging, hostHealthProbe, hostHealthTick, hostObservation, judgeHostHealth, loadHostObservationPolicy, selfProbe,
  type HostHealthRow,
} from './observations.js';
import { directLanIpOf, parseTailnetPeers, tailnetPeerOf } from '../resource-facts/availability.js';
import { detectDrift } from '../../resource-ledger/host-registry.js';
import { loadHostTagSchema } from '../resource-facts/host-tags.js';
import { loadElanLedgerPolicy, rxRow, sweepRx, type RxRow } from '../elan-ledger/index.js';
import type { HostFact } from '../resource-facts/types.js';
import type { WorldHostObservationEvent } from '../../resource-ledger/world-ledger-events.js';

const P = loadHostObservationPolicy();
const NOW = new Date('2026-12-17T03:00:00.000Z');
const later = (min: number) => new Date(NOW.getTime() + min * 60_000);
const row = (host: string, health: string | null = 'ready', reason: string | null = null): HostHealthRow => ({ host, health, reason, hq: false });
const LAN = '192.168.7.27';
/** ssh stub: the alias path (tailnet) times out · the HostName=<LAN> path answers — the 12-16 office gate host shape */
const blockedTailnet = (lanOk: boolean) => ((_c: string, args: string[]) => (args.some(a => a.startsWith('HostName='))
  ? { status: lanOk ? 0 : 255, stderr: lanOk ? '' : 'ssh: connect to host port 22: Operation timed out' }
  : { status: 255, stderr: 'ssh: connect to host 100.64.0.9 port 22: Operation timed out' })) as never;

describe('GUARDIAN-HOST-HEAL', () => {
  test('classify: every failure word lands in one class (tailnet offline wins · timeout ⊕ tailnet online = tailnet-tcp-blocked)', () => {
    const c = (stderr: string, tailnet: 'online' | 'offline' | 'unknown' = 'unknown', rc: number | null = 255, errorCode: string | null = null) => classifyProbeFailure({ stderr, rc, tailnet, errorCode });
    expect(c('Operation timed out', 'online')).toBe('tailnet-tcp-blocked');
    expect(c('Operation timed out', 'unknown')).toBe('timeout');
    expect(c('Operation timed out', 'offline')).toBe('tailnet-offline');
    expect(c('', 'online', null, 'ETIMEDOUT')).toBe('tailnet-tcp-blocked'); // spawnSync killed at its timeout
    expect(c('', 'online', null, 'ENOENT')).toBe('probe-command-failed');                  // no ssh binary is not the tailnet hole
    expect(c('', 'online', 1)).toBe('unknown');                               // empty stderr rc 1 is not a timeout
    expect(c('connect to host x port 22: Connection refused')).toBe('ssh-refused');
    expect(c('Permission denied (publickey).')).toBe('auth');
    expect(c('Host key verification failed.')).toBe('auth');
    expect(c('ssh: Could not resolve hostname zz: nodename nor servname provided')).toBe('net-unreachable');
    expect(c('connect to host x port 22: No route to host')).toBe('net-unreachable');
    expect(c('kex_exchange_identification: read: Connection reset by peer')).toBe('unknown');
    for (const k of Object.keys(P.failureClasses)) expect(P.failureClasses[k as keyof typeof P.failureClasses].owner).not.toBe('');
  });

  test('second path source: tailscale CurAddr → private LAN IP only (no host literal) · relayed / public = none', () => {
    expect(directLanIpOf(`${LAN}:41641`)).toBe(LAN);
    expect(directLanIpOf('119.194.1.2:41641')).toBeNull();
    expect(directLanIpOf('')).toBeNull();
    const peers = parseTailnetPeers(JSON.stringify({ Peer: { k: { HostName: 'm5', DNSName: 'm5.tailnet.ts.net.', TailscaleIPs: ['100.64.0.9'], Online: true, CurAddr: `${LAN}:41641` } } }));
    expect(tailnetPeerOf('m5', '100.64.0.9', peers)?.directLanIp).toBe(LAN);
  });

  test('S1 tailnet TCP blocked · LAN open → one path lost, not down', () => {
    const probe = (now: Date) => selfProbe('m5', P, now, { tailnet: () => 'online', lanIp: () => LAN, ssh: blockedTailnet(true) });
    const events = [...probe(later(-20)), ...probe(later(-10)), ...probe(later(-5))];
    const t = hostHealthTick({ now: NOW, policy: P, rows: () => [row('m5')], events: () => events,
      probe: () => probe(NOW), record: () => {}, write: () => { throw new Error('must not down'); } });
    expect(t.applied).toEqual([]);
    expect(t.held).toEqual([{ host: 'm5', why: 'one path lost: tailnet SSH failed, LAN SSH reachable' }]);
  });

  test('S2 quiet down: a down row nobody can date is RED · past silent_down_red_min RED · a fresh one is not', () => {
    const fail = (h: string, cls: string, minAgo: number): WorldHostObservationEvent => hostObservation({ host: h, signal: 'ssh', ok: false, rc: 255, source: 'guardian:self-probe', at: later(-minAgo).toISOString(), detail: `class=${cls} alt=none · x` });
    const cog = (h: string, minAgo: number) => ({ event: 'world-host-cognition', at: later(-minAgo).toISOString(), by: 'GUARDIAN', host: h, changeKey: `host-health:${h}:down:${later(-minAgo).toISOString()}`, cognition: 'x', action: 'y', result: 'acted' });
    const a = hostDownAging([row('old', 'down'), row('fresh', 'down'), row('undated', 'down', 'proposal OP: …'), row('fine')],
      [cog('old', P.silentDownRedMin + 5), fail('old', 'ssh-refused', 1), cog('fresh', 3), fail('fresh', 'auth', 1)], [], P, NOW);
    expect(a.map(x => [x.host, x.red, x.class, x.owner])).toEqual([
      ['undated', true, null, null], ['old', true, 'ssh-refused', 'GUARDIAN'], ['fresh', false, 'auth', 'OP']]);
    // r1 should: down → ready → down again (by another writer) never inherits the first down's age · a failed write is not a down
    const ready = (h: string, minAgo: number) => ({ ...cog(h, minAgo), changeKey: `host-health:${h}:ready:${later(-minAgo).toISOString()}` });
    const failedDown = (h: string, minAgo: number) => ({ ...cog(h, minAgo), result: 'failed' });
    const b = hostDownAging([row('flap', 'down'), row('nowrite', 'down')], [cog('flap', 200), ready('flap', 100), failedDown('nowrite', 200)], [], P, NOW);
    expect(b.map(x => [x.host, x.downSince])).toEqual([['flap', null], ['nowrite', null]]);
    const c2 = hostDownAging([row('again', 'down')], [cog('again', 200), ready('again', 100), cog('again', 5)], [], P, NOW);
    expect(c2.map(x => [x.downMin, x.red])).toEqual([[5, false]]);
  });

  test('S3 a stopped / deleted VM behind an untagged row: cloud tag restored first (safe) → then judged — stopped present · gone retired', () => {
    const schema = loadHostTagSchema();
    const fact = (host: string, tags: string[] = []): HostFact => ({ host, roles: [], paid: false, paidApproved: false, hq: false, health: 'unhealthy', priority: 50, ncpu: null, note: null, source: 'ledger', tags, state: 'active', registryHealth: 'down' } as unknown as HostFact);
    const inst = (name: string, state: string) => ({ provider: 'gcp', id: `id-${name}`, name, state } as never);
    const d1 = detectDrift({ active: [fact('dr-a'), fact('dr-b'), fact('office1')], retired: [], instances: [inst('dr-a', 'terminated'), inst('dr-b', 'terminated')], measured: ['aws', 'gcp'], schema });
    expect(d1.filter(d => d.kind === 'cloud-tag-missing').map(d => [d.host, d.safe, d.heal.op, d.heal.addTags])).toEqual([
      ['dr-a', true, 'tag', ['cloud:gcp']], ['dr-b', true, 'tag', ['cloud:gcp']]]);
    expect(d1.some(d => d.host === 'office1')).toBe(false); // an owned host no cloud names is never judged
    // r1 must: one heal per row · a row two clouds name (or two instances) · a billing:owned machine sharing a VM name = proposal only
    const amb = detectDrift({ active: [fact('twin'), fact('dup'), fact('mac1', ['billing:owned'])], retired: [], measured: ['aws', 'gcp'], schema,
      instances: [inst('twin', 'running'), { provider: 'aws', id: 'i-twin', name: 'twin', state: 'running' } as never, inst('dup', 'running'), { ...(inst('dup', 'stopped') as object), id: 'id-dup2' } as never, inst('mac1', 'running')] });
    const tagDrift = amb.filter(d => d.kind === 'cloud-tag-missing');
    expect(tagDrift.map(d => [d.host, d.safe, d.provider])).toEqual([['twin', false, 'aws+gcp'], ['dup', false, 'gcp'], ['mac1', false, 'gcp']]);
    // next tick: tagged · dr-b deleted in the console → registry-missing (safe retire · route health not healthy) · dr-a stopped = present
    const d2 = detectDrift({ active: [fact('dr-a', ['cloud:gcp']), fact('dr-b', ['cloud:gcp'])], retired: [], instances: [inst('dr-a', 'terminated')], measured: ['aws', 'gcp'], schema });
    expect(d2.map(d => [d.kind, d.host, d.safe])).toEqual([['registry-missing', 'dr-b', true]]);
  });

  test('S4 back to normal: the route is re-applied → ssh ⊕ tailnet ok ×2 → ready · the down list is empty', () => {
    let lanFixed = false; let health = 'down'; const events: { event: string }[] = [];
    const reason = 'host-health: 3 transport failures in a row within 30m (…)';
    const probe = (now: Date) => (lanFixed ? selfProbe('m5', P, now, { tailnet: () => 'online', ssh: (() => ({ status: 0, stderr: '' })) as never })
      : selfProbe('m5', P, now, { tailnet: () => 'online', lanIp: () => LAN, ssh: blockedTailnet(true) }));
    const tick = (now: Date) => hostHealthTick({ now, policy: P, rows: () => [row('m5', health, reason)], events: () => [...events], probe: () => probe(now),
      record: r => { events.push(...r); }, write: (_h, to) => { health = to; return health; } });
    expect(tick(NOW).downAging?.map(a => a.class)).toEqual(['tailnet-tcp-blocked']);
    lanFixed = true;
    expect(tick(later(2)).applied).toHaveLength(0); // one ok tick — hysteresis
    const t = tick(later(4));
    expect(t.applied.map(a => `${a.host}→${a.to}`)).toEqual(['m5→ready']);
    expect(t.downAging).toEqual([]);
  });

  test('HOST-RX-VERIFY-CLOSE: the repair Rx closes on the recovery tick (registry reads ready) · still down = stays open · unknown host = unmeasured', () => {
    const p = loadElanLedgerPolicy();
    const at = new Date('2026-12-17T05:00:00.000Z');
    const row = rxRow({ id: 'host-repair:m5:tailnet-tcp-blocked:2026-12-17', elan: 'HOST-LIVENESS', kpi: 'host_health', actor: 'GUARDIAN', door: 'world.host.health-tick',
      symptom: 's', due: '2026-12-17T05:30:00.000Z', verify: 'probe:host-health:m5=ready' }, at, p);
    const health: Record<string, string> = { m5: 'down' };
    const probe = hostHealthProbe(h => health[h] ?? null);
    expect(sweepRx([row], new Date('2026-12-17T05:10:00.000Z'), () => null, p, probe)).toEqual([]);   // still down → open
    health.m5 = 'ready';
    expect(sweepRx([row], new Date('2026-12-17T05:20:00.000Z'), () => null, p, probe).map(x => x.to)).toEqual(['verified']);   // recovery tick → closed
    expect(probe({ kind: 'host-health', arg: 'nope=ready' })).toBeNull();
    expect(probe({ kind: 'door-ran', arg: 'x' })).toBeNull();
  });
});

test('cloud census requires a fresh unambiguous measured host and rejects broken or stale reports', () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = require('node:fs') as typeof import('node:fs');
  const { tmpdir } = require('node:os') as typeof import('node:os');
  const { join } = require('node:path') as typeof import('node:path');
  const { cloudHostStatus } = require('./observations.js') as typeof import('./observations.js');
  const root = mkdtempSync(join(tmpdir(), 'cloud-host-status-'));
  try {
    const dir = join(root, 'host-registry', 'reconcile'); mkdirSync(dir, { recursive: true });
    const file = join(dir, 'last.json');
    const hit = { host: 'vm', provider: 'aws', state: 'running' };
    const put = (report: unknown) => writeFileSync(file, JSON.stringify(report));
    const report = { at: NOW.toISOString(), measured: ['aws'], unavailable: [], matches: [hit] };
    put(report); expect(cloudHostStatus(root, 'vm', NOW, 30)).toBe('running');
    expect(cloudHostStatus(root, 'other', NOW, 30)).toBe('unknown');
    put({ ...report, matches: [{ ...hit, state: 'STOPPED' }] }); expect(cloudHostStatus(root, 'vm', NOW, 30)).toBe('stopped');
    put({ ...report, matches: [hit, hit] }); expect(cloudHostStatus(root, 'vm', NOW, 30)).toBe('unknown');
    put({ ...report, unavailable: ['aws'] }); expect(cloudHostStatus(root, 'vm', NOW, 30)).toBe('unknown');
    put({ ...report, measured: [] }); expect(cloudHostStatus(root, 'vm', NOW, 30)).toBe('unknown');
    put({ ...report, matches: [{ ...hit, state: 'unknown' }] }); expect(cloudHostStatus(root, 'vm', NOW, 30)).toBe('unknown');
    put({ ...report, at: later(-30).toISOString() }); expect(cloudHostStatus(root, 'vm', NOW, 30)).toBe('running');
    put({ ...report, at: later(-31).toISOString() }); expect(cloudHostStatus(root, 'vm', NOW, 30)).toBe('unknown');
    put({ ...report, at: later(1).toISOString() }); expect(cloudHostStatus(root, 'vm', NOW, 30)).toBe('unknown');
    writeFileSync(file, '{broken'); expect(cloudHostStatus(root, 'vm', NOW, 30)).toBe('unknown');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('alternate path evidence is not consulted without a fresh probe', () => {
  const events = [-2, -1, 0].map(min => hostObservation({ host: 'm5', signal: 'ssh', ok: false, rc: 255,
    source: 'simulation', at: later(min).toISOString() }));
  let consulted = 0;
  const result = judgeHostHealth([row('m5')], events, P, NOW, [], () => {
    consulted += 1;
    return { cloud: 'unknown', gateway: 'unknown' };
  });
  expect(result.transitions.map(t => `${t.host}→${t.to}`)).toEqual(['m5→down']);
  expect(consulted).toBe(0);
});
