// OP-ELAN-VIEW (crown 12-09 12:1x «OP 엘란이 스페이스에서 안 보인다 · 엘란 TUI 개선을 OP 엘란도 혜택 입나»).
// Sim (proof universe: sim): a fixture repo (the shipped OP organ.yaml ⊕ agent.yaml stubs · the CEO tick trigger and the inspector
// NOT in the tree) and a fixture state root (COS intake · doctor observations ⊕ an open episode · one landing audit · run-doctor never
// ticked). The organ tab is rendered as `eln loop view OP` draws it; expected strings are literals (rule 11).
import { afterAll, describe, expect, test } from 'bun:test';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { collectOrganView, findOrganView, loadOrganViewPolicy, organElsRows, organTabTitle, organViewTarget } from './organ-view.js';
import { initialHistoryScroll } from './loop-history.js';
import { historyFrame, organHeader, talkPanel } from '../../tui/widgets/scenes/loop-agent-view.js';
import { colorizeLoopView, loopViewSession, organBar } from './loop-view-cli.js';
import { loadLoopViewPolicy } from './loop-view.js';
import { expectedReply } from './loop-quick.js';
import { reconcileLoopTabs } from '../../loops/trigger-cli.js';
import type { ThreadRow } from './loop-tab-talk.js';
import { isOrganTabRow } from '../../els/loop-agents.js';
import { coordinatorFirst, type SpaceTabRow } from '../../els/space-tabs-view.js';
import type { LoopViewSnapshot } from './loop-view.js';

const REPO = resolve(import.meta.dir, '../../..');
const NOW = new Date('2026-12-09T03:20:00.000Z'); // 12:20 KST
const t = (hhmm: string): string => `2026-12-09T${String(Number(hhmm.slice(0, 2)) - 9).padStart(2, '0')}:${hhmm.slice(3)}:00.000Z`;
const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

function world(): { repo: string; state: string } {
  const repo = mkdtempSync(join(tmpdir(), 'organ-view-repo-')); const state = mkdtempSync(join(tmpdir(), 'organ-view-state-'));
  dirs.push(repo, state);
  mkdirSync(join(repo, 'graphs', 'loop-agents', '_organs', 'op'), { recursive: true });
  copyFileSync(join(REPO, 'graphs', 'loop-agents', '_organs', 'op', 'organ.yaml'), join(repo, 'graphs', 'loop-agents', '_organs', 'op', 'organ.yaml'));
  // ORGAN-MEMBERS-FROM-LIAISON: the OP members are generated from liaison-map up: OP — the fixture tree carries the real map
  mkdirSync(join(repo, 'graphs', 'policies'), { recursive: true });
  copyFileSync(join(REPO, 'graphs', 'policies', 'liaison-map.yaml'), join(repo, 'graphs', 'policies', 'liaison-map.yaml'));
  for (const a of ['steward-mail', 'bottleneck-doctor', 'fed-auditor', 'run-doctor']) { mkdirSync(join(repo, 'graphs', 'loop-agents', a), { recursive: true }); writeFileSync(join(repo, 'graphs', 'loop-agents', a, 'agent.yaml'), 'id: x\n'); }
  mkdirSync(join(repo, 'graphs', 'triggers'), { recursive: true });
  writeFileSync(join(repo, 'graphs', 'triggers', 'op-landing-auditor.yaml'), 'id: op-landing-auditor\n');
  writeFileSync(join(repo, 'graphs', 'triggers', 'stage-meter.yaml'), 'graph_id: stage-meter\n'); // the doctor feed reads TC's stage meter (대표 12-21)
  // op-ceo-tick.yaml and op-inspector are NOT in the tree → «아직 착지 전»
  const w = (p: string, rows: unknown[]): void => { mkdirSync(join(state, p, '..'), { recursive: true }); writeFileSync(join(state, p), rows.map(r => JSON.stringify(r)).join('\n') + '\n'); };
  w('cos/intake.jsonl', [
    ...['12:05', '12:07', '12:09'].map(at => ({ at: Date.parse(t(at)), decision: 'direct', owner: 'ORG-SENSOR', source: 'incident', reason: 'ownerless', grade: 'info', body: '[사건 bounce:TC · P1] 받음 확인 실패' })),
    { at: Date.parse(t('12:14')), decision: 'fold', source: 'mail', reason: 'dup', grade: 'info', body: 'brief fold #343740' },
  ]);
  mkdirSync(join(state, 'loop-agents', 'steward-mail'), { recursive: true });
  writeFileSync(join(state, 'loop-agents', 'steward-mail', 'last-tick.json'), JSON.stringify({ at: t('12:17') }));
  const obs = (at: string, outcome: string, lands: number, greens: number, health: number) => ({ at: t(at), outcome, cause: 'review_tick_health',
    metrics: { review_tick_health: health, lands_per_hour: lands, greens_per_hour: greens, 'target:lands_per_hour': 50, 'target:greens_per_hour': 10 } });
  mkdirSync(join(state, 'loop-agents', 'bottleneck-doctor'), { recursive: true });
  w('stage-meter/observations.jsonl', [obs('11:58', 'prescribed', 15, 8, 66), obs('12:04', 'ongoing', 11, 9, 70), obs('12:08', 'ongoing', 11, 9, 72), obs('12:16', 'ongoing', 11, 9, 74)]);
  writeFileSync(join(state, 'loop-agents', 'bottleneck-doctor', 'state.json'), JSON.stringify({ episodes: [
    { stage: 'review', metric: 'review_tick_health', owner: 'REVIEW-LOOP', action: 'Recover the review tick and clear backoff', due_at: t('12:28'), verify: 'review_tick_health==0', opened: Date.parse(t('11:58')), failures: 1, state: 'ongoing' },
    { stage: 'supply', metric: 'ready_to_claim_per_hour', owner: 'BRD', action: 'old', opened: Date.parse(t('10:00')), state: 'verified' },
  ] }));
  mkdirSync(join(state, 'loop-agents', 'fed-auditor'), { recursive: true });
  writeFileSync(join(state, 'loop-agents', 'fed-auditor', 'state.json'), JSON.stringify({ lastTickAt: t('12:19') }));
  w('elan/organs/op/landing-audit.jsonl', [{ at: t('12:08'), window_min: 60, total: 61, first: { class: 'build-red', count: 24, owner: 'TRAIN-MANAGER' },
    acts: [{ act: 'repair-one', pr: 43199, rc: 1, out: "error: required option '--branch <name>' not specified" }, { act: 'repair-one', pr: 43204, rc: 0, out: 'ok' }] }]);
  return { repo, state };
}

const captain = (): LoopViewSnapshot => ({
  id: 'steward-mail', address: 'COS', name: 'cos', role: '비서실장', brain: 'terra', space: 'OP', spaceDeclared: true, l0: 'OP', level: 'live', levelBy: 'default',
  lastTickAt: t('12:17'), ageMin: 3, cadenceMin: 5, staleAfterMin: 15, liveness: 'alive', ticks: 1290, kpis: [], recent: [],
  unread: { count: 0, rows: [] }, sent: [], lessons: { active: 37, candidate: 0, rows: [] }, knowhow: 5, refused: null, watch: [],
});

describe('OP-ELAN-VIEW — the OP organ in the elan tab layout', () => {
  const decls = loadOrganViewPolicy();
  const op = findOrganView(decls, 'OP')!;

  test('OP · op-organ · op name the organ view · a loop agent id does not', () => {
    expect(findOrganView(decls, 'op-organ')?.id).toBe('op');
    expect(findOrganView(decls, 'op')?.id).toBe('op');
    expect(findOrganView(decls, 'steward-mail')).toBeNull();
    expect(organViewTarget(op)).toBe('op-organ');
    expect(organTabTitle(op)).toBe('OP');
    expect(op.autoOpen).toBe(true);
    expect(op.talkPeers).toEqual(['OP', 'DIRECTOR', 'CLAUDE-OP', 'CROWN']);
  });

  test('snapshot: members (two not landed yet · run-doctor ⊕ the doctor are TC members since RNR-LEDGER-SYNC-TC-SPACE — the doctor is a read feed, not a member) · KPI chips · the doctor episode as «지금 가장 중요한 것»', () => {
    const { repo, state } = world();
    const s = collectOrganView({ repo, stateRoot: state, now: NOW, decl: op, unread: () => 2, timeZone: 'Asia/Seoul', git: () => ({ branch: 'master', dirty: true }) });
    expect(s.state).toBe('alive');
    expect(s.members.map(m => `${m.label}:${m.state}`)).toEqual(['COS:alive', '착지감사:alive', 'CEO틱:unlanded', '감독:unlanded']); // GRD-SPACE-ORG-RENAME: WATCH (fed-auditor · Org) climbs to GUARDIAN — OP borrows it as a door, not a member
    const head = organHeader(s, 150);
    expect(head).toEqual([
      '● OP * master · COO · 멤버 2/2 살아 있음 (+2 착지 전) [● 살아 있음]',
      '  캡틴 COS · 공간 OP · 대화 = COS 접수 (crown 우편은 Director) · 정의 graphs/loop-agents/_organs/op/organ.yaml',
      '  KPI [✕ 착지/h 11 (목표 ≥50)] [✕ 초록/h 9 (목표 ≥10)] [✕ 미답 2 (목표 =0)] [✕ 열린 막힘 1 (목표 =0)]',
      '  ✕ 가장 앞 빨강 = review · review_tick_health 74 · 주인 REVIEW-LOOP · 처방 Recover the review tick and clear backoff · 기한 12:28 · 실패 1 · 확인 re…',
      '  멤버 ● COS 3분 · ● 착지감사 12분 · [아직 착지 전 · CEO틱 OP-ELAN-THINK-LAYER] · [아직 착지 전 · 감독 OP-ELAN-INSPECTOR]',
    ]);
    // r1 must 1: the doctor's feed is READ (KPI chips · «지금 가장 중요한 것» above) but it is not an OP member (no chip · not counted)
    expect(op.feeds.find(f => f.id === 'doctor')?.read).toBe(true);
    expect(s.members.some(m => m.ref === 'resident:bottleneck-doctor' || m.id === 'doctor')).toBe(false);
    expect(colorizeLoopView(head[4]!)).toContain('\x1b[2m[아직 착지 전 · 감독 OP-ELAN-INSPECTOR]\x1b[22m');
  });

  test('the members\' rows merge into one folded timeline (repeated doctor «ongoing» and COS intake fold · the audit\'s failed repair is red)', () => {
    const { repo, state } = world();
    const s = collectOrganView({ repo, stateRoot: state, now: NOW, decl: op, unread: () => 0, timeZone: 'Asia/Seoul', git: () => null });
    const f = historyFrame(captain(), 160, 30, { entries: s.entries, scroll: initialHistoryScroll, scale: null, letters: true },
      undefined, { head: (w) => organHeader(s, w), bar: organBar(s) });
    const body = f.lines.map(l => l.trimEnd());
    expect(body).toContain('  ▾ 12-09 11:30–12:00 · ◆ 1');
    expect(body).toContain('  ◆ 11:58 Meter · prescribed · review_tick_health 66 · 착지 15/h 초록 8/h');
    expect(body).toContain('  ✉ 12:09 COS 접수 · direct → ORG-SENSOR · [사건 bounce:TC · P1] 받음 확인 실패 ×3 (12:05부터)');
    expect(body).toContain('  ✕ 12:08 착지감사 · 거절 61/60분 · 1위 build-red 24 → TRAIN-MANAGER · 수리 2 (실패 1)');
    expect(body).toContain('  ◆ 12:16 Meter · ongoing · review_tick_health 74 · 착지 11/h 초록 9/h ×3 (12:04부터)');
    expect(body.at(-1)).toBe('기관 OP · 멤버 2/4 · 캡틴 COS 마지막 틱 3분 전 · 사실 5 │ ↑↓/jk g/G · ctrl+o 펼치기 · q 나가기 · r 새로 읽기');
  });

  test('els: organs[] row kind=organ · the organ tab (known by its command) heads its space group above the master tab', () => {
    const { repo, state } = world();
    const rows = organElsRows({ repo, stateRoot: state, now: NOW, decls: [op], listing: { workspaces: [{ id: 'w1', name: 'OP' }],
      panes: [{ command: ['bun', 'bin/elanous.mjs', 'loop', 'view', 'op-organ'], address: 'els:w1/t9/p9' }] } });
    expect(rows).toEqual([{ kind: 'organ', organ: 'op', target: 'op-organ', title: 'OP', workspace: 'OP', workspaceId: 'w1', state: 'alive',
      members: { alive: 2, total: 4, unlanded: 2 }, viewTab: 'els:w1/t9/p9' }]);
    expect(isOrganTabRow({ title: 'OP', command: ['bun', 'bin/elanous.mjs', 'loop', 'view', 'op-organ'] })).toBe(true);
    expect(isOrganTabRow({ title: 'OP' })).toBe(false);          // the master OP tab is not the organ tab
    expect(isOrganTabRow({ title: '★ OP 엘란(기관) ' })).toBe(true); // the old title until the reconciler renames it
    const row = (pane: string, title: string, extra: Record<string, unknown> = {}): { row: SpaceTabRow } => ({ row: { pane, title, wsId: 'w1', workspace: 'OP', state: 'idle', ...extra } as unknown as SpaceTabRow });
    expect(coordinatorFirst([row('p1', 'COS'), row('p2', 'OP', { master: true }), row('p3', 'OP', { command: ['eln', 'loop', 'view', 'op-organ'] })], 'OP').map(e => e.row.pane)).toEqual(['p3', 'p2', 'p1']);
  });

  test('quick commands are answered on the tab at once (no mail) · a plain sentence goes to COS with the wake signal and an expected answer time', async () => {
    const { repo, state } = world();
    const spoken: string[] = [];
    const thread: ThreadRow[] = [
      { id: 10, at: t('11:00'), from: 'OP', to: 'COS', kind: 'request', replyTo: null, body: 'q1' }, { id: 11, at: t('11:04'), from: 'COS', to: 'OP', kind: 'reply', replyTo: 10, body: 'a1' },
      { id: 12, at: t('11:30'), from: 'OP', to: 'COS', kind: 'request', replyTo: null, body: 'q2' }, { id: 13, at: t('11:36'), from: 'COS', to: 'OP', kind: 'reply', replyTo: 12, body: 'a2' },
    ];
    const cardsRoot = join(REPO, 'graphs', 'loop-agents');
    const sess = loopViewSession({ target: 'steward-mail', cardsRoot, stateRoot: state, policy: loadLoopViewPolicy(), mail: null, now: () => NOW,
      organ: { collect: (now) => collectOrganView({ repo, stateRoot: state, now, decl: op, unread: () => 0, timeZone: 'Asia/Seoul', git: () => null }) },
      talk: { thread: () => thread, now: () => NOW.getTime(), speak: async (text) => { spoken.push(text); return { ok: true, line: '→ #344900 COS 에 보냄 · 지금 깨움 신호' }; } } });
    sess.refresh();
    for (const k of ['/status', '\r']) sess.key(k);
    await sess.settled();
    expect(spoken).toEqual([]);                                   // never mailed
    expect(sess.talk()!.note).toBe('✓ /status 로컬 계산 (우편 아님)');
    expect(sess.talk()!.local!.map(a => a.cmd)).toEqual(['/status']);
    expect(sess.talk()!.local![0]!.body.split('\n')[0]).toBe('OP 살아 있음 · 멤버 2/4 살아 있음 · 캡틴 COS 마지막 틱 3분 전');
    for (const k of ['/why-stuck', '\r']) sess.key(k);
    expect(sess.talk()!.local![1]!.body.split('\n')).toEqual([
      '가장 앞 빨강 = review · review_tick_health 74 · 주인 REVIEW-LOOP · 처방 Recover the review tick and clear backoff · 기한 12:28 · 실패 1 · 확인 review_tick_health==0',
      '할 일: REVIEW-LOOP · 12:28']);
    const frame = sess.frame(160, 40).join('\n');
    expect(frame).toContain('나 · 12:20 · /why-stuck · 로컬 계산 (우편 아님)');
    for (const k of ['착지 왜 느려?', '\r']) sess.key(k);
    await sess.settled();
    expect(spoken).toEqual(['착지 왜 느려?']);
    // the median of its recent gaps (4 · 6 min → 6) from 12:20 → ~12:26
    expect(sess.talk()!.note).toBe('→ #344900 COS 에 보냄 · 지금 깨움 신호 · 예상 답 ~12:26 (최근 답 중앙값 6분 · 2건)');
    expect(expectedReply([], 5, NOW).why).toBe('주기 5분 안');
  }, 30_000);

  test('the organ conversation keeps OP · CLAUDE-OP · CROWN mail · every other mail of COS folds into one «기관 활동» line', () => {
    const { repo, state } = world();
    const s = collectOrganView({ repo, stateRoot: state, now: NOW, decl: op, unread: () => 0, timeZone: 'Asia/Seoul', git: () => null });
    const cap = { ...captain(), unread: { count: 1, rows: [{ id: 21, at: t('12:10'), peer: 'TA-ELS', kind: 'notice', body: 'ta ping' }] },
      sent: [{ id: 22, at: t('12:11'), peer: 'HAND-01', kind: 'request', body: 'do x' }, { id: 23, at: t('12:12'), peer: 'OP', kind: 'brief', body: 'brief for OP' }] };
    const panel = talkPanel(cap, { thread: [], draft: '', note: null, peers: s.talkPeers }, 70, 20).map(l => l.trimEnd());
    expect(panel).toContain('  ⋯ 기관 활동 2통 · TA-ELS·HAND-01 · ✓ Details folded · ctrl+o');
    expect(panel).toContain('  ✉ COS → OP #23 [brief] · brief for OP');
    expect(panel.some(l => l.includes('HAND-01 #22'))).toBe(false);
  });

  test('els restart: the reconciler opens the auto_open organ tab in its space · an old «★» title is renamed in place to «OP»', async () => {
    const calls: string[][] = [];
    const els = (panes: unknown[]) => (args: string[]) => { calls.push(args); return args[0] === 'ls' ? { status: 0, stdout: JSON.stringify({ workspaces: [{ id: 'wop', name: 'OP' }, { id: 'wgrd', name: 'GRD' }], panes }), stderr: '' } : { status: 0, stdout: '', stderr: '' }; };
    const { state } = world();
    await reconcileLoopTabs(REPO, state, { els: els([]), hqHere: true });
    const opened = calls.find(c => c[0] === 'new' && c.includes('op-organ'))!;
    expect(opened.slice(0, 2)).toEqual(['new', '--ws']);
    expect(opened[2]).toBe('OP');
    expect(opened[opened.indexOf('--title') + 1]).toBe('OP');
    calls.length = 0;
    await reconcileLoopTabs(REPO, state, { els: els([{ tab: 't07382686', title: '★ OP 엘란(기관)', workspace: 'OP', address: 'els:wop/t07382686/p1', command: ['eln', 'loop', 'view', 'op-organ'] }]), hqHere: true });
    expect(calls.filter(c => c[0] === 'new' && c.includes('op-organ'))).toEqual([]);
    expect(calls.filter(c => c[0] === 'rename')).toEqual([['rename', 'tab', 't07382686', 'OP']]);
  }, 30_000); // a real trigger registry opens twice (slow under a loaded host)

  // OP-ORGAN-TAB-HQ-ONLY (12-09: after #44657 every els host opened its own «OP» organ tab — two ghost tabs with an empty local
  // state). Sim: two hosts, each running the janitor on its own listing (its panes local · the other host's panes reach «up»).
  test('two hosts: only the active HQ opens the organ tab · a non-HQ host closes the one its janitor opened · an HQ change moves it', async () => {
    const organCmd = ['eln', 'loop', 'view', 'op-organ'];
    type Pane = { tab: string; title: string; workspace: string; address: string; command: string[]; reach?: string; state?: string };
    const host = (hqHere: boolean, panes: Pane[]) => {
      const calls: string[][] = [];
      const els = (args: string[]) => { calls.push(args); return args[0] === 'ls' ? { status: 0, stdout: JSON.stringify({ workspaces: [{ id: 'wop', name: 'OP' }, { id: 'wgrd', name: 'GRD' }], panes }), stderr: '' } : { status: 0, stdout: '', stderr: '' }; };
      return { calls, run: async () => { const { state } = world(); await reconcileLoopTabs(REPO, state, { els, hqHere }); return calls; } };
    };
    const organOpens = (calls: string[][]) => calls.filter(c => c[0] === 'new' && c.includes('op-organ'));
    const closes = (calls: string[][]) => calls.filter(c => c[0] === 'tab' && c[1] === 'close').map(c => c[c.length - 1]);
    // HQ: nothing open anywhere → it opens its organ tab; a peer host's remote organ pane (reach up) does not stand in for it
    const hq = host(true, [{ tab: 'tr', title: 'OP', workspace: 'OP', address: 'peer:wop/tr/p1', command: organCmd, reach: 'up' }]);
    expect(organOpens(await hq.run()).length).toBe(1);
    expect(closes(hq.calls)).toEqual([]);                          // a remote pane is never closed from here
    // peer (not the HQ): no organ tab opened · the ghost its janitor opened earlier (local · unrecorded) is closed · the HQ's pane (up) is left alone
    const peer = host(false, [{ tab: 'tg', title: 'OP', workspace: 'OP', address: 'els:wop/tg/p2', command: organCmd },
      { tab: 'te', title: 'OP', workspace: 'OP', address: 'els:wop/te/p5', command: organCmd, state: 'exited' },
      { tab: 'th', title: 'OP', workspace: 'OP', address: 'hq:wop/th/p3', command: organCmd, reach: 'up' }]);
    expect(organOpens(await peer.run())).toEqual([]);
    expect(closes(peer.calls)).toEqual(['tg', 'te']);
    // HQ change: the old HQ is now a peer → its tab closes · the new HQ opens one
    const oldHq = host(false, [{ tab: 'to', title: 'OP', workspace: 'OP', address: 'els:wop/to/p4', command: organCmd }]);
    expect(organOpens(await oldHq.run())).toEqual([]);
    expect(closes(oldHq.calls)).toEqual(['to']);
    const newHq = host(true, []);
    expect(organOpens(await newHq.run()).length).toBe(1);
  }, 60_000);
});
