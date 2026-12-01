// LOOP-DUMP — the pure judgement and rendering over a fake ledger of three agents (normal · retry-wait · rights denied) ⊕ one seat.
// Expectations are independent literals (never built from the product's renderers).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildAgentDump, buildSeatDump, indexRows, loadLoopDumpPolicy, maskDeep, parseLoopDumpPolicy, parseSinceMin, readJsonlTail, renderAgentMd, renderIndexMd,
  type AgentFacts, type LoopDumpPolicy,
} from './loop-dump.js';

const NOW = new Date('2026-12-01T08:00:00.000Z');
const policy: LoopDumpPolicy = {
  sinceDefaultMin: 120, timelineRows: 50, mailRows: 3, fireRows: 3, tailBytes: 100000, stallSuspectMin: 45, unreadOldMin: 30, voiceWindowMin: 60,
  excerptChars: 200, logRows: 5, logsTimeoutSec: 5, remoteTimeoutSec: 5, mask: ['sk-[A-Za-z0-9]{8,}'], remoteCommand: ['dump-cmd'],
};

const base = (over: Partial<AgentFacts>): AgentFacts => ({
  id: 'alpha', address: 'ALPHA', name: '알파', host: 'hq', space: 'OP', l0: 'OP', rank: 'supervisor', level: 'live', levelBy: 'agent.yaml', liveness: 'alive',
  lastTickAt: '2026-12-01T07:58:00.000Z', cadenceMin: 10, staleAfterMin: 30, refused: null,
  llm: { voiceModel: null, turnsPerHour: 6, voicePerHourMax: 6 }, judgeTurnsMs: [], rightsProfile: 'coordinator',
  kpis: [{ line: 'ready_cells 25 칸 (목표 ≥ 20) 충족', ok: true }], kpiHistory: [{ at: '2026-12-01T07:00:00.000Z', v: 10 }, { at: '2026-12-01T07:50:00.000Z', v: 25 }],
  triggers: [{ graphId: 'alpha-agent', stage: 'live', lastStatus: 'done', lastAt: '2026-12-01T07:58:00.000Z', lastWindow: '2026-12-01T07:58:00.000Z', schedule: 'condition (cooldown 2m)' }],
  fires: [{ graphId: 'alpha-agent', window: '2026-12-01T07:58:00.000Z', status: 'done', attempt: 1, dispatchedAt: '2026-12-01T07:58:01.000Z', nextRetryAt: null, error: null }],
  journal: [{ at: '2026-12-01T07:55:00.000Z', status: 'acted', action: 'assign', target: 'CELL-A@HAND-1', what: 'CELL-A → HAND-1', why: 'HAND-1 idle', evidence: ['cell:CELL-A'] }],
  cases: [], exec: [{ at: '2026-12-01T07:54:00.000Z', agent: 'ALPHA', argv: ['eln', 'work', 'next'], rc: 0, why: 'look', out: 'ok', ref: 'rights-exec:ALPHA:1' }],
  lastTick: { at: '2026-12-01T07:58:00.000Z', acted: ['assign:CELL-A@HAND-1'], refused: [], failed: [], deferred: [], kpiLine: null, kpiOk: true },
  voiceTurnsMs: [], speak: [], mail: { unread: 0, oldestUnreadAt: null, unreadRows: [], sent: [], ledgerUnread: 12 }, incidents: [], logs: [], unreadable: [],
  ...over,
});

const normal = base({});
const retry = base({
  id: 'beta', address: 'BETA', name: '베타', lastTickAt: '2026-12-01T06:50:00.000Z', liveness: 'stalled', kpis: [{ line: 'greens 2 /h (목표 ≥ 10) 위반', ok: false }],
  triggers: [{ graphId: 'beta-agent', stage: 'live', lastStatus: 'retry-wait', lastAt: '2026-12-01T07:40:00.000Z', lastWindow: '2026-12-01T07:40:00.000Z', schedule: 'cron */10 * * * *' }],
  fires: [
    { graphId: 'beta-agent', window: '2026-12-01T07:40:00.000Z', status: 'retry-wait', attempt: 2, dispatchedAt: '2026-12-01T07:40:01.000Z', nextRetryAt: '2026-12-01T08:10:00.000Z', error: null },
    { graphId: 'beta-agent', window: '2026-12-01T07:30:00.000Z', status: 'exception', attempt: 3, dispatchedAt: '2026-12-01T07:30:01.000Z', nextRetryAt: null, error: 'graph run failed: ended at judge\n  at stack' },
  ],
  journal: [], exec: [], lastTick: null,
});
const denied = base({
  id: 'gamma', address: 'GAMMA', name: '감마',
  journal: [],
  cases: [{ at: '2026-12-01T07:57:00.000Z', kind: 'voice', subject: 'mail#9', why: 'PR 상태 확인', refs: ['mail:9'], extra: { model: 'model-x', actions: ['refused:run'], escalated: true } }],
  exec: [], lastTick: { at: '2026-12-01T07:57:00.000Z', acted: [], refused: ['run gh pr merge 1: deny irreversible'], failed: [], deferred: [], kpiLine: null, kpiOk: true },
  mail: { unread: 3, oldestUnreadAt: '2026-12-01T07:00:00.000Z', unreadRows: [{ id: 9, at: '2026-12-01T07:00:00.000Z', peer: 'OP', kind: 'request', body: 'key sk-ABCDEFGH1234 붙임' }], sent: [], ledgerUnread: 40 },
});

describe('loop dump — three agents', () => {
  const dumps = [normal, retry, denied].map(f => buildAgentDump(f, NOW, policy, 120));
  const [a, b, g] = dumps as [typeof dumps[0], typeof dumps[0], typeof dumps[0]];

  test('normal agent: ok · last action is the newest of journal/exec', () => {
    expect(a.blocker.code).toBe('ok');
    expect(a.blocker.line).toBe('정상 — 마지막 행동 5분 전 · assign CELL-A@HAND-1');
    expect(a.stallSuspect).toBeNull();
    expect(a.kpi.trend).toEqual({ first: 10, last: 25, n: 2, dir: '↑' });
    expect(a.counts).toEqual({ acted: 1, refused: 0, denied: 0, failed: 0, deferred: 0, execs: 1, execFailed: 0 });
  });

  test('retry-wait agent: the trigger, the attempt, when, and the newest error first line', () => {
    expect(b.blocker.code).toBe('retry-wait');
    expect(b.blocker.line).toContain('재시도 대기 — 트리거 beta-agent 창 07:40Z 시도 2');
    expect(b.blocker.line).toContain('10분 뒤');
    expect(b.blocker.line).toContain('이유 graph run failed: ended at judge');
    expect(b.blocker.line).not.toContain('at stack');
    expect(b.stallSuspect).toBe('KPI 위반 ⊕ 행동 창 안 0');
  });

  test('denied agent: the refused action from the last tick · escalated mail counted', () => {
    expect(g.blocker.code).toBe('denied');
    expect(g.blocker.line).toBe('권한 거부 — run gh pr merge 1: deny irreversible · 행동권 프로필 coordinator');
    expect(g.inbox.escalated).toBe(1);
    expect(g.inbox.oldestUnreadMin).toBe(60);
    expect(g.stallSuspect).toBe('미답 60분');
    expect(g.identity.llm.modelsUsed).toEqual(['model-x']);
    expect(g.timeline.find(r => r.source !== 'fire')!.status).toBe('denied');
  });

  test('index: one row per agent with the blocker line and the page link · suspects listed on top', () => {
    const rows = indexRows(dumps, [], 'hq');
    expect(rows.map(r => [r.address, r.blocker.code, r.file])).toEqual([['ALPHA', 'ok', 'alpha.md'], ['BETA', 'retry-wait', 'beta.md'], ['GAMMA', 'denied', 'gamma.md']]);
    const md = renderIndexMd(rows, { at: '2026-12-01T08:00:00.000Z', sinceMin: 120, hosts: ['hq'], hostErrors: [] });
    expect(md).toContain('루프 3 · 자리 0 · ⚠ 멈춤 의심 2');
    expect(md).toContain('- **GAMMA**@hq — 미답 60분 · 권한 거부 — run gh pr merge 1: deny irreversible');
    expect(md).toContain('|  | ALPHA | loop | hq | OP | live/alive | 5분 전 | 0 | 0 | 충족 | [ok] 정상 — 마지막 행동 5분 전 · assign CELL-A@HAND-1 | [alpha.md](alpha.md) |');
    expect(md).toContain('| ⚠ | GAMMA | loop | hq | OP | live/alive |');
  });

  test('a remote host row gets a host-prefixed page name', () => {
    const remote = buildAgentDump({ ...normal, host: 'far-box' }, NOW, policy, 120);
    expect(indexRows([remote], [], 'hq')[0]!.file).toBe('far-box--alpha.md');
  });

  test('agent page names the sections a tab debugger needs', () => {
    const md = renderAgentMd(b, policy);
    for (const h of ['## 정체', '## 트리거', '## 활동 타임라인', '## 받은편지함', '## KPI · 사건', '## 목소리(own-inbox) 턴 · 판단 LLM', '## 로그 (warn↑)']) expect(md).toContain(h);
    expect(md).toContain('> 막힘: **[retry-wait]');
  });

  test('masking reaches nested strings and keeps JSON valid', () => {
    const masked = maskDeep(g, policy.mask) as typeof g;
    expect(masked.inbox.unreadRows[0]!.body).toBe('key «masked» 붙임');
    expect(() => JSON.parse(JSON.stringify(masked))).not.toThrow();
  });
});

describe('loop dump — other blockers', () => {
  test('off · broken · stalled with no trigger · judge budget · idle breach · no input', () => {
    const off = buildAgentDump(base({ level: 'off', levelBy: 'OP', liveness: 'off' }), NOW, policy, 120);
    expect(off.blocker.line).toBe('꺼짐 — level off (OP) · 되살림 = eln loop promote alpha');
    const broken = buildAgentDump(base({ refused: 'kpis[0]: unknown measure' }), NOW, policy, 120);
    expect(broken.blocker.line).toBe('고장 — agent.yaml 거부: kpis[0]: unknown measure');
    const stalled = buildAgentDump(base({ liveness: 'stalled', lastTickAt: '2026-12-01T06:00:00.000Z', triggers: [], fires: [] }), NOW, policy, 120);
    expect(stalled.blocker.line).toBe('멈춤 — 마지막 틱 120분 전(기준 30분) · 등록된 트리거 없음 · L0 OP');
    const running = buildAgentDump(base({ liveness: 'stalled', lastTickAt: '2026-12-01T07:20:00.000Z', triggers: [{ graphId: 'alpha-agent', stage: 'live', lastStatus: 'running', lastAt: '2026-12-01T07:52:00.000Z', lastWindow: null, schedule: '—' }], fires: [] }), NOW, policy, 120);
    expect(running.blocker).toEqual({ code: 'ok', line: '도는 중 — 트리거 alpha-agent running 8분째 · 마지막 끝난 틱 40분 전' });
    const t = NOW.getTime();
    const budget = buildAgentDump(base({ judgeTurnsMs: [t - 1, t - 2, t - 3, t - 4, t - 5, t - 6] }), NOW, policy, 120);
    expect(budget.blocker.code).toBe('budget');
    const idle = buildAgentDump(base({ journal: [], exec: [], lastTick: null, kpis: [{ line: 'waiting 4 건 (목표 ≤ 0) 위반', ok: false }] }), NOW, policy, 120);
    expect(idle.blocker.line).toBe('KPI 위반인데 행동 0(창 안) — waiting 4 건 (목표 ≤ 0) 위반');
    const quiet = buildAgentDump(base({ journal: [], exec: [], lastTick: null }), NOW, policy, 120);
    expect(quiet.blocker.code).toBe('no-input');
  });

  test('coordinator seat: backlog past its SLA', () => {
    const s = buildSeatDump({ address: 'OP', area: 'HQ', slaMin: 15, down: ['DSP'], host: 'hq', kpis: [], incidents: [],
      mail: { unread: 4, oldestUnreadAt: '2026-12-01T07:20:00.000Z', unreadRows: [], sent: [{ id: 1, at: '2026-12-01T07:50:00.000Z', peer: 'TC', kind: null, body: 'x' }] } }, NOW, policy);
    expect(s.blocker).toEqual({ code: 'backlog', line: '미답 쌓임 — 4통 · 가장 오래 40분(SLA 15분) · 화면은 els dump' });
    expect(s.lastSentAgeMin).toBe(10);
  });
});

describe('loop dump — policy · window · ledger tail', () => {
  test('the shipped policy parses', () => {
    const p = loadLoopDumpPolicy();
    expect(Number.isFinite(p.sinceDefaultMin)).toBe(true);
    expect(p.mask).toContain('AKIA[0-9A-Z]{16}');
    expect(p.remoteCommand.join(' ')).toBe('eln loop dump');
  });
  test('a missing number is refused by name', () => {
    expect(() => parseLoopDumpPolicy('version: 1\ndump: { since_default_min: 0 }\n')).toThrow('dump.since_default_min must be a positive number');
  });
  test('--since forms', () => {
    expect(parseSinceMin('30m', NOW)).toBe(30);
    expect(parseSinceMin('2h', NOW)).toBe(120);
    expect(parseSinceMin('45', NOW)).toBe(45);
    expect(parseSinceMin('2026-12-01T07:00:00.000Z', NOW)).toBe(60);
    expect(parseSinceMin('later', NOW)).toBeNull();
  });
  test('JSONL tail drops the cut first line and torn lines', () => {
    const dir = mkdtempSync(join(tmpdir(), 'loop-dump-'));
    const p = join(dir, 'x.jsonl');
    writeFileSync(p, '{"n":1,"pad":"aaaaaaaaaaaaaaaaaaaa"}\n{"n":2}\nnot json\n{"n":3}\n');
    expect(readJsonlTail<{ n: number }>(p, 30).map(r => r.n)).toEqual([2, 3]);
    expect(readJsonlTail(join(dir, 'absent.jsonl'), 30)).toEqual([]);
  });
});
