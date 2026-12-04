// DESKTOP-ELAN-STAGE — the stage reducer over the real KD run (real4 · 170 organ-event@1 lines, 12-03 15:58–16:13 UTC) and
// synthetic lines for what that run never did (scale-out · Pod down · autopsy · a burst). Literal expectations (rule 11): the
// policy below is a literal of its own, not the YAML, so a YAML edit cannot move these numbers.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { brainOf, foldStage, initialStage, pulseSize, reduceStage, tileElapsedMs, visibleTiles, type StageLine, type StagePolicy } from './elan-stage';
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
    durationsMs: { bloom: 1, join: 1, pulse: 1, fly: 1, ripple: 1, beam: 1, divide: 1, checks: 1, flash: 1, shelf: 1, autopsy: 1, collapse: 1 },
  },
  feed: { retryMs: 1000 },
  // 출처: 내부 문서 `ELAN-STAGE-UX` §4 — the test's own literal link numbers (rule 11)
  link: { sideMinWidthPx: 1200, sideWidthPct: 40, flashMs: 500, embedQuery: { embed: 'stage' } },
  colors: { fail: '#ff0000', ask: '#ee0000', ok: '#00ff00', doctor: '#6600ff', down: '#777777', captainGlow: '#0000ff', fallback: '#333333' },
  nodeKinds: { kinds: ['llm', 'code', 'decision', 'verify', 'human', 'unit', 'autopsy'], toolKind: { 'llm+tool': 'llm', judge: 'verify', 'llm-decision': 'decision' } },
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

  test('a signal to the organ pulses every other live tile; member.joined lights a tile; assign flies a task card', () => {
    const s3 = upTo(3);
    const pulse = s3.effects[s3.effects.length - 1]!;
    expect(pulse).toMatchObject({ kind: 'pulse', from: 'elan-captain', ids: ['elan-mice', 'elan-design', 'elan-admin', 'elan-promo'], color: '#1d2751' });
    const s8 = upTo(8);
    expect(s8.tiles['elan-mice']!.name).toBe('MICE Elan');
    expect(s8.tiles['elan-mice']!.status).toBe('idle');
    expect(s8.tiles['elan-captain']!.status).toBe('running');
    const fly = s8.effects[s8.effects.length - 1]!;
    expect(fly).toMatchObject({ kind: 'fly', from: 'elan-captain', to: 'elan-mice', label: '3 tasks', color: '#5b5bd6' });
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

  test('a handoff to oneself turns in place; one to another Elan flies a card', () => {
    const s25 = upTo(25);
    // 출처: 내부 문서 `ELAN-STAGE-UX` §4 — a turn in place is the smallest pulse (minSize 3 of the test policy)
    expect(s25.effects[s25.effects.length - 1]).toMatchObject({ kind: 'pulse', from: 'elan-mice', to: 'elan-mice', size: 3 });
    const s59 = upTo(59);
    expect(s59.effects[s59.effects.length - 1]).toMatchObject({ kind: 'fly', from: 'elan-design', to: 'elan-promo', label: '⇢ booth-v2.png', color: '#b4387a' });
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
    expect(back.effects.slice(-2).map((e) => [e.kind, e.from ?? null, e.to, e.red ?? false])).toEqual([
      ['pulse', 'elan-captain', 'elan-design', true],
      ['ripple', null, 'elan-design', true],
    ]);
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
