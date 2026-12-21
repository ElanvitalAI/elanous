// LOOP-AGENT-SPACE — membership (agent.yaml space: · L0 default) · liveness · the els rows · the view tab plan · the screen.
// Expectations are independent literals (rule 11).
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DEFAULT_ORG, orgSpaceOfSeat } from '../../org/org-map.js';
import { findAgent, loopMembership, readAgents } from '../../kit/supervisor-index/owners.js';
import { lintAgentYaml } from './agent-yaml.js';
import { loopElsRows, loopLiveness, loopSeatState, loopViewPaneAgent, parseLoopViewPolicy, placeLoopViewTabs, planLoopViewTabs, readLoopViewTabs, wakeCadenceMin, writeLoopViewTab, loadLoopViewPolicy } from './loop-view.js';
import { filterPanesBySeatState, parsePaneSeatStatus, statusBoardLines } from '../../els/seat-status.js';
import { formatKstStamp, renderLoopAgentView } from '../../tui/widgets/scenes/loop-agent-view.js';
import type { LoopViewSnapshot } from './loop-view.js';

const REPO = resolve(import.meta.dir, '../../..');
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), 'loop-view-')); dirs.push(d); return d; };

describe('membership', () => {
  test('the shipped tree keeps COS in OP, guardian in GRD and stage leads in TC', () => {
    const m = new Map(loopMembership(readAgents(REPO), DEFAULT_ORG).map(r => [r.id, r]));
    expect(m.get('steward-mail')).toEqual({ id: 'steward-mail', address: 'COS', space: 'OP', declared: true, l0: 'OP' });
    expect(m.get('guardian')).toEqual({ id: 'guardian', address: 'GUARDIAN', space: 'GRD', declared: true, l0: 'OP' }); // FEDERATION-YAML-1201 (#41531): duty escalation-parent → l0 OP · GRD-SPACE-ORG-RENAME: space GRD(옛 SUP) 는 agent.yaml 선언
    // ORG-SUPPLY-UNDER-TC (지시 12-18 13:4x «els OP 스페이스의 TC 소속은 TC 스페이스로»): dsp · brd · run-doctor declare TC
    expect(m.get('dsp')).toEqual({ id: 'dsp', address: 'DSP', space: 'TC', declared: true, l0: 'OP' });
    for (const id of ['brd', 'run-doctor']) expect(m.get(id)?.space).toBe('TC');
    expect(m.get('release-rocket')).toEqual({ id: 'release-rocket', address: 'RELEASE-ROCKET', space: 'TC', declared: true, l0: 'OP' }); // SELF-ESCALATION-GUARD (#42820 · agent.yaml supervisor): L0 = one step up = OP, never itself
    expect(m.get('judge-butler')?.space).not.toBe('TC');
  });
  test('orgSpaceOfSeat: a conversational seat is its own space · a loop-agent seat climbs the ladder', () => {
    expect(orgSpaceOfSeat(DEFAULT_ORG, 'jud')).toBe('JUD');
    expect(orgSpaceOfSeat(DEFAULT_ORG, 'GUARDIAN')).toBe('OP');
    expect(orgSpaceOfSeat(DEFAULT_ORG, 'OP')).toBe('OP');
    // DSP-DISPATCHER (대표 11-30 10:1x): DSP is OP's direct loop agent · TC's tab sits in the OP space (tc.workspace OP)
    expect(orgSpaceOfSeat(DEFAULT_ORG, 'DSP')).toBe('OP');
    expect(orgSpaceOfSeat(DEFAULT_ORG, 'TC')).toBe('OP');
  });
  test('findAgent by id · address · old address', () => {
    const agents = readAgents(REPO);
    expect(findAgent(agents, 'COS')?.id).toBe('steward-mail');
    expect(findAgent(agents, 'steward-mail')?.id).toBe('steward-mail');
    expect(findAgent(agents, 'STEWARD-MAIL')?.id).toBe('steward-mail');
    expect(findAgent(agents, 'DSP')?.id).toBe('dsp');
    expect(findAgent(agents, 'HAND-STEWARD')?.id).toBe('dsp');
    expect(findAgent(agents, 'nobody')).toBeUndefined();
  });
  test('agent.yaml lint: space must be an els space name · absent = null', () => {
    // RNR-LEDGER-SYNC-TC-SPACE: steward-mail no longer repeats its derived space (liaison-map COS up OP) — guardian keeps an exception (GRD · was SUP)
    const text = readFileSync(join(REPO, 'graphs', 'loop-agents', 'guardian', 'agent.yaml'), 'utf8');
    const dir = join(REPO, 'graphs', 'loop-agents', 'guardian');
    expect(lintAgentYaml(text, dir).compiled?.space).toBe('GRD');
    expect(lintAgentYaml(text.replace(/^space: GRD$/mu, ''), dir).compiled?.space).toBeNull();
    const bad = lintAgentYaml(text.replace(/^space: GRD$/mu, 'space: "/Users/x"'), dir);
    expect(bad.ok).toBe(false);
    expect(bad.errors.some(e => e.startsWith('space "/Users/x" is not an els space name'))).toBe(true);
  });
});

describe('liveness · cadence · policy', () => {
  test('stalled after N cadences · never · off', () => {
    expect(loopLiveness('live', 14, 5, 3)).toBe('alive');
    expect(loopLiveness('live', 16, 5, 3)).toBe('stalled');
    expect(loopLiveness('live', null, 5, 3)).toBe('never');
    expect(loopLiveness('off', 999, 5, 3)).toBe('off');
  });
  test('cadence = max_wait_min · else the cron interval · else the default', () => {
    const wake = { registeredAs: null, predicate: null, cooldownMin: 0, onMaxWait: 'fire' as const, failure: null };
    // 출처: 내부 문서 `LOOP-AGENT` — the wake's max_wait_min is the agent's cadence (steward-mail declares 5)
    expect(wakeCadenceMin({ wake: { ...wake, cron: null, maxWaitMin: 5 } }, new Date('2026-11-30T00:00:00Z'), 10)).toBe(5);
    expect(wakeCadenceMin({ wake: { ...wake, cron: '*/15 * * * *', maxWaitMin: null } }, new Date('2026-11-30T00:00:00Z'), 10)).toBe(15);
    expect(wakeCadenceMin(null, new Date(), 10)).toBe(10);
  });
  test('the shipped pack parses · a bad field is named', () => {
    expect(loadLoopViewPolicy().staleAfterCadences).toBe(3);
    expect(() => parseLoopViewPolicy('version: 1\nview: { stale_after_cadences: 0 }\n')).toThrow('view.stale_after_cadences must be a positive number');
  });
});

describe('els rows · view tabs', () => {
  test('loopElsRows: kind=loop under the space id · stalled · unread · open view tab', () => {
    const state = tmp();
    const home = join(state, 'loop-agents', 'steward-mail');
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'state.json'), JSON.stringify({ lastTickAt: '2026-11-30T07:00:00.000Z', ticks: 3 }));
    const rows = loopElsRows({ cardsRoot: join(REPO, 'graphs', 'loop-agents'), stateRoot: state, now: new Date('2026-11-30T08:00:00.000Z'), policy: loadLoopViewPolicy(),
      listing: { workspaces: [{ id: 'w1', name: 'OP' }, { id: 'w2', name: 'GRD' }, { id: 'w3', name: 'TC' }], panes: [{ tab: 't9', address: 'h:w1/t9/p1', workspace: 'OP', command: ['/bun', 'bin/elanous.mjs', 'loop', 'view', 'steward-mail', '--state-root', '/s'], state: 'idle' }] },
      unread: (a) => (a.includes('COS') ? 4 : 0) });
    const cos = rows.find(r => r.agent === 'steward-mail')!;
    expect(cos).toEqual({ kind: 'loop', agent: 'steward-mail', seat: 'COS', address: 'COS', title: 'COS', workspace: 'OP', workspaceId: 'w1', spaceDeclared: true, l0: 'OP',
      level: 'live', state: 'stalled', status: { state: 'STALLED', since: Date.parse('2026-11-30T07:00:00.000Z'), source: 'derived' },
      lastTurn: { at: '2026-11-30T07:00:00.000Z', outcome: 'tick', ageMin: 60 },
      lastTickAt: '2026-11-30T07:00:00.000Z', lastTickAgeMin: 60, unread: 4, viewTab: 'h:w1/t9/p1' });
    expect(rows.find(r => r.agent === 'guardian')).toMatchObject({ seat: 'GUARDIAN', workspace: 'GRD', workspaceId: 'w2', state: 'never', status: { state: 'IDLE', source: 'derived' }, lastTurn: { at: null, outcome: null, ageMin: null }, viewTab: null });
    expect(rows.find(r => r.agent === 'dsp')).toMatchObject({ seat: 'DSP', address: 'DSP', title: 'DSP', workspace: 'TC', workspaceId: 'w3' });
  });
  test('LOOP-VIEW-EPOCH-TICK: a last-tick.json `at` in epoch ms (fleet-lead) is a tick, not «틱 없음»', () => {
    const state = tmp();
    const home = join(state, 'loop-agents', 'fleet-lead');
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'last-tick.json'), JSON.stringify({ at: Date.parse('2026-11-30T07:55:00.000Z'), kpiLine: 'fleet_goals_done_per_hour 16' }));
    const rows = loopElsRows({ cardsRoot: join(REPO, 'graphs', 'loop-agents'), stateRoot: state, now: new Date('2026-11-30T08:00:00.000Z'), policy: loadLoopViewPolicy(),
      listing: { workspaces: [{ id: 'w3', name: 'TC' }], panes: [] }, unread: () => 0 });
    expect(rows.find(r => r.agent === 'fleet-lead')).toMatchObject({ lastTickAt: '2026-11-30T07:55:00.000Z', lastTickAgeMin: 5, state: 'alive' });
  });
  test('els ls seat-parity status: WORKING while unread/running, IDLE when caught up, filterable by --state and printable on status-board', () => {
    expect(loopSeatState('alive', true, 0)).toBe('WORKING');
    expect(loopSeatState('alive', false, 2)).toBe('WORKING');
    expect(loopSeatState('alive', false, 0)).toBe('IDLE');
    expect(loopSeatState('stalled', false, 0)).toBe('STALLED');
    expect(loopSeatState('off', false, 5)).toBe('EXITED');
    const state = tmp();
    const now = new Date('2026-11-30T08:00:00.000Z');
    const recentTick = '2026-11-30T07:58:00.000Z';
    for (const id of ['steward-mail', 'guardian']) {
      const home = join(state, 'loop-agents', id);
      mkdirSync(home, { recursive: true });
      writeFileSync(join(home, 'last-tick.json'), JSON.stringify({ at: recentTick }));
    }
    const rows = loopElsRows({
      cardsRoot: join(REPO, 'graphs', 'loop-agents'), stateRoot: state, now, policy: loadLoopViewPolicy(),
      listing: { workspaces: [{ id: 'w1', name: 'OP' }, { id: 'w2', name: 'GRD' }], panes: [] },
      unread: (a) => (a.includes('COS') ? 1 : 0),
    });
    const cos = rows.find(r => r.agent === 'steward-mail')!;
    const guardian = rows.find(r => r.agent === 'guardian')!;
    expect(parsePaneSeatStatus(cos.status)).toEqual({ state: 'WORKING', since: Date.parse(recentTick), source: 'derived' });
    expect(cos.lastTurn).toEqual({ at: recentTick, outcome: 'tick', ageMin: 2 });
    expect(parsePaneSeatStatus(guardian.status)).toEqual({ state: 'IDLE', since: Date.parse(recentTick), source: 'derived' });
    expect(guardian.lastTurn).toEqual({ at: recentTick, outcome: 'tick', ageMin: 2 });
    expect(filterPanesBySeatState(rows, { states: ['WORKING'] }).map(r => r.seat)).toEqual(['COS']);
    expect(filterPanesBySeatState(rows, { states: ['IDLE'], ws: 'GRD' }).map(r => r.seat)).toContain('GUARDIAN');
    const board = statusBoardLines([cos, guardian], now.getTime()).join('\n');
    expect(board).toContain('COS');
    expect(board).toContain('WORKING');
    expect(board).toContain('GUARDIAN');
    expect(board).toContain('IDLE');
  });
  test('loopViewPaneAgent reads `… loop view <id>`', () => {
    expect(loopViewPaneAgent(['elanous', 'loop', 'view', 'guardian'])).toBe('guardian');
    expect(loopViewPaneAgent(['elanous', 'loop', 'trigger', 'watch', 'x'])).toBeUndefined();
    expect(loopViewPaneAgent(undefined)).toBeUndefined();
  });
  test('the view tab ledger: open records · reopen when gone · move from another space · close forgets', () => {
    const state = tmp();
    writeLoopViewTab(state, { agent: 'steward-mail', open: true });
    expect(readLoopViewTabs(state)).toEqual(['steward-mail']); // RNR-LEDGER-SYNC-TC-SPACE: the cache keeps no space
    const kept = (): ReturnType<typeof placeLoopViewTabs> => placeLoopViewTabs(readLoopViewTabs(state), () => 'OP');
    const known = new Map([['steward-mail', 'COS']]);
    expect(planLoopViewTabs(kept(), { panes: [], workspaces: [] }, known)).toEqual({ open: [{ agent: 'steward-mail', ws: 'OP', title: 'COS' }], close: [] });
    const elsewhere = { workspaces: [{ id: 'w1', name: 'OP' }, { id: 'w2', name: 'SUP' }], panes: [{ tab: 't2', workspace: 'SUP', address: 'h:w2/t2/p', command: ['x', 'loop', 'view', 'steward-mail'], state: 'idle' }] };
    expect(planLoopViewTabs(kept(), elsewhere, known)).toEqual({ open: [{ agent: 'steward-mail', ws: 'OP', title: 'COS' }], close: [{ tab: 't2', agent: 'steward-mail' }] });
    const here = { workspaces: [{ id: 'w1', name: 'OP' }], panes: [{ tab: 't1', workspace: 'OP', address: 'h:w1/t1/p', command: ['x', 'loop', 'view', 'steward-mail'], state: 'idle' }] };
    expect(planLoopViewTabs(kept(), here, known)).toEqual({ open: [], close: [] });
    // ELS-RESTART-NO-DEAD-TABS (12-06 15:15): an exited view tab closes in the same pass the live one opens — no dead duplicate.
    const dead = { workspaces: [{ id: 'w1', name: 'OP' }], panes: [{ tab: 'td', workspace: 'OP', address: 'h:w1/td/p', command: ['x', 'loop', 'view', 'steward-mail'], state: 'exited' }] };
    expect(planLoopViewTabs(kept(), dead, known)).toEqual({ open: [{ agent: 'steward-mail', ws: 'OP', title: 'COS' }], close: [{ tab: 'td', agent: 'steward-mail' }] });
    const deadAndLive = { workspaces: [{ id: 'w1', name: 'OP' }], panes: [...dead.panes, ...here.panes] };
    expect(planLoopViewTabs(kept(), deadAndLive, known)).toEqual({ open: [], close: [{ tab: 'td', agent: 'steward-mail' }] });
    expect(planLoopViewTabs([{ agent: 'gone-agent', ws: 'OP' }], { panes: [] }, known)).toEqual({ open: [], close: [] });
    writeLoopViewTab(state, { agent: 'steward-mail', open: false });
    expect(readLoopViewTabs(state)).toEqual([]);
  });
  test('LOOP-VIEW-NO-GARBAGE: one view per agent on the current install — duplicates and older-install views close', () => {
    const known = new Map([['steward-mail', 'COS']]);
    const decl = [{ agent: 'steward-mail', ws: 'OP' }];
    const cmd = (bin: string): string[] => ['/bun', bin, 'loop', 'view', 'steward-mail'];
    const oldBin = '/v/0.4.3/node_modules/elanous/bin/elanous.mjs', newBin = '/v/0.4.5/node_modules/elanous/bin/elanous.mjs';
    const dup = { panes: [{ tab: 'ta', workspace: 'OP', command: cmd(newBin) }, { tab: 'tb', workspace: 'OP', command: cmd(newBin) }] };
    expect(planLoopViewTabs(decl, dup, known)).toEqual({ open: [], close: [{ tab: 'tb', agent: 'steward-mail' }] });
    const railed = { panes: [{ tab: 'to', workspace: 'OP', command: cmd(oldBin) }] };
    expect(planLoopViewTabs(decl, railed, known, { currentBin: newBin })).toEqual({ open: [{ agent: 'steward-mail', ws: 'OP', title: 'COS' }], close: [{ tab: 'to', agent: 'steward-mail' }] });
    expect(planLoopViewTabs(decl, railed, known)).toEqual({ open: [], close: [] });
    const mixed = { panes: [{ tab: 'to', workspace: 'OP', command: cmd(oldBin) }, { tab: 'tn', workspace: 'OP', command: cmd(newBin) }] };
    expect(planLoopViewTabs(decl, mixed, known, { currentBin: newBin })).toEqual({ open: [], close: [{ tab: 'to', agent: 'steward-mail' }] });
    const bare = { panes: [{ tab: 'tx', workspace: 'OP', command: ['eln', 'loop', 'view', 'steward-mail'] }] };
    expect(planLoopViewTabs(decl, bare, known, { currentBin: newBin })).toEqual({ open: [], close: [] });
  });
});

describe('screen', () => {
  const snap: LoopViewSnapshot = {
    id: 'steward-mail', address: 'COS', name: 'OP 비서실장', space: 'OP', spaceDeclared: true, l0: 'OP', level: 'live', levelBy: 'card',
    lastTickAt: '2026-11-30T04:00:00.000Z', ageMin: 240, cadenceMin: 5, staleAfterMin: 15, liveness: 'stalled', ticks: 9,
    kpis: [{ line: 'op_queue_depth 65 통 (목표 ≤ 10) 위반', ok: false }],
    recent: [{ at: '2026-11-30T03:59:00.000Z', kind: 'act', subject: 'fold:OP', why: '10통 → 카드 1장' }],
    unread: { count: 2, rows: [{ id: 41, at: '2026-11-30T05:00:00.000Z', peer: 'OP', kind: 'request', body: '대기열 어때?' }] },
    sent: [{ id: 40, at: '2026-11-30T03:59:00.000Z', peer: 'OP', kind: 'info', body: '카드 1장' }],
    lessons: { active: 1, candidate: 0, rows: [{ id: 'L-1', status: 'active', text: '같은 ✋ 두 번 답 금지' }] }, knowhow: 2, refused: null, watch: [],
  };
  test('stalled: «멈춤» with the age against the cadence · every section · width bound', () => {
    const lines = renderLoopAgentView(snap, 100, 40);
    expect(lines[0]).toBe('✕ COS · OP 비서실장 (steward-mail) · 공간 OP · L0 OP · level live');
    expect(lines[1]).toBe('  멈춤 · 마지막 틱 4시간 전 · 주기 5분 · 15분 넘으면 멈춤 · 틱 9 · → L0 OP 확인');
    expect(lines.some(l => l.includes('11-30 12:59 act    fold:OP — 10통 → 카드 1장'))).toBe(true);
    expect(lines.some(l => l.includes('미읽음 2'))).toBe(true);
    expect(lines.some(l => l.includes('#41 11-30 14:00 OP → COS [request]: 대기열 어때?'))).toBe(true);
    expect(lines.some(l => l.includes('#40 11-30 12:59 → OP [info]: 카드 1장'))).toBe(true);
    expect(lines.some(l => l.includes('L-1 [active] 같은 ✋ 두 번 답 금지'))).toBe(true);
    expect(lines.every(l => Bun.stringWidth(l) <= 100)).toBe(true);
  });
  test('LOOP-VIEW-KST: UTC ledger timestamps render in KST (05:04Z → 14:04) across recent/talk/mail while snapshot stays UTC', () => {
    expect(formatKstStamp('2026-12-01T05:04:00.000Z')).toBe('12-01 14:04');
    expect(formatKstStamp('2026-11-30T15:04:00.000Z')).toBe('12-01 00:04');
    expect(formatKstStamp('2026-12-01T14:04:00+09:00')).toBe('12-01 14:04');
    expect(formatKstStamp('not-a-timestamp')).toBe('not-a-timestamp');
    const cosSnap: LoopViewSnapshot = {
      ...snap,
      lastTickAt: '2026-12-01T05:04:00.000Z',
      ageMin: 1,
      liveness: 'alive',
      recent: [{ at: '2026-12-01T05:04:00.000Z', kind: 'act', subject: 'fold:OP', why: '12-01 오후 활동' }],
      unread: { count: 1, rows: [{ id: 51, at: '2026-12-01T05:04:00.000Z', peer: 'OP', kind: 'request', body: '상태 보고' }] },
      sent: [{ id: 52, at: '2026-12-01T05:04:00.000Z', peer: 'OP', kind: 'reply', body: '정상 동작' }],
    };
    const lines = renderLoopAgentView(cosSnap, 120, 40, {
      thread: [{ id: 50, at: '2026-12-01T05:04:00.000Z', from: 'CROWN', to: 'COS', kind: 'request', replyTo: null, body: 'COS 잘 도나?' }],
      draft: '',
      note: null,
    });
    expect(lines.some(l => l.includes('12-01 14:04 act    fold:OP — 12-01 오후 활동'))).toBe(true);
    expect(lines.some(l => l.includes('12-01 14:04 \u{1F451} › COS 잘 도나?'))).toBe(true);
    expect(lines.some(l => l.includes('#51 12-01 14:04 OP → COS [request]: 상태 보고'))).toBe(true);
    expect(lines.some(l => l.includes('#52 12-01 14:04 → OP [reply]: 정상 동작'))).toBe(true);
    expect(lines.some(l => l.includes('12-01 05:04'))).toBe(false);
    // 원장/JSON 스냅샷은 UTC 유지
    expect(cosSnap.recent[0]!.at).toBe('2026-12-01T05:04:00.000Z');
  });
  test('a short screen keeps every section heading and the footer', () => {
    const lines = renderLoopAgentView(snap, 80, 11);
    expect(lines.length).toBe(11);
    expect(lines.filter(l => l.startsWith('── ')).length).toBe(4);
    expect(lines.at(-1)).toBe('q 나가기 · r 새로 읽기 · 파일 변화(틱·우편 초인종)마다 갱신');
  });
});
