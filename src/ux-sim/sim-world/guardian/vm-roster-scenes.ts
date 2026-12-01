// SIM-WORLD guardian · CLOUD-VM-ROSTER (0.4.2 · 대표 12-01): the vm-roster graph's four nodes (collect → judge → stop → report)
// driven tick by tick through res-nodes.ts with a fake cloud (fake actuator: map · roster · signal · roster-stop) and a fake
// incident door. No real VM is touched. Every scene also runs a protected, idle, lease-less VM that must never be stopped.
//   VM-ROSTER-OWNERLESS       no lease ⊕ no work → wait before ownerless_min → stop at ownerless_min · one incident
//   VM-ROSTER-LEASE-EXPIRED   lease endsAt in the past → stop on the first tick
//   VM-ROSTER-IDLE            leased ⊕ no work → wait before idle_min → stop at idle_min · a keep: lease is never stopped
//   VM-ROSTER-OWNERLESS-BUSY  no lease ⊕ work signal → warn only (0 stops) · cost line written
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { resRoot, saveLeases, type Lease } from '../../../res-graphs/burst.js';
import { runNode } from '../../../res-graphs/res-nodes.js';
import { loadVmRosterPolicy, vmRosterPolicyPath } from '../../../res-graphs/vm-roster.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const BASE_NOW = new Date('2026-12-01T00:00:00.000Z'); // 12-01 09:00 KST
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const pickInt = (r: () => number, lo: number, hi: number): number => lo + Math.floor(r() * (hi - lo + 1));
const at = (min: number) => new Date(BASE_NOW.getTime() + min * 60_000);

const PROTECTED = { host: 'dream', name: 'elanous-dream', type: 'n2-standard-4' };
interface FakeCloud { stops: string[]; signals: string[]; incidents: Array<{ key: string; owner: string }> }

function world(ctx: SimWorldScenarioContext, host: string, busy: boolean) {
  const seatState = join(ctx.universeRoot, 'seat-state');
  const root = resRoot(seatState); mkdirSync(root, { recursive: true });
  const graphId = (parseYaml(readFileSync(join(REPO, 'graphs', 'triggers', 'vm-roster.yaml'), 'utf8')) as { graph_id: string }).graph_id;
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
      const rows = [...running].map(x => x === host ? `gcp\t${host}\trunning\tn2-highmem-16` : `gcp\t${PROTECTED.name}\trunning\t${PROTECTED.type}`);
      return { status: 0, stdout: rows.join('\n'), stderr: '' };
    }
    if (step === 'signal') {
      cloud.signals.push(h);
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
    title: 'running VM with no lease but a work signal → warn only (one incident · 0 stops) · cost line «클라우드 오늘 $N» written',
    async run(ctx) {
      const pol = loadVmRosterPolicy(vmRosterPolicyPath(REPO));
      const host = `gcp${pickInt(ctx.random, 1, 3)}`;
      const w = world(ctx, host, true);
      w.tick(0); w.tick(pol.ownerlessMin + pickInt(ctx.random, 0, 30));
      const report = JSON.parse(readFileSync(join(w.root, 'vm-roster', 'last-report.json'), 'utf8')) as { line: string };
      ctx.recorder.event('vm-roster:ownerless-busy', { host, stops: w.cloud.stops, incidents: w.cloud.incidents, line: report.line });
      if (protectedTouched(w.cloud)) return fail('protected-touched', JSON.stringify(w.cloud));
      if (w.cloud.stops.length !== 0) return fail('busy-ownerless-stopped', JSON.stringify(w.cloud.stops));
      if (!w.cloud.incidents.some(i => i.key.startsWith('vm-roster-warn:'))) return fail('no-warn-incident', JSON.stringify(w.cloud.incidents));
      if (!report.line.startsWith('클라우드 오늘 $') || !report.line.includes(host)) return fail('cost-line-missing', report.line);
      return { ok: true };
    },
  },
];
