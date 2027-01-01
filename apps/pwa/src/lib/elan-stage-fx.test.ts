// DESKTOP-ELAN-STAGE — the effects layer over the demo real4 run with a recording 2D context. Literal expectations (rule 11): the
// policy is the test's own literal; kinds and timings below are written out, not derived from product constants.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { initialStage, reduceStage, type StageEffect, type StageLine, type StagePolicy } from '../../../../src/work-canvas/elan-stage';
import { createStageFx, curve, durationKey, hexA, type FxCanvas, type FxLayout, type FxRect } from './elan-stage-fx';

const POLICY: StagePolicy = {
  // 출처: 내부 문서 `ELAN-STAGE-UX` §4 — the test's own literal policy (rule 11), not the YAML
  tiles: { membersMax: 6, focusKeys: 9, lastLineMax: 80, tickerMax: 4, progress: { start: 0.1, step: 0.2, cap: 0.9 } },
  bodies: { labels: { subagent: 'Subagent', 'child-harness': 'Child harness', resident: 'In process' }, fromRoute: { acp: 'child-harness' }, captain: 'resident' },
  effects: {
    burstPerSecond: 8, keep: 1000, staggerMs: 100, rippleRings: 3,
    // 출처: 내부 문서 `ELAN-STAGE-UX` §4 — literal pulse sizes of the test
    pulse: { base: 2.5, perLog2: 0.7, minSize: 3, maxSize: 8 },
    durationsMs: { bloom: 1000, join: 400, pulse: 800, fly: 800, ripple: 900, beam: 2000, divide: 1000, checks: 1500, flash: 500, shelf: 900, autopsy: 700, collapse: 1000, decision: 1200, shake: 400 },
  },
  feed: { retryMs: 1000 },
  // 출처: 내부 문서 `ELAN-STAGE-UX` §4 — the test's own literal link numbers (rule 11)
  link: { sideMinWidthPx: 1200, sideWidthPct: 40, flashMs: 500, embedQuery: { embed: 'stage' } },
  colors: { fail: '#e95047', ask: '#e2412f', ok: '#1f9d6a', doctor: '#6b4bd0', down: '#7a8196', captainGlow: '#5b5bd6', fallback: '#3f4a6b' },
  nodeKinds: { kinds: ['llm', 'code', 'decision', 'verify', 'human', 'unit', 'autopsy'], toolKind: {} },
  // 출처: 내부 문서 `ELAN-STAGE-UX` §8 — the test's own literal grammar (rule 11): every kind on
  grammar: {
    kinds: { goal: true, bloom: true, join: true, crown: true, fly: true, pulse: true, flash: true, ripple: true, ask: true, reply: true, checks: true, beam: true, divide: true, autopsy: true, shelf: true, done: true, collapse: true, decision: true, shake: true, handoff: true, question: true, answer: true, reject: true, wait: true, signal: true },
    petals: { fromScale: 0.5, staggerMs: 10 }, foldBack: { toScale: 0.5 }, shake: { px: 2 }, assignChipsMax: 4, decisionLabelMax: 50, summaryChipsMax: 5,
    interactions: { timelineMax: 5, wiresMax: 6, labelMax: 50, questionKinds: ['need', 'ask'], answerKinds: ['answer'], waitKinds: ['wait'] },
  },
};

/** A 2D context that records the drawing calls (no canvas in bun). */
function recorder() {
  const calls: string[] = [];
  const grad = { addColorStop: () => {} };
  const ctx = {
    strokeStyle: '', fillStyle: '', lineWidth: 1, globalAlpha: 1, lineCap: 'butt', font: '', textBaseline: 'alphabetic',
    setTransform: () => calls.push('setTransform'), clearRect: () => calls.push('clearRect'), beginPath: () => calls.push('beginPath'),
    moveTo: () => calls.push('moveTo'), lineTo: () => calls.push('lineTo'), bezierCurveTo: () => calls.push('bezierCurveTo'),
    quadraticCurveTo: () => calls.push('quadraticCurveTo'), closePath: () => calls.push('closePath'), arc: () => calls.push('arc'),
    rect: () => calls.push('rect'), fill: () => calls.push('fill'), stroke: () => calls.push('stroke'), fillRect: () => calls.push('fillRect'),
    fillText: () => calls.push('fillText'), measureText: () => ({ width: 40 }), setLineDash: () => calls.push('setLineDash'),
    save: () => calls.push('save'), restore: () => calls.push('restore'),
    createRadialGradient: () => grad, createLinearGradient: () => grad,
  };
  return { ctx: ctx as unknown as FxCanvas, calls };
}

const RECTS: Record<string, FxRect> = {
  'elan-captain': { x: 10, y: 60, w: 300, h: 500 },
  'elan-mice': { x: 330, y: 60, w: 260, h: 160 },
  'elan-design': { x: 610, y: 60, w: 260, h: 160 },
  'elan-admin': { x: 330, y: 240, w: 260, h: 160 },
  'elan-promo': { x: 610, y: 240, w: 260, h: 160 },
};
const layout = (rects: Record<string, FxRect>): FxLayout => ({
  stage: { x: 0, y: 0, w: 900, h: 600 }, captain: 'elan-captain', members: Object.keys(rects).filter((k) => k !== 'elan-captain'),
  tile: (id) => rects[id] ?? null, shelf: { x: 0, y: 570, w: 900, h: 30 },
});
const SIZE = { w: 900, h: 600, dpr: 2 };
const eff = (over: Partial<StageEffect>): StageEffect => ({ id: 1, seq: 1, kind: 'pulse', count: 1, second: '', ...over });

describe('Elan stage effects layer', () => {
  test('the whole KD real4 run: every effect kind the stage emits is drawn, then the canvas goes calm', () => {
    const lines = readFileSync(join(import.meta.dir, '..', '..', '..', '..', 'test', 'fixtures', 'organ-events', 'kd-real4.jsonl'), 'utf8')
      .split('\n').filter(Boolean).map((l) => JSON.parse(l) as StageLine);
    const fx = createStageFx(POLICY);
    const { ctx } = recorder();
    let s = initialStage();
    let now = 0;
    const emitted = new Set<string>();
    for (const line of lines) {
      s = reduceStage(s, line, POLICY);
      for (const e of s.effects) emitted.add(e.kind);
      fx.push(s.effects, now);
      fx.frame(ctx, layout(RECTS), now, SIZE);
      now += 16;
    }
    let frames = 0;
    while (fx.frame(ctx, layout(RECTS), now, SIZE)) { now += 16; frames += 1; }
    expect([...emitted].sort()).toEqual(['beam', 'bloom', 'checks', 'collapse', 'crown', 'done', 'fly', 'goal', 'join', 'reply', 'ripple', 'shelf', 'ask', 'decision', 'shake', 'handoff', 'reject', 'signal'].sort());
    const drawn = Object.keys(fx.drawn()).sort();
    // goal has no tile to ring (it belongs to the chat line) — every other kind reaches the canvas
    expect(drawn).toEqual(['ask', 'beam', 'bloom', 'checks', 'collapse', 'crown', 'decision', 'done', 'fly', 'handoff', 'join', 'reject', 'reply', 'ripple', 'shake', 'shelf', 'signal']);
    expect(fx.alive()).toBe(0);
    expect(frames).not.toBe(0);
    // calm: once nothing is alive a frame only clears
    const idle = recorder();
    expect(fx.frame(idle.ctx, layout(RECTS), now + 5000, SIZE)).toBe(false);
    expect(idle.calls).toEqual(['setTransform', 'clearRect']);
  });

  test('Elan ↔ Elan interactions (§8a): each draws between its two tiles, with its words, and ends when a tile is gone', () => {
    const fx = createStageFx(POLICY);
    const kinds = [
      eff({ id: 11, kind: 'handoff', from: 'elan-design', to: 'elan-promo', color: '#b4387a', label: 'booth-v2.png' }),
      eff({ id: 12, kind: 'question', from: 'elan-promo', to: 'elan-captain', color: '#0fa3a3', label: 'which booth number?' }),
      eff({ id: 13, kind: 'answer', from: 'elan-captain', to: 'elan-promo', color: '#1d2751', label: 'C-12' }),
      eff({ id: 14, kind: 'reject', from: 'elan-captain', to: 'elan-design', red: true, color: '#e95047', label: 'Zone: has led' }),
      eff({ id: 15, kind: 'wait', from: 'elan-promo', to: 'elan-design', color: '#0fa3a3', label: 'waits' }),
      eff({ id: 16, kind: 'signal', from: 'elan-captain', ids: ['elan-mice', 'elan-design'], color: '#1d2751', label: 'channel open' }),
    ];
    // one at a time, half-way through its own duration (100 ms stagger of the test policy · duration 1 ms → use t from start)
    const texts: string[] = [];
    for (const e of kinds) {
      const one = createStageFx({ ...POLICY, effects: { ...POLICY.effects, durationsMs: { ...POLICY.effects.durationsMs, [e.kind]: 1000 } } });
      const r = recorder();
      (r.ctx as unknown as { fillText: (t: string) => void }).fillText = (t: string) => { texts.push(`${e.kind}:${t}`); r.calls.push('fillText'); };
      one.push([e], 0);
      expect(one.frame(r.ctx, layout(RECTS), 600, SIZE)).toBe(true);
      expect(one.drawn()).toEqual({ [e.kind]: 1 });
    }
    expect(texts).toEqual([
      'handoff:booth-v2.png', 'question:? which booth number?', 'answer:↩ C-12', 'reject:✗ Zone: has led', 'signal:◉ channel open',
    ]);
    // a tile gone mid-flight ends the effect at once: only the handoff has started (the rest are staggered 100 ms apart) and
    // its receiver is gone — nothing is drawn and it leaves the queue
    fx.push(kinds, 0);
    const gone = recorder();
    fx.frame(gone.ctx, layout({ 'elan-captain': RECTS['elan-captain']! }), 1, SIZE);
    expect([fx.drawn(), fx.alive()]).toEqual([{}, 5]);
  });

  test('a fresh layer is idle and draws nothing', () => {
    const fx = createStageFx(POLICY);
    const r = recorder();
    expect(fx.frame(r.ctx, layout(RECTS), 0, SIZE)).toBe(false);
    expect(r.calls).toEqual(['setTransform', 'clearRect']);
  });

  test('a burst is staggered 100 ms apart and each lives its own duration', () => {
    const fx = createStageFx(POLICY);
    const r = recorder();
    fx.push([eff({ id: 1, from: 'elan-captain', to: 'elan-mice' }), eff({ id: 2, from: 'elan-captain', to: 'elan-design' }), eff({ id: 3, from: 'elan-captain', to: 'elan-admin' })], 0);
    fx.frame(r.ctx, layout(RECTS), 50, SIZE);
    expect(fx.drawn()).toEqual({ pulse: 1 });
    fx.frame(r.ctx, layout(RECTS), 150, SIZE);
    expect(fx.drawn()).toEqual({ pulse: 3 });
    fx.frame(r.ctx, layout(RECTS), 250, SIZE);
    expect(fx.drawn()).toEqual({ pulse: 6 });
    expect(fx.frame(r.ctx, layout(RECTS), 999, SIZE)).toBe(true); // the third started at 200 and runs 800 ms
    expect(fx.frame(r.ctx, layout(RECTS), 1000, SIZE)).toBe(false);
  });

  test('an effect whose tile is gone ends at once without throwing; a seen id is ignored', () => {
    const fx = createStageFx(POLICY);
    const r = recorder();
    fx.push([eff({ id: 7, kind: 'fly', from: 'elan-mice', to: 'elan-gone', label: 'x' })], 0);
    expect(fx.frame(r.ctx, layout(RECTS), 10, SIZE)).toBe(false);
    expect(fx.drawn()).toEqual({});
    fx.push([eff({ id: 7, kind: 'fly', from: 'elan-mice', to: 'elan-design', label: 'x' })], 20);
    expect(fx.alive()).toBe(0);
  });

  test('a ripple is three rings 180 ms apart; a folded burst shows its count', () => {
    const fx = createStageFx(POLICY);
    const r = recorder();
    fx.push([eff({ id: 1, kind: 'ripple', to: 'elan-design', color: '#e95047', red: true })], 0);
    expect(fx.alive()).toBe(3);
    fx.frame(r.ctx, layout(RECTS), 10, SIZE);
    fx.frame(r.ctx, layout(RECTS), 400, SIZE);
    expect(fx.drawn()).toEqual({ ripple: 4 });
    const b = recorder();
    const fx2 = createStageFx(POLICY);
    fx2.push([eff({ id: 2, from: 'elan-mice', to: 'elan-captain', count: 4 })], 0);
    fx2.frame(b.ctx, layout(RECTS), 300, SIZE);
    expect(b.calls.filter((c) => c === 'fillText').length).toBe(1);
  });

  test('assign chips: one per task up to grammar.assignChipsMax; the decision card is a card; shake leaves the canvas to the tile', () => {
    const fills = (chips: number) => {
      const fx = createStageFx(POLICY);
      const r = recorder();
      fx.push([eff({ id: 1, kind: 'fly', from: 'elan-captain', to: 'elan-design', label: '6 tasks', chips })], 0);
      fx.frame(r.ctx, layout(RECTS), 400, SIZE);
      return r.calls.filter((c) => c === 'fill').length;
    };
    // drawCard = glow fill + card fill + dot fill (3); every chip past the first adds one fill.
    expect([fills(1), fills(3), fills(6)]).toEqual([3, 5, 6]);
    const fx = createStageFx(POLICY);
    const r = recorder();
    fx.push([eff({ id: 2, kind: 'decision', to: 'elan-captain', red: true, color: '#e95047', label: 'send-back' }), eff({ id: 3, kind: 'shake', from: 'elan-captain', to: 'elan-design' })], 0);
    fx.frame(r.ctx, layout(RECTS), 300, SIZE);
    expect(r.calls.filter((c) => c === 'fillText').length).toBe(1);
    expect(fx.drawn()).toEqual({ decision: 1, shake: 1 });
  });

  test('helpers keep the mock\'s geometry', () => {
    expect(curve({ x: 0, y: 0 }, { x: 100, y: 0 }, 0.22, 1)).toEqual([{ x: 0, y: 0 }, { x: 30, y: 22 }, { x: 70, y: 22 }, { x: 100, y: 0 }]);
    expect(hexA('#5b5bd6', 0.5)).toBe('rgba(91,91,214,0.5)');
    expect(['crown', 'ask', 'goal', 'beam'].map((k) => durationKey(k as never))).toEqual(['join', 'pulse', 'flash', 'beam']);
  });
});
