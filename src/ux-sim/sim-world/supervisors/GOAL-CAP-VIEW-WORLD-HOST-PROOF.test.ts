// Synthetic test universe. No lifecycle changes: setsid, double-fork, sync-busy, reaper, Windows and inherited-fd are N/A.
import { test, expect, spyOn, setSystemTime } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { Command } from 'commander';
import { loadLiaisonMap } from '../../../kit/liaison/index.js';
import { registerHostSubcommands } from '../../../resource-ledger/host-registry-cli.js';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { liveWriteRows } from '../../../kit/host-readiness/live.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { runFedKpiCli } from '../../../fed-state/fed-cli.js';
import { resRoot } from '../../../res-graphs/burst.js';
import { readResBudget } from '../../../res-graphs/spend.js';

test('HEAL probe transitions → host explanations and the twelve owned federation measures', async () => {
  const root = mkdtempSync(join(tmpdir(), 'view-'));
  const res = resRoot(join(root, 'seat-state'));
  const ledger = resourceLedgerPath(root);
  const env = { ELANOUS_STATE_DIR: root, RESOURCE_FACTS_LEDGER: ledger, ELANOUS_FED_GIT_DIR: join(root, '.git') };
  const saved = new Map(Object.keys(env).map(k => [k, process.env[k]]));
  const now = Date.UTC(2026, 11, 21, 9);
  const at = (ago: number) => new Date(now - ago * 60000).toISOString();
  const host = 'synthetic-' + process.pid, fixed = host + '-other';
  const log = spyOn(console, 'log').mockImplementation(() => {});
  const last = () => String(log.mock.calls.at(-1)?.[0]);
  const cli = async (...args: string[]) => {
    const world = new Command();
    registerHostSubcommands(world);
    await world.parseAsync(['host', ...args, '--json'], { from: 'user' });
    return JSON.parse(last());
  };
  const rows = (path: string, ...data: object[]) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data.map(r => JSON.stringify(r) + '\n').join(''));
  };
  try {
    Object.assign(process.env, env);
    setSystemTime(now);
    for (const name of [host, fixed]) recordWorldEvents([{ event: 'world-actor', at: at(50), by: 'GUARDIAN',
      actor: { id: 'host:' + name, kind: 'host', mode: 'owner', registered: true, host: name,
        meta: { roles: ['review'], registryHealth: 'ready', registryState: 'active', paidApproved: true,
          tags: [name === fixed ? 'billing:on-demand' : 'billing:spot'] } } }], ledger);
    const probe = (ago: number, passed: string[]) => liveWriteRows([{ host, row: {
      verdict: 'not-ready', failed: ['base'], at: at(ago), passed } }], ledger, new Date(at(ago)));
    probe(11, ['gh_auth']);
    const first = (await cli('show', host)).row;
    expect(first.meta).toMatchObject({ readinessAgeS: 660, readiness: { verdict: 'not-ready' } });
    expect(first.bundleStatus['B-REVIEW']).toMatchObject({ satisfied: false, missing: ['brain_login'], alternativeMissing: ['relay_status'] });
    const list = () => cli('ls', '--capability', 'gh_auth', '--bundle', 'B-REVIEW');
    expect(await list()).toEqual([]);
    // Spot hosts satisfy B-REVIEW only through the relay alternative (spotAlternativeOnly on main).
    probe(1, ['gh_auth', 'brain_login', 'relay_status']);
    const eligible = await list();
    expect(eligible).toMatchObject([{ host, bundleStatus: { 'B-REVIEW': { satisfied: true } },
      meta: { readinessFresh: true, capability: { brain_login: { fresh: true, ok: true, age_s: 60 } } } }]);
    const fed = async () => {
      await runFedKpiCli({ json: true }, { now: () => new Date(now), observeIdle: async () => null });
      return JSON.parse(last()).capability.values;
    };
    expect(await fed()).toMatchObject({ warm_pool_hit_ratio: null, cap_demand_fill_ratio: null, unready_admissions: null });
    // 출처: §7 fill fixture, a single ready slot supplies 15 of the requested 30 slot-minutes.
    const slot = { event: 'slot-capacity-policy', at: at(20), writer: 'RES', policy: { host, kind: 'host', capacity: eligible.length } };
    writeFileSync(ledger, JSON.stringify(slot) + '\n', { flag: 'a' });
    const demand = { at: at(2), source: 'review', producer: 'REVIEW', bundle: 'B-REVIEW', window: '15m', slot_min: 30, servable: true };
    rows(join(root, 'capability-demand.jsonl'), demand, { ...demand, source: 'judge', servable: false });
    rows(join(root, 'gate-desk/events.jsonl'), { ev: 'placement', at: at(10), chosen: host, bundleReady: false,
      top: [{ host, costClass: 1 }], localAvailable: true });
    rows(join(root, 'machine-lifecycle/ledger.jsonl'), { step: 'registry', outcome: 'ok', old: fixed, at: at(6) });
    rows(join(root, 'heal-actions.jsonl'), { at: at(9), host, capability: 'brain_login', eta_min: 4 });
    rows(join(res, 'spot-workers/events.jsonl'), { ts: at(18), kind: 'launch', host, stage: 'review', market: 'spot' },
      { at: now - 60000, kind: 'warm-pool', demandAt: Date.parse(at(6)), requests: ['a', 'b'], hits: { a: host }, idleMinutes: 3, spotMinutes: 12 });
    const budget = readResBudget(undefined, root)!;
    const rate = budget.monthlyCapKrw / budget.usdKrw / (31 * 24);
    rows(join(res, 'leases.json'), [host, fixed].map((name, i) => ({ id: name, host: name, state: 'active',
      startedAt: at(i ? 10 : 30), ratePerHourUsd: rate })));
    const values = await fed();
    const minutesToPass = (from: string) => (Date.parse(at(1)) - Date.parse(from)) / 60000;
    const expectedRecovery = { ratio: 1, age: minutesToPass(at(11)) };
    expect(values).toMatchObject({ cap_demand_fill_ratio: { 'B-REVIEW': 0.5 }, warm_pool_hit_ratio: 0.5, warm_idle_share: 0.25,
      // 출처: the two probe times are ten minutes apart and launch precedes the pass by seventeen minutes.
      cap_gap_resolve_ratio: expectedRecovery.ratio, cap_gap_age_p50_min: expectedRecovery.age, cold_start_p50_min: minutesToPass(at(18)), unready_admissions: 1,
      false_red_retire: 1, spot_share_paid_hours: 0.75, fixed_vm_count: 1, local_first_violations: 1 });
    const usd = Math.round(rate * (40 / 60) * 100) / 100;
    expect(values.vm_spend_month_pace).toBeCloseTo(Math.round(usd * budget.usdKrw) / (budget.monthlyCapKrw * 21 / 31));
    await runFedKpiCli({}, { now: () => new Date(now), observeIdle: async () => null });
    expect(last()).toContain('cap_demand_fill_ratio: B-REVIEW=0.5');
    expect(last()).toContain('local_first_violations: 1');
    const actors = loadLiaisonMap()!.actors;
    const guardian = actors.get('GUARDIAN')!.kpis, heal = actors.get('HEAL')!.kpis;
    expect(Object.keys(values)).toHaveLength(12);
    for (const key of Object.keys(values)) expect(guardian[key] ?? heal[key]).toBeDefined();
    expect(heal.cap_gap_resolve_ratio).toBe('at_least');
    expect(guardian.local_first_violations).toBe('at_most');
    setSystemTime(now + 24 * 3600000);
    expect(await list()).toEqual([]);
    expect((await cli('show', host)).row.meta).toMatchObject({ readinessFresh: false,
      capability: { brain_login: { ok: true, fresh: false, age_s: 86460 } } });
  } finally {
    log.mockRestore();
    setSystemTime();
    resetResourceFactsCache();
    for (const [k, v] of saved) if (v == null) delete process.env[k]; else process.env[k] = v;
    rmSync(root, { recursive: true, force: true });
  }
});
