// GOAL-POST-LAND-CORE-49542-PROOF — Prove all four review findings for PR #49542 are resolved
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { reconcileStep, verifyStep } from '../../../../graphs/loop-agents/guardian/nodes/host-reconcile.js';
import type { HostPoolReport } from '../../../guardian/host-pools.js';
import { resetResourceFactsCache, resourceFacts } from '../../../kit/resource-facts/facts.js';
import { loadHostTagSchema, resetHostTagSchemaCache } from '../../../kit/resource-facts/host-tags.js';
import { hostsByTag } from '../../../kit/resource-facts/route.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { hostRowOf, writeHost } from '../../../resource-ledger/host-registry.js';
import { readResourceLedger, recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { WorldActorEvent } from '../../../resource-ledger/world-ledger-events.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function withStateDir<T>(stateDir: string, fn: () => Promise<T>): Promise<T> {
  const prevDir = process.env.ELANOUS_STATE_DIR;
  const prevSource = process.env.ELANOUS_STATE_DIR_SOURCE;
  const prevPolicy = process.env.RESOURCE_FACTS_POLICY;
  const prevLedger = process.env.RESOURCE_FACTS_LEDGER;
  process.env.ELANOUS_STATE_DIR = stateDir;
  process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
  delete process.env.RESOURCE_FACTS_POLICY;
  delete process.env.RESOURCE_FACTS_LEDGER;
  resetResourceFactsCache();
  resetHostTagSchemaCache();
  return fn().finally(() => {
    if (prevDir === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = prevDir;
    if (prevSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE;
    else process.env.ELANOUS_STATE_DIR_SOURCE = prevSource;
    if (prevPolicy === undefined) delete process.env.RESOURCE_FACTS_POLICY;
    else process.env.RESOURCE_FACTS_POLICY = prevPolicy;
    if (prevLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER;
    else process.env.RESOURCE_FACTS_LEDGER = prevLedger;
    resetResourceFactsCache();
    resetHostTagSchemaCache();
  });
}

function seedLegacyHosts(stateDir: string, now: Date, hosts: readonly { host: string; roles: string[]; load1: number; ncpu: number }[]): void {
  const ledgerPath = resourceLedgerPath(stateDir);
  const policyPath = join(stateDir, 'resource-facts', 'policy.json');
  mkdirSync(dirname(ledgerPath), { recursive: true });
  mkdirSync(dirname(policyPath), { recursive: true });
  writeFileSync(policyPath, JSON.stringify({ hosts: {} }));
  const at = now.toISOString();
  const events: WorldActorEvent[] = hosts.map((h, i) => ({
    event: 'world-actor',
    at,
    by: 'GUARDIAN',
    actor: {
      id: `host:${h.host}`,
      kind: 'host',
      mode: 'owner',
      registered: true,
      owner: 'GUARDIAN',
      host: h.host,
      meta: {
        roles: h.roles,
        health: 'healthy',
        registryState: 'active',
        registryHealth: 'ready',
        priority: i + 1,
        ncpu: h.ncpu,
        load1: h.load1,
        factsAt: at,
      },
    },
  }));
  recordWorldEvents(events, ledgerPath);
}

const CENSUS_OK = async () => ({ instances: [], measured: ['aws', 'gcp', 'azure', 'runpod'], unavailable: [] });

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-POST-LAND-CORE-49542-PROOF',
    title: 'Prove all four review findings for PR #49542 are resolved',
    async run(ctx) {
      const scratch = mkdtempSync('/tmp/goal-post-land-core-49542-');
      try {
        const schema = loadHostTagSchema();
        const now1 = new Date('2026-12-22T03:00:00Z');
        const now2 = new Date('2026-12-22T03:00:10Z');
        const failures: string[] = [];
        const check = (part: string, label: string, observed: unknown, expected: unknown) => {
          if (!isDeepStrictEqual(observed, expected)) {
            failures.push(`${part} ${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
          }
        };

        let serial = 0;
        const runTagTick = async (
          hosts: readonly { host: string; tags: string[]; load1: number | null }[],
          rejectTagWrite = false,
        ) => {
          const root = join(scratch, `s${ctx.seed}-${serial++}`);
          const ledgerPath = resourceLedgerPath(root);
          mkdirSync(dirname(ledgerPath), { recursive: true });
          for (const h of hosts) {
            // A server the guardian adds starts as «onboarding»; only a ready one may be moved between pools, so it is added ready here.
            writeHost({ op: 'add', host: h.host, health: 'ready', by: 'GUARDIAN', reason: ctx.scenarioId, addTags: h.tags }, { ledgerPath, schema, now: now1 });
          }
          const tagsOf = (host: string) => [...(hostRowOf(foldWorld(readResourceLedger(ledgerPath), now1).actors, host)?.tags ?? [])].sort();
          const facts = (): { active: HostFact[]; retired: HostFact[] } => ({
            retired: [],
            active: hosts.map(h => ({
              host: h.host, roles: [], health: 'healthy', source: 'ledger', paid: false, paidApproved: false,
              hq: false, priority: 1, note: null, ncpu: 8, load1: h.load1, tags: tagsOf(h.host),
              state: 'active', registryHealth: 'ready',
            } as HostFact)),
          });
          const rec = await reconcileStep(root, {
            schema, now: now1, facts, census: CENSUS_OK, escalate: () => true,
            write: w => rejectTagWrite && w.op === 'tag'
              ? { result: 'refused', why: 'fixture refuses pool tag', events: [], before: null, after: null }
              : writeHost(w, { now: now1, ledgerPath, schema }),
          });
          const ver = verifyStep(root, now1.getTime() - 1);
          const pool = JSON.parse(readFileSync(join(root, 'host-registry', 'reconcile', 'pools.json'), 'utf8')) as HostPoolReport;
          return {
            reconcile: rec.outcome,
            verify: ver.outcome,
            pools: pool.pools,
            moves: pool.moves.map(m => `${m.kind}:${m.host}`),
            results: pool.results.map(r => `${r.host}:${r.result}`),
            tags: Object.fromEntries(hosts.map(h => [h.host, tagsOf(h.host)])),
          };
        };

        // C1.1 & U1: real reconcileStep with isolated ledger + mocked boundaries confirms persisted tags & pools.json
        const g = `gate-s${ctx.seed}`;
        const h1 = `hand-a-s${ctx.seed}`;
        const h2 = `hand-b-s${ctx.seed}`;
        const c1 = await runTagTick([
          { host: g, tags: ['role:gate'], load1: 15 },
          { host: h1, tags: ['role:hand'], load1: 1 },
          { host: h2, tags: ['role:hand'], load1: 4 },
        ]);
        check('C1.1', 'reconcileStep persists tags and pools.json', c1, {
          reconcile: 'ok',
          verify: 'ok',
          pools: { gate: [g, h1], implementation: [h2] },
          moves: [`borrow:${h1}`],
          results: [`${h1}:applied`],
          tags: { [g]: ['role:gate'], [h1]: ['role:gate'], [h2]: ['role:hand'] },
        });

        // C1.2 & U1: legacy route-derived roles loaded via real facts path; consumer selection & tick 2 reflect destination
        const legacyRoot = join(scratch, `legacy-s${ctx.seed}`);
        const c2 = await withStateDir(legacyRoot, async () => {
          seedLegacyHosts(legacyRoot, now1, [
            { host: g, roles: ['gate'], load1: 15, ncpu: 8 },
            { host: h1, roles: ['hand'], load1: 1, ncpu: 8 },
            { host: h2, roles: ['hand'], load1: 4, ncpu: 8 },
          ]);
          const rec1 = await reconcileStep(legacyRoot, { schema, now: now1, census: CENSUS_OK, escalate: () => true });
          const ver1 = verifyStep(legacyRoot, now1.getTime() - 1);
          resetResourceFactsCache();
          const factsAfter = resourceFacts({ fresh: true, now: now2 });
          const gateSelected = hostsByTag('role:gate', { facts: factsAfter });
          const handSelected = hostsByTag('role:hand', { facts: factsAfter });
          const rec2 = await reconcileStep(legacyRoot, { schema, now: now2, census: CENSUS_OK, escalate: () => true });
          const pool2 = JSON.parse(readFileSync(join(legacyRoot, 'host-registry', 'reconcile', 'pools.json'), 'utf8')) as HostPoolReport;
          return {
            rec1: rec1.outcome,
            ver1: ver1.outcome,
            gateSelected,
            handSelected,
            rec2: rec2.outcome,
            tick2Moves: pool2.moves.map(m => `${m.kind}:${m.host}`),
          };
        });
        check('C1.2', 'legacy roles move via real facts + consumer selection + tick2', c2, {
          rec1: 'ok',
          ver1: 'ok',
          gateSelected: [g, h1],
          handSelected: [h2],
          rec2: 'ok',
          tick2Moves: [],
        });

        // C1.3 & U1: only pool-move write rejected -> verifyStep checks pools.json and preserves failure
        const c3 = await runTagTick([
          { host: g, tags: ['role:gate'], load1: 15 },
          { host: h1, tags: ['role:hand'], load1: 1 },
          { host: h2, tags: ['role:hand'], load1: 4 },
        ], true);
        check('C1.3', 'pool write refusal preserved by verifyStep', [c3.reconcile, c3.verify, c3.results, c3.tags[h1]], [
          'fail', 'fail', [`${h1}:refused`], ['role:hand'],
        ]);

        // C1.4 & U1: donor min_hosts: 1 counts overloaded (15) or unmeasured (null) remaining member
        for (const remLoad of [15, null] as const) {
          const c4 = await runTagTick([
            { host: g, tags: ['role:gate'], load1: 15 },
            { host: h1, tags: ['role:hand'], load1: 1 },
            { host: h2, tags: ['role:hand'], load1: remLoad },
          ]);
          check('C1.4', `min_hosts=1 donor with remaining load=${remLoad}`, [c4.reconcile, c4.verify, c4.moves, c4.tags[h1], c4.tags[h2]], [
            'ok', 'ok', [`borrow:${h1}`], ['role:gate'], ['role:hand'],
          ]);
        }

        // E1.1: calm overlap host under load_max stays in both pools
        const dual = `dual-s${ctx.seed}`;
        const e1Calm = await runTagTick([{ host: dual, tags: ['role:gate', 'role:hand'], load1: 2 }]);
        check('E1.1', 'calm overlap stays unchanged', [e1Calm.reconcile, e1Calm.moves, e1Calm.tags[dual]], [
          'ok', [], ['role:gate', 'role:hand'],
        ]);

        // E1.2: single-member donor pool at min_hosts=1 cannot lend
        const e1Min = await runTagTick([
          { host: g, tags: ['role:gate'], load1: 15 },
          { host: h1, tags: ['role:hand'], load1: 1 },
        ]);
        check('E1.2', 'single-member donor pool blocks borrow', [e1Min.reconcile, e1Min.moves, e1Min.tags[h1]], [
          'ok', [], ['role:hand'],
        ]);

        ctx.recorder.event('goal-post-land-core-49542-proof', { seed: ctx.seed, failures });
        return failures.length ? simWorldFailure(failures.join('\u2028'), failures.join('\u2028')) : { ok: true };
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    },
  },
];
