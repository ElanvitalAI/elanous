import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { gp } from '../../../guardian-agent/def.js';
import { dispatchOnce, submit } from '../../../kit/gate-desk/index.js';
import { laneRoomByHost, liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { loadHostTagSchema, selectFrom } from '../../../kit/resource-facts/host-tags.js';
import { hostRowOf, planHostWrite } from '../../../resource-ledger/host-registry.js';
import type { WorldLedgerEvent } from '../../../resource-ledger/world-ledger-events.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import type { SimWorldScenario } from '../types.js';

const id = 'GOAL-GATE-DESK-AVOID-HOSTS-RELAX-PROOF';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'Same-head pregate returns to recovered room only after world admission',
  async run(ctx) {
    const { fixture } = parse(readFileSync(new URL(`../../worlds/packs/land/${id}.yaml`, import.meta.url), 'utf8'));
    const { recovered, excluded, spot, cores, pr } = fixture;
    const hosts: string[] = [recovered, excluded, spot];
    const kinds = loadJobKinds();
    const kind = kinds.kinds.get('pregate-light')!;
    const store = liveDeskStore(ctx.universeRoot);
    const changes: Record<string, unknown>[] = [];
    const append = store.event;
    store.event = row => {
      if (row.ev === 'avoid-updated') changes.push(row);
      append(row);
    };
    const ledger: WorldLedgerEvent[] = [];
    const schema = loadHostTagSchema();
    const now = new Date();
    const register = (host: string, health: string, op: 'add' | 'set' = 'set') => {
      const current = hostRowOf(foldWorld(ledger, now).actors, host);
      const plan = planHostWrite(current, { op, host, health, by: 'GUARDIAN', reason: id }, schema, now.toISOString());
      ledger.push(...plan.events);
      if (plan.result !== 'applied') throw new Error(plan.why);
    };
    for (const host of hosts) register(host, 'ready', 'add');
    const registryHosts = () => {
      const { actors } = foldWorld(ledger, now);
      const rows = hosts.map(host => {
        const row = hostRowOf(actors, host)!;
        return { ...row, registryHealth: row.health! };
      });
      return new Set(selectFrom(rows, schema.topics['gate-desk']!.select, schema).map(r => r.host));
    };
    let tick = now.getTime();
    const ask = (avoid_hosts: string) => submit(store, kinds, { kind: kind.id, by: 'OP',
      params: { pr: String(pr), head: 'abc', avoid_hosts, avoid_reason: 'refresh load exclusions' } }, tick++).job;
    const guard = gp('host_load_per_cpu_max');
    const dispatch = (load1: number) => dispatchOnce(store, kinds, {
      nowMs: tick, runnerHost: spot, registryHosts, alive: () => true, kill: () => {}, launch: () => process.pid,
      room: lane => lane !== kind.lane ? [] : laneRoomByHost([
        { host: recovered, ok: true, why: id, capacity: null, active: 0, ncpu: cores, load1 },
      ], gp('scale_headroom'), guard, () => kind.slots, () => undefined),
    }).launched;
    const first = ask([recovered, excluded].join(','));
    const initial = dispatch(0);
    const narrow = ask(excluded);
    const repeated = ask(excluded);
    const unchanged = changes.length === 1 && changes[0]?.by === 'OP' && changes[0]?.why === 'refresh load exclusions';
    const widened = ask(first.params.avoid_hosts!);
    const blocked = dispatch(0);
    ask(excluded);
    register(recovered, 'down');
    const unhealthy = dispatch(0);
    register(recovered, 'sanitizing');
    const quarantined = dispatch(0);
    register(recovered, 'ready');
    const hot = dispatch(cores * guard + cores);
    const runs = dispatch(0);
    const actual = { avoid: narrow.params.avoid_hosts, changes, initial, blocked, hot, unhealthy, quarantined, runs };
    ctx.recorder.event('gate.desk.relax', actual);
    return narrow.key === first.key && narrow.params.avoid_hosts === excluded && repeated.updatedAt === narrow.updatedAt
      && unchanged && widened.params.avoid_hosts === first.params.avoid_hosts && !initial.length && !blocked.length
      && !hot.length && !unhealthy.length && !quarantined.length && runs.length === 1
      && runs[0]?.key === first.key && runs[0]?.host === recovered && store.read(first.key)?.status === 'running'
      ? { ok: true } : { ok: false, diff: JSON.stringify(actual) };
  },
}];
