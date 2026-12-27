// COS-STAGE-STARVATION-IS-BREACH — Stage starvation with zero waiting triggers balance breach and one OP cause card
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendRow, readRows, type OpMail } from '../../../kit/op-phase/live.js';
import { livePipelineBoard, stageCapacityStep } from '../../../kit/pipeline/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const NOW = Date.parse('2026-12-13T08:00:00.000Z');
const MIN = 60_000;
const iso = (m: number) => new Date(NOW + m * MIN).toISOString();

function seedUniverse(
  root: string,
  rates: Partial<Record<'GATE-DESK' | 'REVIEW-LOOP' | 'TRAIN-MANAGER' | 'JUDGE-BUTLER', number>>,
): void {
  mkdirSync(join(root, 'loop-agents', 'guardian'), { recursive: true });
  writeFileSync(
    join(root, 'loop-agents', 'guardian', 'stage-slots.json'),
    JSON.stringify({ at: iso(0), stages: { test: { cap: 4 }, review: { cap: 8 }, land: { cap: 16 } } }),
  );
  appendRow(root, {
    v: 1,
    id: 'desired-sim',
    type: 'desired',
    at: iso(-60),
    by: 'OP',
    why: 'sim targets',
    phase: 'NORMAL',
    targets: { landsPerHour: 50, greensPerHour: 10 },
    budgets: {},
    until: null,
    expiresAt: null,
    knobs: {},
    decision: 'approved',
  });
  for (const actor of ['GATE-DESK', 'REVIEW-LOOP', 'TRAIN-MANAGER', 'JUDGE-BUTLER'] as const) {
    const rate = rates[actor];
    appendRow(root, {
      v: 1,
      id: `cap-${actor}`,
      type: 'capacity',
      at: iso(-2),
      by: actor,
      why: 'sim',
      actor,
      phase: 'NORMAL',
      fields: { queue: 0, running: 0, executed: 5, failed: 0, ceiling: 8, ...(rate !== undefined ? { rate_per_h: rate } : {}) },
      knobs: {},
    });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'COS-STAGE-STARVATION-IS-BREACH',
    title: 'Stage starvation with zero waiting triggers balance breach and one OP cause card',
    async run(ctx) {
      const failures: string[] = [];

      // C1: all stages queue=0, land=4/h vs target 50/h, pregate=2/h (most under-supplied)
      const starvedRoot = join(ctx.universeRoot, 'starved');
      seedUniverse(starvedRoot, { 'GATE-DESK': 2, 'REVIEW-LOOP': 12, 'TRAIN-MANAGER': 4, 'JUDGE-BUTLER': 8 });
      const starvedBoard = livePipelineBoard(starvedRoot, NOW);
      const starvedMails: OpMail[] = [];
      const mail = (m: OpMail): number => { starvedMails.push(m); return starvedMails.length; };
      stageCapacityStep(starvedRoot, new Date(NOW), { mail });
      stageCapacityStep(starvedRoot, new Date(NOW + 5 * MIN), { mail });
      const opCards = readRows(starvedRoot).filter(r => r.type === 'op-card');
      const breaches = starvedBoard?.balanceBreaches.length ?? 0;
      if (breaches === 0) failures.push(`C1: expected stage_balance_breaches > 0, got ${breaches}`);
      if (starvedMails.length !== 1) failures.push(`C1: expected 1 OP card across 2 ticks, got ${starvedMails.length}`);
      if (starvedMails[0]?.to !== 'OP') failures.push(`C1: expected card recipient OP, got ${starvedMails[0]?.to ?? 'none'}`);
      if (!starvedMails[0]?.body.includes('pregate')) failures.push(`C1: expected card to identify most under-supplied stage pregate, got ${starvedMails[0]?.body ?? 'none'}`);
      if (opCards.length !== 1) failures.push(`C1: expected 1 recorded op-card row, got ${opCards.length}`);
      ctx.recorder.event('starved', { breaches, mails: starvedMails.length, card: starvedMails[0]?.body ?? null });

      // E1: all stages queue=0, land=50/h >= target 50/h -> no breach, 0 cards
      const healthyRoot = join(ctx.universeRoot, 'healthy');
      seedUniverse(healthyRoot, { 'GATE-DESK': 50, 'REVIEW-LOOP': 50, 'TRAIN-MANAGER': 50, 'JUDGE-BUTLER': 10 });
      const healthyBoard = livePipelineBoard(healthyRoot, NOW);
      const healthyMails: OpMail[] = [];
      stageCapacityStep(healthyRoot, new Date(NOW), { mail: m => { healthyMails.push(m); return healthyMails.length; } });
      if ((healthyBoard?.balanceBreaches.length ?? -1) !== 0) failures.push(`E1: expected 0 breaches when output >= target, got ${healthyBoard?.balanceBreaches.length}`);
      if (healthyMails.length !== 0) failures.push(`E1: expected 0 cards when output >= target, got ${healthyMails.length}`);

      // E2: unmeasured rate_per_h (unknown) -> no breach, 0 cards
      const unknownRoot = join(ctx.universeRoot, 'unknown');
      seedUniverse(unknownRoot, {});
      const unknownBoard = livePipelineBoard(unknownRoot, NOW);
      const unknownMails: OpMail[] = [];
      stageCapacityStep(unknownRoot, new Date(NOW), { mail: m => { unknownMails.push(m); return unknownMails.length; } });
      if ((unknownBoard?.balanceBreaches.length ?? -1) !== 0) failures.push(`E2: expected 0 breaches when rate_per_h is unknown, got ${unknownBoard?.balanceBreaches.length}`);
      if (unknownMails.length !== 0) failures.push(`E2: expected 0 cards when rate_per_h is unknown, got ${unknownMails.length}`);

      return failures.length ? simWorldFailure(failures.join('\u2028'), 'COS stage starvation breach') : { ok: true };
    },
  },
];
