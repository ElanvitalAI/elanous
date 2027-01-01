// Regression of the real owner decision using historical batch logs and card state.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decideOwner, existingRequest, HANDOFF_MARK, loadRepairOwnerPolicy, type RepairStage } from '../../../land-graph/review-reject-owner.js';
import type { SimWorldScenario } from '../types.js';
import { ownerScene, PRS } from './GOAL-REPAIR-PLACEMENT-NEEDS-PR-READ-PROOF.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OPEN-FINDINGS-CLOSED-REPAIR-NO-ROOM-NOT-COUNTED',
  title: 'Room handoffs preserve other refusals and recover from a missing marker',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), 'room-handoff-'));
    try {
      const policy = loadRepairOwnerPolicy();
      const pr = PRS.d;
      const prefix = `rro-${pr.number}-${pr.head.slice(0, 8)}-2026010100`;
      const log = (i: number, summary: string, mark = false) => {
        const batch = `${prefix}${String(i).padStart(2, '0')}00`;
        const dir = join(root, policy.launch.dir, batch);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'batch.log'), JSON.stringify({ envelopes: [{ state: 'refused', summary }] }) + '\n');
        if (mark) writeFileSync(join(dir, HANDOFF_MARK), '');
        return batch;
      };
      const facts = (card: RepairStage | null) => ({ repair: { pr: pr.number, head: pr.head, failAt: '2025-01-01T00:00:00Z', reasons: ['core'], info: pr },
        cells: [], cellStatus: {}, liveHolder: null, card, rounds: 1, gateOpen: true,
        request: existingRequest(root, policy, pr.number, pr.head, card) });
      for (let i = 0; i < policy.relaunch.maxRefusals - 1; i++) log(i, 'universe-mismatch');
      const room = log(policy.relaunch.maxRefusals - 1, 'waiting for room', true);
      const card = { s: 'handed', batch: room };
      const resumed = facts(card);
      const resumeDecision = decideOwner(resumed, policy, new Date('2027-01-01T00:00:00Z'));
      rmSync(join(root, policy.launch.dir, room, HANDOFF_MARK));
      const cardResume = facts(card);
      const cardResumeDecision = decideOwner(cardResume, policy, new Date('2027-01-01T00:00:00Z'));
      writeFileSync(join(root, policy.launch.dir, room, HANDOFF_MARK), '');
      log(policy.relaunch.maxRefusals, 'repair branch lease is held');
      const after = facts(card);
      const afterDecision = decideOwner(after, policy, new Date('2027-01-01T00:00:00Z'));
      rmSync(join(root, policy.launch.dir, room, HANDOFF_MARK));
      const cardOnly = facts(card);
      const cardDecision = decideOwner(cardOnly, policy, new Date('2027-01-01T00:00:00Z'));
      const damaged = facts({ s: 'handed', batch: 'missing' });
      const damagedDecision = decideOwner(damaged, policy, new Date('2027-01-01T00:00:00Z'));
      const placement = await ownerScene(join(root, 'placement'));
      const expected = placement.expected as Record<string, Record<string, unknown>>;
      const observedPlacement = placement.observed as Record<string, Record<string, unknown>>;
      const placementOk = Object.keys(expected).every(t => Object.keys(expected[t]!).every(k =>
        JSON.stringify(observedPlacement[t]?.[k]) === JSON.stringify(expected[t]![k])));
      const observed = { resumed: resumed.request?.reopened, prior: resumed.request?.refusedTries, resume: resumeDecision.kind,
        cardResume: cardResumeDecision.kind, total: after.request?.refusedTries, handoff: afterDecision.kind, cardReopened: cardOnly.request?.reopened,
        cardHandoff: cardDecision.kind, damaged: damagedDecision.kind, damagedWhy: damagedDecision.why, placementOk };
      ctx.recorder.event('land.room-handoff-regression', { observed });
      const ok = observed.resumed === true && observed.prior === policy.relaunch.maxRefusals - 1 && observed.resume === 'assign'
        && observed.cardResume === 'assign' && observed.total === policy.relaunch.maxRefusals && observed.handoff === 'handoff' && observed.cardReopened === true
        && observed.cardHandoff === 'handoff' && observed.damaged === 'assigned' && observed.damagedWhy.includes('already handed') && placementOk;
      return ok ? { ok: true } : { ok: false, reason: 'owner regression', diff: JSON.stringify(observed) };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
