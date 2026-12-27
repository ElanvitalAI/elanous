// SIM-WORLD guardian · CLOUD-VM-ROSTER (0.4.2 · 대표 12-01): the vm-roster graph's four nodes (collect → judge → stop → report)
// driven tick by tick through res-nodes.ts with a fake cloud (fake actuator: map · roster · signal · roster-stop) and a fake
// incident door. No real VM is touched. Every scene also runs a protected, idle, lease-less VM that must never be stopped.
//   VM-ROSTER-OWNERLESS       no lease ⊕ no work → wait before ownerless_min → stop at ownerless_min · one incident
//   VM-ROSTER-LEASE-EXPIRED   lease endsAt in the past → stop on the first tick
//   VM-ROSTER-IDLE            leased ⊕ no work → wait before idle_min → stop at idle_min · a keep: lease is never stopped
//   VM-ROSTER-OWNERLESS-BUSY  VM-MANUAL-START-LEASED (12-10 aws2): hand start ⊕ work → TTL lease (one incident · 0 stops) · then only
//                             resident daemons (bun · cpu 0) for idle_min → stop row · a stale keep-off tag = one warn · cost line written
import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { resRoot, saveLeases, type Lease } from '../../../res-graphs/burst.js';
import { runNode } from '../../../res-graphs/res-nodes.js';
import { loadVmRosterPolicy, vmRosterPolicyPath } from '../../../res-graphs/vm-roster.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const BASE_NOW = new Date('2026-12-01T00:00:00.000Z'); // 12-01 09:00 KST
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const pickInt = (r: () => number, lo: number, hi: number): number => lo + Math.floor(r() * (hi - lo + 1));
const rosterGraphId = () => (readGraphFile(join(REPO, 'graphs', 'triggers', 'vm-roster.yaml')) as { graph_id: string }).graph_id;
const at = (min: number) => new Date(BASE_NOW.getTime() + min * 60_000);

const PROTECTED = { host: 'dream', name: 'elanous-dream', type: 'n2-standard-4' };
interface FakeCloud { stops: string[]; signals: string[]; incidents: Array<{ key: string; owner: string }> }

const RESIDENT_ONLY = '0.02 0.03 0.01 1/300 99\n16\n   3 bun\n   1 sshd\n'; // els holder · side serve · loop view — not work

function world(ctx: SimWorldScenarioContext, host: string, busy: boolean, opt: { signal?: { now: string }; keepOff?: string } = {}) {
  const seatState = join(ctx.universeRoot, 'seat-state');
  const root = resRoot(seatState); mkdirSync(root, { recursive: true });
  const graphId = rosterGraphId();
  const cloud: FakeCloud = { stops: [], signals: [], incidents: [] };
  const running = new Set([host, PROTECTED.host]);
  const map = [
    '# host\tprovider\tname\tlocation\ttype\tos\tprotect',
    `${host}\tgcp\t${host}\tasia-northeast3-a\tn2-highmem-16\tlinux\t-`,
    `${PROTECTED.host}\tgcp\t${PROTECTED.name}\tasia-northeast3-a\t${PROTECTED.type}\tlinux\tPROTECT`,
  ].join('\n');
  const actuate = (step: string, h: string, _tag: string) => {
    if (step === 'map') return { status: 0, stdout: map, stderr: '' };
    if (step === 'roster') {
      const rows = [...running].map(x => x === host ? `gcp\t${host}\trunning\tn2-highmem-16${opt.keepOff ? `\t${opt.keepOff}` : ''}` : `gcp\t${PROTECTED.name}\trunning\t${PROTECTED.type}`);
      return { status: 0, stdout: rows.join('\n'), stderr: '' };
    }
    if (step === 'signal') {
      cloud.signals.push(h);
      if (opt.signal) return { status: 0, stdout: opt.signal.now, stderr: '' };
      return { status: 0, stdout: busy ? '3.10 2.90 2.50 2/300 99\n16\n   2 bun\n   1 sshd\n' : '0.00 0.01 0.00 1/120 9\n16\n   1 sshd\n', stderr: '' };
    }
    if (step === 'roster-stop') { cloud.stops.push(h); running.delete(h); return { status: 0, stdout: 'stopped', stderr: '' }; }
    return { status: 2, stdout: '', stderr: `fake cloud: unknown step ${step}` };
  };
  const incident = { raise: (i: { key: string; owner: string }) => { cloud.incidents.push({ key: i.key, owner: i.owner }); return 'raised'; }, resolve: () => 'none' };
  const tick = (min: number) => {
    const deps = { now: () => at(min), actuate, incident };
    const c = (cmd: string) => runNode(cmd, { graphId, runId: `${graphId}-${ctx.seed}-${min}`, input: { window: `w-${min}`, stage: 'live', vars: { seatState, stateRoot: join(ctx.universeRoot, 'state') } }, nodeInput: { root } }, deps);
    const steps = [c('roster-collect').outcome];
    const j = c('roster-judge'); steps.push(j.outcome);
    if (j.outcome === 'stop') steps.push(c('roster-stop').outcome);
    steps.push(c('roster-report').outcome);
    return steps.join('>');
  };
  const lease = (l: Partial<Lease>) => saveLeases(root, [{ id: `L-${host}`, host, ttlMin: 60, budgetUsd: null, reason: 'sim', requester: 'OP', state: 'active',
    requestedAt: at(-120).toISOString(), startedAt: at(-120).toISOString(), endsAt: at(60).toISOString(), ...l }]);
  return { root, cloud, tick, lease };
}

const protectedTouched = (c: FakeCloud) => c.stops.includes(PROTECTED.host) || c.signals.includes(PROTECTED.host);

export const vmRosterScenarios: readonly SimWorldScenario[] = [
  {
    id: 'VM-ROSTER-GCP-MISSING',
    title: 'A cloud lookup failure raises a Guardian incident while confirmed VMs remain eligible for automatic stop',
    async run(ctx) {
      const seatState = join(ctx.universeRoot, 'seat-state');
      const root = resRoot(seatState);
      const graphId = rosterGraphId();
      const policy = loadVmRosterPolicy(vmRosterPolicyPath(REPO));
      const missing = ['sim-missing-a', 'sim-missing-b'];
      const confirmed = 'sim-confirmed';
      const incidents: Array<{ key: string; owner: string; detail: string }> = [];
      const stops: string[] = [];
      const resolved: string[] = [];
      let probe: 'interrupted' | 'degraded' | 'recovered' = 'interrupted';
      const now = at(0);
      const deps = {
        now: () => now,
        incident: { raise: (i: typeof incidents[number]) => { incidents.push(i); return 'raised'; }, resolve: (key: string) => { resolved.push(key); return 'resolved'; } },
        actuate(step: string, host: string) {
          const ok = (stdout: string) => ({ status: 0, stdout, stderr: '' });
          if (step === 'map') return ok([
            ...missing.map(h => [h, 'gcp', h, '-', 'sim-type', 'linux', '-'].join('\t')),
            [confirmed, 'aws', confirmed, '-', 'sim-type', 'linux', '-'].join('\t'),
          ].join('\n'));
          if (step === 'roster') {
            const partialRow = `gcp\t${missing[0]}\trunning\tsim-type`;
            if (probe === 'interrupted') return { status: null, stdout: partialRow, stderr: 'Synthetic timeout' };
            if (probe === 'degraded') return ok(`${partialRow}\n#probe-failed\tgcp\naws\t${confirmed}\trunning\tsim-type`);
            return ok(missing.map(host => `gcp\t${host}\trunning\tsim-type`).join('\n'));
          }
          if (step === 'signal') return ok('0.00 0.00 0.00 1/100 1\n1\n');
          if (step === 'roster-stop') { stops.push(host); return ok('stopped'); }
          throw new Error(`Unexpected actuator step ${step}`);
        },
      };
      saveLeases(root, [...missing, confirmed].map(host => ({
        id: `lease-${host}`, host, ttlMin: 60, budgetUsd: null, requester: policy.incident.coordinator, reason: 'sim',
        state: 'active', requestedAt: at(-120).toISOString(), startedAt: at(-120).toISOString(), endsAt: at(-60).toISOString(),
      })));
      const run = (command: string) => runNode(command, {
        graphId, runId: ctx.scenarioId,
        input: { stage: 'live', vars: { seatState, stateRoot: join(ctx.universeRoot, 'state') } }, nodeInput: { root },
      }, deps);
      const interrupted = run('roster-collect');
      probe = 'degraded';
      const collected = run('roster-collect');
      const judged = run('roster-judge');
      if (judged.outcome === 'stop') run('roster-stop');
      const degradedStops = [...stops];
      const resolvedWhileDegraded = resolved.includes('vm-roster-probe:gcp');
      probe = 'recovered';
      const recovered = run('roster-collect');
      if (run('roster-judge').outcome === 'stop') run('roster-stop');
      ctx.recorder.event('vm-roster:provider-lookup-failed', { interrupted, collected, judged, recovered, incidents, resolved, stops });
      const probeIncidents = incidents.filter(i => i.key === 'vm-roster-probe:gcp');
      if (probeIncidents.length !== 1 || probeIncidents[0].owner !== policy.incident.owner
        || !missing.every(host => probeIncidents[0].detail.includes(host))) {
        return fail('missing-provider-incident', JSON.stringify(incidents));
      }
      if (interrupted.outcome !== 'fail' || !incidents.some(i => i.key === 'vm-roster-probe')) {
        return fail('missing-actuator-incident', JSON.stringify({ interrupted, incidents }));
      }
      if (collected.outcome !== 'ok' || degradedStops.join(',') !== confirmed || resolvedWhileDegraded) {
        return fail('incorrect-partial-roster-decisions', JSON.stringify({ collected, degradedStops, resolvedWhileDegraded }));
      }
      if (recovered.outcome !== 'ok' || !resolved.includes('vm-roster-probe:gcp')
        || stops.join(',') !== [confirmed, ...missing].join(',')) {
        return fail('provider-recovery-not-observed', JSON.stringify({ recovered, resolved, stops }));
      }
      return { ok: true };
    },
  },
  {
    id: 'VM-ROSTER-OWNERLESS',
    title: 'running VM with no lease and no work → wait before ownerless_min → stopped at ownerless_min with one guardian incident · protected VM untouched',
    async run(ctx) {
      const pol = loadVmRosterPolicy(vmRosterPolicyPath(REPO));
      const host = `gcp${pickInt(ctx.random, 1, 3)}`;
      const w = world(ctx, host, false);
      const early = w.tick(0); const stopsEarly = w.cloud.stops.length;
      const late = w.tick(pol.ownerlessMin + pickInt(ctx.random, 0, 5));
      ctx.recorder.event('vm-roster:ownerless', { host, early, late, stops: w.cloud.stops, incidents: w.cloud.incidents });
      if (protectedTouched(w.cloud)) return fail('protected-touched', JSON.stringify(w.cloud));
      if (stopsEarly !== 0) return fail('stopped-before-ownerless-min', early);
      if (w.cloud.stops.join(',') !== host) return fail('not-stopped-at-ownerless-min', JSON.stringify(w.cloud.stops));
      if (w.cloud.incidents.length !== 1 || w.cloud.incidents[0].owner !== 'GUARDIAN') return fail('incident-wrong', JSON.stringify(w.cloud.incidents));
      return { ok: true };
    },
  },
  {
    id: 'VM-ROSTER-LEASE-EXPIRED',
    title: 'leased VM whose endsAt passed → stopped on the first tick even if it was busy before · protected VM untouched',
    async run(ctx) {
      const host = `gcp${pickInt(ctx.random, 1, 3)}`;
      const w = world(ctx, host, ctx.random() < 0.5);
      w.lease({ endsAt: at(-pickInt(ctx.random, 1, 90)).toISOString(), reason: 'golden-daily' });
      const t = w.tick(0);
      ctx.recorder.event('vm-roster:lease-expired', { host, t, stops: w.cloud.stops });
      if (protectedTouched(w.cloud)) return fail('protected-touched', JSON.stringify(w.cloud));
      if (w.cloud.stops.join(',') !== host) return fail('expired-lease-not-stopped', JSON.stringify(w.cloud.stops));
      return { ok: true };
    },
  },
  {
    id: 'VM-ROSTER-IDLE',
    title: 'leased VM with 0 work signal → wait before idle_min → stopped at idle_min · a «keep:» lease with a future endsAt is never stopped',
    async run(ctx) {
      const pol = loadVmRosterPolicy(vmRosterPolicyPath(REPO));
      const host = `gcp${pickInt(ctx.random, 1, 3)}`;
      const w = world(ctx, host, false);
      w.lease({ endsAt: at(pol.idleMin * 4).toISOString() });
      w.tick(0); const mid = w.tick(pol.idleMin - 1); const stopsMid = w.cloud.stops.length;
      w.tick(pol.idleMin + pickInt(ctx.random, 0, 5));
      const k = world({ ...ctx, universeRoot: join(ctx.universeRoot, 'keep') } as SimWorldScenarioContext, host, false);
      k.lease({ endsAt: at(pol.idleMin * 4).toISOString(), reason: `${pol.keepReasonPrefix} sim golden image build` });
      k.tick(0); k.tick(pol.idleMin * 2);
      ctx.recorder.event('vm-roster:idle', { host, mid, stops: w.cloud.stops, keepStops: k.cloud.stops });
      if (protectedTouched(w.cloud) || protectedTouched(k.cloud)) return fail('protected-touched', JSON.stringify([w.cloud, k.cloud]));
      if (stopsMid !== 0) return fail('stopped-before-idle-min', mid);
      if (w.cloud.stops.join(',') !== host) return fail('idle-not-stopped', JSON.stringify(w.cloud.stops));
      if (k.cloud.stops.length !== 0) return fail('keep-lease-stopped', JSON.stringify(k.cloud.stops));
      return { ok: true };
    },
  },
  {
    id: 'VM-ROSTER-OWNERLESS-BUSY',
    title: 'VM-MANUAL-START-LEASED: a hand-started VM with work → TTL lease (one incident · 0 stops) → only resident daemons for idle_min → stopped · events row · lease closed · stale keep-off warned · cost line',
    async run(ctx) {
      const pol = loadVmRosterPolicy(vmRosterPolicyPath(REPO));
      const host = `aws${pickInt(ctx.random, 1, 3)}`;
      const sig = { now: '3.10 2.90 2.50 2/300 99\n16\n   2 bun\n   1 sshd\n' };
      const w = world(ctx, host, true, { signal: sig, keepOff: 'crown-1206-msb1' });
      w.tick(0);
      const leases = () => JSON.parse(readFileSync(join(w.root, 'leases.json'), 'utf8')) as Lease[];
      const l0 = leases().find(l => l.host === host);
      w.tick(pol.sampleMin); // still working: lease holds, nothing stopped
      const stopsWorking = w.cloud.stops.length;
      const quietFrom = pol.sampleMin * 2 + pickInt(ctx.random, 0, 5);
      sig.now = RESIDENT_ONLY; // the gate finished — only resident daemons are left (the 12-10 aws2 picture)
      w.tick(quietFrom); const stopsEarly = w.cloud.stops.length;
      w.tick(quietFrom + pol.idleMin + pickInt(ctx.random, 0, 5));
      const events = readFileSync(join(w.root, 'vm-roster', 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map(x => JSON.parse(x) as { host: string; kind: string; result: string });
      const report = JSON.parse(readFileSync(join(w.root, 'vm-roster', 'last-report.json'), 'utf8')) as { line: string };
      const l1 = leases().find(l => l.host === host);
      ctx.recorder.event('vm-roster:manual-start-leased', { host, lease: l0?.id, stops: w.cloud.stops, incidents: w.cloud.incidents, events, line: report.line });
      if (protectedTouched(w.cloud)) return fail('protected-touched', JSON.stringify(w.cloud));
      if (!l0 || l0.state !== 'active' || l0.requester !== pol.manualStart.requester || !l0.reason.startsWith(pol.manualStart.reasonPrefix)
        || Date.parse(l0.endsAt ?? '') - Date.parse(l0.startedAt ?? '') !== pol.manualStart.leaseTtlMin * 60_000) return fail('no-ttl-lease', JSON.stringify(l0));
      if (stopsWorking !== 0 || stopsEarly !== 0) return fail('stopped-while-working-or-before-idle-min', JSON.stringify(w.cloud.stops));
      if (w.cloud.stops.join(',') !== host) return fail('resident-only-not-stopped', JSON.stringify(w.cloud.stops));
      if (!events.some(e => e.host === host && e.kind === 'idle' && e.result === 'stopped')) return fail('no-stop-row', JSON.stringify(events));
      if (!l1?.requesterDone) return fail('lease-left-open', JSON.stringify(l1));
      if (!w.cloud.incidents.some(i => i.key === `vm-roster-warn:${host}:manual-start`)) return fail('no-manual-start-incident', JSON.stringify(w.cloud.incidents));
      if (!w.cloud.incidents.some(i => i.key === `vm-roster-warn:${host}:stale-keep-off`)) return fail('keep-off-not-reported', JSON.stringify(w.cloud.incidents));
      if (!report.line.startsWith('클라우드 오늘 $') || !report.line.includes(host)) return fail('cost-line-missing', report.line);
      return { ok: true };
    },
  },
];
