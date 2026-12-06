// DESKTOP-ELAN-STAGE-INTERACTIONS (대표 12-06 18:0x «엘란 사이에 인터랙션이 잘 보여야 합니다») — sim scene over the REAL stage policy
// (graphs/policies/elan-stage.yaml) and the REAL stage reducer (src/work-canvas/elan-stage.ts, the file the page runs), ELAN-STAGE-UX §8a.
// Two sources of lines, both real code paths:
//   (a) the KD demo organ run as recorded (test/fixtures/organ-events/kd-real4.jsonl · 170 lines of the 12-03 run);
//   (b) the KD producer itself (scripts/demo-kd-event-prep/organ-events.ts · toOrganEvents) fed a short synthetic run on the
//       real KD graph (the node table of (a)'s organ.formed) — it writes the wait lines (from the graph's cross-Elan deps), the
//       question (a `need` to the captain) and the shared line with from/to. No producer writes an Elan's answer yet: the scene
//       adds one plain `signal.sent kind: answer` line to check the grammar's answer, and says so.
// Done-when 1 (N of N): every line of (a) with from/to (assign · handoff · signal.sent) shows as its interaction effect — same
//            seq, same from, same to (a signal to the organ: radial lines to every other live Elan) — and as a timeline entry.
// Done-when 2 (never without one): every interaction effect names a line that carries from/to.
// Done-when 3 (producer): (b) writes from/to on every interaction line; the waits match the graph's cross-Elan deps; the
//            question and the waits stand as wires; what a wait waited on arriving removes that dashed line.
// Done-when 4 (switchable): each interaction kind off in the YAML removes only its own effects and its own still lines.
// Done-when 5 (reduced motion): every interaction of (a)+(b) has a still line the moment it happens (stageWires recent).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import {
  EFFECT_KINDS, INTERACTION_KINDS, interactionText, reduceStage, stageWires, initialStage, type EffectKind, type StageEffect, type StageLine, type StagePolicy, type StageState,
} from '../../../work-canvas/elan-stage.js';
import { ELAN_STAGE_POLICY_PATH, parseElanStagePolicy } from '../../../work-canvas/elan-stage-policy.js';
import { workCanvasPolicy } from '../../../work-canvas/work-policy.js';
import { toOrganEvents, type GraphNodeMeta } from '../../../../scripts/demo-kd-event-prep/organ-events.js';
import type { KdEvent } from '../../../../scripts/demo-kd-event-prep/handlers.js';
import type { SimWorldScenario } from '../types.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');
export const REAL4_PATH = join(REPO_ROOT, 'test/fixtures/organ-events/kd-real4.jsonl');

export function readReal4(): StageLine[] {
  return readFileSync(REAL4_PATH, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as StageLine);
}

const ELAN: Readonly<Record<string, { id: string; name: string; dept: string; deptKo: string }>> = {
  captain: { id: 'elan-captain', name: 'Captain Elan', dept: 'captain', deptKo: '총괄 (캡틴)' },
  mice: { id: 'elan-mice', name: 'MICE Elan', dept: 'mice', deptKo: '마이스사업본부' },
  design: { id: 'elan-design', name: 'Design Elan', dept: 'design', deptKo: '디자인사업본부' },
  admin: { id: 'elan-admin', name: 'Admin Elan', dept: 'admin', deptKo: '행정' },
  promo: { id: 'elan-promo', name: 'Promo Elan', dept: 'promo', deptKo: '홍보 (공통)' },
};

/**
 * (b): a short synthetic KD run through the real KD producer — the organ forms on the real graph, the captain assigns the real
 * units, the Promo Elan asks the captain a question (`need`), Design hands the edited image to Promo, the package is shared.
 * Then one answer line (no producer writes one yet).
 */
export function producerScene(real4: readonly StageLine[]): { lines: StageLine[]; answer: StageLine } {
  const formed = real4.find((l) => l.type === 'organ.formed')!;
  const nodes = formed.nodes as GraphNodeMeta[];
  const assigns = real4.filter((l) => l.type === 'assign');
  const t0 = Date.parse('2026-12-06T09:00:00.000Z');
  let seq = 0;
  const ev = (lane: keyof typeof ELAN, kind: string, more: Partial<KdEvent> = {}): KdEvent => {
    seq += 1;
    const e = ELAN[lane]!;
    // two seconds apart: no burst folding in the scene
    return { seq, at: new Date(t0 + seq * 2000).toISOString(), t: seq * 2, kind, elan: e.id, elanName: e.name, dept: e.dept, deptKo: e.deptKo, note: '', ...more };
  };
  const events: KdEvent[] = [
    ev('captain', 'run.started', { note: 'RFP received' }),
    ev('captain', 'organ.formed', { note: 'formed' }),
    ev('captain', 'captain.elected', { note: 'first up' }),
    ...(['mice', 'design', 'admin', 'promo'] as const).map((l) => ev(l, 'member.joined', { note: `${ELAN[l]!.name} joined` })),
    ...assigns.map((a) => ev('captain', 'captain.assign', { note: String(a.text ?? ''), to: { elan: String(a.to), node: (a.tasks as string[])[0]! }, data: { units: a.tasks } })),
    ev('promo', 'need', { node: 'promo-video', note: 'Which booth number goes on the end card?' }),
    ev('design', 'handoff', { node: 'promo-video', from: { elan: 'elan-design', node: 'booth-image-edit' }, to: { elan: 'elan-promo', node: 'promo-video' }, artifact: 'design/booth-v2.png', note: 'edited image → promo shots' }),
    ev('captain', 'artifact.produced', { node: 'publish', artifact: 'https://example.invalid/kd/package/', note: 'package shared' }),
  ];
  const lines = toOrganEvents(events, { organ: 'kd-event-prep', gen: 3, goal: String(formed.goal ?? ''), project: 'kd', title: String(formed.title ?? ''), nodes }) as unknown as StageLine[];
  const last = lines[lines.length - 1]!;
  const answer: StageLine = { v: 1, seq: (last.seq as number) + 1, at: new Date(t0 + (seq + 1) * 2000).toISOString(), organ: 'kd-event-prep', gen: 3, type: 'signal.sent', from: 'elan-captain', to: 'elan-promo', kind: 'answer', text: 'C-12 (RFP p.3)' };
  return { lines, answer };
}

/** Every effect a renderer would draw over a replay (once, by id) ⊕ the state after each line. */
export function replay(lines: readonly StageLine[], policy: StagePolicy): { effects: StageEffect[]; state: StageState; after: Map<number, StageState> } {
  let s = initialStage();
  const drawn = new Map<number, StageEffect>();
  const after = new Map<number, StageState>();
  for (const l of lines) {
    s = reduceStage(s, l, policy);
    after.set(l.seq as number, s);
    for (const e of s.effects) drawn.set(e.id, e);
  }
  return { effects: [...drawn.values()].sort((a, b) => a.id - b.id), state: s, after };
}

const isInteraction = (l: StageLine): boolean => typeof l.from === 'string' && !!l.from && typeof l.to === 'string' && !!l.to && ['assign', 'handoff', 'signal.sent', 'shared'].includes(String(l.type));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-ELAN-STAGE-INTERACTIONS',
  title: 'Every Elan ↔ Elan interaction with from/to shows as its own effect, timeline entry and still line — and each kind switches off alone',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown): void => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const yamlText = readFileSync(ELAN_STAGE_POLICY_PATH, 'utf8');
    const work = workCanvasPolicy();
    const withKinds = (on: (k: string) => boolean): StagePolicy => {
      const doc = parse(yamlText) as { grammar: { kinds: Record<string, boolean> } };
      for (const k of Object.keys(doc.grammar.kinds)) doc.grammar.kinds[k] = on(k);
      return parseElanStagePolicy(stringify(doc), work);
    };
    const policy = withKinds(() => true);
    const real4 = readReal4();
    const ix = policy.grammar.interactions;

    // 1 · N of N on the recorded run.
    const run = replay(real4, policy);
    const tileIds = new Set(run.state.order);
    const want = real4.filter(isInteraction);
    const expectKind = (l: StageLine): EffectKind[] => {
      if (l.type === 'assign') return ['fly'];
      if (l.type === 'handoff') return ['handoff', 'reject'];
      const sk = String(l.kind ?? '');
      if (!tileIds.has(String(l.to))) return ['signal'];
      if (ix.questionKinds.includes(sk)) return ['question'];
      if (ix.answerKinds.includes(sk)) return ['answer'];
      if (ix.waitKinds.includes(sk)) return ['wait'];
      return ['pulse'];
    };
    const shows = (l: StageLine, effects: readonly StageEffect[], after: Map<number, StageState>): string | null => {
      const e = effects.find((x) => x.seq === l.seq && expectKind(l).includes(x.kind) && x.from === l.from);
      if (!e) return `seq ${l.seq} ${l.type}: no ${expectKind(l).join('/')} effect`;
      if (e.kind === 'signal') {
        const s = after.get(l.seq as number)!;
        const others = s.order.filter((id) => id !== l.from && s.tiles[id]?.status !== 'down');
        if (JSON.stringify(e.ids) !== JSON.stringify(others)) return `seq ${l.seq}: radial lines to ${JSON.stringify(e.ids)} not ${JSON.stringify(others)}`;
      } else if (e.to !== l.to) return `seq ${l.seq}: effect to ${e.to} not ${String(l.to)}`;
      const tl = after.get(l.seq as number)!.interactions;
      if (tl[tl.length - 1]?.seq !== l.seq) return `seq ${l.seq}: not the newest timeline entry`;
      return null;
    };
    const missing = want.map((l) => shows(l, run.effects, run.after)).filter((x): x is string => x !== null);
    ctx.recorder.event('desktop.interactions', { n: want.length, visible: want.length - missing.length, byType: Object.fromEntries(['assign', 'handoff', 'signal.sent'].map((t) => [t, want.filter((l) => l.type === t).length])) });
    check('the recorded KD run: interactions with from/to (assign 5 · handoff 9 · signal.sent 10)', want.length, 24);
    check('N of N interactions show as their effect, from → to, newest on the timeline', missing, []);
    check('the send-back is the red return arrow with its one-line reason; the cross-Elan handoff flies its item',
      run.effects.filter((e) => e.kind === 'reject' || (e.kind === 'handoff' && e.from !== e.to)).map((e) => `${e.seq}:${e.kind}:${e.from}>${e.to}:${e.label}`),
      ['59:handoff:elan-design>elan-promo:booth-v2.png', '123:reject:elan-captain>elan-design:Zone: has led']);
    {
      const s = run.after.get(123)!;
      check('the timeline holds the last five, in words', s.interactions.map((i) => interactionText(s, i)), [
        'Design: booth-v2.png → its next step', 'Design → Promo: booth-v2.png handed over', 'Design: layout.json → its next step',
        'Captain → all: fix · Zone: has led: missing ≠ …', 'Captain → Design: sent back — Zone: has led',
      ]);
    }

    // 2 · never without one.
    const seqLine = new Map(real4.map((l) => [l.seq as number, l]));
    const orphans = run.effects.filter((e) => INTERACTION_KINDS.includes(e.kind))
      .filter((e) => { const l = seqLine.get(e.seq); return !l || !isInteraction(l) || l.from !== e.from; })
      .map((e) => `${e.kind}@${e.seq}`);
    check('no interaction effect without a line that carries from/to', orphans, []);

    // 3 · the producer writes from/to, the waits follow the graph, the wires stand and go.
    const prod = producerScene(real4);
    const fromTo = prod.lines.filter((l) => ['assign', 'handoff', 'signal.sent', 'shared'].includes(String(l.type)));
    check('the KD producer writes from/to on every interaction line (shared included)', fromTo.filter((l) => !isInteraction(l)).map((l) => `${l.seq}:${l.type}`), []);
    const waits = prod.lines.filter((l) => l.type === 'signal.sent' && l.kind === 'wait').map((l) => `${l.from}⋯${l.to}:${(l.on as string[]).join('+')}`);
    check('waits = the graph\'s cross-Elan deps at assign time', waits, [
      'elan-design⋯elan-mice:rfp-crosscheck', 'elan-design⋯elan-admin:workbook-write', 'elan-design⋯elan-captain:resolve-conflicts', 'elan-design⋯elan-promo:promo-video',
      'elan-admin⋯elan-mice:rfp-crosscheck+proposal-draft', 'elan-admin⋯elan-design:booth-image', 'elan-promo⋯elan-design:booth-image-edit', 'elan-captain⋯elan-design:booth-3d-render',
    ]);
    const all = [...prod.lines, prod.answer];
    const p = replay(all, policy);
    const needSeq = prod.lines.find((l) => l.kind === 'need')!.seq as number;
    const handSeq = prod.lines.find((l) => l.type === 'handoff')!.seq as number;
    const wiresAt = (seq: number) => p.after.get(seq)!.wires.map((w) => `${w.kind}:${w.from}>${w.to}`);
    check('the question stands as a bubble wire; the promo wait is still there before the handoff', [wiresAt(needSeq).includes('question:elan-promo>elan-captain'), wiresAt(needSeq).includes('wait:elan-promo>elan-design')], [true, true]);
    check('Design hands the image to Promo: the Promo ⋯ Design dashed line goes, the others stay', [wiresAt(handSeq).includes('wait:elan-promo>elan-design'), wiresAt(handSeq).filter((w) => w.startsWith('wait:')).length], [false, 7]);
    check('the answer turns the question into a solid line', wiresAt(prod.answer.seq as number).filter((w) => !w.startsWith('wait:')), ['answer:elan-promo>elan-captain']);
    {
      // One of two nodes an Elan waits on is done: the dashed line stays for the other (Admin ⋯ MICE: rfp-crosscheck + proposal-draft).
      const at = p.after.get(needSeq)!;
      const t = '2026-12-06T09:59:00.000Z';
      const half = reduceStage(at, { seq: 990, at: t, organ: 'kd-event-prep', gen: 3, type: 'node.done', node: 'rfp-crosscheck', elan: 'elan-mice' }, policy);
      const both = reduceStage(half, { seq: 991, at: t, organ: 'kd-event-prep', gen: 3, type: 'node.done', node: 'proposal-draft', elan: 'elan-mice' }, policy);
      const adminMice = (s: StageState) => s.wires.filter((w) => w.kind === 'wait' && w.from === 'elan-admin' && w.to === 'elan-mice').map((w) => (w.on ?? []).join('+'));
      check('one of two waited nodes done keeps the dashed line for the other; both done removes it', [adminMice(at), adminMice(half), adminMice(both)], [['rfp-crosscheck+proposal-draft'], ['proposal-draft'], []]);
    }
    const prodWant = all.filter(isInteraction);
    const prodMissing = prodWant.map((l) => shows(l, p.effects, p.after)).filter((x): x is string => x !== null);
    // assign 5 · wait 8 · question 1 · handoff 1 · shared 1 · answer 1
    check('N of N on the producer run too (waits · question · answer · handoff · shared)', [prodWant.length, prodMissing], [17, []]);

    // 4 · switchable: one interaction kind off → only its effects and its still lines go.
    {
      const lines = [...real4, ...all.map((l) => ({ ...l, gen: 2, seq: (l.seq as number) + 1000 }))];
      const byKind = (es: readonly StageEffect[]) => Object.fromEntries(EFFECT_KINDS.map((k) => [k, es.filter((e) => e.kind === k).reduce((n, e) => n + e.count, 0)]));
      const full = replay(lines, policy);
      const base = byKind(full.effects);
      const stillOf = (r: ReturnType<typeof replay>, pol: StagePolicy) => [...r.after.values()].flatMap((s) => stageWires(s, pol, { recent: true }).map((w) => w.kind));
      const fullStill = stillOf(full, policy);
      const leaks: string[] = [];
      for (const k of INTERACTION_KINDS) {
        const pol = withKinds((x) => x !== k);
        const r = replay(lines, pol);
        if (JSON.stringify(byKind(r.effects)) !== JSON.stringify({ ...base, [k]: 0 })) leaks.push(`${k}: effects`);
        if (JSON.stringify(stillOf(r, pol)) !== JSON.stringify(fullStill.filter((x) => x !== k))) leaks.push(`${k}: still lines`);
        if (base[k] === 0) leaks.push(`${k}: never drawn in the scene`);
      }
      check('each interaction kind off alone: only its effects and still lines go', leaks, []);
    }

    // 5 · reduced motion: each interaction has a still line the moment it happens.
    {
      const noStill: string[] = [];
      for (const [r, ls] of [[run, want], [p, prodWant]] as const) {
        for (const l of ls) {
          const s = r.after.get(l.seq as number)!;
          const still = stageWires(s, policy, { recent: true });
          if (!still.some((w) => w.seq === l.seq && w.from === (expectKind(l)[0] === 'answer' ? l.to : l.from))) noStill.push(`${l.seq}:${l.type}`);
        }
      }
      check('reduce-motion: N of N interactions are a still line when they happen', noStill, []);
    }

    ctx.recorder.event('desktop.stage-interactions', { n: want.length, producer: prodWant.length, failures: failures.length });
    return failures.length ? { ok: false, reason: `${failures.length} check(s) failed`, diff: failures.join('\n') } : { ok: true };
  },
}];
