import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCard } from '../loop-agent/card.js';
import { fileAgentMemory } from '../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../loop-agent/runtime.js';
import { createBody, type RunDoctorDeps } from '../loop-agent/bodies/run-doctor.js';
import { dumpPolicyFrom, runDump, type DumpDeps, type DumpFrame, type DumpResult } from './dump.js';
import {
  classifyPaneStall,
  collectStalledPanes,
  readMaintenanceHosts,
  summarizeStalledPanes,
  type PaneActivityRow,
} from './pane-stall.js';

// STATUS-BOARD-STALL-VISIBLE (0.4.3 P0 · 대표 12-01 18:1x):
// One pure stall verdict shared by `els dump`, `els status-board`, and `run-doctor`.
// Synthetic 4 stalled hands (approval · external decision · maintenance host · silent output)
// → 4 board lines + summary line + exact dump/status-board count parity.

const NOW = Date.parse('2026-12-01T10:00:00Z');
const ONE_MIN = 60_000;
const STALE_MIN = 15; // mirrors graphs/policies/els-dump.yaml stale_min
const POLICY = dumpPolicyFrom({ stale_min: STALE_MIN, pane_timeout_ms: 200, host_budget_ms: 2000, reads_per_host: 4 });

const SYNTHETIC_PANES: readonly PaneActivityRow[] = [
  // 1) Approval prompt open while server still says working
  {
    host: 'host-hq',
    address: 'host-hq:w1/t1/p-approve',
    workspace: 'HND',
    tab: 't1',
    pane: 'p-approve',
    title: 'HAND-CC-2',
    seat: 'HAND-CC-2',
    state: 'running',
    activityState: 'working',
    lastEventAtMs: NOW - 14 * ONE_MIN,
  },
  // 2) Parked waiting for external decision (e.g. JUD verdict wait)
  {
    host: 'host-hq',
    address: 'host-hq:w1/t2/p-decision',
    workspace: 'HND',
    tab: 't2',
    pane: 'p-decision',
    title: 'HAND-AGY-2',
    seat: 'HAND-AGY-2',
    state: 'running',
    activityState: 'idle',
    lastEventAtMs: NOW - 18 * ONE_MIN,
  },
  // 3) Waiting on a host currently under maintenance
  {
    host: 'host-maint',
    address: 'host-maint:w1/t3/p-maint',
    workspace: 'HND',
    tab: 't3',
    pane: 'p-maint',
    title: 'HAND-05',
    seat: 'HAND-05',
    state: 'running',
    activityState: 'idle',
    lastEventAtMs: NOW - 3 * ONE_MIN,
  },
  // 4) Silent working pane past stale_min (15m)
  {
    host: 'host-hq',
    address: 'host-hq:w1/t4/p-silent',
    workspace: 'HND',
    tab: 't4',
    pane: 'p-silent',
    title: 'HAND-07',
    seat: 'HAND-07',
    state: 'running',
    activityState: 'working',
    lastEventAtMs: NOW - 24 * ONE_MIN,
  },
  // 5) Healthy actively working pane (must NOT be flagged)
  {
    host: 'host-hq',
    address: 'host-hq:w1/t5/p-healthy',
    workspace: 'HND',
    tab: 't5',
    pane: 'p-healthy',
    title: 'HAND-03',
    seat: 'HAND-03',
    state: 'running',
    activityState: 'working',
    lastEventAtMs: NOW - 1 * ONE_MIN,
  },
  // 6) Exited pane (must NOT be flagged even if on maintenance host)
  {
    host: 'host-maint',
    address: 'host-maint:w1/t6/p-exited',
    workspace: 'HND',
    tab: 't6',
    pane: 'p-exited',
    title: 'HAND-26',
    seat: 'HAND-26',
    state: 'exited',
    activityState: 'exited',
    lastEventAtMs: NOW - 45 * ONE_MIN,
  },
];

const SYNTHETIC_SCREENS: Record<string, string> = {
  'host-hq:w1/t1/p-approve': 'Bash command\nDo you want to proceed?\n❯ 1. Yes\n  2. No\n',
  'host-hq:w1/t2/p-decision': 'PR #41449 제출 완료\n현재 상태: JUD 판정 대기 주차 중 — 결과 도착 후 다음 칸 진행\n❯ ',
  'host-maint:w1/t3/p-maint': 'pregate 41492 --host host-maint 대기 중\nwaiting for host-maint slot\n',
  'host-hq:w1/t4/p-silent': 'running focused test suite...\n',
  'host-hq:w1/t5/p-healthy': '⠸ Working on implementing tests (25s • esc to interrupt)\n',
  'host-maint:w1/t6/p-exited': 'process exited\n',
};

describe('STATUS-BOARD-STALL-VISIBLE — shared stall classification', () => {
  test('4 synthetic stalled hands produce 4 board lines and exact summary line', async () => {
    const maint = new Set(['host-maint']);
    const collected = await collectStalledPanes(
      SYNTHETIC_PANES,
      async (address) => ({ ok: true as const, text: SYNTHETIC_SCREENS[address] ?? '' }),
      { now: NOW, staleMin: STALE_MIN, maintenanceHosts: maint },
    );

    expect(collected.counts).toEqual({
      total: 4,
      approval: 1,
      decision: 1,
      maintenance: 1,
      silent: 1,
      person: 0,
    });
    expect(collected.summaryLine).toBe('멈춘 손 4 (승인 1 · 결정 1 · 정비 1 · 무출력 1)');
    expect(collected.lines).toHaveLength(4);
    expect(collected.lines.some((l) => l.startsWith('⏸ 승인 창') && l.includes('HAND-CC-2'))).toBe(true);
    expect(collected.lines.some((l) => l.startsWith('⏳ 외부 결정 대기(JUD · 18분)') && l.includes('HAND-AGY-2'))).toBe(true);
    expect(collected.lines.some((l) => l.startsWith('🔧 정비 호스트 대기') && l.includes('HAND-05') && l.includes('host-maint'))).toBe(true);
    expect(collected.lines.some((l) => l.startsWith('💤 무출력 24분') && l.includes('HAND-07'))).toBe(true);
  });

  test('els dump stuck count equals status-board stalled count on identical panes/screens', async () => {
    const maint = new Set(['host-maint']);
    const lsPayload = {
      hosts: [
        { name: 'host-hq', reach: 'local' as const },
        { name: 'host-maint', reach: 'up' as const },
      ],
      tabs: SYNTHETIC_PANES.map((p) => ({ id: p.tab, label: p.title })),
      panes: SYNTHETIC_PANES,
    };
    const files = new Map<string, string>();
    const dumpDeps: DumpDeps = {
      list: async () => ({ exitCode: 0, message: JSON.stringify(lsPayload) }),
      frame: async (address): Promise<DumpFrame> => {
        const plain = SYNTHETIC_SCREENS[address] ?? '';
        return { ok: true, plain, ansi: plain, coloured: false };
      },
      now: () => NOW,
      mkdir: () => {},
      write: (p, c) => { files.set(p, c); },
      maintenanceHosts: maint,
    };

    const dump = await runDump(dumpDeps, { root: '/tmp/dumps', policy: POLICY }) as DumpResult;
    const board = await collectStalledPanes(
      SYNTHETIC_PANES,
      async (address) => ({ ok: true as const, text: SYNTHETIC_SCREENS[address] ?? '' }),
      { now: NOW, staleMin: STALE_MIN, maintenanceHosts: maint },
    );

    expect(dump.summary.stuck).toBe(4);
    expect(board.counts.total).toBe(dump.summary.stuck);
    expect(dump.panes.filter((p) => p.bucket === 'stuck').map((p) => p.address).sort())
      .toEqual(board.stalls.map((s) => s.address).sort());
  });

  test('person-blocked hand renders ✋ 막힘(사람) and structured DEPENDENCY_WAIT renders ⏳ 외부 결정 대기', () => {
    const personRow: PaneActivityRow = {
      host: 'host-hq',
      address: 'host-hq:w1/t9/p-person',
      workspace: 'HND',
      seat: 'HAND-09',
      state: 'running',
      activityState: 'blocked',
      lastEventAtMs: NOW - 5 * ONE_MIN,
      status: { state: 'BLOCKED', reason: 'HUMAN_DECISION', since: NOW - 5 * ONE_MIN, source: 'reported' },
    };
    const waitRow: PaneActivityRow = {
      host: 'host-hq',
      address: 'host-hq:w1/t10/p-wait',
      workspace: 'HND',
      seat: 'HAND-16',
      state: 'running',
      activityState: 'idle',
      lastEventAtMs: NOW - 8 * ONE_MIN,
      status: { state: 'BLOCKED', reason: 'DEPENDENCY_WAIT', since: NOW - 8 * ONE_MIN, source: 'reported' },
    };

    const personStall = classifyPaneStall(personRow, '⏸ Blocked: approval needed — a person is needed\n❯ ', { now: NOW, staleMin: STALE_MIN });
    const waitStall = classifyPaneStall(waitRow, 'waiting on JUDGE-BUTLER\n❯ ', {
      now: NOW,
      staleMin: STALE_MIN,
      handRung: (seat) => (seat === 'HAND-16' ? 'JUDGE-BUTLER' : undefined),
    });

    expect(personStall?.kind).toBe('person');
    expect(personStall?.boardLine).toContain('✋ 막힘(사람)');
    expect(waitStall?.kind).toBe('decision');
    expect(waitStall?.owner).toBe('JUDGE-BUTLER');
    expect(waitStall?.boardLine).toContain('⏳ 외부 결정 대기(JUDGE-BUTLER · 8분)');

    const summary = summarizeStalledPanes([personStall!, waitStall!]);
    expect(summary.counts.total).toBe(2);
    expect(summary.counts.person).toBe(1);
    expect(summary.counts.decision).toBe(1);
    expect(summary.summaryLine).toContain('멈춘 손 2');
  });

  test('actively working pane mentioning verdict text in logs is NOT misclassified as external decision wait', () => {
    const workingRow: PaneActivityRow = {
      host: 'host-hq',
      address: 'host-hq:w1/t11/p-active',
      workspace: 'HND',
      seat: 'HAND-11',
      state: 'running',
      activityState: 'working',
      lastEventAtMs: NOW - 1 * ONE_MIN,
    };
    const screen = 'reading log: JUD 판정 대기 count=3\n⠸ Working on editing file (12s • esc to interrupt)\n';
    expect(classifyPaneStall(workingRow, screen, { now: NOW, staleMin: STALE_MIN })).toBeNull();
  });

  test('readMaintenanceHosts reads active *-DRAIN files and config parentHostDrained while ignoring .released-* files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'maint-hosts-'));
    const resDir = join(dir, 'RES');
    mkdirSync(resDir, { recursive: true });
    writeFileSync(join(resDir, 'BOXA-DRAIN'), 'draining\n');
    writeFileSync(join(resDir, 'BOXB-DRAIN.released-1201'), 'released\n');
    const cfgPath = join(dir, 'config.json');
    writeFileSync(cfgPath, JSON.stringify({ taskAgent: { parentHostDrained: [{ host: 'boxc.ts.net', reason: 'maint' }] } }));

    const hosts = readMaintenanceHosts(resDir, cfgPath);
    expect(hosts.has('boxa')).toBe(true);
    expect(hosts.has('boxb')).toBe(false);
    expect(hosts.has('boxc')).toBe(true);
  });

  test('run-doctor consumes the same shared stall classification and reports summary + subjects', async () => {
    const maint = new Set(['host-maint']);
    const collected = await collectStalledPanes(
      SYNTHETIC_PANES,
      async (address) => ({ ok: true as const, text: SYNTHETIC_SCREENS[address] ?? '' }),
      { now: NOW, staleMin: STALE_MIN, maintenanceHosts: maint },
    );

    const root = mkdtempSync(join(tmpdir(), 'rd-stall-'));
    const card = loadCard('run-doctor');
    const memory = fileAgentMemory(root, card.id, card.supervisor);
    const ports: AgentPorts = { memory, post: () => 1, beat: () => {}, speak: () => {}, llm: null };
    let stallRead = false;
    const deps: RunDoctorDeps = {
      redGates: () => [],
      greens: () => new Map(),
      failedRuns: () => [],
      hosts: () => ['host-hq'],
      inflight: () => false,
      diagnoses: () => [],
      writeDiagnosis: () => {},
      recordRunVisit: () => {},
      retries: () => [],
      retry: () => ({ ok: false, line: 'noop' }),
      recordRetry: () => {},
      stalledHands: async () => { stallRead = true; return collected; },
    };
    const body = createBody({ stateRoot: root, card }, deps);
    const tick = await tickAgent(card, body, ports, new Date(NOW));

    expect(stallRead).toBe(true); // run-doctor requested the shared read-only stall result
  });
});
