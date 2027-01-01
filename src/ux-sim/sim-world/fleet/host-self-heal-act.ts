import { join } from 'node:path';
import { liveCoverPorts, loadSuperCoverPolicy, superCoverTick, type CoverRow } from '../../../kit/elan-organ/super-cover.js';
import { selfBreachLogPath } from '../../../kit/elan-organ/lever-pulls.js';
import { loadElanLedgerPolicy, rxPath } from '../../../kit/elan-ledger/index.js';
import { recordWorldEvents, readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
import { routePath } from '../../../guardian-agent/live.js';
import { hostDispatchLedgerPath } from '../../../kit/resource-facts/host-spread.js';
import { existsSync, readFileSync, mkdirSync, rmdirSync } from 'node:fs';
import { recordHostObservations, hostDownAging, hostHealthTick, loadHostObservationPolicy, selfProbe, type HostHealthRow } from '../../../kit/host-liveness/observations.js';
import { HEAL_DOORS, HEAL_ORGAN, delegateRxId, tcpAfterOf, healHistory, liveHostHealAct, loadHostHealPolicy, planHostHeal, runHostHeal, runLiveHealBatch, type HealInput, type HealPorts } from '../../../kit/host-liveness/host-heal-act.js';
import { actsPath, loadActDoors } from '../../../kit/elan-organ/act-doors.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const T0 = new Date('2026-12-17T16:27:00.000Z'); // 01:27 KST
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const LAN = '192.168.7.25';
const P = loadHostObservationPolicy();
const H = loadHostHealPolicy();

function fakeWorld(o: { reupOk: boolean; reupHeals: boolean }) {
  const events: { event: string }[] = []; const calls: string[] = []; const mail: string[] = [];
  const state = { tcp: false };
  const ports: HealPorts = {
    reup: (host, lan) => { calls.push(`reup ${host} via ${lan}`); if (o.reupHeals) state.tcp = true; return { ok: o.reupOk, detail: `darwin reconnect rc ${o.reupOk ? 0 : 1}` }; },
    routeAway: host => { calls.push(`route-away ${host}`); return { ok: true, detail: 'new work → other' }; },
    delegate: (host, due) => { mail.push(`${H.delegateTo} ${host} ${due}`); return true; },
    record: rows => { events.push(...rows); },
  };
  return { events, calls, mail, state, ports };
}
const verdict = (ctx: SimWorldScenarioContext, checks: Record<string, boolean>) => {
  ctx.recorder.event('fleet.host-self-heal-act', checks);
  const bad = Object.keys(checks).filter(k => !checks[k]);
  return bad.length ? { ok: false as const, reason: 'host-self-heal-act', diff: bad.join(', ') } : { ok: true as const };
};

function recovery(stateRoot: string, lost: boolean) {
  const w = fakeWorld({ reupOk: true, reupHeals: !lost });
  const host = 'host-a';
  w.ports.reup = (_, lan, route) => {
    w.calls.push((route ? 'route ' : 'reup ') + lan);
    w.state.tcp = route || !lost;
    return { ok: true, detail: 'platform=Darwin' };
  };
  const ssh = ((_c: string, args: string[]) => args.some(a => a.startsWith('HostName=')) || w.state.tcp
    ? { status: 0, stderr: '' } : { status: 255, stderr: 'ssh: connect to host 100.64.0.9 port 22: Operation timed out' }) as never;
  const probe = (now: Date) => selfProbe(host, P, now, { tailnet: () => 'online', lanIp: () => LAN, ssh });
  // Exercise healing of an already-down host, independently of liveness admission.
  let health = P.downHealth, reason: string | null = 'host-health: transport failure';
  w.events.push(...probe(at(-20)), ...probe(at(-10)), ...probe(at(-5)));
  const tick = (now: Date) => {
    const [a] = hostHealthTick({ now, policy: P, rows: (): HostHealthRow[] => [{ host, health, reason, hq: false }],
      events: () => [...w.events], probe: () => probe(now), record: w.ports.record,
      write: (_, to, why) => { reason = why; return health = to; } }).downAging ?? [];
    if (!a) return;
    return runHostHeal({ now, stateRoot, policy: H, downHealth: P.downHealth, events: w.events, ports: w.ports,
      hosts: [{ host, health, downSince: a.downSince, evidence: a.class && a.classAt ? { class: a.class, alt: a.alt, at: a.classAt } : null,
        lanAddress: null, tcpAfter: tcpAfterOf(w.events, host) }] })[0]?.step;
  };
  const first = tick(T0), second = tick(at(H.verifyAfterMin));
  tick(at(H.verifyAfterMin * 2)); tick(at(H.verifyAfterMin * 3));
  const acts = readFileSync(actsPath(stateRoot, HEAL_ORGAN), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  return { downed: first === 'reup', fallback: second === (lost ? 'route' : null), ready: health === P.readyHealth,
    overLan: w.calls.join(',') === (lost ? 'reup ' + LAN + ',route ' + LAN : 'reup ' + LAN),
    undo: acts.length === w.calls.length && acts.every(a => a.door === HEAL_DOORS.reup && readFileSync(a.undo, 'utf8').includes(host)) };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HOST-SELF-HEAL-ACT',
    title: 'tailnet ping ok · TCP dead · LAN open → the guardian reconnects over the LAN path → the alias TCP is back → ready',
    async run(ctx) {
      return verdict(ctx, recovery(ctx.universeRoot, false));
    },
  },
  {
    id: 'HOST-SELF-HEAL-ACT-EDGES',
    title: 'RES silent past its due → the guardian reconnects itself → route-away · unclassified → act 0 · a public IP is no path',
    async run(ctx) {
      ctx.recorder.step('S6 reconnect leaves TCP blocked → Darwin route → ready');
      const recovered = recovery(ctx.universeRoot + '/route', true);
      const doors = loadActDoors(HEAL_ORGAN);
      const w = fakeWorld({ reupOk: false, reupHeals: false });
      const input = (now: Date, o: Partial<HealInput> = {}): HealInput => ({ host: 'host-a', health: P.downHealth, downSince: at(-5).toISOString(),
        evidence: { class: 'tailnet-tcp-blocked', alt: `lan-ok(${LAN})`, at: new Date(now.getTime() - 60_000).toISOString() }, lanAddress: null, ...o });
      const run = (min: number) => runHostHeal({ now: at(min), stateRoot: ctx.universeRoot, policy: H, downHealth: P.downHealth, hosts: [input(at(min))], events: w.events, ports: w.ports, doors })[0]!;
      ctx.recorder.step('reconnect fails → RES with a due → the ladder waits');
      const ladder = [run(0).step, run(1).step, run(2).step];
      ctx.recorder.step('RES silent past the due → the super-cover pull of the guardian direct levers');
      const stateRoot = join(ctx.universeRoot, 'cover');
      const ledgerPath = join(stateRoot, 'events.jsonl');
      const host = 'sim-heal-down';
      const alternate = 'sim-heal-ready';
      const path = rxPath(stateRoot, 'guardian', {}, loadElanLedgerPolicy());
      const tick = (min: number) => liveHostHealAct({ stateRoot, ledgerPath, now: at(min), probes: [], post: () => null,
        downAging: [{ host, class: 'timeout', classAt: at(min).toISOString(), alt: null, downSince: T0.toISOString(),
          downMin: min, owner: null, action: null, red: true }] });
      mkdirSync(path, { recursive: true });
      recordHostObservations([{ event: 'world-host-observation', host, at: T0.toISOString(), by: 'GUARDIAN',
        source: 'guardian:self-probe', signal: 'ssh', ok: false, detail: 'class=timeout' }], ledgerPath);
      const failed = await tick(0);
      rmdirSync(path);
      const retry = await tick(1);
      const now = at(H.delegateDueMin + 2);
      const stamp = now.toISOString();
      recordWorldEvents([host, alternate].map(name => ({ event: 'world-actor' as const, by: 'GUARDIAN', at: stamp,
        actor: { id: 'host:' + name, host: name, kind: 'host' as const, mode: 'owner' as const, registered: true,
          meta: { registryHealth: name === host ? P.downHealth : P.readyHealth, health: name === host ? 'unhealthy' : 'healthy',
            load1: 1, ncpu: 8, factsAt: stamp } } })), ledgerPath);
      recordHostObservations([{ event: 'world-host-observation', host, at: stamp, by: 'GUARDIAN', source: 'guardian:self-probe', signal: 'ssh', ok: false, detail: `class=tailnet-tcp-blocked alt=lan-ok(${LAN})` }], ledgerPath);
      const ports = liveCoverPorts(stateRoot, now, { ledgerPath, reup: w.ports.reup });
      superCoverTick({ stateRoot, super: 'GUARDIAN', now, policy: loadSuperCoverPolicy(),
        ports: { ...ports, subs: () => [], owedBy: () => [], card: () => false } });
      const log = selfBreachLogPath(stateRoot, 'GUARDIAN');
      const rows: CoverRow[] = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(l => JSON.parse(l)) : [];
      const route = existsSync(routePath(stateRoot)) ? JSON.parse(readFileSync(routePath(stateRoot), 'utf8')) : null;
      ctx.recorder.step('a queued host recovers after the batch starts');
      const batchRoot = join(ctx.universeRoot, 'batch');
      const batchLedger = join(batchRoot, 'events.jsonl');
      const failedObservation = (name: string) => ({ event: 'world-host-observation' as const, host: name, at: T0.toISOString(), by: 'GUARDIAN',
        source: 'guardian:self-probe', signal: 'ssh' as const, ok: false, detail: `class=tailnet-tcp-blocked alt=lan-ok(${LAN})` });
      const firstHost = 'sim-first', queuedHost = 'sim-queued';
      const batchEvents = [failedObservation(firstHost), failedObservation(queuedHost)];
      recordHostObservations(batchEvents, batchLedger);
      const aging = (name: string, events = batchEvents) => hostDownAging([{ host: name, health: P.downHealth, hq: false, reason: null }], events, [], P, T0)[0]!;
      const calls: string[] = [];
      const batch = runLiveHealBatch({ stateRoot: batchRoot, ledgerPath: batchLedger, now: T0,
        downAging: [aging(firstHost), aging(queuedHost)], probes: [], post: () => null }, (name) => {
        calls.push(name);
        recordHostObservations([{ ...failedObservation(queuedHost), ok: true, detail: '', at: new Date(T0.getTime() + 1000).toISOString() }], batchLedger);
        return { status: 0, stdout: '', stderr: '' };
      });
      const noStaleRepair = batch[0]?.step === 'reup' && batch[1]?.step === null && calls.join(',') === firstHost;
      const recoveryRoot = join(ctx.universeRoot, 'recovered');
      const recoveryLedger = join(recoveryRoot, 'events.jsonl');
      const success = { ...failedObservation(queuedHost), ok: true, detail: '', at: at(1).toISOString() };
      recordHostObservations([success, failedObservation(queuedHost)], recoveryLedger);
      const afterSuccess = runLiveHealBatch({ stateRoot: recoveryRoot, ledgerPath: recoveryLedger, now: at(1),
        downAging: [aging(queuedHost)], probes: [], post: () => null }, () => { calls.push('unexpected'); return { status: 0, stdout: '', stderr: '' }; });
      const successStopsAct = afterSuccess[0]?.step === null && calls.join(',') === firstHost;
      const mailRoot = join(ctx.universeRoot, 'mail');
      const mailLedger = join(mailRoot, 'events.jsonl');
      recordHostObservations([{ ...failedObservation(firstHost), detail: 'class=timeout' }], mailLedger);
      const messages: string[] = [];
      const delegated = runLiveHealBatch({ stateRoot: mailRoot, ledgerPath: mailLedger, now: T0,
        downAging: [aging(firstHost)], probes: [], post: (_key, _to, body) => { messages.push(body); return null; } });
      const limitsInMail = H.cannot.length > 0 && delegated[0]?.ok === true && messages.length === 1 && messages[0]!.includes(H.cannot);
      ctx.recorder.step('판별 불가 → act 0');
      const before = w.calls.length;
      const zero = [input(T0, { evidence: null }), input(T0, { evidence: { class: 'auth', alt: `lan-ok(${LAN})`, at: at(-1).toISOString() } })]
        .map(i => planHostHeal(i, [], H, P.downHealth, T0).step);
      const pub = planHostHeal(input(T0, { evidence: { class: 'tailnet-tcp-blocked', alt: 'lan-ok(8.8.8.8)', at: at(-1).toISOString() } }), [], H, P.downHealth, T0);
      return verdict(ctx, {
        noStaleRepair, successStopsAct, limitsInMail,
        ...recovered, ladder: ladder.join(',') === 'reup,delegate,',
        resDue: w.mail.length === 1 && w.mail[0]!.startsWith(`${H.delegateTo} host-a `),
        retried: failed[0]?.ok === false && retry[0]?.ok === true,
        directByGuardian: rows.some(r => r.lever === HEAL_DOORS.reup && r.result === 'cover-failed' && r.why?.includes('direct (RES due passed)')),
        pulled: rows.some(r => r.case === 'delegated:' + delegateRxId(host, at(1)) && r.lever === HEAL_DOORS.routeAway && r.result === 'cover-pulled'),
        routedAway: route?.host === alternate,
        routeSelectionRecorded: existsSync(hostDispatchLedgerPath(stateRoot)) && readFileSync(hostDispatchLedgerPath(stateRoot), 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(row => row.host === alternate && row.purpose === 'host-heal-route-away').length === 1,
        ledger: healHistory(readResourceLedger(ledgerPath), host).map(r => r.step + ':' + r.ok).join(',') === 'delegate:false,delegate:true,direct:false,route-away:true',
        unclassifiedZero: zero.every(s => s === null) && w.calls.length === before,
        publicIpNoPath: pub.step === 'delegate' && pub.lan === null,
      });
    },
  },
];
