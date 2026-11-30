// LOOP-AGENT-SPACE — membership (agent.yaml space: · L0 default) · liveness · the els rows · the view tab plan · the screen.
// Expectations are independent literals (rule 11).
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DEFAULT_ORG, orgSpaceOfSeat } from '../../org/org-map.js';
import { findAgent, loopMembership, readAgents } from '../../kit/supervisor-index/owners.js';
import { lintAgentYaml } from './agent-yaml.js';
import { loopElsRows, loopLiveness, loopViewPaneAgent, parseLoopViewPolicy, planLoopViewTabs, readLoopViewTabs, wakeCadenceMin, writeLoopViewTab, loadLoopViewPolicy } from './loop-view.js';
import { renderLoopAgentView } from '../../tui/widgets/scenes/loop-agent-view.js';
import type { LoopViewSnapshot } from './loop-view.js';

const REPO = resolve(import.meta.dir, '../../..');
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), 'loop-view-')); dirs.push(d); return d; };

describe('membership', () => {
  test('the shipped tree: COS in OP · DSP in OP (declared · CEO 11-30 10:1x) · guardian in SUP · release-rocket by its L0 (a loop seat → OP)', () => {
    const m = new Map(loopMembership(readAgents(REPO), DEFAULT_ORG).map(r => [r.id, r]));
    expect(m.get('steward-mail')).toEqual({ id: 'steward-mail', address: 'COS', space: 'OP', declared: true, l0: 'OP' });
    expect(m.get('guardian')).toEqual({ id: 'guardian', address: 'GUARDIAN', space: 'SUP', declared: true, l0: 'GUARDIAN' });
    expect(m.get('hand-steward')).toEqual({ id: 'hand-steward', address: 'DSP', space: 'OP', declared: true, l0: 'OP' });
    expect(m.get('release-rocket')).toEqual({ id: 'release-rocket', address: 'RELEASE-ROCKET', space: 'OP', declared: false, l0: 'RELEASE-ROCKET' });
    expect(m.get('judge-butler')?.space).toBe('JUD');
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
    expect(findAgent(agents, 'DSP')?.id).toBe('hand-steward');
    expect(findAgent(agents, 'HAND-STEWARD')?.id).toBe('hand-steward');
    expect(findAgent(agents, 'nobody')).toBeUndefined();
  });
  test('agent.yaml lint: space must be an els space name · absent = null', () => {
    const text = readFileSync(join(REPO, 'graphs', 'loop-agents', 'steward-mail', 'agent.yaml'), 'utf8');
    const dir = join(REPO, 'graphs', 'loop-agents', 'steward-mail');
    expect(lintAgentYaml(text, dir).compiled?.space).toBe('OP');
    expect(lintAgentYaml(text.replace(/^space: OP$/mu, ''), dir).compiled?.space).toBeNull();
    const bad = lintAgentYaml(text.replace(/^space: OP$/mu, 'space: "/Users/x"'), dir);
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
      listing: { workspaces: [{ id: 'w1', name: 'OP' }, { id: 'w2', name: 'SUP' }], panes: [{ tab: 't9', address: 'h:w1/t9/p1', workspace: 'OP', command: ['/bun', 'bin/elanous.mjs', 'loop', 'view', 'steward-mail', '--state-root', '/s'], state: 'idle' }] },
      unread: (a) => (a.includes('COS') ? 4 : 0) });
    const cos = rows.find(r => r.agent === 'steward-mail')!;
    expect(cos).toEqual({ kind: 'loop', agent: 'steward-mail', address: 'COS', title: 'COS', workspace: 'OP', workspaceId: 'w1', spaceDeclared: true, l0: 'OP',
      level: 'live', state: 'stalled', lastTickAt: '2026-11-30T07:00:00.000Z', lastTickAgeMin: 60, unread: 4, viewTab: 'h:w1/t9/p1' });
    expect(rows.find(r => r.agent === 'guardian')).toMatchObject({ workspace: 'SUP', workspaceId: 'w2', state: 'never', viewTab: null });
    expect(rows.find(r => r.agent === 'hand-steward')).toMatchObject({ address: 'DSP', title: 'DSP', workspace: 'OP', workspaceId: 'w1' });
  });
  test('loopViewPaneAgent reads `… loop view <id>`', () => {
    expect(loopViewPaneAgent(['elanous', 'loop', 'view', 'guardian'])).toBe('guardian');
    expect(loopViewPaneAgent(['elanous', 'loop', 'trigger', 'watch', 'x'])).toBeUndefined();
    expect(loopViewPaneAgent(undefined)).toBeUndefined();
  });
  test('the view tab ledger: open records · reopen when gone · move from another space · close forgets', () => {
    const state = tmp();
    writeLoopViewTab(state, { agent: 'steward-mail', ws: 'OP' });
    expect(readLoopViewTabs(state)).toEqual([{ agent: 'steward-mail', ws: 'OP' }]);
    const known = new Map([['steward-mail', 'COS']]);
    expect(planLoopViewTabs(readLoopViewTabs(state), { panes: [], workspaces: [] }, known)).toEqual({ open: [{ agent: 'steward-mail', ws: 'OP', title: 'COS' }], close: [] });
    const elsewhere = { workspaces: [{ id: 'w1', name: 'OP' }, { id: 'w2', name: 'SUP' }], panes: [{ tab: 't2', workspace: 'SUP', address: 'h:w2/t2/p', command: ['x', 'loop', 'view', 'steward-mail'], state: 'idle' }] };
    expect(planLoopViewTabs(readLoopViewTabs(state), elsewhere, known)).toEqual({ open: [{ agent: 'steward-mail', ws: 'OP', title: 'COS' }], close: [{ tab: 't2', agent: 'steward-mail' }] });
    const here = { workspaces: [{ id: 'w1', name: 'OP' }], panes: [{ tab: 't1', workspace: 'OP', address: 'h:w1/t1/p', command: ['x', 'loop', 'view', 'steward-mail'], state: 'idle' }] };
    expect(planLoopViewTabs(readLoopViewTabs(state), here, known)).toEqual({ open: [], close: [] });
    expect(planLoopViewTabs([{ agent: 'gone-agent', ws: 'OP' }], { panes: [] }, known)).toEqual({ open: [], close: [] });
    writeLoopViewTab(state, { agent: 'steward-mail', ws: null });
    expect(readLoopViewTabs(state)).toEqual([]);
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
    expect(lines.some(l => l.includes('fold:OP — 10통 → 카드 1장'))).toBe(true);
    expect(lines.some(l => l.includes('미읽음 2'))).toBe(true);
    expect(lines.some(l => l.includes('#41 11-30 05:00 OP → COS [request]: 대기열 어때?'))).toBe(true);
    expect(lines.some(l => l.includes('#40 11-30 03:59 → OP [info]: 카드 1장'))).toBe(true);
    expect(lines.some(l => l.includes('L-1 [active] 같은 ✋ 두 번 답 금지'))).toBe(true);
    expect(lines.every(l => Bun.stringWidth(l) <= 100)).toBe(true);
  });
  test('a short screen keeps every section heading and the footer', () => {
    const lines = renderLoopAgentView(snap, 80, 11);
    expect(lines.length).toBe(11);
    expect(lines.filter(l => l.startsWith('── ')).length).toBe(4);
    expect(lines.at(-1)).toBe('q 나가기 · r 새로 읽기 · 파일 변화(틱·우편 초인종)마다 갱신');
  });
});
