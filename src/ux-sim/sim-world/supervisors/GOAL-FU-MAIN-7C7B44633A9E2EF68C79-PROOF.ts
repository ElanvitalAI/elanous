// 칸: FU-MAIN-7C7B44633A9E2EF68C79 · SCENE-AUTHOR-4F9E90818841C3B06887119C
// GOAL-FU-MAIN-7C7B44633A9E2EF68C79-PROOF — prove pending-supply refusal escalation guard at the real entry point.
import { deepStrictEqual, equal, match, ok } from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { planRefusalEscalation } from '../../../kit/capacity-door/live.js';
import { decideCapacity, type CapRow, type RequestRow } from '../../../kit/gate-desk/capacity.js';
import { activeRefusals, capacityLedgerPath, loadCapacityPolicy, readCapRows } from '../../../kit/gate-desk/live.js';
import { wakeSpotWorkers } from '../../../kit/gate-desk/spot-wake.js';
import { loadIncidentPolicy, raise, readIncidents } from '../../../kit/incident/index.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers } from '../../../loops/trigger-registry.js';
import { runSpotNode } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const now = new Date('2026-12-16T03:16:00Z');
const graph = 'guardian-spot-workers';
const tag = 'capability:userns';

function pair(i: number, policy: ReturnType<typeof loadCapacityPolicy>, requiredHostTag = tag): CapRow[] {
  const at = new Date(+now + i * 60000).toISOString();
  const req: RequestRow = {
    v: 1, type: 'request', at, id: 'req-' + i, kind: 'scale-up', lane: 'test-run',
    requiredHostTag, slots: 3, by: 'GATE-DESK', why: 'queue', ttlMin: 30, expiresAt: new Date(+now + 600000).toISOString(),
    reason: { queued: 58, oldestAgeMin: 104, room: 0, running: 0, estMin: 3, targetMin: 10, needSlots: 3 },
  };
  const answer = decideCapacity(
    { rows: [req], nowMs: Date.parse(at), policy, candidates: [], failures: [], leases: [],
      planCapSlots: 27, spend: { estKrw: 0, capKrw: 4200000, usdKrw: 1400 } },
    { requestLease: () => { throw Error('No candidates'); }, releaseLease() {}, card: () => 'unexpected' },
  ).responses[0]!;
  equal(answer.refusalClass, 'catalog-empty');
  return [req, answer];
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-7C7B44633A9E2EF68C79-PROOF',
  title: 'Prove FU-MAIN-7C7B44633A9E2EF68C79 pending-supply refusal escalation guard and disabling mutation',
  async run(ctx) {
    const policy = loadCapacityPolicy();
    const pendingRoot = mkdtempSync(join(ctx.universeRoot, 'pending-supply-'));
    try {
      for (const fail of [false, true]) {
        const root = mkdtempSync(join(pendingRoot, fail ? 'fail-' : 'ok-'));
        const ledger = capacityLedgerPath(root);
        const write = (path: string, rows: unknown[]) => {
          mkdirSync(dirname(path), { recursive: true });
          writeFileSync(path, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
        };
        const rows = [...pair(-1, policy), ...pair(0, policy)];
        write(ledger, rows);
        const deskRows = () => readCapRows(ledger);
        const notices: string[] = [];
        const io = { stateRoot: root, policy: loadIncidentPolicy().policy! };
        const world = spotWorld(root, {
          now,
          deskRows,
          quotaAvailable: () => fail ? 0 : 100,
          askOp(key, detail) {
            const result = raise(io, { key, owner: 'OP', by: 'GUARDIAN', detail }, now);
            ok(result.outcome !== 'refused', result.error);
            notices.push(...result.notices.filter(n => n.to === 'GUARDIAN').map(n => n.key));
          },
        });
        const db = openTriggerRegistry(root);
        try {
          world.setPressure(false);
          registerTrigger(db, readTriggerDecl(join(repo, 'graphs/triggers/guardian-spot-workers.yaml'), repo), { now, packageRoot: repo });
          await tickTriggers(db, {
            vars: { stateRoot: root, seatState: join(root, 'seat') },
            now: () => new Date(+now - 60000),
            scheduleAction: async () => {},
            postCard: async () => 'sim',
            runGraph: async (_, __, runId) => ({ status: 'done', runId }),
          });
          const last = rows.at(-1)!;
          ok(last.type === 'response');
          ok(wakeSpotWorkers(root, [{ ...last, noCandidateNeed: undefined }], now));
          const paths: string[][] = [];
          await tickTriggers(db, {
            vars: { stateRoot: root, seatState: join(root, 'seat') },
            now: () => now,
            scheduleAction: async () => {},
            postCard: async () => 'sim',
            runGraph: async (decl, _, runId) => {
              equal(decl.graphId, graph);
              paths.push(await world.walk(graph));
              return { status: 'done', runId };
            },
          });
          deepStrictEqual(paths.map(p => p.slice(0, 3)), [['facts', 'guard', 'launch']]);
          const report = () => JSON.parse(readFileSync(join(world.root, 'spot-workers/last.json'), 'utf8')).escalations;

          if (!fail) {
            // Re-grounding #55350: launch report precedes onboarding; pending supply must not escalate as supply-failed.
            deepStrictEqual(report(), []);
            deepStrictEqual(readIncidents(io), []);

            // Disabling mutation: without the pending-worker filter in nodeReport, planRefusalEscalation emits supply-failed.
            const facts = JSON.parse(readFileSync(join(world.root, 'spot-workers/facts.json'), 'utf8')) as { refusalIds?: string[] };
            const streaks = activeRefusals(deskRows(), +now).filter(s => (facts.refusalIds ?? []).includes(s.requestId));
            const mutant = planRefusalEscalation(streaks, new Set<string>(), +now, []);
            if (mutant.length !== 1 || mutant[0]?.verdict !== 'supply-failed') {
              return simWorldFailure('disabling pending filter did not restore supply-failed regression', JSON.stringify(mutant));
            }
            ctx.recorder.event('fu-main-7c7b44633a9e2ef68c79.mutant', { engine: ctx.engine, mutant });

            await runSpotNode('report', world.deps(), ['report']);
            equal(report()[0]?.verdict, 'supplied');
            deepStrictEqual(readIncidents(io).map(c => c.owner), []);
          } else {
            equal(report()[0]?.verdict, 'supply-failed');
            ok(world.events().some(e => e.kind === 'offer-skip' && String(e.why).includes('quota')));
            write(ledger, Array.from({ length: 6 }, (_, i) => pair(i - 5, policy)).flat());
            world.tick(1);
            await world.walk(graph);
            equal(notices.length, 1, JSON.stringify(notices));
            match(notices[0]!, /capacity-refusal-supply-failed:capability:userns:/);
            deepStrictEqual(readIncidents(io).map(c => c.owner), ['GUARDIAN']);
            equal(readIncidents(io)[0]?.meta.coordinator, 'OP');
          }
          ctx.recorder.event('fu-main-7c7b44633a9e2ef68c79.proof', {
            engine: ctx.engine,
            fail,
            paths,
            escalations: report(),
            notices,
          });
        } finally {
          db.close();
          world.restoreEnv();
        }
      }
      ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: 2 });
      return { ok: true };
    } finally {
      rmSync(pendingRoot, { recursive: true, force: true });
    }
  },
}];
