// COS-CAP-CARD-LANE-MIX — 12-18 22:33Z the COS pipeline capacity card asked for pregate slots off the whole GATE-DESK queue (card
// «필요 91» while last-scale.json's pregate lane said needSlots 2.49 · queued 21). Cause: GATE-DESK's capacity row sums every desk
// lane (graphs/loop-agents/gate-desk/agent.yaml queue = Σ lanes.queued: pregate ⊕ pr-facts ⊕ sim-scene) and the board read that sum
// as pregate demand. Contract: a stage with its own desk lane reads queue · running · needSlots from that lane; the card's need is the
// lane's needSlots. Real parts: deskLaneDemand (the live reader's parse) → foldPipelineBoard → decideStageCapacity. No shadow path.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { appendRow, readRows, type OpMail } from '../../../kit/op-phase/live.js';
import { livePipelineBoard, stageCapacityStep } from '../../../kit/pipeline/live.js';
import { join, resolve } from 'node:path';
import { decideStageCapacity, foldPipelineBoard, parsePipelineContract, type BoardSources } from '../../../kit/pipeline/index.js';
import { deskLaneDemand } from '../../../kit/pipeline/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const T0 = Date.parse('2026-12-18T22:33:00.000Z');
const at = (min: number): string => new Date(T0 + min * 60_000).toISOString();
// the done-when injection: pregate queued 21 · needSlots 2.5 · pr-facts 44 · sim-scene 26 (desk total 91)
const LAST_SCALE = { at: at(-1), lanes: [
  { lane: 'pregate', queued: 21, running: 7, room: 1, needSlots: 2.5, over: true },
  { lane: 'pregate', jobKind: 'pregate-light', queued: 21, running: 7, room: 1, needSlots: 2.5, over: true },
  { lane: 'pr-facts', queued: 44, running: 1, room: 3, needSlots: 0, over: false },
  { lane: 'sim-scene', queued: 26, running: 0, room: 2, needSlots: 0, over: false },
] };
const LANE_NEED = 2.5;
const TOLERANCE = 3; // 출처: COS-CAP-CARD-LANE-MIX done-when «레인 값 ±3 안»

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COS-CAP-CARD-LANE-MIX',
  title: 'COS pipeline card: the pregate need comes from the desk pregate lane (+2.5), not the whole desk queue (91)',
  async run(ctx) {
    const parsed = parsePipelineContract(readFileSync(join(REPO, 'graphs/contracts/pipeline.yaml'), 'utf8'));
    if (!parsed.contract) return simWorldFailure('pipeline contract unreadable', parsed.errors.join('; '));
    const c = parsed.contract;
    const src: BoardSources = {
      now: T0, phase: 'NORMAL', slots: { at: at(0), stages: { test: { cap: 8 }, review: { cap: 8 }, land: { cap: 16 } } },
      rows: [-35, -25, -15, -5].map(m => ({ type: 'capacity', at: at(m), actor: 'GATE-DESK', fields: { queue: 91, running: 8, executed: 10, failed: 0 } })),
      knob: (actor, name) => (actor === 'GATE-DESK' && name === 'scale_slots_max' ? { value: 8, desiredId: null, desiredAt: null } : null),
      lane: (actor, stage) => (actor === 'GATE-DESK' ? deskLaneDemand(LAST_SCALE, stage) : null),
    };
    const board = foldPipelineBoard(c, src);
    const stage = board.stages.find(s => s.id === 'pregate');
    const ds = decideStageCapacity(c, board, src, { baseOf: () => 8, signedCapOf: () => null, lastDecidedAt: () => null }).filter(d => d.stage === 'pregate');
    const card = ds.find(d => d.route === 'op') as { needSlots?: number; to: number; why: string } | undefined;
    ctx.recorder.event('cos.pipeline.pregate-card', { queue: stage?.demand?.queue ?? null, state: stage?.derived.state ?? null, needSlots: card?.needSlots ?? null, to: card?.to ?? null, why: card?.why ?? null });
    if (stage?.demand?.queue !== 21) return simWorldFailure(`board pregate queue ${stage?.demand?.queue} ≠ lane 21`, 'the board read the whole desk queue');
    if (!card || card.needSlots === undefined || Math.abs(card.needSlots - LANE_NEED) > TOLERANCE) return simWorldFailure(`card need ${card?.needSlots ?? 'none'} not within ±${TOLERANCE} of lane ${LANE_NEED}`, card?.why ?? 'no OP card');
    if (/\b(91|46)\b/u.test(card.why)) return simWorldFailure('card names the desk-queue need', card.why);
    // Exercise the shipped tick and its real state readers, not just the pure decision helper above.
    for (const variant of ['mixed', 'read-failure', 'empty'] as const) {
      const root = join(ctx.universeRoot, `cos-card-${variant}`);
      mkdirSync(join(root, 'gate-desk'), { recursive: true });
      mkdirSync(join(root, 'loop-agents', 'guardian'), { recursive: true });
      writeFileSync(join(root, 'loop-agents', 'guardian', 'stage-slots.json'), JSON.stringify(src.slots));
      const scalePath = join(root, 'gate-desk', 'last-scale.json');
      if (variant === 'read-failure') mkdirSync(scalePath, { recursive: true });
      else writeFileSync(scalePath, JSON.stringify(variant === 'mixed' ? LAST_SCALE : { at: at(-1), lanes: [{ lane: 'pregate', queued: 0, running: 0, needSlots: 0 }] }));
      let readFailure: string | null = null;
      try { readFileSync(scalePath, 'utf8'); } catch (e) { readFailure = String(e); }
      for (const m of [-35, -25, -15, -5]) appendRow(root, { v: 1, id: `capacity-${variant}-${m}`, type: 'capacity', at: at(m), by: 'GATE-DESK', why: 'sim', actor: 'GATE-DESK', phase: 'NORMAL', fields: { queue: variant === 'empty' ? 0 : 91, running: 8, executed: 10, failed: 0 }, knobs: {} });
      const liveStage = livePipelineBoard(root, T0)?.stages.find(s => s.id === 'pregate');
      const mails: OpMail[] = [];
      const lines = stageCapacityStep(root, new Date(T0), { mail: m => { mails.push(m); return mails.length; } });
      const actualCard = mails.find(m => m.key.startsWith('pipeline-capacity:pregate:')) ?? null;
      const recordedCard = readRows(root).find(r => r.type === 'op-card' && r.of === 'stage-capacity:pregate') ?? null;
      const match = actualCard?.body.match(/레인 필요 슬롯 \+([\d.]+)/u);
      const need = match ? Number(match[1]) : null;
      const pass = variant === 'mixed' ? liveStage?.demand?.queue === 21 && need !== null && Math.abs(need - 2.5) <= 3 && need !== 91 && recordedCard !== null
        : variant === 'read-failure' ? actualCard !== null && recordedCard !== null && readFailure !== null
          : liveStage?.demand?.queue === 0 && actualCard === null && recordedCard === null;
      // injectionReadFailure is measured by the harness; the product tick itself suppresses this error.
      ctx.recorder.event('cos.pipeline.live-card', { variant, input: variant === 'mixed' ? LAST_SCALE : variant, lane: liveStage?.lane ?? null, card: actualCard, recordedCard, lines, injectionReadFailure: readFailure, pass });
      if (!pass && variant === 'mixed') return simWorldFailure('U1 real tick card does not match pregate lane', JSON.stringify({ liveStage, actualCard, recordedCard, lines }));
      if (!pass && variant === 'read-failure') return simWorldFailure('E1 read-failure card or injected failure missing', JSON.stringify({ actualCard, recordedCard, readFailure, lines }));
      if (!pass && variant === 'empty') return simWorldFailure('E1 empty queue result differs', JSON.stringify({ liveStage, actualCard, recordedCard, lines }));
    }
    return { ok: true };
  },
}];
