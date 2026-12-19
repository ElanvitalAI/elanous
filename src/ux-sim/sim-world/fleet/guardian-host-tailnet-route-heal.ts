import { join } from 'node:path';
import { runHostDoctor, type HostDoctorRemote, type HostDoctorReport } from '../../../fleet/host-doctor.js';
import { readResourceLedger, recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { loadHostHealPolicy } from '../../../kit/host-liveness/host-heal-act.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const id = 'GUARDIAN-HOST-TAILNET-ROUTE-HEAL';
const host = 'host-a';
const lan = '192.168.7.12';
const reconnect = loadHostHealPolicy().reconnect.darwin!; // the one darwin reconnect command (host_doctor_tailnet_route)
const route = (report: HostDoctorReport) => report.checks.find(check => check.id === 'tailnet.route');

function fixture(ctx: SimWorldScenarioContext, opts: { timedOut?: boolean; noCli?: boolean; heal?: boolean } = {}) {
  const ledgerPath = join(ctx.universeRoot, 'events.jsonl');
  const now = new Date('2026-12-13T14:09:00Z');
  const calls: Array<{ endpoint: string; command: string }> = [];
  const peer = `100.64.1.${ctx.seed}`;
  let iface = 'utun7';
  const remote: HostDoctorRemote = (endpoint, command) => {
    calls.push({ endpoint, command });
    if (opts.timedOut && endpoint !== lan) return { status: null, timedOut: true, stdout: '', stderr: 'Connection timed out' };
    if (command === 'uname -s') return { status: 0, stdout: 'Darwin', stderr: '' };
    if (command === 'tailscale status --json') return opts.noCli
      ? { status: 127, stdout: '', stderr: 'tailscale: command not found' }
      : { status: 0, stdout: JSON.stringify({ BackendState: 'Running', Peer: { peer: { TailscaleIPs: [peer] } } }), stderr: '' };
    if (command === `route -n get ${peer}`) return { status: 0, stdout: `interface: ${iface}`, stderr: '' };
    if (command === reconnect) {
      if (opts.heal) iface = 'utun7';
      return { status: opts.heal ? 0 : 1, stdout: '', stderr: '' };
    }
    if (command.includes('tailscale status >/dev/null')) return { status: 0, stdout: 'online', stderr: '' };
    return { status: 0, stdout: '', stderr: '' };
  };
  return {
    ledgerPath, calls, now,
    doctor: (fix = false, name = host) => runHostDoctor({ host: name, ledgerPath, now: () => now, remote, fix, by: 'loop:guardian' }),
    routeLost: () => { iface = 'en0'; },
    registerLan: () => recordWorldEvents([{ event: 'world-actor', at: now.toISOString(), by: 'OP', actor: {
      id: `host:${host}`, host, kind: 'host', mode: 'owner', registered: true, meta: { lanAddress: lan },
    } }], ledgerPath),
  };
}

function verdict(ctx: SimWorldScenarioContext, checks: Record<string, boolean>) {
  ctx.recorder.event('fleet.host-tailnet-route-heal', checks);
  const failures = Object.keys(checks).filter(key => !checks[key]);
  return failures.length ? { ok: false as const, diff: failures.join(', ') } : { ok: true as const };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id,
    title: 'A hand host loses its tailnet route after handback and doctor heals it',
    async run(ctx) {
      const sim = fixture(ctx, { heal: true });
      const before = await sim.doctor();
      ctx.recorder.step('Handback followed by tailnet route loss');
      sim.now.setUTCMinutes(13);
      sim.routeLost();
      const lost = await sim.doctor();
      ctx.recorder.step('Reconnect and verify the route');
      const repaired = await sim.doctor(true);
      const audit = readResourceLedger(sim.ledgerPath);
      return verdict(ctx, {
        preHandbackPass: route(before)?.status === 'pass',
        onlineButLost: lost.checks.some(check => check.id === 'tailnet.online' && check.status === 'pass')
          && route(lost)?.status === 'fail' && route(lost)?.observed === 'en0',
        recovered: route(repaired)?.status === 'pass' && route(repaired)?.observed === 'utun7',
        audited: audit.length === 1 && audit[0]?.event === 'world-host-cognition' && audit[0].result === 'acted'
          && audit[0].by === 'loop:guardian' && audit[0].host === host,
      });
    },
  },
  {
    id: `${id}-EDGES`,
    title: 'LAN fallback, missing evidence, and the reconnect retry limit',
    async run(ctx) {
      ctx.recorder.step('Probe a timed-out host through its registered LAN endpoint');
      const sim = fixture(ctx, { timedOut: true });
      const missing = await sim.doctor();
      sim.registerLan();
      const viaLan = await sim.doctor();
      const noCli = await fixture(ctx, { noCli: true }).doctor(true);
      ctx.recorder.step('Exercise failure, cooldown, and retry exhaustion');
      sim.routeLost();
      const failed = await sim.doctor(true);
      const cooldown = await sim.doctor(true);
      sim.now.setUTCMinutes(14);
      await sim.doctor(true);
      sim.now.setUTCMinutes(19);
      const capped = await sim.doctor(true);
      const calls = sim.calls.filter(call => call.command === reconnect);
      return verdict(ctx, {
        absentLanUnmeasured: route(missing)?.status === 'unmeasured',
        lanPass: route(viaLan)?.status === 'pass',
        noCliHandoff: route(noCli)?.status === 'unmeasured' && route(noCli)?.fixKind === 'human',
        failureRetained: route(failed)?.status === 'fail' && failed.repairs?.[0]?.result === 'failed',
        cooldown: route(cooldown)?.fix?.includes('cooldown') === true,
        cappedHandoff: route(capped)?.status === 'fail' && route(capped)?.fixKind === 'human',
        onlyTwoReconnectsViaLan: calls.length === 2 && calls.every(call => call.endpoint === lan),
      });
    },
  },
  {
    id: `${id}-EVENT`,
    title: 'A synthetic route-loss SSH event enters runHostDoctor and is verified after reconnect',
    async run(ctx) {
      const sim = fixture(ctx, { timedOut: true, heal: true });
      sim.registerLan();
      ctx.recorder.step('Inject tailnet SSH timeout and an en0 route into runHostDoctor');
      sim.routeLost();
      const report = await sim.doctor(true);
      const trace = sim.calls.map(call => call.command);
      const commandIndex = trace.indexOf(reconnect);
      const routeProbe = `route -n get 100.64.1.${ctx.seed}`;
      return verdict(ctx, {
        syntheticFailureObserved: report.repairs?.[0]?.cognition === 'en0',
        recheckedAfterReconnect: commandIndex > trace.indexOf(routeProbe) && trace.lastIndexOf(routeProbe) > commandIndex,
        recovered: route(report)?.status === 'pass' && report.repairs?.[0]?.result === 'acted',
      });
    },
  },
];
