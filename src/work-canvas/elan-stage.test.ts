// DESKTOP-ELAN-STAGE — the stage reducer over the real demo run (real4 · 170 organ-event@1 lines, 12-03 15:58–16:13 UTC) and
// synthetic lines for what that run never did (scale-out · Pod down · autopsy · a burst). Literal expectations (rule 11): the
// policy below is a literal of its own, not the YAML, so a YAML edit cannot move these numbers.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { brainOf, foldStage, initialStage, interactionText, pulseSize, reduceStage, stageWires, tileElapsedMs, visibleTiles, type StageLine, type StagePolicy } from './elan-stage';
import { parseElanStagePolicy } from './elan-stage-policy';
import { workCanvasPolicy } from './work-policy';

const POLICY: StagePolicy = {
  // 출처: 내부 문서 `ELAN-STAGE-UX` §4 — the test's own literal policy (rule 11), not the YAML
  tiles: { membersMax: 3, focusKeys: 9, lastLineMax: 60, tickerMax: 4, progress: { start: 0.1, step: 0.25, cap: 0.8 } },
  bodies: {
    labels: { subagent: 'Subagent', 'child-harness': 'Child harness', 'hand-tab': 'Hand tab', pod: 'Pod', resident: 'In process' },
    fromRoute: { acp: 'child-harness', pod: 'pod' },
    captain: 'resident',
  },
  effects: {
    burstPerSecond: 8, keep: 500, staggerMs: 100, rippleRings: 3,
    // 출처: 내부 문서 `ELAN-STAGE-UX` §4 — literal pulse sizes of the test
    pulse: { base: 2.5, perLog2: 0.7, minSize: 3, maxSize: 8 },
    durationsMs: { bloom: 1, join: 1, pulse: 1, fly: 1, ripple: 1, beam: 1, divide: 1, checks: 1, flash: 1, shelf: 1, autopsy: 1, collapse: 1, decision: 1, shake: 1, handoff: 1, question: 1, answer: 1, reject: 1, wait: 1, signal: 1 },
  },
  feed: { retryMs: 1000 },
  // 출처: 내부 문서 `ELAN-STAGE-UX` §4 — the test's own literal link numbers (rule 11)
  link: { sideMinWidthPx: 1200, sideWidthPct: 40, flashMs: 500, embedQuery: { embed: 'stage' } },
  colors: { fail: '#ff0000', ask: '#ee0000', ok: '#00ff00', doctor: '#6600ff', down: '#777777', captainGlow: '#0000ff', fallback: '#333333' },
  nodeKinds: { kinds: ['llm', 'code', 'decision', 'verify', 'human', 'unit', 'autopsy'], toolKind: { 'llm+tool': 'llm', judge: 'verify', 'llm-decision': 'decision' } },
  // 출처: 내부 문서 `ELAN-STAGE-UX` §8 — the test's own literal grammar (rule 11): every kind on
  grammar: {
    kinds: { goal: true, bloom: true, join: true, crown: true, fly: true, pulse: true, flash: true, ripple: true, ask: true, reply: true, checks: true, beam: true, divide: true, autopsy: true, shelf: true, done: true, collapse: true, decision: true, shake: true, handoff: true, question: true, answer: true, reject: true, wait: true, signal: true },
    petals: { fromScale: 0.5, staggerMs: 10 }, foldBack: { toScale: 0.5 }, shake: { px: 2 }, assignChipsMax: 4, decisionLabelMax: 50, summaryChipsMax: 5,
    interactions: { timelineMax: 5, wiresMax: 6, labelMax: 50, questionKinds: ['need', 'ask'], answerKinds: ['answer'], waitKinds: ['wait'] },
  },
};

const REAL4: StageLine[] = readFileSync(join(import.meta.dir, '..', '..', 'test', 'fixtures', 'organ-events', 'kd-real4.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as StageLine);
const upTo = (seq: number) => foldStage(REAL4.filter((l) => (l.seq as number) <= seq), POLICY);

describe('Elan stage reducer · KD real4 replay', () => {
  test('a chat stays a chat until the organ forms; organ.formed blooms five tiles with the run\'s colours', () => {
    expect(upTo(1).phase).toBe('chat');
    expect(upTo(1).goal).toBe('Every RFP work unit has an artifact that matches the RFP (sizes · budget · dates · deliverables), checked and shared');
    const s = upTo(2);
    expect(s.phase).toBe('bloomed');
    expect(s.order).toEqual(['elan-captain', 'elan-mice', 'elan-design', 'elan-admin', 'elan-promo']);
    expect(s.captain).toBe('elan-captain');
    expect(Object.values(s.tiles).map((t) => t.status)).toEqual(['joining', 'joining', 'joining', 'joining', 'joining']);
    expect(s.tiles['elan-design']!.color).toBe('#b4387a');
    expect(s.tiles['elan-design']!.deptLabel).toBe('디자인사업본부');
    expect(s.tiles['elan-captain']!.body).toEqual({ kind: 'resident', label: 'In process', derived: true });
    expect(s.effects.map((e) => e.kind)).toEqual(['goal', 'bloom']);
  });

  test('a signal to the organ draws radial lines to every other live tile with its name; member.joined lights a tile; assign flies a task card', () => {
    const s3 = upTo(3);
    const signal = s3.effects[s3.effects.length - 1]!;
    expect(signal).toMatchObject({ kind: 'signal', from: 'elan-captain', ids: ['elan-mice', 'elan-design', 'elan-admin', 'elan-promo'], color: '#1d2751', label: 'channel open: organ.kd-event-pr…' });
    expect(s3.interactions).toEqual([{ seq: 3, kind: 'signal', from: 'elan-captain', to: null, what: 'channel open: organ.kd-event-pr…' }]);
    expect(interactionText(s3, s3.interactions[0]!)).toBe('Captain → all: channel open: organ.kd-event-pr…');
    const s8 = upTo(8);
    expect(s8.tiles['elan-mice']!.name).toBe('MICE Elan');
    expect(s8.tiles['elan-mice']!.status).toBe('idle');
    expect(s8.tiles['elan-captain']!.status).toBe('running');
    const fly = s8.effects[s8.effects.length - 1]!;
    expect(fly).toMatchObject({ kind: 'fly', from: 'elan-captain', to: 'elan-mice', label: '3 tasks', color: '#5b5bd6' });
    expect(interactionText(s8, s8.interactions[s8.interactions.length - 1]!)).toBe('Captain → MICE: 3 tasks assigned');
    expect(s8.owners['proposal-draft']).toBe('elan-mice');
  });

  test('node lines fill a tile: current node, kind badge, brain badge, derived body, progress, last line', () => {
    const s = upTo(21);
    const mice = s.tiles['elan-mice']!;
    expect(mice.status).toBe('running');
    expect(mice.node).toBe('rfp-analyze');
    expect(mice.nodeLabel).toBe('RFP·과업지시서 분석 (마이스사업본부)');
    expect([mice.nodeKind, mice.nodeKindDerived]).toEqual(['llm', false]);
    expect(mice.brain).toBe('claude-sonnet-5');
    expect(mice.body).toEqual({ kind: 'child-harness', label: 'Child harness', derived: true });
    expect(mice.progress).toBe(0.35);
    expect(mice.since).toBe('2026-12-03T15:58:12.760Z');
    expect(tileElapsedMs(mice, s.clock)).toBe(1);
    expect(upTo(35).tiles['elan-admin']!.brain).toBe('gemini-4-neon-high');
    const done = upTo(26).tiles['elan-mice']!;
    expect([done.status, done.progress, done.lastLine]).toEqual(['done', 1, 'rfp-analyze → ok in 76s']);
    // elapsed stops at node.done (seq 26 · 15:59:28.294) however far the clock runs
    expect(tileElapsedMs(done, '2026-12-03T16:30:00.000Z')).toBe(75534);
    // a tool that is not a kind word goes through the board's table and is marked derived
    expect(upTo(124).tiles['elan-captain']!.nodeKind).toBe('decision');
    expect(upTo(124).tiles['elan-captain']!.nodeKindDerived).toBe(true);
  });

  test('a handoff to oneself turns the item over its tile; one to another Elan flies the item along the line (§8a)', () => {
    const s25 = upTo(25);
    expect(s25.effects[s25.effects.length - 1]).toMatchObject({ kind: 'handoff', from: 'elan-mice', to: 'elan-mice', label: 'requirements.json' });
    const s59 = upTo(59);
    expect(s59.effects[s59.effects.length - 1]).toMatchObject({ kind: 'handoff', from: 'elan-design', to: 'elan-promo', label: 'booth-v2.png', color: '#b4387a' });
    expect(s59.interactions.slice(-2).map((i) => interactionText(s59, i))).toEqual(['Design: booth-v2.png → its next step', 'Design → Promo: booth-v2.png handed over']);
  });

  test('Elan ↔ Elan question · answer · wait come from signal.sent kinds (§8a) and stand as wires', () => {
    const base = upTo(20);
    const t = '2026-12-03T16:00:00.000Z';
    const l = (seq: number, f: Record<string, unknown>): StageLine => ({ seq, at: t, organ: 'kd-event-prep', gen: 2, type: 'signal.sent', ...f });
    const q = reduceStage(base, l(900, { from: 'elan-promo', to: 'elan-captain', kind: 'need', text: 'which booth number?' }), POLICY);
    expect(q.effects[q.effects.length - 1]).toMatchObject({ kind: 'question', from: 'elan-promo', to: 'elan-captain', label: 'which booth number?' });
    expect(q.wires).toEqual([{ kind: 'question', from: 'elan-promo', to: 'elan-captain', label: 'which booth number?', seq: 900 }]);
    const a = reduceStage(q, l(901, { from: 'elan-captain', to: 'elan-promo', kind: 'answer', text: 'C-12' }), POLICY);
    expect(a.effects[a.effects.length - 1]).toMatchObject({ kind: 'answer', from: 'elan-captain', to: 'elan-promo' });
    expect(a.wires).toEqual([{ kind: 'answer', from: 'elan-promo', to: 'elan-captain', label: 'C-12', seq: 901 }]);
    const w = reduceStage(a, l(902, { from: 'elan-promo', to: 'elan-design', kind: 'wait', node: 'promo-video', on: ['booth-image-edit'], text: 'promo-video waits on booth-image-edit' }), POLICY);
    expect(w.wires.map((x) => [x.kind, x.from, x.to])).toEqual([['answer', 'elan-promo', 'elan-captain'], ['wait', 'elan-promo', 'elan-design']]);
    expect(w.interactions.map((i) => interactionText(w, i)).slice(-3)).toEqual([
      'Promo → Captain: asks «which booth number?»', 'Captain → Promo: answers «C-12»', 'Promo ⋯ Design: waits for 전시부스 이미지 부분 수정 (디자인사업본부)',
    ]);
    // A handoff that names no sender node (or another one) clears nothing; the one carrying the waited-on node removes the line.
    const none = foldStage([
      { seq: 903, at: t, organ: 'kd-event-prep', gen: 2, type: 'handoff', from: 'elan-design', to: 'elan-promo', artifact: 'design/x.png', node: 'promo-video' },
      { seq: 904, at: t, organ: 'kd-event-prep', gen: 2, type: 'handoff', from: 'elan-design', to: 'elan-promo', artifact: 'design/y.png', node: 'promo-video', fromNode: 'booth-image' },
    ], POLICY, w);
    expect(none.wires.map((x) => x.kind)).toEqual(['answer', 'wait']);
    // the right dependency into a node that is not waiting on it: nothing clears either
    const elsewhere = reduceStage(none, { seq: 906, at: t, organ: 'kd-event-prep', gen: 2, type: 'handoff', from: 'elan-design', to: 'elan-promo', node: 'cover-note', fromNode: 'booth-image-edit' }, POLICY);
    expect(elsewhere.wires.map((x) => x.kind)).toEqual(['answer', 'wait']);
    const h = reduceStage(elsewhere, { seq: 907, at: t, organ: 'kd-event-prep', gen: 2, type: 'handoff', from: 'elan-design', to: 'elan-promo', artifact: 'design/booth-v2.png', node: 'promo-video', fromNode: 'booth-image-edit' }, POLICY);
    expect(h.wires.map((x) => x.kind)).toEqual(['answer']);
    // Static lines: the standing wires always; the recent interactions only when asked (reduce-motion).
    expect(stageWires(w, POLICY, { recent: false }).map((x) => [x.kind, x.dashed, x.bubble])).toEqual([['answer', false, false], ['wait', true, false]]);
    expect(stageWires(q, POLICY, { recent: false }).map((x) => [x.kind, x.dashed, x.bubble])).toEqual([['question', true, true]]);
    const off: StagePolicy = { ...POLICY, grammar: { ...POLICY.grammar, kinds: { ...POLICY.grammar.kinds, wait: false } } };
    expect(stageWires(w, off, { recent: false }).map((x) => x.kind)).toEqual(['answer']);
  });

  test('§8a edges: two waits between one pair — one node handed over keeps the other; open wires past wiresMax stay in the state; a signal to a role draws nothing', () => {
    const base = upTo(20);
    const t = '2026-12-03T16:00:00.000Z';
    const l = (seq: number, f: Record<string, unknown>): StageLine => ({ seq, at: t, organ: 'kd-event-prep', gen: 2, type: 'signal.sent', ...f });
    const two = foldStage([
      l(900, { from: 'elan-admin', to: 'elan-mice', kind: 'wait', node: 'budget-plan', on: ['rfp-crosscheck'] }),
      l(901, { from: 'elan-admin', to: 'elan-mice', kind: 'wait', node: 'workbook-write', on: ['proposal-draft'] }),
    ], POLICY, base);
    expect(two.wires.map((w) => [w.kind, w.nodes, w.on])).toEqual([['wait', ['budget-plan', 'workbook-write'], ['rfp-crosscheck', 'proposal-draft']]]);
    const one = reduceStage(two, { seq: 902, at: t, organ: 'kd-event-prep', gen: 2, type: 'handoff', from: 'elan-mice', to: 'elan-admin', node: 'budget-plan', fromNode: 'rfp-crosscheck' }, POLICY);
    expect(one.wires.map((w) => [w.kind, w.on])).toEqual([['wait', ['proposal-draft']]]);
    // 7 open questions (wiresMax 6 in this policy): all stay in the state, the page draws the newest 6
    const pairs = [['elan-promo', 'elan-captain'], ['elan-mice', 'elan-design'], ['elan-promo', 'elan-admin'], ['elan-mice', 'elan-captain'], ['elan-promo', 'elan-design'], ['elan-mice', 'elan-admin'], ['elan-admin', 'elan-captain']];
    const asks = foldStage(pairs.map(([from, to], i) => l(910 + i, { from, to, kind: 'ask', text: `q${i}` })), POLICY, base);
    expect(asks.wires.length).toBe(7);
    expect(stageWires(asks, POLICY, { recent: false }).map((w) => w.label)).toEqual(['q1', 'q2', 'q3', 'q4', 'q5', 'q6']);
    // to a role name (no tile, not the organ): no effect, no timeline entry — the ticker still has it
    const role = reduceStage(base, l(920, { from: 'elan-captain', to: 'doctor', kind: 'reap', text: 'slot down' }), POLICY);
    expect([role.effects.length - base.effects.length, role.interactions.length - base.interactions.length, role.ticker[role.ticker.length - 1]!.seq]).toEqual([0, 0, 920]);
    // no addressee at all: the same (only an explicit `to: organ` draws radial lines)
    const bare = reduceStage(base, l(921, { from: 'elan-captain', text: 'no addressee' }), POLICY);
    expect(bare.effects.length - base.effects.length).toBe(0);
    // a shared line with no sharer draws nothing (no guessed sharer)
    const anon = reduceStage(base, { seq: 922, at: t, organ: 'kd-event-prep', gen: 2, type: 'shared', target: 'https://example.invalid/p' }, POLICY);
    expect(anon.effects.length - base.effects.length).toBe(0);
  });

  test('an ask holds a «?» on the asking tile until the person replies', () => {
    const asked = upTo(50);
    expect(asked.tiles['elan-design']!.status).toBe('needs-you');
    expect(asked.tiles['elan-design']!.ask).toBe('Design Elan asks the person: which part of the booth image …');
    expect(asked.tiles['elan-design']!.askNode).toBe('edit-request');
    expect(asked.effects[asked.effects.length - 1]).toMatchObject({ kind: 'ask', to: 'elan-design', color: '#ee0000' });
    const replied = upTo(51);
    expect(replied.tiles['elan-design']!.ask).toBe(null);
    expect(replied.tiles['elan-design']!.askNode).toBe(null);
    expect(replied.tiles['elan-design']!.status).toBe('running');
    expect(replied.effects[replied.effects.length - 1]).toMatchObject({ kind: 'reply', to: 'elan-design' });
  });

  test('20 checks in one second are one sweep; the failed one opens a send-back that ripples red back to the maker', () => {
    const s = upTo(116);
    const sweeps = s.effects.filter((e) => e.kind === 'checks');
    expect(sweeps.length).toBe(1);
    expect(sweeps[0]!.items!.length).toBe(20);
    expect(sweeps[0]!.count).toBe(20);
    expect(sweeps[0]!.items!.filter((c) => !c.ok).map((c) => c.label)).toEqual(['Zone: has led']);
    expect(s.sendBack).toBe(true);
    const back = upTo(123);
    expect(back.sendBack).toBe(false);
    expect(back.tiles['elan-design']!.status).toBe('rework');
    expect(back.effects.slice(-3).map((e) => [e.kind, e.from ?? null, e.to, e.red ?? false])).toEqual([
      ['reject', 'elan-captain', 'elan-design', true],
      ['ripple', null, 'elan-design', true],
      ['shake', 'elan-captain', 'elan-design', true],
    ]);
    // conflict-resolved (seq 122) put the captain's decision card up, red because the failed check was still open.
    const decision = upTo(122).effects.filter((e) => e.kind === 'decision');
    expect(decision.map((e) => [e.seq, e.to, e.red, e.label])).toEqual([
      [122, 'elan-captain', true, 'send-back — RFP p.3이 요구한 존이 패키지에서 빠져 있어 클라이언트가 보기…'],
    ]);
  });

  test('assign cards carry one chip per task (ELAN-STAGE-UX §8)', () => {
    const s = upTo(20);
    expect(s.effects.filter((e) => e.kind === 'fly' && e.from === 'elan-captain' && e.chips !== undefined).map((e) => [e.to, e.chips])).toEqual([
      ['elan-mice', 3], ['elan-design', 6], ['elan-admin', 2], ['elan-promo', 1], ['elan-captain', 5],
    ]);
  });

  test('a kind switched off in the grammar draws nothing; the tile still changes', () => {
    const off: StagePolicy = { ...POLICY, grammar: { ...POLICY.grammar, kinds: { ...POLICY.grammar.kinds, decision: false, shake: false } } };
    const s = foldStage(REAL4.filter((l) => (l.seq as number) <= 123), off);
    expect(s.effects.some((e) => e.kind === 'decision' || e.kind === 'shake')).toBe(false);
    expect(s.tiles['elan-design']!.status).toBe('rework');
    expect(s.effects.slice(-2).map((e) => e.kind)).toEqual(['reject', 'ripple']);
  });

  test('aggregate converges beams from the four member tiles on the captain', () => {
    const s = upTo(135);
    const beam = s.effects.filter((e) => e.kind === 'beam').pop()!;
    expect(beam).toMatchObject({ to: 'elan-captain', ids: ['elan-mice', 'elan-design', 'elan-admin', 'elan-promo'] });
    expect(s.tiles['elan-captain']!.nodeLabel).toBe('제안 패키지');
  });

  test('the whole run: dissolves into one chat with 20 artifacts on the shelf and the lesson kept', () => {
    const s = foldStage(REAL4, POLICY);
    expect(s.phase).toBe('dissolved');
    expect(s.lastSeq).toBe(170);
    expect(s.summary).toBe('kd-event-prep dissolved — goal met — every unit done');
    expect(s.lesson).toBe('17 done · 0 left over 5 task Elan run(s) · 0 resplit · 0 re-election · 0 hand wait — goal met — every unit done');
    expect(s.artifacts.length).toBe(20);
    expect(s.effects.filter((e) => e.kind === 'collapse').length).toBe(1);
    expect(s.effects.filter((e) => e.kind === 'checks').map((e) => e.items!.length)).toEqual([20, 20]);
    const ids = s.effects.map((e) => e.id);
    expect(ids).toEqual([...ids].sort((a, b) => a - b));
  });

  test('calm when idle: a line already seen changes nothing (same object, no new effect)', () => {
    const s = foldStage(REAL4, POLICY);
    expect(reduceStage(s, REAL4[10]!, POLICY)).toBe(s);
    expect(foldStage([], POLICY, s)).toBe(s);
  });
});

describe('Elan stage reducer · synthetic lines', () => {
  const at = (s: number) => `2026-12-04T00:00:${String(s).padStart(2, '0')}.000Z`;
  const head: StageLine[] = [
    { seq: 1, at: at(0), organ: 'o', gen: 1, type: 'organ.formed', depts: { captain: { elan: 'cap', color: '#111111' }, build: { elan: 'b', color: '#222222' } } },
    { seq: 2, at: at(1), organ: 'o', gen: 1, type: 'member.joined', member: { id: 'b', name: 'Build Elan', dept: 'build', body: 'pod' } },
  ];

  test('scale-out divides a tile; Pod down then autopsy greys it with a doctor halo', () => {
    const s = foldStage([...head,
      { seq: 3, at: at(2), organ: 'o', gen: 1, type: 'scale.out', from: 'b', member: { id: 'b-2', body: 'subagent' }, text: '6 runs — split' },
      { seq: 4, at: at(3), organ: 'o', gen: 1, type: 'member.down', member: 'b-2', text: 'Pod preempted' },
      { seq: 5, at: at(4), organ: 'o', gen: 1, type: 'autopsy', member: 'b-2', text: 'lease returned' },
    ], POLICY);
    expect(s.tiles.b!.body).toEqual({ kind: 'pod', label: 'Pod', derived: false });
    expect(s.tiles['b-2']).toMatchObject({ name: 'Build Elan · 2', parent: 'b', color: '#222222', status: 'down', doctor: true, body: { kind: 'subagent', label: 'Subagent', derived: false } });
    expect(s.effects.map((e) => e.kind)).toEqual(['bloom', 'join', 'divide', 'ripple', 'autopsy', 'pulse']);
    expect(s.effects[3]).toMatchObject({ to: 'b-2', color: '#777777' });
    expect(s.effects[5]).toMatchObject({ from: 'b-2', to: 'cap', color: '#6600ff' });
  });

  test('a burst over 8 per second folds into the last effect with a count', () => {
    const burst: StageLine[] = Array.from({ length: 11 }, (_, i) => ({ seq: 3 + i, at: '2026-12-04T00:00:05.100Z', organ: 'o', gen: 1, type: 'signal.sent', from: 'b', to: 'cap', text: 'x' }));
    const s = foldStage([...head, ...burst], POLICY);
    const pulses = s.effects.filter((e) => e.kind === 'pulse');
    expect(pulses.length).toBe(8);
    expect(pulses.map((p) => p.count)).toEqual([1, 1, 1, 1, 1, 1, 1, 4]);
  });

  test('a failed check naming its maker ripples red there at once', () => {
    const s = foldStage([...head, { seq: 3, at: at(6), organ: 'o', gen: 1, type: 'consistency-check', maker: 'b', checks: [{ label: 'Size', ok: false }] }], POLICY);
    expect(s.effects.slice(-1)[0]).toMatchObject({ kind: 'ripple', from: 'cap', to: 'b', red: true, color: '#ff0000' });
  });

  test('a new generation starts the stage over', () => {
    const s = foldStage([...head, { seq: 3, at: at(9), organ: 'o', gen: 2, type: 'goal.received', goal: 'again' }], POLICY);
    expect([s.phase, s.gen, s.order.length, s.goal]).toEqual(['chat', 2, 0, 'again']);
  });

  test('more members than membersMax fold into a group tile', () => {
    const many = foldStage([{ seq: 1, at: at(0), organ: 'o', gen: 1, type: 'organ.formed', depts: {
      captain: { elan: 'c' }, a: { elan: 'a' }, b: { elan: 'b' }, d: { elan: 'd' }, e: { elan: 'e' }, f: { elan: 'f' } } }], POLICY);
    expect(visibleTiles(many, POLICY)).toEqual({ shown: ['c', 'a', 'b', 'd'], folded: ['e', 'f'] });
  });

  test('helpers: pulse size by text length, brain from a structured field or the driver note', () => {
    expect([pulseSize('', POLICY.effects.pulse), pulseSize('x'.repeat(30), POLICY.effects.pulse), pulseSize('x'.repeat(100000), POLICY.effects.pulse)]).toEqual([3.2, 6, 8]);
    expect(brainOf({ brain: { route: 'acp:codex', model: 'gpt-6' } })).toEqual({ route: 'acp:codex', model: 'gpt-6' });
    expect(brainOf({ note: 'X thinking — n (acp:antigravity · agy:gemini-4-neon-high)' })).toEqual({ route: 'acp:antigravity', model: 'gemini-4-neon-high' });
    expect(brainOf({ note: 'plain note' })).toBe(null);
    expect(initialStage().phase).toBe('chat');
  });
});

describe('Elan stage policy', () => {
  const yaml = readFileSync(join(import.meta.dir, '..', '..', 'graphs', 'policies', 'elan-stage.yaml'), 'utf8');
  test('the checked-in YAML loads and carries the board\'s kind table', () => {
    const p = parseElanStagePolicy(yaml, workCanvasPolicy());
    expect(p.nodeKinds.toolKind.judge).toBe('verify');
    expect(p.bodies.fromRoute.acp).toBe('child-harness');
    expect(p.link.embedQuery).toEqual({ embed: 'stage' });
  });
  test('a broken file throws instead of falling back', () => {
    expect(() => parseElanStagePolicy(yaml.replace('captain: resident', 'captain: tank'), workCanvasPolicy())).toThrow('bodies.captain');
    expect(() => parseElanStagePolicy(yaml.replace('membersMax: 6', 'membersMax: 0'), workCanvasPolicy())).toThrow('tiles.membersMax');
    expect(() => parseElanStagePolicy(yaml.replace('sideWidthPct: 44', 'sideWidthPct: 100'), workCanvasPolicy())).toThrow('link.sideWidthPct');
    expect(() => parseElanStagePolicy(yaml.replace('embedQuery: { embed: stage }', 'embedQuery: {}'), workCanvasPolicy())).toThrow('link.embedQuery');
  });
});

test('the stage reducer delegates checklist folding and renderer projections', () => {
  const source = readFileSync(join(import.meta.dir, 'elan-stage.ts'), 'utf8');
  expect(source.match(/\bfunction (?:checkItemsOf|mergeChecks|interactionText|stageWires|visibleTiles|tileElapsedMs)\s*\(/g) ?? []).toEqual([]);
});

test('switching to another organ accepts its first sequence', () => {
  const policy = POLICY;
  const previous = foldStage([{ seq: 10, organ: 'old', gen: 1, type: 'organ.formed', depts: { captain: { elan: 'old-cap' } } }], policy);
  const next = reduceStage(previous, { seq: 1, organ: 'new', gen: 1, type: 'organ.formed', depts: { captain: { elan: 'new-cap' } } }, policy);
  expect([next.organ, next.lastSeq, next.captain]).toEqual(['new', 1, 'new-cap']);
});
