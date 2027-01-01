// A-ROLE-IS-NOT-LOST-BY-ONE-READING: the course of 31 December. One reading of 1.47 at 12:16 took the implementation role off the largest
// machine of our own, and it stayed away for seven hours, because every short peak over 1.0 started the 20 quiet minutes again.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { reconcileStep } from '../../../../graphs/loop-agents/guardian/nodes/host-reconcile.js';
import { gatePlacement } from '../../../kit/gate-desk/placement.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { loadHostTagSchema } from '../../../kit/resource-facts/host-tags.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { hostRowOf, writeHost } from '../../../resource-ledger/host-registry.js';
import { readResourceLedger, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const CORES = 32, STEP_MIN = 5;
/** Load per core every five minutes after the one high reading: around 1.0, never 20 quiet minutes in a row. */
const AFTERWARDS = [0.98, 1.12, 0.91, 0.95, 1.08, 0.99, 1.21, 0.88];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-ROLE-IS-NOT-LOST-BY-ONE-READING', title: 'One high reading takes no role, and a role taken for load is back within the hour',
  async run(ctx) {
    const scratch = mkdtempSync('/tmp/role-one-reading-');
    try {
      const schema = loadHostTagSchema(), by = schema.guardianWriters[0]!;
      const check = (ok: unknown, said: string): void => { if (!ok) throw new Error(said); };
      let serial = 0;
      /** One machine with both roles beside a calm check server and a calm implementation server, on the shipped policy and the real ledger. */
      const world = (loans?: Record<string, unknown>) => {
        const root = `${scratch}/w${serial++}`, ledgerPath = resourceLedgerPath(root);
        mkdirSync(dirname(ledgerPath), { recursive: true });
        let now = new Date('2026-12-31T03:11:00Z');
        const tags: Record<string, string[]> = { own: loans ? ['role:gate'] : ['role:gate', 'role:hand'], checks: ['role:gate'], hands: ['role:hand'] };
        for (const [host, addTags] of Object.entries(tags)) {
          const w = writeHost({ op: 'add', host, by, reason: ctx.scenarioId, addTags, health: 'ready' }, { now, schema, ledgerPath });
          check(w.result === 'applied', `setup ${host}: ${w.why}`);
        }
        if (loans) writeHost({ op: 'tag', host: 'own', by, reason: 'the record of 12:16', poolLoans: loans }, { now, schema, ledgerPath });
        const row = () => hostRowOf(foldWorld(readResourceLedger(ledgerPath), now).actors, 'own')!;
        const facts = (perCore: number | null, readAt: Date): HostFact[] => Object.keys(tags).map(host => {
          const r = hostRowOf(foldWorld(readResourceLedger(ledgerPath), now).actors, host)!;
          return { host, tags: r.tags, roles: r.roles ?? r.tags.filter(t => t.startsWith('role:')).map(t => t.slice(5)), guardian: r.guardian, registryHealth: r.health, state: r.state,
            load1: host === 'own' ? perCore === null ? null : perCore * CORES : 2, loadAt: readAt.toISOString(), ncpu: CORES, paid: host !== 'own', preemptible: host !== 'own', paidApproved: true,
            hq: false, health: 'healthy', priority: 1, note: null, source: 'ledger' } as HostFact;
        });
        return {
          has: () => row().tags.includes('role:hand'),
          at: () => now,
          facts,
          /** One look of the guardian; `readAt` = the time of the reading when the machine sent nothing new. */
          async look(perCore: number | null, minutes = STEP_MIN, readAt?: Date): Promise<boolean> {
            now = new Date(now.getTime() + minutes * 60_000);
            await reconcileStep(root, { now, schema, facts: () => ({ retired: [], active: facts(perCore, readAt ?? now) }), escalate: () => true,
              census: async () => ({ instances: [], measured: [], unavailable: [] }), write: w => writeHost(w, { now, schema, ledgerPath }) });
            return row().tags.includes('role:hand');
          },
        };
      };

      // 1. Today's course from 12:16: the role never leaves, for the whole seven hours.
      const today = world();
      check(await today.look(1.47), 'one reading of 1.47 took the role');
      // Busy at this moment: the placer sends nothing there, although the role stands.
      const place = (perCore: number): readonly string[] => {
        const at = today.at().toISOString();
        const readiness = { verdict: 'ready' as const, at, failed: [], repoLagH: 0, passed: ['base', 'work_tree', 'git_identity', 'impl_role', 'worker_identity', 'data_disk', 'repo_fresh', 'relay_status', 'pty_spawn'] };
        const seen = today.facts(perCore, today.at()).filter(f => f.host !== 'checks').map(f => ({ ...f, memAvailGb: 256, diskFreeMb: 65536, readiness, capability: healMeasurements(readiness, null) }));
        return gatePlacement(today.at().getTime(), { event() {} }, scratch, { slots: null, facts: seen })(
          { purpose: 'ta-launch', kind: 'fleet-batch', action: 'fleet-goal', candidates: seen.map(f => ({ host: f.host })) });
      };
      const busy = place(1.47), calm = place(0.5);
      ctx.recorder.event('placement', { busy, calm });
      check(!busy.includes('own') && busy.includes('hands'), `a busy machine got work: ${busy}`);
      check(calm.includes('own'), `a calm machine got no work: ${calm}`);
      for (let i = 0; i < 7 * 12; i++) check(await today.look(AFTERWARDS[(i + ctx.seed) % AFTERWARDS.length]!), `the role was lost ${i * STEP_MIN} min later`);

      // 2. A machine that lost it at 12:16 by the old rule, with the same course afterwards: back within the hour, not after seven.
      const lost = world({ 'role:hand': { removedAt: '2026-12-31T03:11:00.000Z', removedLoad: 1.47, waitMin: 20, reason: 'overlap at load 1.47; kept gate' } });
      let away = 0;
      while (!(await lost.look(AFTERWARDS[(away / STEP_MIN + ctx.seed) % AFTERWARDS.length]!))) { away += STEP_MIN; check(away <= 60, 'the role was still away after an hour'); }
      check(away >= 10, `the role came back at once, after ${away} min`);

      // 3. Real, lasting overload still splits the two roles, but only after 20 minutes of high readings.
      const heavy = world();
      for (const min of [0, 5, 10, 15]) check(await heavy.look(1.6), `overload took the role after ${min} min`);
      check(!(await heavy.look(1.6)), 'twenty minutes of overload did not split the roles');
      // It stays split while the overload goes on, and ends at the latest after an hour once the load is under the line.
      for (let i = 0; i < 13; i++) check(!(await heavy.look(1.6)), 'the role came back into the overload');
      check(await heavy.look(1.2), 'the role was not back with the first reading under the line after an hour');

      // 4. What proves no lasting overload: a hole in the readings, no reading, one reading looked at again and again.
      const hole = world();
      check(await hole.look(1.6) && await hole.look(1.6, 45), 'two high readings with a hole of 45 min took the role');
      const mixed = world();
      for (const load of [1.6, 1.6, 1.6, null, 1.6, 1.6, 1.2, 1.6, 1.6, 1.6]) check(await mixed.look(load), 'an interrupted overload took the role');
      const stale = world(), only = new Date('2026-12-31T03:16:00Z');
      for (let i = 0; i < 8; i++) check(await stale.look(1.6, STEP_MIN, only), 'one reading looked at eight times took the role');

      ctx.recorder.event('role-one-reading', { seed: ctx.seed, awayMin: away });
      return { ok: true };
    } catch (e) { return simWorldFailure(String(e)); }
    finally { rmSync(scratch, { recursive: true, force: true }); }
  },
}];
