import { recordHostDispatch } from '../../../kit/resource-facts/host-spread.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { pickHost } from '../../../kit/resource-facts/route.js';
import { scanHostPathSource } from '../../../../scripts/ci-host-path-literal-gate.js';
// HOST-LITERAL-COUNT-METRIC-REST-C2 — Count host-selection decisions choosing retired or removed hosts in resource ledger (target 0)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { formatJointKpi, jointKpi, publishJointAlarms } from '../../../kit/fleet-spot-kpi/index.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HOST-LITERAL-COUNT-METRIC-REST-C2',
    title: 'Count host-selection decisions choosing retired or removed hosts in resource ledger (target 0)',
    async run(ctx) {
      const now = Date.parse('2026-12-29T08:00:00Z');
      const at = (m: number) => new Date(now - m * 60_000).toISOString();
      const res = join(ctx.universeRoot, 'res');

      // 1. Main universe: 3 host-selection decisions choosing retired/removed hosts
      const ledgerFile = resourceLedgerPath(ctx.universeRoot);
      mkdirSync(dirname(ledgerFile), { recursive: true });
      const rows = [
        { event: 'world-actor', at: at(60), by: 'GUARDIAN', actor: { id: 'host:host-live', kind: 'host', mode: 'owner', registered: true, host: 'host-live', declaredState: 'live', meta: { registryState: 'active' } } },
        { event: 'res-decision', at: at(55), row: { source: 'guardian', action: 'pregate', host: 'host-live', decision: 'allow', rule: 'ok', policyVersion: 'v1' } },
        { event: 'world-actor', at: at(50), by: 'GUARDIAN', actor: { id: 'host:host-ret', kind: 'host', mode: 'owner', registered: true, host: 'host-ret', declaredState: 'off', meta: { registryState: 'retired' } } },
        { event: 'world-actor', at: at(50), by: 'GUARDIAN', actor: { id: 'vm:vm-rem', kind: 'vm', mode: 'owner', registered: true, host: 'vm-rem', declaredState: 'off', meta: { registryState: 'removed' } } },
        { event: 'world-actor', at: at(50), by: 'GUARDIAN', actor: { id: 'host:host-restored', kind: 'host', mode: 'owner', registered: true, host: 'host-restored', declaredState: 'off', meta: { registryState: 'retired' } } },
        { event: 'world-actor', at: at(45), by: 'GUARDIAN', actor: { id: 'host:host-restored', kind: 'host', mode: 'owner', registered: true, host: 'host-restored', declaredState: 'live', meta: { registryState: 'active' } } },
        { event: 'res-decision', at: at(40), row: { source: 'guardian', action: 'pregate', host: 'host-ret', decision: 'deny', rule: 'retired', policyVersion: 'v1' } },
        { event: 'lease.granted', at: at(35), leaseId: 'l-restored', kind: 'host', host: 'host-restored', runId: 'run-1', consumer: 'test', expiresAt: at(-30) },
        { event: 'res-decision', at: at(30), row: { source: 'guardian', action: 'pregate', host: 'host-ret', decision: 'allow', rule: 'oops', policyVersion: 'v1' } },
        { event: 'alloc.grant', at: at(25), id: 'a-rem', resource: { type: 'host', host: 'vm-rem', cpuSlots: 1 }, expiresAt: at(-30), mode: 'granted', reason: 'oops', alerts: [] },
        { event: 'lease.granted', at: at(20), leaseId: 'l-ret', kind: 'host', host: 'host-ret', runId: 'run-2', consumer: 'test', expiresAt: at(-30) },
      ];
      writeFileSync(ledgerFile, rows.map(r => JSON.stringify(r)).join('\n') + '\n');

      const kpi = jointKpi(ctx.universeRoot, now, res);
      if (kpi.retiredHostSelectionCount !== 3) {
        return simWorldFailure(`retiredHostSelectionCount=${String(kpi.retiredHostSelectionCount)}, expected 3`);
      }
      if (kpi.retiredHostSelectionTarget !== 0) {
        return simWorldFailure(`retiredHostSelectionTarget=${String(kpi.retiredHostSelectionTarget)}, expected 0`);
      }
      if (JSON.stringify(kpi.retiredHostSelectionHosts) !== '["host-ret","vm-rem"]') {
        return simWorldFailure(`retiredHostSelectionHosts=${JSON.stringify(kpi.retiredHostSelectionHosts)}, expected ["host-ret","vm-rem"]`);
      }

      // Exercise the joint KPI with both decision ledgers alongside the existing resource ledger.
      const jointRoot = join(ctx.universeRoot, 'joint-decisions');
      const jointLedger = resourceLedgerPath(jointRoot);
      const jointFleet = join(jointRoot, 'loop-agents/fleet-conductor/events.jsonl');
      mkdirSync(dirname(jointLedger), { recursive: true });
      mkdirSync(dirname(jointFleet), { recursive: true });
      writeFileSync(jointLedger, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
      const placed = (host: string) => ({ kind: 'placed', ts: at(10), host });
      writeFileSync(jointFleet, [placed('user@host-ret'), placed('vm-rem'), placed('host-live')].map(r => JSON.stringify(r)).join('\n') + '\n');
      recordHostDispatch('host-ret', 'pregate', { stateRoot: jointRoot, nowMs: now });
      recordHostDispatch('vm-rem', 'review', { stateRoot: jointRoot, nowMs: now });
      recordHostDispatch('host-live', 'review', { stateRoot: jointRoot, nowMs: now });
      const joint = jointKpi(jointRoot, now, join(jointRoot, 'res'));
      if (joint.retiredHostSelections !== 4) {
        return simWorldFailure(`retiredHostSelections=${String(joint.retiredHostSelections)}, expected 4`);
      }
      if (joint.retiredHostSelectionsTarget !== 0) {
        return simWorldFailure(`retiredHostSelectionsTarget=${String(joint.retiredHostSelectionsTarget)}, expected 0`);
      }
      if (joint.retiredHostSelectionCount !== 3) {
        return simWorldFailure(`joint resource-ledger retiredHostSelectionCount=${String(joint.retiredHostSelectionCount)}, expected 3`);
      }

      publishJointAlarms(ctx.universeRoot, kpi);
      const status = JSON.parse(readFileSync(join(ctx.universeRoot, 'fleet-spot-kpi', 'status.json'), 'utf8')) as Record<string, unknown>;
      if (status.retiredHostSelectionCount !== 3 || status.retiredHostSelectionTarget !== 0) {
        return simWorldFailure(`status.json mismatch: ${JSON.stringify(status)}`);
      }
      const formatted = formatJointKpi(kpi);
      if (!formatted.includes('retired host selections: 3 (target 0)')) {
        return simWorldFailure(`formatJointKpi missing retired host selections line: ${formatted}`);
      }

      // 2. Clean universe: 0 retired/removed host selections
      const cleanRoot = join(ctx.universeRoot, 'clean');
      const cleanLedger = resourceLedgerPath(cleanRoot);
      mkdirSync(dirname(cleanLedger), { recursive: true });
      writeFileSync(cleanLedger, JSON.stringify(rows[0]) + '\n' + JSON.stringify(rows[1]) + '\n');
      const cleanKpi = jointKpi(cleanRoot, now, join(cleanRoot, 'res'));
      if (cleanKpi.retiredHostSelectionCount !== 0 || cleanKpi.retiredHostSelectionTarget !== 0) {
        return simWorldFailure(`clean universe mismatch: count=${String(cleanKpi.retiredHostSelectionCount)} target=${String(cleanKpi.retiredHostSelectionTarget)}`);
      }

      // 3. Broken ledger line must remain unmeasured (null), never 0
      const brokenRoot = join(ctx.universeRoot, 'broken');
      const brokenLedger = resourceLedgerPath(brokenRoot);
      mkdirSync(dirname(brokenLedger), { recursive: true });
      writeFileSync(brokenLedger, '{"event":"world-actor"\n');
      const brokenKpi = jointKpi(brokenRoot, now, join(brokenRoot, 'res'));
      if (brokenKpi.retiredHostSelectionCount !== null) {
        return simWorldFailure(`broken ledger must yield null, got ${String(brokenKpi.retiredHostSelectionCount)}`);
      }

      ctx.recorder.event('retired-host-selection-kpi', {
        count: kpi.retiredHostSelectionCount,
        target: kpi.retiredHostSelectionTarget,
        hosts: kpi.retiredHostSelectionHosts,
        cleanCount: cleanKpi.retiredHostSelectionCount,
        brokenCount: brokenKpi.retiredHostSelectionCount,
      });
      return placementScenarios[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'placement') });
    },
  },
];

const placementScenarios: readonly SimWorldScenario[] = [{
  id: 'HOST-LITERAL-COUNT-METRIC-REST-C2',
  title: 'Fleet placement decisions on retired or removed hosts',
  async run(ctx) {
    const root = ctx.universeRoot;
    const now = Date.parse('2026-12-23T03:00:00Z');
    const world = resourceLedgerPath(root);
    const fleet = join(root, 'loop-agents/fleet-conductor/events.jsonl');
    mkdirSync(dirname(world), { recursive: true });
    mkdirSync(dirname(fleet), { recursive: true });
    const actor = (host: string, state: string) => ({ event: 'world-actor', at: '2026-12-23T02:00:00.000Z', by: 'GUARDIAN', actor: { id: `host:${host}`, kind: 'host', mode: 'owner', host, registered: true, meta: { registryState: state } } });
    writeFileSync(world, [actor('old', 'retired'), actor('gone', 'removed'), actor('live', 'active')].map(row => JSON.stringify(row)).join('\n') + '\n');
    const row = (host: string) => ({ ts: '2026-12-23T02:30:00.000Z', kind: 'placed', host });
    writeFileSync(fleet, [row('user@old'), row('gone'), row('live'), row('old')].map(row => JSON.stringify(row)).join('\n') + '\n');
    const facts = resolveFacts({ actors: [], policy: { hosts: { old: { roles: ['gate'], registryHealth: 'ready' } } } });
    const chosen = pickHost('tsc', { facts: { ...facts, hosts: facts.hosts.filter(h => h.host === 'old') }, stateRoot: root, nowMs: now, leaseFull: new Set(), inflight: {}, capacities: {}, probe: host => ({ host, reachable: true, load1: 0, ncpu: 8, diskFreeMb: 30000 }) });
    if (chosen.host !== 'old') return simWorldFailure(`routing did not choose old: ${chosen.why}`);
    recordHostDispatch('gone', 'test-shard', { stateRoot: root, nowMs: now });
    recordHostDispatch('live', 'review', { stateRoot: root, nowMs: now });
    const k = jointKpi(root, now, join(root, 'res'));
    if (k.retiredHostSelections !== 5 || k.retiredHostSelectionsTarget !== 0) return simWorldFailure(`retired selections=${k.retiredHostSelections}, target=${k.retiredHostSelectionsTarget}; expected 5 and 0`);
    if (!formatJointKpi(k).includes('recorded host selections on retired or removed hosts: 5 (target 0)')) return simWorldFailure('formatted KPI missing');
    writeFileSync(fleet, '{broken\n');
    if (jointKpi(root, now, join(root, 'res')).retiredHostSelections !== null) return simWorldFailure('broken input was measured');
    const literal = ['', 'home', 'example', 'work'].join('/');
    if (scanHostPathSource(`const a = '${literal}'; // ${literal}\nconst b = '${literal}';`, 'src/a.ts').length !== 2) return simWorldFailure('existing literal count regressed');
    ctx.recorder.event('retired-selections', { count: k.retiredHostSelections, target: k.retiredHostSelectionsTarget });
    return { ok: true };
  },
}];
