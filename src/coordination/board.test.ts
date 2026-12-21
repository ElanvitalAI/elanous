// CORE4-COUNCIL-WHOLE-BOARD — the pure board fold and its read seams (the night scene is supervisors/CORE4-COUNCIL-WHOLE-BOARD-PROOF).
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { boardCard, cardHoldsStage, core4Council, foldBoard, parseCore4Policy, recheckBoard, type BoardInputs } from './board.js';
import { leaseAnswers, liveBoardRead, loadCore4Policy, loopAddresses, writeBoard } from './board-live.js';
import { REPO } from './terrain-live.js';

const NOW = '2026-12-17T03:00:00.000Z';
const empty = (o: Partial<BoardInputs> = {}): BoardInputs => ({ at: NOW, windowMin: 120, supplier: 'GUARDIAN', sources: [{ id: 'x', ok: true, at: NOW, ref: 'x' }], terrain: null, pressure: null,
  stageSlots: null, desk: null, leases: null, spot: null, laneRooms: null, hostLedger: null, registry: null, rx: null, bodies: [], kpi: null, ...o });

test('the shipped core4 policy parses · four members · malformed is refused', () => {
  const p = loadCore4Policy();
  expect(Object.keys(p.members).sort()).toEqual(['COS', 'GUARDIAN', 'OP', 'TC']);
  expect(p.members.TC!.subs).toContain('GATE-DESK');
  expect(() => parseCore4Policy({ schema: 'core4-council@1', members: {} })).toThrow('four members');
  expect(() => parseCore4Policy({ schema: 'x' })).toThrow('schema');
});

test('loop addresses come from agent.yaml identity (COS = steward-mail · TC = tc-super-agent)', () => {
  const a = loopAddresses(join(REPO, 'graphs/loop-agents'));
  expect(a.get('COS')).toBe('steward-mail');
  expect(a.get('TC')).toBe('tc-super-agent');
  expect(a.get('GUARDIAN')).toBe('guardian');
});

test('lease answers join the response to its asker', () => {
  const rows = leaseAnswers([{ type: 'request', id: 'q1', by: 'GATE-DESK' }, { type: 'response', requestId: 'q1', at: NOW, lane: 'pregate', by: 'GUARDIAN', decision: 'refused', grantedSlots: 0, why: 'w' }]);
  expect(rows).toEqual([{ at: NOW, lane: 'pregate', by: 'GUARDIAN', requestBy: 'GATE-DESK', decision: 'refused', slots: 0, why: 'w' }]);
});

test('an unreadable source is named (COS) and the board is not measurable', () => {
  const b = foldBoard(empty({ sources: [{ id: 'host@1', ok: false, at: null, ref: 'eln host list', error: 'boom' }] }));
  expect(b.measurable).toBe(false);
  expect(b.contradictions.map(c => `${c.kind}:${c.owner}`)).toEqual(['source-unreadable:COS']);
});

test('the board id hashes what was read, not when', () => {
  const a = foldBoard(empty()); const b = foldBoard(empty({ at: '2026-12-17T03:05:00.000Z' }));
  expect(a.id).toBe(b.id);
  expect(foldBoard(empty({ kpi: { landsPerHour: 3, greensPerHour: null } })).id).not.toBe(a.id);
});

test('a down registry row that still reports fresh load is a mismatch (reach, not death)', () => {
  const b = foldBoard(empty({ hostLedger: [{ id: 'h', lifecycle: 'owned', health: 'healthy', registryHealth: 'down', state: 'active', serving: true, roles: [] }],
    registry: [{ id: 'h', state: 'active', health: 'down', registered: true, loadFresh: true }] }));
  expect(b.hosts.mismatches.map(m => m.why)).toEqual(['registry down · 부하 보고는 신선 (도달 경로만 막힘?)']);
});

test('a seat owner is unknown (not dead) · an actor missing from the map has no body', () => {
  const b = foldBoard(empty({ rx: [{ id: 'r1', stage: 'ready', owner: 'OP', holder: 'OP', due: '2027-01-01T00:00:00Z', status: 'open', from: 't' },
    { id: 'r2', stage: 'ready', owner: 'GHOST', holder: 'GHOST', due: '2027-01-01T00:00:00Z', status: 'open', from: 't' }],
    bodies: [{ actor: 'OP', kind: 'seat', alive: null, lastTickAt: null, deputy: null, up: 'CROWN' }] }));
  expect(b.rx.map(r => r.ownerAlive)).toEqual([null, false]);
  expect(b.contradictions.filter(c => c.kind === 'rx-owner-no-body').map(c => c.owner)).toEqual(['OP']);
});

test('no judgement contradiction → no recheck · card holds nothing · stale card holds nothing', () => {
  const p = loadCore4Policy();
  const b = foldBoard(empty());
  expect(recheckBoard(b, b).rechecked).toBe(false);
  const card = boardCard(b, core4Council(b, p, []), 'GUARDIAN');
  expect(cardHoldsStage(card, 'test', Date.parse(NOW), p.cardMaxAgeMin)).toBeNull();
  expect(cardHoldsStage({ ...card, holds: [{ stage: 'pregate', slotStage: 'test', why: 'x' }] }, 'test', Date.parse(NOW) + 60 * 60_000, p.cardMaxAgeMin)).toBeNull();
});

test('board.read: a fresh card is the input · a stale one starts ONE detached re-read (single flight)', () => {
  const root = mkdtempSync(join(tmpdir(), 'board-read-'));
  try {
    const p = loadCore4Policy(); let spawned = 0;
    const b = foldBoard(empty());
    writeBoard(root, { board: b, tick: core4Council(b, p, []), confirmed: [], transient: [] }, { GUARDIAN: 'guardian' });
    const now = Date.parse(NOW);
    expect(liveBoardRead(root, 'guardian', now, p, () => { spawned++; }).fresh).toBe(true);
    expect(spawned).toBe(0);
    const later = now + (p.cardMaxAgeMin + 1) * 60_000;
    expect(liveBoardRead(root, 'guardian', later, p, () => { spawned++; }).refreshing).toBe(true);
    expect(liveBoardRead(root, 'guardian', later + 1000, p, () => { spawned++; }).refreshing).toBe(false);
    expect(spawned).toBe(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// ── #47072 r1 fixes ────────────────────────────────────────────────────────────────────────────────────────────────────────────
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { parse } from 'yaml';
import { boardRead, runAgentBody } from '../loop-agent/v3/kind-runners.js';
import { liveBoardInputs, takeRefreshStamp } from './board-live.js';

test('m1 · a missing capacity ledger / council state is an unreadable source, never «no refusals»', async () => {
  const root = mkdtempSync(join(tmpdir(), 'board-missing-'));
  try {
    const inp = await liveBoardInputs({ stateRoot: root, seatState: root, now: new Date(NOW) });
    const src = Object.fromEntries(inp.sources.map(s => [s.id, s.ok]));
    expect(src.leases).toBe(false);
    expect(src['council-rx']).toBe(false);
    expect(inp.leases).toBeNull();
    const b = foldBoard(inp);
    expect(b.measurable).toBe(false);
    expect(b.contradictions.filter(c => c.kind === 'source-unreadable').map(c => c.key)).toEqual(expect.arrayContaining(['source-unreadable:-:COS:leases', 'source-unreadable:-:COS:council-rx']));
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('m2 · bodies unread = owners unknown (no deputy) · bodies read and the owner absent = no body', () => {
  const rx = [{ id: 'r1', stage: 'pregate', owner: 'TC', holder: 'TC', due: '2027-01-01T00:00:00Z', status: 'open', from: 't' }];
  const unread = foldBoard(empty({ rx, bodies: null }));
  expect(unread.rx[0]!.ownerAlive).toBeNull();
  expect(unread.contradictions.some(c => c.kind === 'rx-owner-no-body')).toBe(false);
  const read = foldBoard(empty({ rx, bodies: [{ actor: 'TC', kind: 'loop', alive: false, lastTickAt: null, deputy: null, up: 'OP' }] }));
  expect(read.rx[0]!.deputy).toBe('OP');
});

test('should · two unreadable sources are two contradictions (not folded into the first)', () => {
  const b = foldBoard(empty({ sources: [{ id: 'a', ok: false, at: null, ref: 'a' }, { id: 'b', ok: false, at: null, ref: 'b' }] }));
  expect(b.contradictions.filter(c => c.kind === 'source-unreadable')).toHaveLength(2);
});

test('should · the refresh stamp is single flight (exclusive create · stale moved aside once)', () => {
  const root = mkdtempSync(join(tmpdir(), 'board-stamp-'));
  try {
    const p = join(root, 'refresh.lock'); const now = Math.floor(Date.parse(NOW) / 60_000) * 60_000;
    expect(takeRefreshStamp(p, 'a', now, 60_000)).toBe(true);
    expect(takeRefreshStamp(p, 'b', now + 1000, 60_000)).toBe(false);   // same window · the live lock is never moved
    expect(takeRefreshStamp(p, 'c', now + 120_000, 60_000)).toBe(true);
    expect(takeRefreshStamp(p, 'd', now + 120_500, 60_000)).toBe(false);
    expect(JSON.parse(readFileSync(`${p}.${Math.floor((now + 120_000) / 60_000)}`, 'utf8')).by).toBe('c');
    expect(readdirSync(root).filter(f => f.startsWith('refresh.lock'))).toEqual([`refresh.lock.${Math.floor((now + 120_000) / 60_000)}`]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('m3 · board.read never stops the TC tick — a failing read is ok and the real TC body walks on to its organ node', async () => {
  const root = mkdtempSync(join(tmpdir(), 'board-tc-'));
  try {
    const notDir = join(root, 'a-file'); writeFileSync(notDir, 'x');   // mkdir under a file throws inside liveBoardRead
    const r = await boardRead({ stateRoot: notDir, agentId: 'tc-super-agent', nowMs: Date.parse(NOW) });
    expect(r.outcome).toBe('ok');
    expect((r.summary as { error?: string }).error).toBeTruthy();
    const y = parse(readFileSync(join(REPO, 'graphs/loop-agents/tc-super-agent/agent.yaml'), 'utf8')) as { body: { entry_node: string; terminal_nodes: string[]; nodes: { node_id: string; kind: string; max_visits?: number }[]; edges: { from: string; map: Record<string, string> }[] } };
    expect(y.body.entry_node).toBe('board');
    let organ = 0;
    const walked = await runAgentBody({ agentId: 'tc-super-agent', stateRoot: notDir, nowMs: Date.parse(NOW),
      body: { entry: y.body.entry_node, terminal: y.body.terminal_nodes, nodes: y.body.nodes, edges: y.body.edges },
      runners: { 'board.read': boardRead, 'elan-organ.observe': async () => { organ++; return { summary: {}, text: 'organ', outcome: 'off' }; } } });
    expect(walked.failed).toBeNull();
    expect(walked.runs.map(x => `${x.node}:${x.outcome}`).slice(0, 2)).toEqual(['board:ok', 'organ:ok']);
    expect(organ).toBe(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
