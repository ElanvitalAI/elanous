import { join } from 'node:path';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { routePath } from '../../../guardian-agent/live.js';
import { liveCoverPorts, loadSuperCoverPolicy, superCoverTick } from '../../../kit/elan-organ/super-cover.js';
import { selfBreachLogPath } from '../../../kit/elan-organ/lever-pulls.js';
import { appendRxOnce, loadElanLedgerPolicy, rxPath, rxRow } from '../../../kit/elan-ledger/index.js';
import { healHistory, liveHostHealLeverBodies, runLiveHealBatch } from '../../../kit/host-liveness/host-heal-act.js';
import { hostDownAging, hostObservation, loadHostObservationPolicy, recordHostObservations } from '../../../kit/host-liveness/observations.js';
import { readResourceLedger, recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-EDGE-MINIM5-TAILNET-ROUTE-LOST',
  title: 'Live batch rereads recovery after batch start',
  async run(ctx) {
    const stateRoot = join(ctx.universeRoot, 'heal-recovery');
    const ledgerPath = resourceLedgerPath(stateRoot);
    const now = new Date('2026-12-20T12:00:00.000Z');
    const before = '2026-12-20T11:59:00.000Z';
    const after = '2026-12-20T12:00:01.000Z';
    const policy = loadHostObservationPolicy();
    const hosts = ['heal-first', 'heal-second', 'heal-retired'];
    const rows = hosts.map(host => ({ host, health: policy.downHealth, reason: null, hq: false }));
    recordWorldEvents(hosts.map(host => ({ event: 'world-actor' as const, at: before, by: 'GUARDIAN', actor: {
      id: `host:${host}`, host, kind: 'host' as const, mode: 'owner' as const, registered: true,
      meta: { lanAddress: '192.168.1.10', registryState: 'active' },
    } })), ledgerPath);
    const observation = (host: string, at: string, ok: boolean) => hostObservation({ host, at, ok, signal: 'ssh', source: 'guardian:self-probe', by: 'GUARDIAN', detail: ok ? 'connected' : 'class=tailnet-tcp-blocked' });
    recordHostObservations(hosts.map(host => observation(host, before, false)), ledgerPath);
    const downAging = hostDownAging(rows, readResourceLedger(ledgerPath), [], policy, now);
    const calls: string[] = [];
    const results = runLiveHealBatch({ stateRoot, ledgerPath, now, downAging, probes: [], post: () => null }, (host) => {
      calls.push(host);
      if (host === 'heal-first') {
        recordHostObservations([observation('heal-second', after, true)], ledgerPath);
        recordWorldEvents([{ event: 'world-actor', at: after, by: 'GUARDIAN', actor: {
          id: 'host:heal-retired', host: 'heal-retired', kind: 'host', mode: 'owner', registered: true,
          meta: { lanAddress: '192.168.1.10', registryState: 'retired' },
        } }], ledgerPath);
      }
      return { status: 0, stdout: 'platform=Darwin', stderr: '' };
    });
    const aging = hostDownAging(rows, readResourceLedger(ledgerPath), [], policy, now);
    const history = healHistory(readResourceLedger(ledgerPath), 'heal-second');
    const retiredHistory = healHistory(readResourceLedger(ledgerPath), 'heal-retired');
    ctx.recorder.event('heal.recovery', { calls, results, aging, history, retiredHistory });
    if (downAging.map(x => x.class).join(',') !== 'tailnet-tcp-blocked,tailnet-tcp-blocked,tailnet-tcp-blocked' || calls.join(',') !== 'heal-first' || results[1]?.step !== null || results[2]?.step !== null || aging.find(x => x.host === 'heal-second')?.class !== null || history.length !== 0 || retiredHistory.length !== 0)
      return simWorldFailure('C1: later SSH recovery or retirement must suppress queued host actions', JSON.stringify({ calls, results, aging, history, retiredHistory }));
    // Enter the real overdue-Rx reader and direct-lever registry. Only the remote
    // reconnect and unrelated supervisor boundaries are replaced.
    const coverRoot = join(ctx.universeRoot, 'cover');
    const coverLedger = resourceLedgerPath(coverRoot);
    const coverHost = 'cover-down';
    const coverNow = new Date('2026-12-20T13:00:00.000Z');
    const stamp = coverNow.toISOString();
    const rxId = 'host-heal:cover-down:delegate:2026-12-20';
    recordWorldEvents([{ event: 'world-actor', at: stamp, by: 'GUARDIAN', actor: {
      id: `host:${coverHost}`, host: coverHost, kind: 'host', mode: 'owner', registered: true,
      meta: { registryHealth: policy.downHealth, health: 'unhealthy', registryState: 'active' },
    } }], coverLedger);
    recordHostObservations([observation(coverHost, stamp, false)], coverLedger);
    const ledgerPolicy = loadElanLedgerPolicy();
    appendRxOnce(rxPath(coverRoot, 'guardian', {}, ledgerPolicy), [rxRow({ id: rxId, elan: 'HOST-LIVENESS', kpi: 'host_health', actor: 'RES',
      door: 'host-heal delegate', symptom: 'cover-down down', due: '2026-12-20T12:59:00.000Z', verify: 'probe:host-health:cover-down=ready' }, coverNow, ledgerPolicy)]);
    let reconnects = 0;
    const coverPorts = liveCoverPorts(coverRoot, coverNow, { ledgerPath: coverLedger, reup: () => { reconnects++; return { ok: false, detail: 'network unavailable' }; } });
    const tickCover = () => superCoverTick({ stateRoot: coverRoot, super: 'GUARDIAN', now: coverNow, policy: loadSuperCoverPolicy(),
      ports: { ...coverPorts, subs: () => [], owedBy: () => [], card: () => false } });
    const cover = tickCover();
    const logPath = selfBreachLogPath(coverRoot, 'GUARDIAN');
    const log = existsSync(logPath) ? readFileSync(logPath, 'utf8').trim().split('\n').map(line => JSON.parse(line) as { result: string; lever?: string; case: string }) : [];
    const route = existsSync(routePath(coverRoot)) ? JSON.parse(readFileSync(routePath(coverRoot), 'utf8')) as { host: string | null; why: string } : null;
    ctx.recorder.event('cover.route-away', { cover, log, route, reconnects });
    if (!cover.acted.some(a => a.lever === 'host-route-away' && a.step === 'direct' && a.ok) ||
      !log.some(r => r.case === `delegated:${rxId}` && r.result === 'cover-pulled' && r.lever === 'host-route-away') ||
      route?.host !== null || !route.why.includes('host-heal route-away cover-down'))
      return simWorldFailure('C2: overdue cover must pull the live route-away lever and write its route', JSON.stringify({ cover, log, route, reconnects }));
    const again = tickCover();
    const logAgain = readFileSync(logPath, 'utf8').trim().split('\n').map(line => JSON.parse(line) as { result: string; lever?: string });
    if (again.acted.some(a => a.lever === 'host-route-away') || logAgain.filter(r => r.result === 'cover-pulled' && r.lever === 'host-route-away').length !== 1)
      return simWorldFailure('C2: repeated cover must not pull route-away twice', JSON.stringify({ again, logAgain }));
    // Retired host and unreadable ledger must fail closed in liveHostHealLeverBodies without throwing or writing a route.
    const retiredRoot = join(ctx.universeRoot, 'cover-retired');
    const retiredLedger = resourceLedgerPath(retiredRoot);
    recordWorldEvents([{ event: 'world-actor', at: stamp, by: 'GUARDIAN', actor: {
      id: 'host:cover-retired', host: 'cover-retired', kind: 'host', mode: 'owner', registered: true,
      meta: { registryHealth: policy.downHealth, health: 'unhealthy', registryState: 'retired' },
    } }], retiredLedger);
    recordHostObservations([observation('cover-retired', stamp, false)], retiredLedger);
    const retiredRes = liveHostHealLeverBodies({ ledgerPath: retiredLedger })['host-route-away']!(retiredRoot, { id: 'host-heal:cover-retired:delegate:2026-12-20' }, coverNow);
    if (retiredRes.ok || existsSync(routePath(retiredRoot)))
      return simWorldFailure('C2: retired host must fail closed without writing route', JSON.stringify(retiredRes));
    const tornRoot = join(ctx.universeRoot, 'cover-torn');
    mkdirSync(tornRoot, { recursive: true });
    const tornLedger = join(tornRoot, 'torn.jsonl');
    writeFileSync(tornLedger, '{broken-json\n', 'utf8');
    let tornRes: { ok: boolean; why: string };
    try {
      tornRes = liveHostHealLeverBodies({ ledgerPath: tornLedger })['host-route-away']!(tornRoot, { id: rxId }, coverNow);
    } catch (e) {
      return simWorldFailure('C2: unreadable ledger must fail closed without throwing', String(e));
    }
    if (tornRes.ok || !tornRes.why.includes('ledger unreadable'))
      return simWorldFailure('C2: unreadable ledger must report ledger unreadable and act 0', JSON.stringify(tornRes));
    return { ok: true };
  },
}];
