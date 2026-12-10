// HOST-HEALTH-ONE-WRITER-GUARDIAN — sim with edges (no shadow mode: the same tick runs live through liveHostHealthTick).
// Scenes: ① 3 push-failed rc=128 → down within one tick ⊕ probe ok ×2 → ready · ② flapping host never bounces · ③ tailnet up but
// ssh down = still down · ④ every host dark at once = HQ-side outage → nobody downed (and the HQ never) · ⑤ a down set for another
// reason is not lifted by probes · ⑥ synthetic event through the real ledger file (validate · append · fold · writeHost · verify).
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  hostHealthTick, hostObservation, judgeHostHealth, loadHostObservationPolicy, recordHostObservations, selfProbe, selfProbeTargets,
  type HostHealthRow,
} from './observations.js';
import type { WorldHostObservationEvent } from '../../resource-ledger/world-ledger-events.js';
import { loadElanLedgerPolicy, sweepRx, type RxRow } from '../elan-ledger/index.js';

const P = loadHostObservationPolicy();
const NOW = new Date('2026-12-09T08:00:00.000Z');
const at = (minAgo: number) => new Date(NOW.getTime() - minAgo * 60_000).toISOString();
const ob = (host: string, signal: WorldHostObservationEvent['signal'], ok: boolean, minAgo: number, rc?: number, source = 'gate-desk') =>
  hostObservation({ host, signal, ok, source, at: at(minAgo), ...(rc !== undefined ? { rc } : {}) });
const row = (host: string, health: string | null = 'ready', reason: string | null = null, hq = false): HostHealthRow => ({ host, health, reason, hq });
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe('HOST-HEALTH-ONE-WRITER-GUARDIAN', () => {
  test('① 3× push-failed rc=128 → down in one tick · then ssh ⊕ tailnet ok ×2 → ready (both transitions carry evidence)', () => {
    const evs = [ob('vmx', 'push', false, 9, 128), ob('vmx', 'push', false, 6, 128), ob('vmx', 'push', false, 3, 128)];
    const j = judgeHostHealth([row('vmx'), row('hq1', 'ready', null, true)], evs, P, NOW);
    expect(j.transitions).toHaveLength(1);
    expect(j.transitions[0]).toMatchObject({ host: 'vmx', from: 'ready', to: 'down' });
    expect(j.transitions[0]!.reason).toContain('host-health:');
    const back = [...evs, ob('vmx', 'tailnet', true, 2, undefined, 'guardian:self-probe'), ob('vmx', 'ssh', true, 2, undefined, 'guardian:self-probe')];
    expect(judgeHostHealth([row('vmx', 'down', j.transitions[0]!.reason)], back, P, NOW).transitions).toHaveLength(0); // one ok tick is not enough
    const back2 = [...back, ob('vmx', 'tailnet', true, 1), ob('vmx', 'ssh', true, 1)];
    expect(judgeHostHealth([row('vmx', 'down', j.transitions[0]!.reason)], back2, P, NOW).transitions[0]).toMatchObject({ to: 'ready' });
  });

  test('② flapping (fail fail ok fail fail ok) never reaches the streak — no bounce', () => {
    const evs = [ob('f', 'ssh', false, 12, 255), ob('f', 'ssh', false, 10, 255), ob('f', 'ssh', true, 8), ob('f', 'ssh', false, 6, 255), ob('f', 'ssh', false, 4, 255), ob('f', 'ssh', true, 2)];
    expect(judgeHostHealth([row('f')], evs, P, NOW).transitions).toHaveLength(0);
  });

  test('③ partial failure: tailnet up but ssh down is still a dark host (tailnet ok is neutral) · rc 1 is not transport', () => {
    const evs = [ob('p', 'tailnet', true, 9), ob('p', 'ssh', false, 9, 255), ob('p', 'tailnet', true, 5), ob('p', 'ssh', false, 5, 255), ob('p', 'tailnet', true, 1), ob('p', 'ssh', false, 1, 255)];
    expect(judgeHostHealth([row('p')], evs, P, NOW).transitions[0]).toMatchObject({ host: 'p', to: 'down' });
    const nonTransport = [ob('q', 'push', false, 9, 1), ob('q', 'push', false, 5, 1), ob('q', 'push', false, 1, 1)];
    expect(judgeHostHealth([row('q')], nonTransport, P, NOW).transitions).toHaveLength(0);
  });

  test('④ all hosts dark at once = HQ-side outage → no host downed · the HQ is never downed', () => {
    const hosts = ['a', 'b', 'c', 'd'];
    const evs = hosts.flatMap(h => [ob(h, 'ssh', true, 20), ob(h, 'ssh', false, 7, 255), ob(h, 'ssh', false, 4, 255), ob(h, 'ssh', false, 1, 255)]);
    const j = judgeHostHealth([...hosts.map(h => row(h)), row('hq1', 'ready', null, true)], [...evs, ob('hq1', 'ssh', false, 7, 255), ob('hq1', 'ssh', false, 4, 255), ob('hq1', 'ssh', false, 1, 255)], P, NOW);
    expect(j.commonFailure).toBe(true);
    expect(j.transitions).toHaveLength(0);
    expect(j.held.find(h => h.host === 'hq1')?.why).toContain('HQ');
    // 12-09 live: many long-dead rows (no ok in the window) are not an HQ outage — the one recently-alive host that went dark is downed
    const dead = Array.from({ length: 8 }, (_, i) => `dead${i}`);
    const deadEvs = dead.flatMap(h => [ob(h, 'ssh', false, 7, 255), ob(h, 'ssh', false, 4, 255), ob(h, 'ssh', false, 1, 255)]);
    const live = [ob('a', 'ssh', true, 20), ob('a', 'ssh', false, 7, 255), ob('a', 'ssh', false, 4, 255), ob('a', 'ssh', false, 1, 255), ob('b', 'ssh', true, 2), ob('c', 'ssh', true, 2)];
    const jd = judgeHostHealth([...dead, 'a', 'b', 'c'].map(h => row(h)), [...deadEvs, ...live], P, NOW);
    expect(jd.commonFailure).toBe(false);
    expect(jd.transitions.map(t => t.host)).toContain('a');
    // one dark host among healthy ones is not a common failure
    const one = [...evs.filter(e => e.host === 'a'), ob('b', 'ssh', true, 1), ob('c', 'ssh', true, 1), ob('d', 'ssh', true, 1)];
    expect(judgeHostHealth(hosts.map(h => row(h)), one, P, NOW).transitions.map(t => t.host)).toEqual(['a']);
  });

  test('⑤ a down set for another reason (disk) is not lifted by transport probes · silent ⊕ down hosts are self-probed, the HQ never', () => {
    const ok = [ob('d', 'tailnet', true, 3), ob('d', 'ssh', true, 3), ob('d', 'tailnet', true, 1), ob('d', 'ssh', true, 1)];
    const j = judgeHostHealth([row('d', 'down', 'disk full — macrophage hold')], ok, P, NOW);
    expect(j.transitions).toHaveLength(0);
    expect(j.held[0]!.why).toContain('another reason');
    expect(selfProbeTargets([row('d', 'down'), row('quiet'), row('busy'), row('hq1', 'ready', null, true)], [ob('busy', 'push', true, 2)], P, NOW)).toEqual(['d', 'quiet']);
    // the pulse budget: down hosts first, then the longest-silent, at most self_probe_max_per_tick
    const many = Array.from({ length: 9 }, (_, i) => row(`s${i}`));
    const picked = selfProbeTargets([...many, row('dz', 'down')], [], P, NOW);
    expect(picked).toHaveLength(P.selfProbeMaxPerTick); expect(picked[0]).toBe('dz');
  });

  test('selfProbe: tailnet offline ⊕ ssh 255 → two failed observations · ssh 0 → ok', () => {
    const dark = selfProbe('vmx', P, NOW, { tailnet: () => 'offline', ssh: (() => ({ status: 255, stderr: 'connect timed out' })) as never });
    expect(dark.map(o => [o.signal, o.ok, o.rc])).toEqual([['tailnet', false, undefined], ['ssh', false, 255]]);
    const up = selfProbe('vmx', P, NOW, { tailnet: () => 'online', ssh: (() => ({ status: 0, stderr: '' })) as never });
    expect(up.every(o => o.ok)).toBe(true);
  });

  test('⑥ synthetic event in a test ledger: 3 push-failed → the tick downs the host and verifies · probes ok ×2 → ready', () => {
    const dir = mkdtempSync(join(tmpdir(), 'host-health-')); dirs.push(dir);
    const ledger = join(dir, 'events.jsonl'); writeFileSync(ledger, '');
    expect(recordHostObservations([ob('synth1', 'push', false, 6, 128), ob('synth1', 'push', false, 4, 128), ob('synth1', 'push', false, 2, 128)], ledger)).toBe(true);
    // the ledger parser accepts the rows (a malformed one would be refused)
    expect(recordHostObservations([{ ...ob('synth1', 'push', false, 1), signal: 'bogus' as never }], ledger)).toBe(false);
    const { readResourceLedger } = require('../../resource-ledger/resource-ledger.js') as typeof import('../../resource-ledger/resource-ledger.js');
    let health: string = 'ready'; let reason: string | null = null; const writes: string[] = [];
    let probeOk = false;
    const deps = (now: Date) => ({
      now, policy: P,
      rows: () => [row('synth1', health, reason)],
      events: () => readResourceLedger(ledger) as readonly { event: string }[],
      probe: (h: string) => selfProbe(h, P, now, { tailnet: () => (probeOk ? 'online' : 'offline'), ssh: (() => ({ status: probeOk ? 0 : 255, stderr: '' })) as never }),
      record: (r: readonly unknown[]) => { recordHostObservations(r as never, ledger); },
      write: (h: string, to: string, why: string) => { writes.push(`${h}→${to}`); health = to; reason = why; return health; },
    });
    const t1 = hostHealthTick(deps(NOW));
    expect(t1.applied.map(t => `${t.host}→${t.to}`)).toEqual(['synth1→down']);
    const rx = (readResourceLedger(ledger) as Array<{ event: string; result?: string }>).filter(e => e.event === 'world-host-cognition');
    expect(rx).toHaveLength(1); expect(rx[0]!.result).toBe('acted');
    probeOk = true;
    const t2 = hostHealthTick(deps(new Date(NOW.getTime() + 5 * 60_000)));
    expect(t2.probed).toEqual(['synth1']); expect(t2.applied).toHaveLength(0); // one ok probe — hysteresis holds
    const t3 = hostHealthTick(deps(new Date(NOW.getTime() + 10 * 60_000)));
    expect(t3.applied.map(t => `${t.host}→${t.to}`)).toEqual(['synth1→ready']);
    expect(writes).toEqual(['synth1→down', 'synth1→ready']);
  });

  test('a write whose verify reads another health is a failed Rx row, not an applied one', () => {
    const evs = [ob('v', 'ssh', false, 6, 255), ob('v', 'ssh', false, 4, 255), ob('v', 'ssh', false, 2, 255)];
    const recorded: unknown[] = [];
    const r = hostHealthTick({ now: NOW, policy: P, rows: () => [row('v')], events: () => evs, probe: () => [], record: x => { recorded.push(...x); }, write: () => 'ready' });
    expect(r.applied).toHaveLength(0); expect(r.failed[0]).toMatchObject({ host: 'v', after: 'ready' });
    expect((recorded.at(-1) as { result: string }).result).toBe('failed');
  });

  test('ELAN-V2 RX-LEDGER: each transition is one kit Rx — read back = verified · not read back = open, then OP → DIRECTOR on the clock', () => {
    const evs = [ob('v', 'ssh', false, 6, 255), ob('v', 'ssh', false, 4, 255), ob('v', 'ssh', false, 2, 255),
      ob('w', 'ssh', false, 6, 255), ob('w', 'ssh', false, 4, 255), ob('w', 'ssh', false, 2, 255)];
    const policy = loadElanLedgerPolicy(); const rows: RxRow[] = [];
    hostHealthTick({ now: NOW, policy: P, rows: () => [row('v'), row('w')], events: () => evs, probe: () => [], record: () => {},
      write: h => (h === 'v' ? 'down' : 'ready'), rx: { policy, append: r => { rows.push(...r); } } });
    expect(rows.map(r => [r.symptom.length > 0, r.actor, r.door, r.status, r.succession])).toEqual([
      [true, 'GUARDIAN', 'world.host.set', 'verified', ['OP', 'DIRECTOR']], [true, 'GUARDIAN', 'world.host.set', 'open', ['OP', 'DIRECTOR']]]);
    const none = () => null;
    expect(sweepRx(rows, new Date(NOW.getTime() + 31 * 60_000), none, policy).map(x => [x.row.verify, x.row.actor])).toEqual([['registry health of w reads down', 'OP']]);
  });
});
