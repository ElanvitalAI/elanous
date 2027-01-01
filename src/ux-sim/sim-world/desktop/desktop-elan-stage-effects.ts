// DESKTOP-ELAN-STAGE-EFFECTS (대표 12-06 17:4x «효과까지 다 만들었던 것으로 기억 — 이것을 정식화하면 된다») — sim scene over the REAL
// stage policy (graphs/policies/elan-stage.yaml, parsed by src/work-canvas/elan-stage-policy.ts) and the REAL stage reducer
// (src/work-canvas/elan-stage.ts — the same file the page runs), replaying the demo demo organ run (test/fixtures/organ-events/
// demo-real4.jsonl · 170 organ-event@1 lines of the 12-03 run). ELAN-STAGE-UX §8 정식화.
// Done-when 1 (honest): every effect the stage draws names the seq of a real line, and that line's type is one the visual
//            grammar (§4 table) allows for the effect's kind — no effect without a line.
// Done-when 2 (each effect on its event): bloom on organ.formed · crown · 5 joins · assign chips = tasks · ask/reply on the
//            one human question · the decision card (red) on conflict-resolved · the maker's shake on the send-back handoff ·
//            two check sweeps · beams on both aggregates · one shelf card per artifact.produced · done per node.done ·
//            collapse on organ.dissolved.
// Done-when 3 (never without one): lines outside the grammar (node.started · node.progress · memory.saved) draw nothing; a
//            decision with no open failed check is not red and the captain's next handoff flies (no shake).
// Done-when 4 (switchable): every kind switched off in the YAML → not one effect over the whole run, the tiles and the shelf
//            end exactly as with the effects on.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { EFFECT_KINDS, foldStage, initialStage, reduceStage, type EffectKind, type StageEffect, type StageLine, type StagePolicy, type StageState } from '../../../work-canvas/elan-stage.js';
import { ELAN_STAGE_POLICY_PATH, parseElanStagePolicy } from '../../../work-canvas/elan-stage-policy.js';
import { workCanvasPolicy } from '../../../work-canvas/work-policy.js';
import type { SimWorldScenario } from '../types.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');
const REAL4 = join(REPO_ROOT, 'test/fixtures/organ-events/kd-real4.jsonl');

/** ELAN-STAGE-UX §4 — which organ-event@1 types may move each effect kind (the grammar table, written out). */
const GRAMMAR: Readonly<Record<EffectKind, readonly string[]>> = {
  goal: ['goal.received'], bloom: ['organ.formed'], join: ['member.joined'], crown: ['captain.elected'], fly: ['assign'],
  pulse: ['signal.sent', 'autopsy', 'shared'], flash: [], ripple: ['node.failed', 'handoff', 'consistency-check', 'conflict-resolved', 'member.down'],
  ask: ['human.needed'], reply: ['human.replied'], checks: ['consistency-check'], beam: ['aggregate'], divide: ['scale.out'],
  autopsy: ['autopsy'], shelf: ['artifact.produced'], done: ['node.done'], collapse: ['organ.dissolved'], decision: ['conflict-resolved'],
  shake: ['handoff'],
  // §8a — Elan ↔ Elan interactions (scene DESKTOP-ELAN-STAGE-INTERACTIONS checks them one by one).
  handoff: ['handoff'], question: ['signal.sent'], answer: ['signal.sent'], reject: ['handoff'], wait: ['signal.sent'], signal: ['signal.sent', 'shared'],
};

/** Every effect a renderer would draw over a replay (once, by id — the state keeps only the last `effects.keep`). */
function replay(lines: readonly StageLine[], policy: StagePolicy): { effects: StageEffect[]; state: StageState } {
  let s = initialStage();
  const drawn = new Map<number, StageEffect>();
  for (const l of lines) {
    s = reduceStage(s, l, policy);
    for (const e of s.effects) drawn.set(e.id, e);
  }
  return { effects: [...drawn.values()].sort((a, b) => a.id - b.id), state: s };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-ELAN-STAGE-EFFECTS',
  title: 'The Elan stage\'s visual grammar fires only on real organ events (KD run) and each kind switches off from the policy',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown): void => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const yamlText = readFileSync(ELAN_STAGE_POLICY_PATH, 'utf8');
    const work = workCanvasPolicy();
    // The shipped YAML with every kind of the grammar set to `on` (or `off`): the scene judges the grammar itself, so a kind
    // someone switched off in the shipped file does not fail it.
    const withKinds = (on: (k: string) => boolean): StagePolicy => {
      const doc = parse(yamlText) as { grammar: { kinds: Record<string, boolean> } };
      for (const k of Object.keys(doc.grammar.kinds)) doc.grammar.kinds[k] = on(k);
      return parseElanStagePolicy(stringify(doc), work);
    };
    const shipped = parseElanStagePolicy(yamlText, work);
    const policy = withKinds(() => true);
    const lines = readFileSync(REAL4, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as StageLine);
    const typeAt = new Map(lines.map((l) => [l.seq as number, l.type as string]));
    const { effects, state } = replay(lines, policy);
    const sum = (k: EffectKind) => effects.filter((e) => e.kind === k).reduce((n, e) => n + e.count, 0);
    const at = (k: EffectKind) => effects.filter((e) => e.kind === k).map((e) => e.seq);

    // 1 · honest: every effect comes from a real line whose type the grammar allows for that kind.
    check('the shipped policy names every effect kind of the grammar', EFFECT_KINDS.filter((k) => typeof shipped.grammar.kinds[k] !== 'boolean'), []);
    const orphan = effects.filter((e) => !typeAt.has(e.seq) || !GRAMMAR[e.kind].includes(typeAt.get(e.seq)!)).map((e) => `${e.kind}@${e.seq}:${typeAt.get(e.seq) ?? 'none'}`);
    check('no effect without a real line of a grammar type', orphan, []);

    // 2 · each effect on its event.
    check('bloom on organ.formed · crown on captain.elected · collapse on organ.dissolved',
      { bloom: at('bloom'), crown: at('crown'), collapse: at('collapse') }, { bloom: [2], crown: [5], collapse: [168] });
    check('five member tiles grow in (member.joined)', sum('join'), lines.filter((l) => l.type === 'member.joined').length);
    check('assign: one chip per task, five cards',
      effects.filter((e) => e.kind === 'fly' && typeAt.get(e.seq) === 'assign').map((e) => `${e.to}:${e.chips}`),
      ['elan-mice:3', 'elan-design:6', 'elan-admin:2', 'elan-promo:1', 'elan-captain:5']);
    check('the one human question: ask on human.needed, the reply on human.replied', { ask: at('ask'), reply: at('reply') }, { ask: [50], reply: [51] });
    check('the captain\'s decision card on conflict-resolved — red (a failed check is open)',
      effects.filter((e) => e.kind === 'decision').map((e) => `${e.seq}:${e.to}:${e.red}`), ['122:elan-captain:true']);
    check('the rejection bounces back: red return arrow ⊕ the Design tile shakes on the send-back handoff',
      effects.filter((e) => e.seq === 123).map((e) => `${e.kind}:${e.from ?? ''}>${e.to}:${e.red ?? false}`),
      ['reject:elan-captain>elan-design:true', 'ripple:>elan-design:true', 'shake:elan-captain>elan-design:true']);
    check('checks: two sweeps of 20 (one failed)', effects.filter((e) => e.kind === 'checks').map((e) => `${e.items?.length}:${(e.items ?? []).filter((c) => !c.ok).length}`), ['20:1', '20:0']);
    check('beams converge on both aggregates', at('beam'), lines.filter((l) => l.type === 'aggregate').map((l) => l.seq));
    check('one shelf card per artifact.produced (bursts keep their count)', sum('shelf'), lines.filter((l) => l.type === 'artifact.produced').length);
    check('a done ring per node.done', sum('done'), lines.filter((l) => l.type === 'node.done').length);
    check('the run ends with its artifacts on the shelf and the stage folded back', { phase: state.phase, artifacts: state.artifacts.length }, { phase: 'dissolved', artifacts: 20 });

    // 3 · never without one.
    const silentTypes = ['node.started', 'node.progress', 'memory.saved'];
    check('node.started · node.progress · memory.saved draw nothing', effects.filter((e) => silentTypes.includes(typeAt.get(e.seq)!)).length, 0);
    {
      const formed = lines.filter((l) => (l.seq as number) <= 20);
      const base = foldStage(formed, policy);
      const quiet = foldStage([], policy, base);
      check('no new line, no new effect (calm when idle)', quiet.nextEffect, base.nextEffect);
      const t = '2026-12-03T16:20:00.000Z';
      const s1 = reduceStage(base, { seq: 900, at: t, organ: 'kd-event-prep', gen: 2, type: 'conflict-resolved', text: 'keep both versions' }, policy);
      const s2 = reduceStage(s1, { seq: 901, at: t, organ: 'kd-event-prep', gen: 2, type: 'handoff', from: 'elan-captain', to: 'elan-design', text: 'captain hands the plan to Design' }, policy);
      const fresh = s2.effects.filter((e) => e.id >= base.nextEffect).map((e) => `${e.kind}:${e.red ?? false}`);
      check('a decision with no open failed check is not red; the next handoff flies its item, nothing shakes', fresh, ['ripple:false', 'decision:false', 'handoff:false']);
    }

    // 4 · switchable: one kind off → only that kind goes; every kind off → no effect at all, the same tiles and shelf.
    {
      const byKind = (es: readonly StageEffect[]) => Object.fromEntries(EFFECT_KINDS.map((k) => [k, es.filter((e) => e.kind === k).reduce((n, e) => n + e.count, 0)]));
      const all = byKind(effects);
      // Each switch on its own: that kind goes to 0, every other kind keeps its count.
      const leaks = EFFECT_KINDS.filter((k) => JSON.stringify(byKind(replay(lines, withKinds((x) => x !== k)).effects)) !== JSON.stringify({ ...all, [k]: 0 }));
      check('each kind off alone: only that kind goes, every other kind unchanged', leaks, []);
      const off = replay(lines, withKinds(() => false));
      check('every kind off: not one effect over the run', off.effects.length, 0);
      const tiles = (s: StageState) => s.order.map((id) => `${id}:${s.tiles[id]!.status}:${s.tiles[id]!.progress}`);
      check('every kind off: tiles · shelf · summary end the same', { tiles: tiles(off.state), shelf: off.state.artifacts.map((a) => a.id), summary: off.state.summary },
        { tiles: tiles(state), shelf: state.artifacts.map((a) => a.id), summary: state.summary });
    }

    ctx.recorder.event('desktop.stage-effects', { effects: effects.length, kinds: [...new Set(effects.map((e) => e.kind))].sort(), failures: failures.length });
    return failures.length ? { ok: false, reason: `${failures.length} check(s) failed`, diff: failures.join('\n') } : { ok: true };
  },
}];
