// CORE-FINDINGS-KIT-STAGE-SLOTS — adopted unfinished batches still occupy the stage,
// fleet-impl cooldown holds across ticks, and every explicit wait fires before a proactive candidate.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { admittedWorkers } from '../fleet/admitted-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { conductorTestDir } from '../../../kit/fleet-conductor/conductor-test-dir.js';
import { loadFleetConductorPolicy, nodePlace, readLedger, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { parseStageSlotsPolicy, planStageCap, type StageSignal } from '../../../kit/stage-slots/index.js';
import { queueSignals } from '../../../kit/stage-slots/queues.js';
import { prioritizeWaits, type ReviewWait } from '../../../kit/review-loop/waits.js';

const MIN = 60_000;
function readPolicyFile(path: string): unknown {
  try {
    const doc = parse(readFileSync(path, 'utf8'));
    if (!doc || typeof doc !== 'object') return 'could not read';
    return doc;
  } catch { return 'could not read'; }
}
function readPolicy(): unknown {
  try {
    const doc = parse(readFileSync(new URL('../../../../graphs/policies/stage-slots.yaml', import.meta.url), 'utf8'));
    if (!doc || typeof doc !== 'object') return null;
    return doc;
  } catch { return null; }
}
const HEAD = 'aaaaaaaaaaaa';
const OTHER = 'bbbbbbbbbbbb';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CORE-FINDINGS-KIT-STAGE-SLOTS',
    title: 'Adopted unfinished batches still occupy the stage, and explicit waits fire before proactive ones',
    async run(ctx) {
      const errors: string[] = [];
      const check = (name: string, expected: unknown, observed: unknown) => {
        if (JSON.stringify(expected) !== JSON.stringify(observed)) {
          errors.push(`${name}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
        }
      };

      // C1 — placement counts an adopted batch that has not ended, so a free host is not blocked by a false full stage.
      {
        const dir = conductorTestDir(`stage-slots-${ctx.seed}-`);
        const policy = loadFleetConductorPolicy();
        const goal = (id: string) => ({
          id, version: 'v', kind: 'implement', world: 'ops', priority: 'P1', title: 't', done: 'd',
          route: 'goal', why: '', status: 'verified', attempts: 0, at: '2026-12-18T00:00:00Z', triedHosts: [], goal: 'test',
        });
        const batch = (id: string, goals: string[], adopted: { at: string; endedAt?: string }) => ({
          id, host: 'busy', state: 'placed', goals, at: '2026-12-18T11:00:00Z', adopted,
        });
        const launched: string[] = [];
        const ports = {
          hosts: admittedWorkers(['free']),
          batchHost: () => ({ hostname: 'free', cpus: 8, load1: 0, totalRamMb: 32768, freeRamMb: 30000 }),
          accountPin: () => ({ account: null, why: 'scene' }),
          launch: (host: string) => { launched.push(host); return { ok: true, detail: 'ok' }; },
          implementationCap: () => ({ cap: 2, limit: 'host-room', why: 'scene cap 2' }),
        } as unknown as ConductorPorts;
        const place = (name: string, adopted: { at: string; endedAt?: string }) => {
          writeFileSync(join(dir, 'ledger.json'), JSON.stringify({
            goals: { 'G-new': goal('G-new') }, pregates: {},
            batches: { held: batch('held', ['held-1', 'held-2'], adopted) },
          }));
          launched.length = 0;
          const d: ConductorDeps = { dir, ports, policy, now: new Date('2026-12-18T12:00:00Z'), runId: `scene-${ctx.seed}-${name}` };
          let out: ReturnType<typeof nodePlace>;
          try { out = nodePlace(d); }
          catch (error) { errors.push(`place ${name} failed and the other case still runs: ${error instanceof Error ? error.message : String(error)}`); return [null, 0, 'failed']; }
          const placed = Object.values(readLedger(d).batches).filter(b => b.state === 'placed' && b.host === 'free');
          return [launched[0] ?? null, placed.length, out.outcome];
        };
        const together = [place('open', { at: '2026-12-18T11:30:00Z' }), place('ended', { at: '2026-12-18T11:30:00Z', endedAt: '2026-12-18T11:40:00Z' })];
        check('two placements on one ledger keep the open batch full and the ended batch free', [[null, 0, 'none'], ['free', 1, 'placed']], together);
        check('FAIL-STRUCT-BD4828B3ACF1E576F60D-99: adopted unfinished batch still fills the stage, so a free host is not placed when the cap is full', [null, 0, 'none'], together[0]);
        check('c1 ended adopted batch leaves the stage', ['free', 1, 'placed'], together[1]);
        const stale = place('stale', { at: '2026-12-18T10:00:00Z' });
        check('an earlier adoption without endedAt is still this stage, not a finished one', [null, 0, 'none'], stale);

        const root = join(ctx.universeRoot, `ledger-${ctx.seed}`);
        const agents = join(root, 'loop-agents');
        mkdirSync(join(agents, 'fleet-conductor'), { recursive: true });
        writeFileSync(join(agents, 'fleet-conductor', 'ledger.json'), JSON.stringify({
          goals: {},
          batches: {
            open: { state: 'placed', goals: ['a', 'b'], adopted: { at: '2026-12-18T11:30:00Z' } },
            ended: { state: 'placed', goals: ['c'], adopted: { endedAt: '2026-12-18T11:40:00Z' } },
          },
        }));
        const missing = readPolicyFile(join(ctx.universeRoot, 'no-such-stage-slots.yaml'));
        check('a missing policy is could not read, not an empty pass', 'could not read', missing);
        const slotsDoc = readPolicy();
        if (!slotsDoc) return simWorldFailure('could not read stage-slots policy', 'policy unread');
        const slots = parseStageSlotsPolicy(slotsDoc);
        const signals = queueSignals(root, Date.parse('2026-12-18T12:00:00Z'), slots, null);
        const fleetRow = signals.find(s => s.stage === 'fleet-impl');
        if (!fleetRow) return simWorldFailure('could not read fleet queue signal', 'fleet signal unread');
        check('FAIL-STRUCT-BD4828B3ACF1E576F60D-99: queue signal counts adopted unfinished goals and drops ended ones', 2, fleetRow.running);
        writeFileSync(join(agents, 'fleet-conductor', 'ledger.json'), '{');
        let unread = '';
        try { queueSignals(root, Date.parse('2026-12-18T12:00:00Z'), slots, null); }
        catch (error) { unread = error instanceof Error ? error.message : String(error); }
        check('a broken fleet ledger is could not read, not zero running', true, unread.startsWith('could not read fleet ledger'));
      }

      // fleet-impl cooldown_min is 20 in the shipped policy. The first tick sets the cap; a later tick holds it until 20 minutes pass.
      {
        const slotsDoc = readPolicy();
        if (!slotsDoc) return simWorldFailure('could not read stage-slots policy', 'policy unread');
        const fleet = parseStageSlotsPolicy(slotsDoc).stages['fleet-impl'];
        if (!fleet) return simWorldFailure('fleet-impl stage missing from the shipped policy', 'fleet-impl unread');
        check('FAIL-STRUCT-BD4828B3ACF1E576F60D-99: stage-slots.yaml fleet-impl cooldown_min is 20', 20, fleet.cooldownMin);
        const now = Date.parse('2026-12-18T12:00:00Z');
        const row = (at: number, waiting: number): StageSignal => ({ at, stage: 'fleet-impl', waiting, running: 5, cap: 8, done: 0, refused: {} });
        const first = planStageCap({
          now, stage: 'fleet-impl', policy: fleet, signals: [row(now, 3)],
          current: null, lastChangeAt: null, laneRoom: 20, ghShareLeft: null,
        });
        const held = planStageCap({
          now: now + 5 * MIN, stage: 'fleet-impl', policy: fleet, signals: [row(now + 5 * MIN, 4)],
          current: first.cap, lastChangeAt: now, laneRoom: 20, ghShareLeft: null,
        });
        const moved = planStageCap({
          now: now + 20 * MIN, stage: 'fleet-impl', policy: fleet, signals: [row(now + 20 * MIN, 4)],
          current: first.cap, lastChangeAt: now, laneRoom: 20, ghShareLeft: null,
        });
        check('FAIL-STRUCT-BD4828B3ACF1E576F60D-99: planStageCap holds fleet-impl demand inside cooldown_min 20 and resizes after it', [8, undefined, 8, 'cooldown', 9, undefined], [
          first.cap, first.blocked, held.cap, held.blocked, moved.cap, moved.blocked,
        ]);
      }

      // C2 — an ordinary explicit wait fires before a proactive P0 candidate.
      {
        const explicit: ReviewWait = { pr: 11, head: OTHER, since: '2026-12-18T11:00:00Z' };
        const proactiveP0: ReviewWait = { pr: 7, head: HEAD, since: '2026-12-18T10:00:00Z', proactive: true };
        const order = prioritizeWaits([proactiveP0, explicit], {
          p0: new Set([7]), trainAsked: new Set(), mustToday: new Set(),
        }).map(w => w.pr);
        check('c2 explicit wait precedes proactive P0', [11, 7], order);
      }

      ctx.recorder.event('core-findings.kit-stage-slots', { seed: ctx.seed, ok: errors.length === 0 });
      return errors.length ? simWorldFailure(errors.join('\n'), errors[0]!) : { ok: true };
    },
  },
];
