import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { reconcileStep } from '../../../../graphs/loop-agents/guardian/nodes/host-reconcile.js';
import { planHostPools } from '../../../guardian/host-pools.js';
import { gatePlacement } from '../../../kit/gate-desk/placement.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { loadHostTagSchema } from '../../../kit/resource-facts/host-tags.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { hostRowOf, writeHost } from '../../../resource-ledger/host-registry.js';
import { readResourceLedger, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOST-POOL-HOST-COMES-BACK', title: 'Guardian records and returns pool loans',
  async run(ctx) {
    const root = mkdtempSync('/tmp/pool-return-scene-');
    try {
      const real = loadHostTagSchema();
      // The mechanism is walked with its own numbers (0.9 · 0.5 · 30 min, no longest wait, acts at the first reading); the shipped
      // numbers have their own cases below and in A-ROLE-IS-NOT-LOST-BY-ONE-READING.
      const schema = { ...real, hostPools: (real.hostPools ?? []).map(({ returnWaitMaxMin: _cap, overloadAfterMin: _over, returnPeakMaxMin: _peak, awayMaxMin: _away, ...p }) => ({ ...p, loadMax: 0.9, returnLoad: 0.5, returnAfterMin: 30 })) };
      const ledgerPath = resourceLedgerPath(root);
      mkdirSync(dirname(ledgerPath), { recursive: true });
      let now = new Date('2026-12-27T00:00:00Z');
      const names = ['local', 'spare', 'spot'];
      const tags: Record<string, string[]> = { local: ['role:gate', 'role:hand'], spare: ['role:gate'], spot: ['role:hand', 'billing:spot'] };
      const load: Record<string, number | null> = { local: 32, spare: 3, spot: 3 };
      const row = (host: string) => hostRowOf(foldWorld(readResourceLedger(ledgerPath), now).actors, host);
      for (const host of names) {
        const r = writeHost({ op: 'add', host, by: schema.guardianWriters[0]!, reason: 'scene setup', addTags: tags[host], health: 'ready' }, { now, schema, ledgerPath });
        if (r.result !== 'applied') throw new Error(r.why);
      }
      const facts = (): { active: HostFact[]; retired: HostFact[] } => ({ retired: [], active: names.flatMap(host => {
        const r = row(host); if (!r?.registered || r.state !== 'active') return [];
        return [{ host, tags: r.tags, roles: r.roles ?? r.tags.filter(t => t.startsWith('role:')).map(t => t.slice(5)), guardian: r.guardian,
          registryHealth: r.health, state: r.state, load1: load[host], ncpu: 32, paid: host === 'spot', preemptible: host === 'spot',
          paidApproved: true, hq: false, health: 'healthy', priority: 1, note: null, source: 'ledger' } as HostFact];
      }) });
      const tick = async (minutes: number, disappear = false) => {
        now = new Date(now.getTime() + minutes * 60_000);
        let gone = false;
        const report = await reconcileStep(root, { now, schema, facts, census: async () => ({ instances: [], measured: [], unavailable: [] }), escalate: () => true,
          write: w => {
            if (disappear && w.host === 'local' && !gone) {
              gone = true;
              writeHost({ op: 'rm', host: 'local', by: schema.guardianWriters[0]!, reason: 'scene disappearance' }, { now, schema, ledgerPath });
            }
            return writeHost(w, { now, schema, ledgerPath });
          } });
        return report;
      };
      const check = (condition: unknown, message: string) => { if (!condition) throw new Error(message); };
      // Pin borrowing and corrupt-record handling independently of the stateful path.
      const base = facts().active;
      const g = { ...base[1]!, load1: 32, paid: true };
      const hands = [{ ...base[0]!, host: 'hand-a', tags: ['role:hand'], load1: 2 }, { ...base[2]!, host: 'hand-b', load1: 3 }];
      check(planHostPools([g, ...hands], schema, now).moves.some(m => m.kind === 'borrow' && m.host === 'hand-a'), 'borrow regression');
      const corrupt = { ...base[1]!, guardian: { poolLoans: 'unreadable' } };
      const corruptFirst = planHostPools([corrupt, base[2]!], schema, now);
      check(!corruptFirst.moves.some(m => m.kind === 'return'), 'unreadable record returned immediately');
      const observed = corruptFirst.observations[corrupt.host];
      const corruptLater = planHostPools([{ ...corrupt, guardian: { poolLoans: observed } }, base[2]!], schema, new Date(now.getTime() + 31 * 60_000));
      check(corruptLater.moves.some(m => m.kind === 'return' && m.host === corrupt.host), 'unreadable record did not permit later lend');
      const notReady = { ...corrupt, registryHealth: 'onboarding', guardian: { poolLoans: { 'role:hand': { removedAt: now.toISOString(), lowSince: now.toISOString() } } } };
      check(!planHostPools([notReady, base[2]!], schema, new Date(now.getTime() + 60 * 60_000)).moves.some(m => m.host === notReady.host), 'unready host changed');
      // A wait already doubled to 60 min: overloaded again 45 min after that return is still a repeat, and the wait doubles to 120.
      const repeat = planHostPools([{ ...base[0]!, guardian: { poolLoans: { 'role:hand': { returnedAt: new Date(now.getTime() - 45 * 60_000).toISOString(), waitMin: 60 } } } }, base[2]!], schema, now);
      check((repeat.observations.local as any)?.['role:hand']?.waitMin === 120, `repeat after a longer wait: ${JSON.stringify(repeat.observations)}`);
      // IDLE-SERVERS-TAKE-WORK (12-28): with the shipped numbers one reading of 1.00 takes no role, and a wait that an older rule had
      // doubled to 240 min ends after the longest wait of 20 min.
      const both = { ...base[0]!, host: 'both', tags: ['role:gate', 'role:hand'], load1: 32 };
      check(!planHostPools([both, base[2]!], real, now).moves.some(m => m.host === 'both'), 'one reading of 1.00 took a role');
      const outside = (min: number) => ({ ...base[1]!, load1: 14, guardian: { poolLoans: { 'role:hand': { removedAt: new Date(now.getTime() - 26 * 60 * 60_000).toISOString(), waitMin: 240, lowSince: new Date(now.getTime() - min * 60_000).toISOString() } } } });
      check(!planHostPools([outside(19), base[2]!], real, now).moves.some(m => m.kind === 'return'), 'came back before the longest wait');
      check(planHostPools([outside(21), base[2]!], real, now).moves.some(m => m.kind === 'return' && m.addTags.includes('role:hand')), 'an old wait of 240 min was served past the longest wait');
      // The registry health changed 10 min ago, after the quiet interval began 40 min ago: the interval starts again, no return yet.
      const back = { ...base[1]!, registryHealthAt: new Date(now.getTime() - 10 * 60_000).toISOString(), guardian: { poolLoans: { 'role:hand': { removedAt: new Date(now.getTime() - 90 * 60_000).toISOString(), lowSince: new Date(now.getTime() - 40 * 60_000).toISOString() } } } };
      const restarted = planHostPools([back, base[2]!], schema, now);
      check(!restarted.moves.some(m => m.host === back.host) && (restarted.observations[back.host] as any)?.['role:hand']?.lowSince === now.toISOString(), `quiet interval survived a health change: ${JSON.stringify(restarted)}`);
      // A registered row with no explicit registry health (written by a non-guardian writer) is separated under load like any ready row.
      const crown = schema.writers.find(w => !schema.guardianWriters.includes(w));
      check(!!crown, 'no non-guardian writer in the schema');
      names.push('legacy'); load.legacy = 32;
      const added = writeHost({ op: 'add', host: 'legacy', by: crown!, reason: 'scene: a row without registry health', addTags: ['role:gate', 'role:hand'] }, { now, schema, ledgerPath });
      check(added.result === 'applied' && (row('legacy')!.health ?? null) === null, `legacy row: ${added.result} ${added.why} health=${row('legacy')?.health}`);
      const first = await tick(0);
      const report = first.pools as { moves: unknown[]; reasons: unknown[] };
      check(report.moves.every(m => typeof m === 'string') && report.moves.includes('overlap:local') && report.reasons.length === report.moves.length, `pool report: ${JSON.stringify(report)}`);
      // It keeps the pool with fewer other members at that moment and loses the other tag, with the loan written for the tag it lost.
      const lost = ['role:gate', 'role:hand'].filter(t => !row('legacy')!.tags.includes(t));
      check(lost.length === 1 && !!(row('legacy')!.guardian.poolLoans as Record<string, { removedAt?: string }> | undefined)?.[lost[0]!]?.removedAt, `a row without explicit health was not separated: tags ${row('legacy')!.tags.join(',')} loans ${JSON.stringify(row('legacy')!.guardian.poolLoans)}`);
      load.legacy = 20;   // stays between the lines for the rest of the scene: no return, no second removal
      check(!row('local')!.tags.includes('role:hand'), 'overlap did not remove hand');
      check(!!(row('local')!.guardian.poolLoans as any)?.['role:hand']?.removedAt, 'overlap record missing');
      load.local = 3; await tick(1); await tick(29);
      check(!row('local')!.tags.includes('role:hand'), 'returned before observation window');
      await tick(1);
      check(row('local')!.tags.includes('role:hand') && row('local')!.tags.includes('role:gate'), 'loan not returned');
      check(row('spare')!.tags.includes('role:hand') && row('spare')!.tags.includes('role:gate'), 'gate-only local did not lend');
      const at = now.toISOString();
      const readiness = { verdict: 'ready' as const, at, failed: [], repoLagH: 0, passed: ['base', 'work_tree', 'git_identity', 'impl_role', 'worker_identity', 'data_disk', 'repo_fresh', 'relay_status', 'pty_spawn'] };
      const placementFacts = facts().active.filter(f => f.host === 'spare' || f.host === 'spot').map(f => ({ ...f, loadAt: at, memAvailGb: 256, diskFreeMb: 65536, readiness, capability: healMeasurements(readiness, null) }));
      const order = gatePlacement(now.getTime(), { event() {} }, root, { slots: null, facts: placementFacts })(
        { purpose: 'ta-launch', kind: 'fleet-batch', action: 'fleet-goal', candidates: placementFacts.map(f => ({ host: f.host })) });
      check(order[0] === 'spare' && order.includes('spot'), `placement: ${order}`);
      load.local = 32; await tick(1);
      check(!row('local')!.tags.includes('role:hand'), 'repeat overlap did not remove hand');
      check((row('local')!.guardian.poolLoans as any)['role:hand'].waitMin === 60, 'backoff not doubled');
      load.local = 3; await tick(1); await tick(30);
      check(!row('local')!.tags.includes('role:hand'), 'backoff did not delay return');
      load.local = null; await tick(1); load.local = 3; await tick(1); await tick(59);
      check(!row('local')!.tags.includes('role:hand'), 'missing sample did not reset interval');
      await tick(1, true);
      check(row('local')!.state === 'removed' && !row('local')!.tags.includes('role:hand'), 'disappeared row was changed');
      ctx.recorder.event('host-pool-host-comes-back', { seed: ctx.seed, placement: order, result: 'passed' });
      return { ok: true };
    } catch (e) { return simWorldFailure(String(e)); }
    finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
