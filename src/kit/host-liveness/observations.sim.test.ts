// HOST-HEALTH-ONE-WRITER-GUARDIAN — sim with edges (no shadow mode: the same tick runs live through liveHostHealthTick).
// Scenes: ① 3 push-failed rc=128 → down within one tick ⊕ probe ok ×2 → ready · ② flapping host never bounces · ③ tailnet up but
// ssh down = still down · ④ every host dark at once = HQ-side outage → nobody downed (and the HQ never) · ⑤ a down set for another
// reason is not lifted by probes · ⑥ synthetic event through the real ledger file (validate · append · fold · writeHost · verify).
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  hostHealthTick, hostObservation, judgeHostHealth, loadHostObservationPolicy, recordHostObservations, selfProbe, selfProbeTargets,
  type HostHealthRow,
  healthReasonOf,
} from './observations.js';
import type { WorldHostObservationEvent } from '../../resource-ledger/world-ledger-events.js';
import { loadElanLedgerPolicy, sweepRx, type RxRow } from '../elan-ledger/index.js';
import { runSimWorldPackInProcess } from '../../ux-sim/sim-world/kernel.js';

const P = loadHostObservationPolicy();
const NOW = new Date('2026-12-09T08:00:00.000Z');
const at = (minAgo: number) => new Date(NOW.getTime() - minAgo * 60_000).toISOString();
const ob = (host: string, signal: WorldHostObservationEvent['signal'], ok: boolean, minAgo: number, rc?: number, source = 'gate-desk') =>
  hostObservation({ host, signal, ok, source, at: at(minAgo), ...(rc !== undefined ? { rc } : {}) });
const row = (host: string, health: string | null = 'ready', reason: string | null = null, hq = false): HostHealthRow => ({ host, health, reason, hq });
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

test('recovery follow-up leads even with a single slot; failed or expired probes do not jump the queue', () => {
  const hosts = [row('dark', 'down'), row('returning', 'down')];
  const policy = { ...P, selfProbeMaxPerTick: 1 };
  const ok = [ob('returning', 'ssh', true, 1, undefined, 'guardian:self-probe'), ob('returning', 'tailnet', true, 1, undefined, 'guardian:self-probe')];
  expect(selfProbeTargets(hosts, ok, policy, NOW)).toEqual(['returning']);
  const failed = [...ok, ob('returning', 'ssh', false, 0.5, 255, 'guardian:self-probe')];
  expect(selfProbeTargets(hosts, failed, policy, NOW)).toEqual(['dark']);
  const expired = [ob('returning', 'ssh', true, P.windowMin + 1, undefined, 'guardian:self-probe'), ob('returning', 'tailnet', true, P.windowMin + 1, undefined, 'guardian:self-probe')];
  expect(selfProbeTargets(hosts, expired, policy, NOW)).toEqual(['dark']);
  expect(selfProbeTargets([], [], policy, NOW)).toEqual([]);
});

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
    // REPAIR-SLOTS-MSB1-DOWN-RECOVER (12-16): a down host that answers again (`probe ok` from the lease probe) is probed before
    // more long-dead down rows than the budget holds — otherwise its fresh observation sorts it last and it never recovers.
    const dead = Array.from({ length: P.selfProbeMaxPerTick + 2 }, (_, i) => row(`dead${i}`, 'down'));
    const back = [ob('msbx', 'probe', false, 25, undefined, 'guardian:lease-probe'), ob('msbx', 'probe', true, 1, undefined, 'guardian:lease-probe')];
    const pickedBack = selfProbeTargets([...dead, row('msbx', 'down')], back, P, NOW);
    expect(pickedBack).toHaveLength(P.selfProbeMaxPerTick); expect(pickedBack[0]).toBe('msbx');
    // a down host whose only observations are failures keeps the old order (no ok = no priority)
    expect(selfProbeTargets([...dead, row('darkx', 'down')], [ob('darkx', 'probe', false, 1)], P, NOW)).not.toContain('darkx');
    // r1 must — no starvation: answering down hosts ≥ the budget still leave one slot to the oldest non-answering down row
    const ans = Array.from({ length: P.selfProbeMaxPerTick + 1 }, (_, i) => row(`ans${i}`, 'down'));
    const ansEvs = ans.map((r, i) => ob(r.host, 'probe', true, 1 + i * 0.1, undefined, 'guardian:lease-probe'));
    const mixed = selfProbeTargets([...ans, row('deadA', 'down'), row('deadB', 'down')], ansEvs, P, NOW);
    expect(mixed).toHaveLength(P.selfProbeMaxPerTick);
    expect(mixed.filter(h => h.startsWith('ans'))).toHaveLength(Math.max(1, P.selfProbeMaxPerTick - 1));
    expect(mixed.some(h => h.startsWith('dead'))).toBe(true);
    // r2d: many ticks · dead rows get a failed probe every minute (their lastAt is always the newest) · answering 5 ⊕ dead 2 —
    // with budget 4 and budget 1 every dead row is probed within a few ticks
    // budget 4, 2 and 1, at a 1-min and a 2-min tick interval (a clock-parity rule would pin one side at 2 min)
    for (const [budget, stepMin] of [[4, 1], [2, 2], [1, 1], [1, 2]] as const) {
      const Pb = { ...P, selfProbeMaxPerTick: budget };
      const hosts = [...Array.from({ length: 5 }, (_, i) => row(`a${i}`, 'down')), row('deadA', 'down'), row('deadB', 'down')];
      const evs: WorldHostObservationEvent[] = [];
      const seen = new Set<string>();
      for (let tick = 0; tick < 14; tick++) { // two full rounds of 7 down rows at budget 1
        const now = new Date(NOW.getTime() + tick * stepMin * 60_000);
        for (let i = 0; i < 5; i++) evs.push(hostObservation({ host: `a${i}`, signal: 'probe', ok: true, source: 'guardian:lease-probe', at: new Date(now.getTime() - 50_000).toISOString() }));
        for (const d of ['deadA', 'deadB']) evs.push(hostObservation({ host: d, signal: 'probe', ok: false, source: 'guardian:lease-probe', at: new Date(now.getTime() - 1_000).toISOString() }));
        // the tick's own probe leaves its observation (hostHealthTick records it) — a dark host answers ssh 255
        const probed = selfProbeTargets(hosts, evs, Pb, now);
        expect(probed).toHaveLength(budget); // never more than the policy's budget
        for (const h of probed) { seen.add(h); evs.push(hostObservation({ host: h, signal: 'ssh', ok: false, rc: 255, source: 'guardian:self-probe', at: now.toISOString() })); }
      }
      expect(seen.has('deadA') && seen.has('deadB')).toBe(true);
      expect([...seen].some(h => h.startsWith('a'))).toBe(true);
    }
    // a policy of 1 reads as 1 (no clamp — the budget is a maximum)
    const dir = mkdtempSync(join(tmpdir(), 'host-liveness-budget1-')); dirs.push(dir);
    const src = readFileSync(join(import.meta.dir, '../../../graphs/policies/host-liveness.yaml'), 'utf8');
    const one = join(dir, 'host-liveness.yaml');
    writeFileSync(one, src.replace(/self_probe_max_per_tick:\s*\d+/u, 'self_probe_max_per_tick: 1'));
    expect(loadHostObservationPolicy(one).selfProbeMaxPerTick).toBe(1);
  });

  test('selfProbe: tailnet offline ⊕ ssh 255 → two failed observations · ssh 0 → ok', () => {
    const dark = selfProbe('vmx', P, NOW, { tailnet: () => 'offline', ssh: (() => ({ status: 255, stderr: 'connect timed out' })) as never });
    expect(dark.map(o => [o.signal, o.ok, o.rc])).toEqual([['tailnet', false, undefined], ['ssh', false, 255]]);
    const up = selfProbe('vmx', P, NOW, { tailnet: () => 'online', ssh: (() => ({ status: 0, stderr: '' })) as never });
    expect(up.every(o => o.ok)).toBe(true);
  });

  test('HOST-HEALTH-WINDOWS-PROBE: a cmd.exe host (no `true` · `exit 0` = rc 0) down with an empty reason → ready in two probe ticks', () => {
    // cmd.exe stub: `true` is not a command (rc 1) · `exit 0` answers 0 — the probe must send an OS-neutral command
    const cmdExe = ((_cmd: string, args: string[]) => (args.at(-1) === 'exit 0' ? { status: 0, stderr: '' } : { status: 1, stderr: "'true' is not recognized as an internal or external command" })) as never;
    const sent: string[] = [];
    const spy = ((c: string, a: string[]) => { sent.push(a.at(-1)!); return (cmdExe as (c: string, a: string[]) => unknown)(c, a); }) as never;
    const first = selfProbe('winx', P, NOW, { tailnet: () => 'online', ssh: spy });
    expect(sent).toEqual(['exit 0']);
    expect(first.map(o => [o.signal, o.ok])).toEqual([['tailnet', true], ['ssh', true]]);
    const second = selfProbe('winx', P, new Date(NOW.getTime() + 60_000), { tailnet: () => 'online', ssh: cmdExe });
    for (const reason of [null, '', '  ']) {
      const j = judgeHostHealth([row('winx', 'down', reason)], [...first, ...second], P, new Date(NOW.getTime() + 2 * 60_000));
      expect(j.held).toHaveLength(0);
      expect(j.transitions[0]).toMatchObject({ host: 'winx', from: 'down', to: 'ready' });
    }
    // a named non-transport reason is still held (⑤ unchanged)
    expect(judgeHostHealth([row('winx', 'down', 'maintenance — disk')], [...first, ...second], P, new Date(NOW.getTime() + 2 * 60_000)).transitions).toHaveLength(0);
  });

  test('scene supervisors/GOAL-HOST-HEALTH-WINDOWS-PROBE-PROOF — real health tick · cmd.exe stub · both engines green', async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'host-health-win-scene-')); dirs.push(runDir);
    const packRoot = join(import.meta.dir, '../../ux-sim/worlds');
    const only = 'GOAL-HOST-HEALTH-WINDOWS-PROBE-PROOF';
    const result = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only, seed: 1, engine: 'both', runDir,
      expectFile: join(packRoot, 'expect/supervisors', only + '.json'), expectBaseFile: null,
    });
    expect(result.rows.map(r => [r.engine, r.actual, r.verdict])).toEqual([['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass']]);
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
    expect(sweepRx(rows, new Date(NOW.getTime() + 31 * 60_000), none, policy).map(x => [x.row.verify, x.row.actor])).toEqual([['probe:host-health:w=down', 'OP']]);
  });
});

// 12-17 elangram: a tag proposal row after the transport down replaced meta.registryReason; the lift must read the reason of the
// write that moved health, not the newest row's.
test('healthReasonOf: the reason of the health change survives a later tag row', () => {
  const row = (at: string, health: string, reason: string, op = 'set') => ({ event: 'world-actor', at, actor: { id: 'host:w', meta: { registryHealth: health, registryReason: reason, registryOp: op } } });
  const ev = [row('1', 'ready', 'add'), row('2', 'down', 'host-health: 39 transport failures'), row('3', 'down', 'proposal OP@x: role:win-test', 'tag')];
  expect(healthReasonOf(ev, 'w')).toBe('host-health: 39 transport failures');
  expect(healthReasonOf([...ev, row('4', 'ready', 'host-health: recovered')], 'w')).toBe('host-health: recovered');
  expect(healthReasonOf(ev, 'other')).toBeNull();
});

// HOST-HEALTH-REASON-OPERATOR-HOLD r1 should — the real writer, not a hand-made row: `eln world host set <h> --health down --reason
// 'maintenance …'` on a host ALREADY down for a transport reason changes no row field, and planHostWrite dropped it as a noop → the
// transport reason stayed and the probes lifted the hold. Scene through writeHost · the ledger file · healthReasonOf · judgeHostHealth.
test('operator hold on an already-down host: writeHost applies it · probes ok ×2 do not lift it · repeat = noop · ready → new transport down resumes', () => {
  const { writeHost } = require('../../resource-ledger/host-registry.js') as typeof import('../../resource-ledger/host-registry.js');
  const { readResourceLedger } = require('../../resource-ledger/resource-ledger.js') as typeof import('../../resource-ledger/resource-ledger.js');
  const { getTestStateRoot, setTestStateRoot } = require('../../nexus/paths.js') as typeof import('../../nexus/paths.js');
  const dir = mkdtempSync(join(tmpdir(), 'host-health-hold-')); dirs.push(dir);
  const ledgerPath = join(dir, 'events.jsonl'); writeFileSync(ledgerPath, '');
  const prevRoot = getTestStateRoot(); setTestStateRoot(dir);
  try {
    const host = 'holdx'; let t = NOW.getTime();
    const w = (x: Omit<Parameters<typeof writeHost>[0], 'host'>) => writeHost({ host, ...x }, { ledgerPath, now: new Date(t += 1_000) });
    const actorRows = () => (readResourceLedger(ledgerPath) as Array<{ event: string; actor?: { id?: string; meta?: Record<string, unknown> } }>)
      .filter(e => e.event === 'world-actor' && e.actor?.id?.endsWith(`:${host}`));
    const transport = 'host-health: 3 transport failures in a row within 30m (ssh rc=255)';
    expect(w({ op: 'add', by: 'GUARDIAN', health: 'ready', reason: 'fixture' }).result).toBe('applied');
    expect(w({ op: 'set', by: 'GUARDIAN', health: 'down', reason: transport }).result).toBe('applied');
    const before = actorRows().length;
    // the operator's hold — health unchanged (down → down), reason changed → applied, one row, registryHealthSet
    const hold = w({ op: 'set', by: 'GUARDIAN', health: 'down', reason: 'maintenance: disk swap' });
    expect(hold.result).toBe('applied');
    expect(actorRows()).toHaveLength(before + 1);
    expect(actorRows().at(-1)!.actor!.meta!.registryHealthSet).toBe(true);
    expect(actorRows().at(-1)!.actor!.meta!.registryReason).toBe('maintenance: disk swap');
    // a later tag row (its own reason, health carried) does not replace the hold reason
    expect(w({ op: 'tag', by: 'GUARDIAN', addTags: ['role:test'], reason: 'proposal OP@x: role:test' }).result).toBe('applied');
    const reasonNow = () => healthReasonOf(readResourceLedger(ledgerPath) as readonly { event: string }[], host);
    expect(reasonNow()).toBe('maintenance: disk swap');
    const okTwice = [ob(host, 'tailnet', true, 3), ob(host, 'ssh', true, 3), ob(host, 'tailnet', true, 1), ob(host, 'ssh', true, 1)];
    const held = judgeHostHealth([row(host, 'down', reasonNow())], okTwice, P, NOW);
    expect(held.transitions).toEqual([]);
    expect(held.held[0]!.why).toContain('maintenance: disk swap');
    // edge: the same hold again is a noop — no duplicate row
    const n = actorRows().length;
    expect(w({ op: 'set', by: 'GUARDIAN', health: 'down', reason: 'maintenance: disk swap' }).result).toBe('noop');
    expect(actorRows()).toHaveLength(n);
    // edge: the operator lifts the hold (ready) · a new transport down → probes lift it again (auto-recovery resumes)
    expect(w({ op: 'set', by: 'GUARDIAN', health: 'ready', reason: 'maintenance done' }).result).toBe('applied');
    expect(w({ op: 'set', by: 'GUARDIAN', health: 'down', reason: transport }).result).toBe('applied');
    expect(reasonNow()).toBe(transport);
    expect(judgeHostHealth([row(host, 'down', reasonNow())], okTwice, P, NOW).transitions[0]).toMatchObject({ host, from: 'down', to: 'ready' });
  } finally { setTestStateRoot(prevRoot ?? null); }
});
