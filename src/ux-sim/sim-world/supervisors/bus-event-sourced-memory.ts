// SIM-WORLD supervisors · BUS-EVENT-SOURCED-MEMORY (0.4.6 P0):
// Verifies YAML-defined bus->memory projection, byte-identical replay, bi-temporal valid_to
// invalidation with authority enforcement (arbitrary refs & unauthorized senders rejected),
// read/ack persistence («읽음» != «사라짐»), seat digest delta (new events + changed projections only),
// and the synthetic 3-decisions / 1-replacement / 2-commitments stream across seeds 1..5 x legacy/graph.
import { join, resolve } from 'node:path';
import { ackCursor, busAck, busPost, readAcks, readBus } from '../../../op-context-bus/bus.js';
import {
  isCardValidAt,
  loadBusMemoryProjectionPolicy,
  projectBusMemory,
} from '../../../op-context-bus/memory-projection.js';
import { buildSeatDigest } from '../../../op-context-bus/seat-turn.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const utcIso = (hour: number, mm: number): string => new Date(Date.UTC(2026, 11, 1, hour, mm, 0)).toISOString();

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-BUS-EVENT-SOURCED-MEMORY',
    title: 'BUS-EVENT-SOURCED-MEMORY: YAML projection rules, byte-identical replay, bi-temporal valid_to on authorized replacement, read!=disappear, seat digest delta, and synthetic 3 decisions + 1 replacement + 2 commitments',
    async run(ctx) {
      const policy = loadBusMemoryProjectionPolicy(REPO);
      const stateRoot = join(ctx.universeRoot, `bus-s${ctx.seed}`);
      const baseHour = 8 + ctx.seed;

      const postId = (res: ReturnType<typeof busPost>): string => (res.kind === 'posted' ? res.entry.id : res.id);

      // 1. Post 3 decisions + 2 commitments to the real op-context-bus ledger.
      const d1 = postId(busPost(stateRoot, { type: 'decision', from: 'OP', owner: 'TC', body: `s${ctx.seed} Decision 1 initial lane` }, { now: Date.parse(utcIso(baseHour, 0)) }));
      const d2 = postId(busPost(stateRoot, { type: 'decision', from: 'OP', owner: 'TC', body: `s${ctx.seed} Decision 2 kit boundary` }, { now: Date.parse(utcIso(baseHour, 5)) }));
      const d3 = postId(busPost(stateRoot, { type: 'decision', from: 'OP', owner: 'UX', body: `s${ctx.seed} Decision 3 compact view` }, { now: Date.parse(utcIso(baseHour, 10)) }));
      const c1 = postId(busPost(stateRoot, { type: 'commitment', from: 'OP', owner: 'TC', due: utcIso(baseHour + 6, 0), doneWhen: 'green receipt', body: `s${ctx.seed} Commitment 1 parity` }, { now: Date.parse(utcIso(baseHour, 15)) }));
      const c2 = postId(busPost(stateRoot, { type: 'commitment', from: 'OP', owner: 'UX', due: utcIso(baseHour + 7, 0), doneWhen: 'sim pass', body: `s${ctx.seed} Commitment 2 focus` }, { now: Date.parse(utcIso(baseHour, 20)) }));

      // Seat TC digests and acks Turn 1.
      const itemsTurn1 = readBus(stateRoot);
      const digest1 = buildSeatDigest(itemsTurn1, null, {
        seat: 'TC',
        now: Date.parse(utcIso(baseHour, 21)),
        projectionPolicy: policy,
      });
      if (!digest1.text || !digest1.ackTo || digest1.projectionDelta?.added.length !== 3) {
        return fail('turn1-digest', `seed ${ctx.seed}: unexpected turn1 digest added=${digest1.projectionDelta?.added.length}`);
      }
      busAck(stateRoot, digest1.ackTo, 'TC');

      // After ack, unchanged digest is empty while projection still retains all 5 active cards («읽음» != «사라짐»).
      const cursor1 = ackCursor(readAcks(stateRoot), 'TC');
      const quietDigest = buildSeatDigest(itemsTurn1, cursor1, {
        seat: 'TC',
        now: Date.parse(utcIso(baseHour, 22)),
        projectionPolicy: policy,
      });
      if (quietDigest.text !== null) {
        return fail('acked-not-quiet', `seed ${ctx.seed}: expected null digest after ack`);
      }

      // 2. Arbitrary ref & unauthorized override must NOT invalidate d1.
      busPost(stateRoot, { type: 'status', from: 'OP', owner: 'TC', refs: [`bus:${d1}`], body: 'Status citing d1' }, { now: Date.parse(utcIso(baseHour, 23)) });
      busPost(stateRoot, { type: 'decision', from: 'HAND-77', owner: 'TC', refs: [`supersedes:${d1}`], body: 'Unauthorized override' }, { now: Date.parse(utcIso(baseHour, 24)) });
      const preReplace = projectBusMemory(readBus(stateRoot), policy, { asOf: utcIso(baseHour, 25) });
      if (preReplace.invalidatedCards.length !== 0 || preReplace.rejectedInvalidations.length !== 1) {
        return fail('authority-guard', `seed ${ctx.seed}: invalidated=${preReplace.invalidatedCards.length} rejected=${preReplace.rejectedInvalidations.length}`);
      }

      // 3. Authorized replacement (1 replacement decision superseding d1).
      const d4 = postId(busPost(stateRoot, {
        type: 'decision',
        from: 'OP',
        owner: 'TC',
        refs: [`supersedes:${d1}`],
        body: `s${ctx.seed} Replacement 1 supersedes d1`,
      }, { now: Date.parse(utcIso(baseHour, 30)) }));

      const itemsTurn2 = readBus(stateRoot);
      const asOf = utcIso(baseHour, 35);
      // Filter to the canonical 6-event synthetic slice (3 decisions + 1 replacement + 2 commitments) for exact count check.
      const synthIds = new Set([d1, d2, d3, d4, c1, c2]);
      const synthSlice = itemsTurn2.filter((i) => synthIds.has(i.id));
      const projA = projectBusMemory(synthSlice, policy, { asOf });
      const projB = projectBusMemory([...synthSlice].reverse(), policy, { asOf });
      if (projA.canonicalJson !== projB.canonicalJson || projA.sha256 !== projB.sha256) {
        return fail('replay-not-identical', `seed ${ctx.seed}: sha mismatch ${projA.sha256} != ${projB.sha256}`);
      }
      if (projA.directiveCards.length !== 4 || projA.invalidatedCards.length !== 1 || projA.commitments.length !== 2) {
        return fail('synth-counts', `seed ${ctx.seed}: directives=${projA.directiveCards.length} invalidated=${projA.invalidatedCards.length} commitments=${projA.commitments.length}`);
      }
      const inv = projA.invalidatedCards[0]!;
      if (inv.eventId !== d1 || inv.validTo !== utcIso(baseHour, 30) || !isCardValidAt(inv, utcIso(baseHour, 15)) || isCardValidAt(inv, utcIso(baseHour, 30))) {
        return fail('bitemporal-valid-to', `seed ${ctx.seed}: bad valid_to on ${inv.eventId}: ${inv.validTo}`);
      }

      // 4. Turn 2 seat digest for TC carries ONLY changed projections (added d4 + invalidated d1), never unchanged d2/c1.
      const digest2 = buildSeatDigest(synthSlice, cursor1, {
        seat: 'TC',
        now: Date.parse(asOf),
        projectionPolicy: policy,
      });
      if (
        !digest2.text
        || JSON.stringify(digest2.projectionDelta?.added.map((c) => c.eventId)) !== JSON.stringify([d4])
        || JSON.stringify(digest2.projectionDelta?.invalidated.map((c) => c.eventId)) !== JSON.stringify([d1])
        || digest2.text.includes(`proj-${d2}`)
        || digest2.text.includes(`proj-${c1}`)
      ) {
        return fail('turn2-digest-delta', `seed ${ctx.seed}: unexpected turn2 digest delta=${JSON.stringify(digest2.projectionDelta)}`);
      }

      ctx.recorder.event('sup:bus-event-sourced-memory', {
        seed: ctx.seed,
        directives: projA.directiveCards.length,
        invalidated: projA.invalidatedCards.length,
        commitments: projA.commitments.length,
        rejectedInvalidations: preReplace.rejectedInvalidations.length,
        sha256: projA.sha256.slice(0, 12),
      });
      return { ok: true };
    },
  },
];
