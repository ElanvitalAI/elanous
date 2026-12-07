// ELAN-STAGE-LIVE-RUN — what the first real mission (lecture-prep · 12-06 17:15–) showed the stage got wrong, pinned:
//   ① a busy door every tick re-split the parts and the stage grew 16 empty tiles (now: the refused slot leaves — member.left)
//   ② a person's steer reached the Elan's ledger but never the stage (now: one signal.sent kind steer onto the steered tile)
// Literal expectations (rule 11): the policy is the stage test's own literal, not the YAML.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { EFFECT_KINDS, foldStage, type StageLine, type StagePolicy } from './elan-stage';
import { elanEvents, organEvents } from '../kit/elan-organ/events';
import { parseOrganSpec } from '../kit/elan-organ/spec.js';
import { organTick, emptyBoard } from '../kit/elan-organ/tick.js';
import { parseOrganRetryPolicy } from '../kit/elan-organ/retry.js';

const POLICY: StagePolicy = {
  // 출처: 내부 문서 `ELAN-STAGE-UX` §4 — the test's own literal policy (rule 11), not the YAML
  tiles: { membersMax: 6, focusKeys: 9, lastLineMax: 120, tickerMax: 4, progress: { start: 0.1, step: 0.25, cap: 0.8 } },
  bodies: { labels: { subagent: 'Subagent', 'child-harness': 'Child harness', 'hand-tab': 'Hand tab', pod: 'Pod', resident: 'In process' }, fromRoute: { acp: 'child-harness' }, captain: 'resident' },
  // 출처: 내부 문서 `ELAN-STAGE-UX` §4 — literal effect numbers of this test
  effects: { burstPerSecond: 8, keep: 500, staggerMs: 100, rippleRings: 3, pulse: { base: 2.5, perLog2: 0.7, minSize: 3, maxSize: 8 },
    durationsMs: { bloom: 1, join: 1, pulse: 1, fly: 1, ripple: 1, beam: 1, divide: 1, checks: 1, flash: 1, shelf: 1, autopsy: 1, collapse: 1 } },
  feed: { retryMs: 1000 },
  link: { sideMinWidthPx: 1200, sideWidthPct: 40, flashMs: 500, embedQuery: { embed: 'stage' } },
  colors: { fail: '#ff0000', ask: '#ee0000', ok: '#00ff00', doctor: '#6600ff', down: '#777777', captainGlow: '#0000ff', fallback: '#333333' },
  nodeKinds: { kinds: ['llm', 'code', 'decision', 'verify', 'human', 'unit', 'autopsy'], toolKind: { 'llm+tool': 'llm', judge: 'verify', 'llm-decision': 'decision' } },
  // 출처: 내부 문서 `ELAN-STAGE-UX` §8 — the test's own literal grammar (rule 11): every kind on
  grammar: {
    kinds: Object.fromEntries(EFFECT_KINDS.map((k) => [k, true])) as StagePolicy['grammar']['kinds'],
    petals: { fromScale: 0.5, staggerMs: 10 }, foldBack: { toScale: 0.5 }, shake: { px: 2 }, assignChipsMax: 4, decisionLabelMax: 50, summaryChipsMax: 5,
    interactions: { timelineMax: 5, wiresMax: 6, labelMax: 50, questionKinds: ['need', 'ask'], answerKinds: ['answer'], waitKinds: ['wait'] },
  },
};

const at = '2026-12-06T08:15:24.116Z';
const l = (seq: number, type: string, f: Record<string, unknown> = {}): StageLine => ({ v: 1, seq, at, organ: 'lecture-prep', gen: 1, type, ...f }) as StageLine;
const head: StageLine[] = [
  l(1, 'goal.received', { goal: 'Every part of the lecture has an artifact', project: 'lecture-prep' }),
  l(2, 'organ.formed', { title: 'Lecture prep', depts: { outline: { label: 'Outline', color: '#5b5bd6' }, notice: { label: 'Notice', color: '#b8862b' } },
    nodes: [{ id: 'outline', label: 'Course outline (lecture-outline.md)', dept: 'outline', deps: [] }, { id: 'notice', label: 'Attendee notice (notice-email.md)', dept: 'notice', deps: [] }] }),
  l(3, 'member.joined', { member: { id: 'convener:convener', name: 'Captain Elan', role: 'captain' } }),
  l(4, 'captain.elected', { member: 'convener:convener', why: 'first up' }),
];

test('① a slot whose door refused leaves the stage — the busy door no longer grows empty tiles', () => {
  const spec = { id: 'lecture-prep' } as Parameters<typeof elanEvents>[1]['spec']; // elanEvents reads only the organ id
  // 출처: the run-1 ledger line (12-06 17:15 · lecture-prep) — the door's refusal on a loaded HQ
  const refused = elanEvents([{ kind: 'refused', slot: 'slot-1', role: 'mice', by: 'door', why: 'backend-failed: fleet codex: refused — no organ capacity on world host (cpu: 0 slots)' }], { spec, gen: 1, at, seq0: 10 });
  expect(refused.map(x => x.type)).toEqual(['signal.sent', 'member.left']);
  expect(refused[1]).toMatchObject({ member: 'slot-1', dept: 'mice' });
  // three ticks of refusals, then the door opens on slot-4: only the working Elan is a tile
  const ticks: StageLine[] = [];
  let seq = 4;
  for (const slot of ['slot-1', 'slot-2', 'slot-3']) {
    ticks.push(l(++seq, 'member.joined', { member: { id: slot, name: 'Notice Elan', role: 'dept', dept: 'notice' }, slot }));
    ticks.push(l(++seq, 'assign', { from: 'convener:convener', to: slot, tasks: ['notice'] }));
    ticks.push(l(++seq, 'signal.sent', { from: 'door', to: 'notice', kind: 'door-refused', slot, text: 'no organ capacity on world host (cpu: 0 slots)' }));
    ticks.push(l(++seq, 'member.left', { member: slot, dept: 'notice', why: 'no organ capacity' }));
  }
  ticks.push(l(++seq, 'member.joined', { member: { id: 'slot-4', name: 'Notice Elan', role: 'dept', dept: 'notice' }, slot: 'slot-4' }));
  ticks.push(l(++seq, 'assign', { from: 'convener:convener', to: 'slot-4', tasks: ['notice'] }));
  ticks.push(l(++seq, 'node.started', { node: 'notice', dept: 'notice', elan: 'elan-notice-writer-2', slot: 'slot-4', brain: { route: 'luna-default', family: 'codex', channel: 'native', model: 'gpt-6-luna' } }));
  const s = foldStage([...head, ...ticks], POLICY);
  expect(s.order).toEqual(['convener:convener', 'slot-4']);
  expect(s.tiles['slot-4']).toMatchObject({ status: 'running', node: 'notice', nodeLabel: 'Attendee notice (notice-email.md)' });
  // a slot that already worked does not vanish on a later member.left (only a never-started one does)
  const worked = foldStage([...head, ...ticks, l(++seq, 'member.left', { member: 'slot-4' })], POLICY);
  expect(worked.order).toEqual(['convener:convener', 'slot-4']);
});

test('② a person\'s steer is a line on the Elan it reached', () => {
  const s = foldStage([...head,
    l(5, 'member.joined', { member: { id: 'slot-4', name: 'Notice Elan', role: 'dept', dept: 'notice' }, slot: 'slot-4' }),
    l(6, 'node.started', { node: 'notice', dept: 'notice', elan: 'elan-notice-writer-2', slot: 'slot-4' }),
    // 출처: the run-3 ledger line (12-06 17:32:09 · eln elan steer elan-notice-writer-2)
    l(7, 'signal.sent', { from: 'person', who: 'OP (for the CEO)', to: 'slot-4', elan: 'elan-notice-writer-2', kind: 'steer', text: '메일 제목은 «[경동기획 AI 교육] 1월 4일 사전 준비 안내» 로 해 주세요.' }),
  ], POLICY);
  expect(s.tiles['slot-4']!.lastLine).toBe('Steer from OP (for the CEO): 메일 제목은 «[경동기획 AI 교육] 1월 4일 사전 준비 안내» 로 해 주세요.');
  expect(s.effects.at(-1)).toMatchObject({ kind: 'pulse', to: 'slot-4' });
  // the CLI's own shape (eln elan steer → to = the Elan id · slot) reaches a tile kept under its slot id
  const cli = foldStage([...head,
    l(5, 'member.joined', { member: { id: 'slot-4', name: 'Notice Elan', role: 'dept', dept: 'notice' }, slot: 'slot-4' }),
    l(6, 'signal.sent', { from: 'person', who: 'OP (for the CEO)', to: 'elan-notice-writer-2', slot: 'slot-4', elan: 'elan-notice-writer-2', kind: 'stop', text: 'cancel' }),
  ], POLICY);
  expect(cli.tiles['slot-4']!.lastLine).toBe('Stop from OP (for the CEO): cancel');
});

test('③ the daemon keeps a signal\'s own `kind` next to its type (only a line with no type reads kind as its type)', () => {
  const { normalizeOrganEvent } = require('./organ-event') as typeof import('./organ-event');
  const now = new Date(at);
  const r = normalizeOrganEvent({ type: 'signal.sent', from: 'person', to: 'elan-notice-writer-2', kind: 'steer', text: 'title' }, 'lecture-prep', 1, now);
  expect('event' in r && r.event).toMatchObject({ type: 'signal.sent', kind: 'steer' });
  const old = normalizeOrganEvent({ kind: 'node.done', node: 'outline' }, 'lecture-prep', 2, now);
  expect('event' in old && old.event).toMatchObject({ type: 'node.done' });
  expect('event' in old && 'kind' in old.event).toBe(false);
});

test('④ a refusal names a tile: the role\'s current Elan, else the refused slot (never the role name · ELAN-STAGE-UX §8a)', () => {
  const spec = { id: 'lecture-prep' } as Parameters<typeof elanEvents>[1]['spec'];
  const [withElan] = elanEvents([{ kind: 'refused', slot: 'slot-9', role: 'lab', by: 'door', why: 'lease-held', to: 'elan-lab-sheet-maker-4' }], { spec, gen: 1, at, seq0: 0 });
  expect(withElan).toMatchObject({ type: 'signal.sent', from: 'door', to: 'elan-lab-sheet-maker-4', dept: 'lab', kind: 'door-refused' });
  const [noElan] = elanEvents([{ kind: 'refused', slot: 'slot-9', role: 'lab', by: 'door', why: 'lease-held', to: null }], { spec, gen: 1, at, seq0: 0 });
  expect(noElan).toMatchObject({ to: 'slot-9' });
});


test('retry and blocked events keep the unit and original failure for the stage feed', () => {
  const spec = { id: 'lecture-prep' } as Parameters<typeof organEvents>[1]['spec'];
  const lines = organEvents([
    { kind: 'unit.retry-deferred', by: 'captain', slot: 'slot-1', units: ['outline'], why: 'world locations gate · train', shadow: false },
    { kind: 'unit.blocked', by: 'captain', slot: 'slot-2', units: ['outline'], why: 'world locations gate · train', shadow: false },
  ], { spec, gen: 1, at, seq0: 4, slotRole: () => 'outline' });
  expect(lines.map(({ type, unit, reason }) => ({ type, unit, reason }))).toEqual([
    { type: 'unit.retry-deferred', unit: 'outline', reason: 'world locations gate · train' },
    { type: 'unit.blocked', unit: 'outline', reason: 'world locations gate · train' },
  ]);
});

test('wall budget exhaustion signals stop before the stage sees dissolution', async () => {
  const spec = parseOrganSpec(readFileSync('graphs/loop-agents/_organs/dev-mission/organ.yaml', 'utf8')).spec!;
  const facts = { pending: [{ id: 'one', since: at }], members: { convener: 'up' as const }, hands: null };
  const initial = await organTick(spec, null, facts, emptyBoard(), new Date(at), { assign: async () => 'elan:test' });
  const expiredAt = Date.parse(at) + (spec.budget.wallMin + 1) * 60_000;
  const expired = await organTick(spec, initial.state, facts, initial.board, new Date(expiredAt), {});
  const ctx = { spec, gen: 1, at, seq0: 0, slotRole: () => 'part' };
  const lines = organEvents(expired.moves, ctx);
  expect(lines.filter(line => line.type === 'signal.sent' && line.kind === 'stop').map(line => line.to)).toEqual(['slot-1']);
  expect(lines.some(line => line.type === 'organ.dissolved')).toBe(false);
  const ended = await organTick(spec, expired.state, { ...facts, stages: { 'slot-1': 'failed' } }, expired.board, new Date(expiredAt + 1000), {});
  expect(organEvents(ended.moves, ctx).some(line => line.type === 'organ.dissolved')).toBe(true);
});

test('real retry decisions reach the stage event stream without early reassignment', async () => {
  const spec = parseOrganSpec(readFileSync('graphs/loop-agents/_organs/dev-mission/organ.yaml', 'utf8')).spec!;
  const t = Date.parse(at); const clock = (seconds: number) => new Date(t + seconds * 1000);
  const facts = { pending: [{ id: 'outline', since: at }], members: { convener: 'up' as const }, hands: null };
  let starts = 0;
  const deps = { retryPolicy: parseOrganRetryPolicy('version: 1\nretry: { backoff_s: 10, max_per_unit: 3 }\nstop: { grace_s: 60, kill_wait_ms: 2000 }\nlock: { wait_ms: 10000, retry_ms: 100 }'), assign: async () => `elan:${++starts}` };
  const initial = await organTick(spec, null, facts, emptyBoard(), clock(0), deps);
  const first = await organTick(spec, initial.state, { ...facts, stages: { 'slot-1': 'failed' }, failureReasons: { 'slot-1': 'world locations gate · train' } }, initial.board, clock(1), deps);
  const early = await organTick(spec, first.state, facts, first.board, clock(10), deps);
  expect(starts).toBe(1);
  const next = await organTick(spec, early.state, facts, early.board, clock(11), deps);
  const blocked = await organTick(spec, next.state, { ...facts, stages: { 'slot-2': 'failed' }, failureReasons: { 'slot-2': 'world locations gate · train' } }, next.board, clock(12), deps);
  expect(starts).toBe(2);
  const lines = organEvents([...first.moves, ...blocked.moves], { spec, gen: 1, at, seq0: 0, slotRole: () => 'outline' });
  expect(lines.filter(l => l.type === 'unit.retry-deferred' || l.type === 'unit.blocked').map(({ type, unit, reason }) => ({ type, unit, reason }))).toEqual([
    { type: 'unit.retry-deferred', unit: 'outline', reason: 'world locations gate · train' },
    { type: 'unit.blocked', unit: 'outline', reason: 'world locations gate · train' },
  ]);
});
