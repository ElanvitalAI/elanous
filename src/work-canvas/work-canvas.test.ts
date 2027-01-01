// DESKTOP-WORK-CANVAS · ARTIFACTS-LEDGER — the organ event store, the board fold, the shelf fold and the HTTP surface on a
// literal organ-event@1 run shaped like the demo event-prep run (real line shapes · trimmed). Every expectation is a literal
// (rule 11: no product constant or render function builds an expected value).
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createArtifactsLedger } from './artifacts-ledger.js';
import { graphRunEvents } from './graph-run-board.js';
import { createOrganEventStore } from './organ-event-store.js';
import { handleWorkCanvas } from './work-canvas-api.js';
import { workBoard } from './work-board.js';
import { parseWorkCanvasPolicy, workCanvasPolicy } from './work-policy.js';
import { parseOrganLog } from '../cli/work-canvas-cli.js';
import type { OrganEvent } from './organ-event.js';

const POLICY = workCanvasPolicy();
let dir = '';
let runRoot = '';
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'work-canvas-'));
  runRoot = join(dir, 'run');
  mkdirSync(join(runRoot, 'design'), { recursive: true });
  writeFileSync(join(runRoot, 'design', 'booth-v1.png'), 'PNGv1');
  writeFileSync(join(runRoot, 'design', 'booth-v2.png'), '0123456789');
});
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

const T = (s: number) => `2026-12-03T15:2${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}.000Z`;
const RUN = [
  { v: 1, seq: 1, at: T(0), organ: 'kd-event-prep', gen: 3, type: 'goal.received', goal: 'Every RFP unit has an artifact', project: 'NURION fair' },
  { v: 1, seq: 2, at: T(0), organ: 'kd-event-prep', gen: 3, type: 'organ.formed', title: 'Event prep organ',
    depts: { captain: { label: 'Captain', color: '#1d2751', elan: 'elan-captain' }, mice: { label: 'MICE', color: '#5b5bd6', elan: 'elan-mice' }, design: { label: 'Design', color: '#b4387a', elan: 'elan-design' } },
    nodes: [
      { id: 'rfp-analyze', label: 'RFP analysis', dept: 'mice', deps: [], tool: 'research' },
      { id: 'booth-image', label: 'Booth image', dept: 'design', deps: ['rfp-analyze'], tool: 'make' },
      { id: 'aggregate', label: 'Package check', dept: 'captain', deps: ['booth-image'], tool: 'verify' },
      { id: 'share', label: 'Share', dept: 'captain', deps: ['aggregate'], tool: 'remember' },
      { id: 'publish', label: 'Publish', dept: 'captain', deps: ['share'], tool: 'code' },
    ] },
  { v: 1, seq: 3, at: T(0), organ: 'kd-event-prep', gen: 3, type: 'member.joined', member: { id: 'elan-mice', name: 'MICE Elan', role: 'dept', dept: 'mice' } },
  { v: 1, seq: 4, at: T(0), organ: 'kd-event-prep', gen: 3, type: 'member.joined', member: { id: 'elan-design', name: 'Design Elan', role: 'dept', dept: 'design' } },
  { v: 1, seq: 5, at: T(1), organ: 'kd-event-prep', gen: 3, type: 'node.started', node: 'rfp-analyze', dept: 'mice', note: 'RFP analysis' },
  { v: 1, seq: 6, at: T(20), organ: 'kd-event-prep', gen: 3, type: 'node.progress', dept: 'mice', note: 'MICE Elan thinking' },
  { v: 1, seq: 7, at: T(66), organ: 'kd-event-prep', gen: 3, type: 'node.done', node: 'rfp-analyze', dept: 'mice', note: 'rfp-analyze → ok in 65s' },
  { v: 1, seq: 8, at: T(66), organ: 'kd-event-prep', gen: 3, type: 'handoff', from: 'elan-mice', to: 'elan-design', text: 'requirements → booth', artifact: 'mice/requirements.md', node: 'booth-image' },
  { v: 1, seq: 9, at: T(70), organ: 'kd-event-prep', gen: 3, type: 'node.started', node: 'booth-image', dept: 'design' },
  { v: 1, seq: 10, at: T(90), organ: 'kd-event-prep', gen: 3, type: 'artifact.produced', node: 'booth-image', dept: 'design', artifact: { id: 'design/booth-v1.png', kind: 'image', title: 'booth concept', url: 'design/booth-v1.png' } },
  { v: 1, seq: 11, at: T(95), organ: 'kd-event-prep', gen: 3, type: 'human.needed', node: 'booth-image', dept: 'design', ask: 'Which part should change?', who: 'instructor' },
];
const LATER = [
  { type: 'human.replied', at: T(110), gen: 3, node: 'booth-image', dept: 'design', who: 'instructor', text: 'logo on the left wall' },
  { type: 'artifact.produced', at: T(120), gen: 3, node: 'booth-image', dept: 'design', artifact: { id: 'design/booth-v2.png', kind: 'image', title: 'partial edit v2', version: 2, url: 'design/booth-v2.png' } },
  { type: 'node.done', at: T(121), gen: 3, node: 'booth-image', dept: 'design', note: 'ok' },
  { type: 'node.started', at: T(122), gen: 3, node: 'aggregate', dept: 'captain' },
];

function fresh() {
  const ledger = createArtifactsLedger(join(dir, 'artifacts'), POLICY);
  const store = createOrganEventStore({ dir: join(dir, 'organs'), policy: POLICY, ledger, now: () => new Date('2026-12-03T15:30:00.000Z') });
  return { ledger, store };
}
const api = (s: ReturnType<typeof fresh>, authorized = true) => (path: string, init?: RequestInit) =>
  handleWorkCanvas(new Request(`http://nexus${path}`, init), {
    authorize: () => authorized, store: s.store, ledger: s.ledger, policy: POLICY, graphRunsDir: join(dir, 'graph-runs'), now: () => new Date('2026-12-03T15:30:00.000Z'),
  });

test('WORK-POLICY — the shipped file parses; a column set that leaves a status out is refused', () => {
  expect(POLICY.board.columns.map((c) => c.label)).toEqual(['To do', 'Doing', 'Review', 'Needs you', 'Done']);
  expect(POLICY.store.waitMaxMs).toBe(25000);
  const broken = readFileSync(join(import.meta.dir, '..', '..', 'graphs', 'policies', 'work-canvas.yaml'), 'utf8').replace('status: [done]', 'status: [running]');
  expect(() => parseWorkCanvasPolicy(broken)).toThrow('leave status done without a column');
});

test('WORK-BOARD — mid-run: To do · Doing · Needs you · Done with owners, kinds and elapsed', () => {
  const board = workBoard(RUN as unknown as OrganEvent[], POLICY, new Date('2026-12-03T15:23:00.000Z'));
  expect(board.title).toBe('Event prep organ');
  expect(board.project).toBe('NURION fair');
  expect(board.progress).toEqual({ done: 1, total: 5 });
  const col = (id: string) => board.columns.find((c) => c.id === id)!.cards.map((c) => c.id);
  expect(col('todo')).toEqual(['aggregate', 'share', 'publish']);
  const publish = board.columns[0]!.cards.find((c) => c.id === 'publish')!;
  expect([publish.kind, publish.kindDerived]).toEqual(['code', false]);
  expect(col('doing')).toEqual([]);
  expect(col('review')).toEqual([]);
  expect(col('needs')).toEqual(['booth-image']);
  expect(col('done')).toEqual(['rfp-analyze']);
  const done = board.columns.find((c) => c.id === 'done')!.cards[0]!;
  expect(done.owner).toEqual({ kind: 'elan', id: 'elan-mice', name: 'MICE Elan', dept: 'mice', deptLabel: 'MICE', color: '#5b5bd6' });
  expect(done.kind).toBe('llm');
  expect(done.kindDerived).toBe(true);
  expect(done.elapsedMs).toBe(65000);
  expect(done.note).toBe('rfp-analyze → ok in 65s');
  const booth = board.columns.find((c) => c.id === 'needs')!.cards[0]!;
  expect([booth.node, booth.decision]).toEqual(['booth-image', null]);
  expect(booth.status).toBe('needs-you');
  expect(booth.ask).toBe('Which part should change?');
  expect(booth.owner.kind).toBe('human');
  expect(booth.owner.name).toBe('instructor');
  expect(booth.inputs).toEqual([{ from: 'elan-mice', text: 'requirements → booth', artifact: 'mice/requirements.md' }]);
  expect(booth.artifacts).toEqual(['design/booth-v1.png']);
  expect(booth.elapsedMs).toBe(110000);
});

test('WORK-BOARD — a running verify unit sits in Review; an older generation is not shown', () => {
  const old = { v: 1, seq: 0, at: T(0), organ: 'kd-event-prep', gen: 2, type: 'node.started', node: 'ghost', dept: 'mice' };
  const later = LATER.map((e, i) => ({ v: 1, seq: 12 + i, organ: 'kd-event-prep', ...e }));
  const board = workBoard([old, ...RUN, ...later] as unknown as OrganEvent[], POLICY, new Date('2026-12-03T15:23:00.000Z'));
  expect(board.columns.flatMap((c) => c.cards.map((x) => x.id)).includes('ghost')).toBe(false);
  const review = board.columns.find((c) => c.id === 'review')!.cards;
  expect(review.map((c) => [c.id, c.status, c.kind])).toEqual([['aggregate', 'verifying', 'verify']]);
  expect(board.columns.find((c) => c.id === 'done')!.cards.map((c) => c.id)).toEqual(['booth-image', 'rfp-analyze']);
});

test('ORGAN-STORE — append gives monotonic seqs, a waiting reader is woken by the append, artifacts are registered', async () => {
  const s = fresh();
  expect(s.store.append('kd-event-prep', RUN, { root: runRoot })).toEqual({ appended: 11, lastSeq: 11 });
  expect(s.store.read('kd-event-prep', 9)!.events.map((e) => e.seq)).toEqual([10, 11]);
  const waiting = s.store.wait('kd-event-prep', 11, 20000);
  setTimeout(() => s.store.append('kd-event-prep', LATER), 5);
  const page = await waiting;
  expect(page!.events.map((e) => e.type)).toEqual(['human.replied', 'artifact.produced', 'node.done', 'node.started']);
  expect(page!.events.map((e) => e.seq)).toEqual([12, 13, 14, 15]);
  expect(page!.done).toBe(false);
  expect(s.store.list().map((o) => [o.organ, o.title, o.project, o.lastSeq])).toEqual([['kd-event-prep', 'Event prep organ', 'NURION fair', 15]]);
  const shelf = s.ledger.list({ project: 'NURION fair' });
  expect(shelf.length).toBe(1);
  expect(shelf[0]!.title).toBe('partial edit v2');
  expect(shelf[0]!.version).toBe(2);
  expect(shelf[0]!.chain.map((c) => [c.version, c.title])).toEqual([[1, 'booth concept']]);
  expect(shelf[0]!.owner).toBe('Design Elan');
  expect(shelf[0]!.preview).toBe('image');
  expect(shelf[0]!.icon).toBe('image');
  expect(s.ledger.list({ project: 'other' })).toEqual([]);
});

test('ARTIFACTS-LEDGER — same id ⊕ same url updates in place; supersedes chains; a url outside the root has no file', () => {
  const s = fresh();
  s.store.append('org-a', [
    { type: 'artifact.produced', at: T(1), node: 'n', dept: 'd', artifact: { id: 'promo/a.mp4', kind: 'video', title: 'promo 16:9', url: 'promo/a.mp4' } },
    { type: 'artifact.produced', at: T(2), node: 'n', dept: 'd', artifact: { id: 'promo/a.mp4', kind: 'video', title: 'promo video 16:9', url: 'promo/a.mp4', thumb: 'promo/poster.png' } },
    { type: 'artifact.produced', at: T(3), node: 'n', dept: 'd', artifact: { id: 'sheet-2.xlsx', kind: 'sheet', title: 'budget fixed', url: 'sheet-2.xlsx', supersedes: 'sheet-1.xlsx' } },
    { type: 'artifact.produced', at: T(4), node: 'n', dept: 'd', artifact: { id: 'escape', kind: 'doc', title: 'outside', url: '../../etc/passwd' } },
  ], { root: runRoot });
  const shelf = s.ledger.list({ organ: 'org-a' });
  expect(shelf.map((a) => [a.title, a.version, a.thumb, a.hasFile])).toEqual([
    ['outside', 1, null, false],
    ['budget fixed', 1, null, true],
    ['promo video 16:9', 1, 'promo/poster.png', true],
  ]);
});

test('WORK-API — events page · long-poll · board · shelf · file with Range · owner only', async () => {
  const s = fresh();
  const call = api(s);
  expect((await api(s, false)('/v1/organs'))!.status).toBe(401);
  const post = await call('/v1/organs/kd-event-prep/events', { method: 'POST', body: JSON.stringify({ root: runRoot, events: [...RUN, ...LATER] }) });
  expect(await post!.json()).toEqual({ ok: true, appended: 15, lastSeq: 15 });
  expect((await call('/v1/organs/kd-event-prep/events', { method: 'POST', body: JSON.stringify({ root: 'relative/dir', events: [] }) }))!.status).toBe(400);
  const page = await (await call('/v1/organs/kd-event-prep/events?after=13'))!.json() as { organ: string; gen: number; events: { seq: number }[]; done: boolean };
  expect([page.organ, page.gen, page.events.map((e) => e.seq), page.done]).toEqual(['kd-event-prep', 3, [14, 15], false]);
  expect((await call('/v1/organs/nope/events'))!.status).toBe(404);
  const board = await (await call('/v1/organs/kd-event-prep/board'))!.json() as { board: { progress: { done: number; total: number } } };
  expect(board.board.progress).toEqual({ done: 2, total: 5 });
  const shelf = await (await call('/v1/artifacts?project=NURION%20fair'))!.json() as { artifacts: { id: string; chain: { id: string }[] }[] };
  expect(shelf.artifacts.length).toBe(1);
  const id = shelf.artifacts[0]!.id;
  const whole = await call(`/v1/artifacts/${id}/file`);
  expect([whole!.status, whole!.headers.get('content-type'), await whole!.text()]).toEqual([200, 'image/png', '0123456789']);
  const part = await call(`/v1/artifacts/${id}/file`, { headers: { range: 'bytes=2-5' } });
  expect([part!.status, part!.headers.get('content-range'), await part!.text()]).toEqual([206, 'bytes 2-5/10', '2345']);
  const v1 = await call(`/v1/artifacts/${shelf.artifacts[0]!.chain[0]!.id}/file`);
  expect(await v1!.text()).toBe('PNGv1');
  const direct = await call('/v1/artifacts', { method: 'POST', body: JSON.stringify({ project: 'NURION fair', owner: 'codex', artifact: { id: 'notes.md', kind: 'doc', title: 'notes' }, path: join(runRoot, 'design', 'booth-v1.png') }) });
  expect(((await direct!.json()) as { artifact: { owner: string } }).artifact.owner).toBe('codex');
  expect((await call('/v1/artifacts', { method: 'POST', body: JSON.stringify({ artifact: { id: 'x' }, path: 'rel/x' }) }))!.status).toBe(400);
  expect(await call('/v1/unrelated')).toBeNull();
});

test('GRAPH-RUN-BOARD — a graph runner v2 run folds onto the same board', () => {
  const lines = graphRunEvents({
    graphId: 'demo', runId: 'ed-x-abcdef', status: 'awaiting-approval', startedAt: T(0), path: ['a', 'b', 'c'],
    nodes: [
      { nodeId: 'a', ok: true, exit: 0, executed: true, startedAt: T(0), endedAt: T(5) },
      { nodeId: 'b', ok: false, exit: 2, executed: true, startedAt: T(5), endedAt: T(9), error: 'boom' },
    ],
    currentNode: { nodeId: 'c', startedAt: T(9) },
  });
  const board = workBoard(lines as unknown as OrganEvent[], POLICY, new Date('2026-12-03T15:21:00.000Z'));
  expect(board.columns.map((c) => [c.id, c.cards.map((x) => `${x.id}:${x.status}`)])).toEqual([
    ['todo', []], ['doing', []], ['review', ['b:failed']], ['needs', ['c:needs-you']], ['done', ['a:done']],
  ]);
});

test('REPLAY-LOG — JSONL, a JSON array and { events } all parse', () => {
  expect(parseOrganLog('{"type":"a"}\n{"type":"b"}\n').map((e) => e.type)).toEqual(['a', 'b']);
  expect(parseOrganLog('[{"type":"a"}]').map((e) => e.type)).toEqual(['a']);
  expect(parseOrganLog('{"events":[{"type":"c"}]}').map((e) => e.type)).toEqual(['c']);
});

test('STAGE-STALE-NEEDS-YOU-CARD — the organ kit\'s own ask/answer words close the card (no answered card left on Needs you)', () => {
  const s = fresh();
  const kit = [
    { type: 'organ.formed', at: T(0), gen: 1, title: 'Event prep', nodes: [{ id: 'budget', label: 'Budget', dept: 'admin' }] },
    { type: 'node.started', at: T(1), gen: 1, node: 'budget', dept: 'admin' },
    { type: 'node.done', at: T(30), gen: 1, node: 'budget', dept: 'admin' },
    { type: 'human.needed', at: T(31), gen: 1, node: 'ask-owner', ask: 'Schedule 9 weeks vs RFP 10 weeks', decision: 'D-20261203-02', choices: ['accept-with-note', 'rework-admin', 'stop'] },
    { type: 'human.answered', at: T(40), gen: 1, node: 'ask-owner', decision: 'D-20261203-02', choice: 'accept-with-note', by: 'owner' },
    { type: 'organ.dissolved', at: T(41), gen: 1, reason: 'goal met' },
  ];
  expect(s.store.append('kd-organ', kit)).toEqual({ appended: 6, lastSeq: 6 });
  const lines = s.store.all('kd-organ')!;
  expect(lines[3]!.decisionId).toBe('D-20261203-02');
  expect([lines[4]!.type, lines[4]!.decisionId, lines[4]!.who, lines[4]!.text]).toEqual(['human.replied', 'D-20261203-02', 'owner', 'accept-with-note']);
  const board = workBoard(lines, POLICY, new Date('2026-12-03T15:21:00.000Z'));
  const col = (id: string) => board.columns.find((c) => c.id === id)!.cards.map((c) => c.id);
  expect(col('needs')).toEqual([]);
  expect(col('doing')).toEqual([]);
  expect(col('done')).toEqual(['ask-owner', 'budget']);
});

test('STAGE-STALE-NEEDS-YOU-CARD — an Elan\'s own step that asked the person resumes (Doing), it is not marked done', () => {
  const board = workBoard([...RUN, { ...LATER[0], v: 1, seq: 12, organ: 'kd-event-prep' }] as unknown as OrganEvent[], POLICY, new Date('2026-12-03T15:23:00.000Z'));
  const col = (id: string) => board.columns.find((c) => c.id === id)!.cards.map((c) => c.id);
  expect(col('needs')).toEqual([]);
  expect(col('doing')).toEqual(['booth-image']);
});
