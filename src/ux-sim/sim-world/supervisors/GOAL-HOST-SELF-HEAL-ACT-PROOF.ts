import policy from '../../../../graphs/policies/host-liveness.yaml';
import { ledgerLanAddress } from '../../../fleet/host-doctor.js';
import { healHistory, loadHostHealPolicy, runLiveHealBatch } from '../../../kit/host-liveness/host-heal-act.js';
import { hostDownAging, hostObservation, loadHostObservationPolicy, recordHostObservations } from '../../../kit/host-liveness/observations.js';
import { readResourceLedger, recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { loadActorContractPolicy } from '../../../worker/actor-register.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-HOST-SELF-HEAL-ACT-PROOF',
  title: 'MINIM5-TAILNET-ROUTE-LOST · reconnect over LAN, verify alias TCP, repair the Darwin route once',
  async run(ctx) {
    const { host, lan, at } = (policy as { host_heal_scene: { host: string; lan: string; at: string } }).host_heal_scene;
    const stateRoot = ctx.universeRoot;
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
          calls.push(alias === host && address === lan ? action : 'wrong target');
          return { status: 0, stdout: action === 'reup' ? 'platform=Darwin' : '', stderr: '' };
        })[0];
    };

    // Identical failures only reach the ledger again after the observation keepalive.
    const retry = new Date(start.getTime() + Math.max(interval, loadActorContractPolicy().refreshMs));
    const reconnect = tick(start, false);
    const pending = tick(later(start));
    const repair = tick(retry, false);
    const recovered = tick(later(retry), true);
    const history = healHistory(readResourceLedger(ledgerPath), host);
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
    ctx.recorder.event('guardian.tailnet-route', { calls, ...checks });
    const failed = Object.keys(checks).filter(key => !checks[key]);
    return failed.length ? { ok: false, reason: 'MINIM5-TAILNET-ROUTE-LOST', diff: failed.join(', ') } : { ok: true };
  },
}];
