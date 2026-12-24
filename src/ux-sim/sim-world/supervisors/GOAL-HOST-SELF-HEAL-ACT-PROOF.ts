import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { measureTailnetRoute } from './tailnet-route-measure.js';
import policy from '../../../../graphs/policies/host-liveness.yaml';
import { ledgerLanAddress } from '../../../fleet/host-doctor.js';
import { healHistory, loadHostHealPolicy, runLiveHealBatch } from '../../../kit/host-liveness/host-heal-act.js';
import { hostDownAging, hostObservation, loadHostObservationPolicy, recordHostObservations } from '../../../kit/host-liveness/observations.js';
import { readResourceLedger, recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { WorldHostObservationEvent } from '../../../resource-ledger/world-ledger-events.js';
import { loadActorContractPolicy } from '../../../worker/actor-register.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-HOST-SELF-HEAL-ACT-PROOF',
  title: 'MINIM5-TAILNET-ROUTE-LOST · reconnect over LAN, verify alias TCP, repair the Darwin route once',
  async run(ctx) {
    const { host, lan, at } = (policy as { host_heal_scene: { host: string; lan: string; at: string } }).host_heal_scene;
    // TMPDIR can be under the real ~/.elanous, where test ledger writes are correctly refused.
    // The ledger lock uses a Unix socket; a long runner TMPDIR exceeds its path limit.
    const stateRoot = mkdtempSync('/tmp/host-heal-scene-');
    try {
    const ledgerPath = resourceLedgerPath(stateRoot);
    const heal = loadHostHealPolicy();
    const obs = loadHostObservationPolicy();
    const interval = heal.verifyAfterMin * 60_000; // not-policy: minutes to milliseconds
    const start = new Date(at);
    const later = (date: Date) => new Date(date.getTime() + interval);
    const actor = { id: `host:${host}`, host, kind: 'host', mode: 'owner' } as const;
    recordWorldEvents([{ event: 'world-actor', at, by: 'GUARDIAN', actor: {
      ...actor, registered: true, meta: { lanAddress: lan, registryState: 'active' },
    } }], ledgerPath);

    const calls: string[] = [];
    const tick = (now: Date, ok?: boolean) => {
      if (ok !== undefined) {
        const base = { host, at: now.toISOString(), source: 'guardian:self-probe', by: 'GUARDIAN' };
        recordHostObservations([
          hostObservation({ ...base, signal: 'tailnet', ok: true }),
          hostObservation({ ...base, signal: 'ssh', ok, detail: ok ? 'connected' : 'class=tailnet-tcp-blocked' }),
        ], ledgerPath);
      }
      const downAging = hostDownAging([{ host, health: obs.downHealth, hq: false, reason: null }],
        readResourceLedger(ledgerPath), [], obs, now);
      // Drive the worker entry point. Only the remote SSH boundary is simulated.
      return runLiveHealBatch({ stateRoot, ledgerPath, now, downAging, probes: [], post: () => null },
        (alias, address, script) => {
          const action = script === heal.route ? 'route' : script.includes(heal.reconnect.darwin!) ? 'reup' : 'unknown';
          const targetOk = alias === host && address === lan;
          calls.push(targetOk ? action : 'wrong target');
          if (!targetOk || action === 'unknown') return { status: 1, stdout: '', stderr: 'unexpected SSH request' };
          return { status: 0, stdout: action === 'reup' ? 'platform=Darwin' : '', stderr: '' };
        })[0];
    };

    // Closest wrong input: same live batch and private LAN, but an auth failure is not a route failure.
    const wrongHost = `${host}-auth`;
    recordWorldEvents([{ event: 'world-actor', at, by: 'GUARDIAN', actor: {
      ...actor, id: `host:${wrongHost}`, host: wrongHost, registered: true, meta: { lanAddress: lan, registryState: 'active' },
    } }], ledgerPath);
    recordHostObservations([
      hostObservation({ host: wrongHost, at, source: 'guardian:self-probe', by: 'GUARDIAN', signal: 'tailnet', ok: true }),
      hostObservation({ host: wrongHost, at, source: 'guardian:self-probe', by: 'GUARDIAN', signal: 'ssh', ok: false, detail: 'class=auth' }),
    ], ledgerPath);
    const wrongAging = hostDownAging([{ host: wrongHost, health: obs.downHealth, hq: false, reason: null }],
      readResourceLedger(ledgerPath), [], obs, start);
    let wrongCalls = 0;
    const wrong = runLiveHealBatch({ stateRoot, ledgerPath, now: start, downAging: wrongAging, probes: [], post: () => null },
      () => { wrongCalls++; return { status: 0, stdout: 'platform=Darwin', stderr: '' }; })[0];

    // Identical failures only reach the ledger again after the observation keepalive.
    const retry = new Date(start.getTime() + Math.max(interval, loadActorContractPolicy().refreshMs));
    const reconnect = tick(start, false);
    const pending = tick(later(start));
    const repair = tick(retry, false);
    const recovered = tick(later(retry), true);
    const events = readResourceLedger(ledgerPath);
    const history = healHistory(events, host);
    // Host observations are validated ledger rows, though excluded from WorldLedgerEvent's fold union.
    const ledgerRows: readonly { event: string }[] = events;
    const input = ledgerRows.filter((e): e is WorldHostObservationEvent => e.event === 'world-host-observation' && (e as WorldHostObservationEvent).host === host)
      .map(e => `${e.at}|${e.signal}|${e.ok}|${e.detail ?? ''}`);
    const expectedInput = [
      `${at}|tailnet|true|`, `${at}|ssh|false|class=tailnet-tcp-blocked`,
      `${retry.toISOString()}|tailnet|true|`, `${retry.toISOString()}|ssh|false|class=tailnet-tcp-blocked`,
      `${later(retry).toISOString()}|ssh|true|connected`,
    ];
    const rowFailures: string[] = [];
    // C1: the actual batch must act on the failed alias probe and repair the route.
    if (reconnect?.host !== host || reconnect?.step !== 'reup' || !reconnect.ok || repair?.host !== host || repair?.step !== 'route' || !repair.ok)
      rowFailures.push(`C1 expected ${host} reup:true then route:true; observed ${reconnect?.host}:${reconnect?.step}:${reconnect?.ok} then ${repair?.host}:${repair?.step}:${repair?.ok}; reasons ${reconnect?.why} / ${repair?.why}.`);
    // E1: the nearest wrong classified probe must not cause a remote action.
    if (wrongAging[0]?.class !== 'auth' || wrong?.host !== wrongHost || wrong?.step !== null || wrongCalls !== 0)
      rowFailures.push(`E1 expected ${wrongHost} auth, no step and 0 SSH calls; observed ${wrong?.host} ${wrongAging[0]?.class}, step ${wrong?.step} and ${wrongCalls} SSH calls.`);
    // U1: prove the real ledger writer and live batch both consumed this host's injected probes.
    if (JSON.stringify(input) !== JSON.stringify(expectedInput) || !reconnect?.why.includes('tailnet-tcp-blocked') || !repair?.why.includes('Darwin TCP still blocked'))
      rowFailures.push(`U1 expected observations ${JSON.stringify(expectedInput)} and classified live reup/route answers true/true; observed ${JSON.stringify(input)} and ${!!reconnect?.why.includes('tailnet-tcp-blocked')}/${!!repair?.why.includes('Darwin TCP still blocked')}.`);
    const retired = later(later(retry));
    recordWorldEvents([{ event: 'world-actor', at: retired.toISOString(), by: 'GUARDIAN',
      actor: { ...actor, declaredState: 'off', meta: { registryState: 'retired' } } }], ledgerPath);
    const checks: Record<string, boolean> = {
      reconnect: reconnect?.step === 'reup' && reconnect.ok,
      waitsForProbe: pending?.step === null && pending.why.includes('verify-pending'),
      route: repair?.step === 'route' && repair.ok,
      recovered: recovered?.step === null,
      lanOnly: calls.join(',') === 'reup,route',
      audit: history.map(row => row.ok && row.step).join(',') === 'reup,route',
      retired: ledgerLanAddress(host, ledgerPath, retired) === undefined,
    };
    ctx.recorder.event('guardian.tailnet-route', { calls, input, reconnect, pending, repair, recovered, wrong, ...checks });
    const failed = Object.keys(checks).filter(key => !checks[key]);
    if (rowFailures.length) return { ok: false, reason: rowFailures[0]!, diff: rowFailures.join('\n') };
    if (failed.length) return { ok: false, reason: `MINIM5-TAILNET-ROUTE-LOST expected all checks true; observed false: ${failed.join(', ')}.`, diff: failed.join(', ') };
    const c1 = measureTailnetRoute(join(stateRoot, 'C1'), host, lan, start);
    if (c1) return { ok: false, reason: 'C1 expected route and ready, observed failure', diff: c1 };
    const e1 = measureTailnetRoute(join(stateRoot, 'E1'), 'minim5', lan, start);
    if (e1) return { ok: false, reason: 'E1 expected minim5 utun5 route and ready, observed failure', diff: e1 };
    const u1 = measureTailnetRoute(join(stateRoot, 'U1'), host, lan, start);
    if (u1) return { ok: false, reason: 'U1 expected route and ready, observed failure', diff: u1 };
    return { ok: true };
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  },
}];
