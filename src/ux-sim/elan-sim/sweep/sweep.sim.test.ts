// ELAN-SIM-FED-SWEEP · ELAN-SIM-SWEEP-LIVE-DETECTORS · ELAN-SIM-SWEEP-TUI — the patrol's scenes (정본 내부 문서 `ELAN-SIM` §12).
// Synthetic readings shaped like the 12-12 federation audit (TC/UX/MK organ echo · DIRECTOR prescriptions · WATCHERS-CHECK 0/0 ·
// LAND-STEWARD zombie · RAIL-CANARY 3 days) and screen fixtures captured from the els panes that day (TC «⚠ 멈춤 의심» ·
// a hand on «a person is needed») — each shape is one finding, a repeat folds, a shape seen twice is one cell, one COS mail.
import { oldFormText } from '../../../graph-v2/graph-document.js';
import { describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { parseGraphTemplateYaml } from '../../../self-implement/graph-yaml.js';
import { cellIdOf, ledgerPaths, readRows, readSweepState, type CellBoard, type Finding } from './findings.js';
import { detectLive, readLive, readLoopReading, type ElanLedgerReading } from './live.js';
import { ELAN_SIM_SWEEP_POLICY_FILE, loadSweepPolicy, severityOf } from './policy.js';
import { actionlessOf, readLayers, recordSweep, sweepLive, sweepReplay, sweepScenes, sweepTui, writeLayer, type LayerResult } from './sweep.js';
import { detectTui, readTui, screenHash, type PaneSnapshot } from './tui.js';
import { runSweepCli } from './cli.js';
import { expectedAuditKeys, runLiveSweepAudit } from '../../sim-world/supervisors/elan-sim-sweep-live-detectors.js';

const P = loadSweepPolicy();
const REPO = join(import.meta.dir, '../../../..');
const NOW = new Date('2026-12-12T07:00:00.000Z');
const ago = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();
const shapes = (fs: readonly Finding[]) => fs.map(f => `${f.elan}|${f.shape}`).sort();

const reading = (o: Partial<ElanLedgerReading> & { id: string; address: string }): ElanLedgerReading => ({
  kind: 'loop', retired: false, lastTickAt: ago(0.1), ticks: 30, actions: 10, breachTicks: 0, breachZeroTicks: 0, rxActors: {}, edges: [], files: [], ...o,
});
const MAP_BODIES = new Set(['TC', 'UX', 'MK', 'OP', 'COS', 'BRD', 'DSP']);
const ctx = { hasBody: (a: string) => MAP_BODIES.has(a), prevSizes: {}, now: NOW };

describe('live detectors — the 12-12 audit yardsticks as code', () => {
  test('effective level respects overrides and broken levels are partial', () => {
    const root = mkdtempSync(join(tmpdir(), 'sweep-level-'));
    try {
      const home = join(root, 'loop-agents', 'sample');
      const pkg = join(root, 'graphs', 'loop-agents', 'sample');
      mkdirSync(home, { recursive: true }); mkdirSync(pkg, { recursive: true });
      writeFileSync(join(pkg, 'agent.yaml'), 'identity: { address: SAMPLE }\nlevels: { start: off }\n');
      writeFileSync(join(home, 'cases.jsonl'), JSON.stringify({ at: '2026-12-01T00:00:00Z', kind: 'tick' }) + '\n');
      const run = () => sweepLive(P, { stateRoot: root, repoRoot: root, map: null, prev: readSweepState('/nonexistent'), now: NOW });
      expect(shapes(run().findings)).toEqual([]);
      writeFileSync(join(home, 'level.json'), '{"level":"live","by":"OP"}');
      expect(shapes(run().findings)).toEqual(['SAMPLE|stalled']);
      writeFileSync(join(home, 'level.json'), '{"level":"off","by":"OP"}');
      expect(shapes(run().findings)).toEqual([]);
      writeFileSync(join(home, 'level.json'), '{');
      const unreadable = run();
      expect(unreadable.status).toBe('partial');
      expect(unreadable.why).toContain('agent level unreadable');
      expect(shapes(unreadable.findings)).toEqual([]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('only a nonempty reason on the same breach tick explains zero actions', () => {
    const root = mkdtempSync(join(tmpdir(), 'sweep-reason-'));
    try {
      const home = join(root, 'loop-agents', 'agent');
      mkdirSync(home, { recursive: true });
      const tick = { at: NOW.toISOString(), kind: 'tick', why: 'KPI 위반 · 행동 0/0' };
      writeFileSync(join(home, 'cases.jsonl'), [
        tick,
        { ...tick, extra: { noActionReason: '  ' } },
        { ...tick, extra: { noActionReason: 0 } },
        { ...tick, extra: { noActionReason: 'No evidence to classify' } },
        { at: NOW.toISOString(), kind: 'voice', extra: { noActionReason: 'unrelated' } },
      ].map(x => JSON.stringify(x)).join('\n') + '\n');
      const reading = readLive(root, root, P, NOW)[0]!;
      expect(reading.breachTicks).toBe(4);
      expect(reading.breachZeroTicks).toBe(3);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('the live reader and recorder write one row for each audit shape', () => {
    expect(runLiveSweepAudit().keys).toEqual(expectedAuditKeys);
  });

  test('retired home separates its writer from the absorber and unattributed history', () => {
    const root = mkdtempSync(join(tmpdir(), 'sweep-writer-'));
    try {
      const rows = [undefined, 'NEW-OWNER', 'OLD-OWNER'].map(writer => ({ at: NOW.toISOString(), kind: 'tick', ...(writer ? { extra: { writer } } : {}) }));
      writeFileSync(join(root, 'cases.jsonl'), rows.map(row => JSON.stringify(row)).join('\n') + '\n');
      const r = readLoopReading(root, 'old-owner', 'OLD-OWNER', true, P, NOW);
      expect(r.ticks).toBe(3);
      expect(r.retiredOwnedTicks).toBe(1);
      expect(r.unknownWriterTicks).toBe(1);
      const result = sweepLive(P, { stateRoot: root, map: null, prev: readSweepState('/nonexistent'), now: NOW, readings: [r] });
      expect(result.status).toBe('partial');
      expect(result.why).toContain('old-owner: 1');
      const confirmed = { ...r, retiredOwnedTicks: P.live.zombie.minTicks };
      expect(shapes(detectLive([confirmed], ctx, P))).toContain('OLD-OWNER|zombie');
      expect(shapes(detectLive([{ ...r, retiredOwnedTicks: 0 }], ctx, P))).not.toContain('OLD-OWNER|zombie');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('an unreadable organ ledger is named as unknown', () => {
    const audit = runLiveSweepAudit();
    expect(audit.status).toBe('partial');
    expect(audit.unknown).toBe(1);
    expect(audit.why).toContain('«?»');
    expect(audit.why).toContain('organ:unreadable');
  });

  const fleet: ElanLedgerReading[] = [
    reading({ id: 'dsp', address: 'DSP' }),                                                       // healthy
    reading({ id: 'watchers-check', address: 'WATCHERS-CHECK', ticks: 25, actions: 0, breachTicks: 25, breachZeroTicks: 25 }),
    reading({ id: 'brd', address: 'BRD', ticks: 97, actions: 47, breachTicks: 90, breachZeroTicks: 75 }),
    reading({ id: 'land-steward', address: 'LAND-STEWARD', retired: true, ticks: 75, actions: 0 }),
    reading({ id: 'rail-canary', address: 'RAIL-CANARY', lastTickAt: ago(24 * 3.2), ticks: 0, actions: 0 }),
    reading({ id: 'guardian', address: 'GUARDIAN', files: [{ path: '/s/loop-agents/guardian/world.jsonl', bytes: 41 * 1_048_576 }] }),
    reading({ id: 'organ:tc', address: 'TC', kind: 'organ', ticks: null, actions: null, breachTicks: null, breachZeroTicks: null,
      rxActors: { DIRECTOR: 3666, OP: 1823, TC: 1820 }, edges: [{ from: 'TC', to: 'TC', n: 601 }, { from: 'MK', to: 'TC', n: 231 }] }),
    reading({ id: 'organ:mk', address: 'MK', kind: 'organ', ticks: null, actions: null, breachTicks: null, breachZeroTicks: null,
      rxActors: { DIRECTOR: 1630, MK: 803 }, edges: [{ from: 'UX', to: 'MK', n: 540 }, { from: 'TC', to: 'MK', n: 232 }] }),
    reading({ id: 'organ:ux', address: 'UX', kind: 'organ', ticks: null, actions: null, breachTicks: null, breachZeroTicks: null,
      rxActors: { DIRECTOR: 1684, UX: 838 }, edges: [{ from: 'MK', to: 'UX', n: 540 }] }),
  ];

  test('each audit shape is one finding — the healthy Elan has none', () => {
    const fs = detectLive(fleet, ctx, P);
    expect(shapes(fs)).toEqual([
      'BRD|breach-no-action', 'GUARDIAN|ledger-bloat', 'LAND-STEWARD|zombie', 'MK|orphan-address', 'MK|pingpong', 'MK|pingpong',
      'RAIL-CANARY|stalled', 'TC|orphan-address', 'TC|self-loop', 'UX|orphan-address', 'WATCHERS-CHECK|breach-no-action', 'WATCHERS-CHECK|tick-no-action',
    ]);
    expect(fs.find(f => f.shape === 'orphan-address' && f.elan === 'TC')!.evidence).toContain('DIRECTOR 3666');
    expect(fs.filter(f => f.shape === 'pingpong').map(f => f.subject).sort()).toEqual(['MK↔TC', 'MK↔UX']);
    for (const f of fs) expect(f.severity).toBe(severityOf(P, f.shape));
  });

  test('edge — an unreadable ledger is «?» (no finding) · a retired Elan is not «stalled»', () => {
    const fs = detectLive([
      reading({ id: 'x', address: 'X', ticks: null, actions: null, breachTicks: null, breachZeroTicks: null }),
      reading({ id: 'admin', address: 'ADMIN', retired: true, lastTickAt: ago(24 * 5), ticks: 0 }),
    ], ctx, P);
    expect(fs).toEqual([]);
  });

  test('ledger growth since the last sweep is a finding even under the size cap', () => {
    const file = { path: '/s/elan/organs/tc/prescriptions.jsonl', bytes: 10 * 1_048_576 };
    const fs = detectLive([reading({ id: 'organ:tc', address: 'TC', kind: 'organ', files: [file] })],
      { ...ctx, prevSizes: { [file.path]: { bytes: 5 * 1_048_576, at: ago(24) } } }, P);
    expect(shapes(fs)).toEqual(['TC|ledger-bloat']);
    expect(fs[0]!.evidence).toContain('+5.0MB/일');
  });

  test('the reader counts only the window · tick rows read «위반 · 행동 0/0» · voice senders are intake edges', () => {
    const root = mkdtempSync(join(tmpdir(), 'sweep-live-'));
    const home = join(root, 'loop-agents', 'macrophage');
    mkdirSync(home, { recursive: true });
    const rows = [
      ...Array.from({ length: 14 }, (_, i) => ({ at: ago(1 + i), kind: 'tick', why: 'orphans_over_2h 1 procs (목표 ≤ 0) 위반 · 대상 1 · 행동 0/0' })),
      ...Array.from({ length: 30 }, (_, i) => ({ at: ago(30 + i), kind: 'act', why: 'old act outside the window' })),
      { at: ago(2), kind: 'voice', subject: 'mail#1', why: 'x', extra: { from: 'COS' } },
    ];
    writeFileSync(join(home, 'cases.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
    const organ = join(root, 'elan', 'organs', 'ux');
    mkdirSync(organ, { recursive: true });
    writeFileSync(join(organ, 'prescriptions.jsonl'), [
      { since: ago(1), actor: 'DIRECTOR', from: 'MK', mail: 1, owner: 'UX' }, { since: ago(48), actor: 'DIRECTOR', from: 'MK', mail: 2, owner: 'UX' },
    ].map(r => JSON.stringify(r)).join('\n') + '\n');
    const rs = readLive(root, REPO, P, NOW);
    const m = rs.find(r => r.id === 'macrophage')!;
    expect([m.ticks, m.actions, m.breachTicks, m.breachZeroTicks]).toEqual([14, 0, 14, 14]);
    expect(m.edges).toEqual([{ from: 'COS', to: 'MACROPHAGE', n: 1 }]);
    const u = rs.find(r => r.id === 'organ:ux')!;
    expect(u.rxActors).toEqual({ DIRECTOR: 1 });
    expect(u.edges).toEqual([{ from: 'MK', to: 'UX', n: 1 }]);
    expect(shapes(detectLive(rs, ctx, P))).toEqual(['MACROPHAGE|breach-no-action', 'MACROPHAGE|tick-no-action']);
  });

  test('a legacy policy reads loop ledgers from the bundled paths', () => {
    const root = mkdtempSync(join(tmpdir(), 'sweep-legacy-'));
    try {
      const policy = parseYaml(readFileSync(ELAN_SIM_SWEEP_POLICY_FILE, 'utf8'));
      delete policy.live.paths;
      policy.live.tick_no_action.min_ticks = 1;
      const policyPath = join(root, 'policy.yaml');
      writeFileSync(policyPath, stringifyYaml(policy));
      const home = join(root, 'loop-agents', 'legacy');
      mkdirSync(home, { recursive: true });
      writeFileSync(join(home, 'cases.jsonl'), JSON.stringify({ at: NOW.toISOString(), kind: 'tick', why: 'KPI 위반 · 행동 0/0' }) + '\n');
      const result = sweepLive(loadSweepPolicy(policyPath), {
        stateRoot: root, repoRoot: REPO, map: null, prev: readSweepState('/nonexistent'), now: NOW,
      });
      expect(result.status).toBe('ok');
      expect(shapes(result.findings)).toEqual(['LEGACY|tick-no-action']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('healthy quiet ticks with 0 KPI breaches do not report tick-no-action', () => {
    const fs = detectLive([
      reading({ id: 'macrophage', address: 'MACROPHAGE', ticks: 45, actions: 0, breachTicks: 0, breachZeroTicks: 0 }),
      reading({ id: 'unread-breach', address: 'UNREAD', ticks: 45, actions: 0, breachTicks: null, breachZeroTicks: null }),
    ], ctx, P);
    expect(fs).toEqual([]);
  });

  test('an unread breach or action count on a loop reading is reported as «?» (partial) and never silent', () => {
    const r = sweepLive(P, {
      stateRoot: '/x',
      map: null,
      prev: readSweepState('/nonexistent'),
      now: NOW,
      readings: [
        reading({ id: 'macrophage', address: 'MACROPHAGE', ticks: 45, actions: 0, breachTicks: 0, breachZeroTicks: 0 }),
        reading({ id: 'unread-breach', address: 'UNREAD', ticks: 45, actions: 0, breachTicks: null, breachZeroTicks: null }),
      ],
    });
    expect(r.findings).toEqual([]);
    expect(r.status).toBe('partial');
    expect(r.seen.unknown).toBe(1);
    expect(r.why).toContain('«?»');
    expect(r.why).toContain('unread-breach');
    expect(r.why).not.toContain('macrophage');

    const unreadAction = sweepLive(P, {
      stateRoot: '/x',
      map: null,
      prev: readSweepState('/nonexistent'),
      now: NOW,
      readings: [
        reading({ id: 'unread-actions', address: 'UNREAD-ACTIONS', ticks: 45, actions: null, breachTicks: 0, breachZeroTicks: 0 }),
      ],
    });
    expect(unreadAction.status).toBe('partial');
    expect(unreadAction.seen.unknown).toBe(1);
    expect(unreadAction.why).toContain('unread-actions');
  });

  test('edge — a ledger longer than read_tail_mb whose tail contains an out-of-order older row is «?» (no false «행동 0») · the layer says partial', () => {
    const root = mkdtempSync(join(tmpdir(), 'sweep-trunc-'));
    const home = join(root, 'loop-agents', 'big');
    mkdirSync(home, { recursive: true });
    const pad = 'x'.repeat(2000);
    // the window's front holds the actions; the last read_tail_mb is only action-less ticks — all inside the window
    const early = Array.from({ length: 40 }, (_, i) => JSON.stringify({ at: ago(23 - i * 0.01), kind: 'act', why: pad }));
    const tickRow = JSON.stringify({ at: ago(1), kind: 'tick', why: `k 1 (목표 ≤ 0) 위반 · 대상 1 · 행동 0/0 ${pad}` });
    const late = Array.from({ length: Math.ceil(P.live.readTailMb * 1_048_576 / tickRow.length) + 10 }, () => tickRow);
    const oldRow = JSON.stringify({ at: ago(48), kind: 'tick' });
    writeFileSync(join(home, 'cases.jsonl'), [...early, ...late, oldRow].join('\n') + '\n');
    const r = sweepLive(P, { stateRoot: root, repoRoot: REPO, map: null, prev: readSweepState('/nonexistent'), now: NOW });
    expect(r.findings.filter(f => f.elan === 'BIG')).toEqual([]);
    expect(r.status).toBe('partial');
    expect(r.why).toContain('big');
    // an Elan that keeps no cases.jsonl at all (organ body · graph-only loop) is not «unreadable»
    mkdirSync(join(root, 'loop-agents', 'gate-desk'), { recursive: true });
    const r2 = sweepLive(P, { stateRoot: root, repoRoot: REPO, map: null, prev: readSweepState('/nonexistent'), now: NOW });
    expect(r2.why).not.toContain('gate-desk');
  });

  test('actionless (the TUI mismatch reading) = 0 actions over the whole window — a breach-heavy Elan that still acts is not in it', () => {
    const r = sweepLive(P, { stateRoot: '/x', map: null, prev: readSweepState('/nonexistent'), now: NOW, readings: [
      reading({ id: 'brd', address: 'BRD', ticks: 97, actions: 47, breachTicks: 90, breachZeroTicks: 75 }),
      reading({ id: 'watchers-check', address: 'WATCHERS-CHECK', ticks: 25, actions: 0, breachTicks: 25, breachZeroTicks: 25 }),
    ] });
    expect([...actionlessOf(r)]).toEqual(['WATCHERS-CHECK']);
    expect(shapes(r.findings)).toContain('BRD|breach-no-action');
  });
});

// ── TUI layer: screen fixtures captured from the els panes on 12-12 (scene replay of a snapshot) ─────────────────
const FIX = join(import.meta.dir, 'fixtures/tui');
const snap = (name: string, pane = name): PaneSnapshot => {
  const [head, ...rest] = readFileSync(join(FIX, `${name}.txt`), 'utf8').split('\n');
  const m = /^# elan: (.+?) · state: (\S+) · kind: (\S*)/u.exec(head!)!;
  return { pane, elan: m[1]!, state: m[2]!, kind: m[3]!, text: rest.join('\n') };
};

describe('TUI layer — what a person sees on the pane (read only)', () => {
  test('fixture replay: TC «⚠ 멈춤 의심» · the hand «a person is needed» + restart · unsent input · approval prompt · clean panes quiet', () => {
    const names = readdirSync(FIX).map(n => n.replace(/\.txt$/u, '')).sort();
    const r = detectTui(names.map(n => snap(n)), {}, new Set(), P, NOW);
    expect(shapes(r.findings)).toEqual([
      'DSP-APPROVAL|tui-approval-prompt', 'DSP-UNSENT|tui-unsent-input', 'HAND-05|tui-restart-needed', 'HAND-05|tui-stall-suspect', 'TC|tui-stall-suspect',
    ]);
    expect(r.findings.find(f => f.elan === 'TC')!.evidence).toContain('KPI 위반 ⊕ 행동 창 안 0');
    expect(r.findings.find(f => f.shape === 'tui-unsent-input')!.evidence).toContain('BRD-RATE 다시 봐 줘');
  });

  test('same screen ≥ unchanged_min while WORKING → finding · a changed screen resets the clock', () => {
    const s = snap('dsp-clean');
    const since = new Date(NOW.getTime() - (P.tui.unchangedMin + 5) * 60_000).toISOString();
    const same = detectTui([s], { [s.pane]: { hash: screenHash(s.text), since } }, new Set(), P, NOW);
    expect(shapes(same.findings)).toEqual(['DSP|tui-unchanged']);
    expect(same.screens[s.pane]!.since).toBe(since);
    const moved = detectTui([s], { [s.pane]: { hash: 'other', since } }, new Set(), P, NOW);
    expect(moved.findings).toEqual([]);
    expect(moved.screens[s.pane]!.since).toBe(NOW.toISOString());
  });

  test('the screen says healthy while the ledger says «행동 0» → mismatch', () => {
    const r = detectTui([snap('hand-person-needed')], {}, new Set(['HAND-05']), P, NOW);
    expect(shapes(r.findings)).toContain('HAND-05|tui-mismatch');
  });

  test('edge — one pane read fails and panes past max_panes → partial (named) · the failed pane keeps its screen clock', () => {
    const ls = { panes: Array.from({ length: P.tui.maxPanes + 2 }, (_, i) => ({ pane: `p${i}`, seat: `S${i}`, status: { state: 'IDLE' } })) };
    const reading = readTui({ ls: () => ls, read: pane => (pane === 'p1' ? null : 'quiet screen') }, P)!;
    expect([reading.snaps.length, reading.failed, reading.omitted]).toEqual([P.tui.maxPanes - 1, ['p1'], 2]);
    const memo = { hash: 'h', since: ago(2) };
    const r = sweepTui(P, { reading, prev: { ...readSweepState('/nonexistent'), screens: { p1: memo } }, actionless: new Set(), now: NOW });
    expect(r.status).toBe('partial');
    expect(r.why).toContain('p1');
    expect(r.carry!.screens!.p1).toEqual(memo);
    // the window rotates by the hour: the panes past max_panes are read in the next sweeps
    const later = readTui({ ls: () => ls, read: () => 'quiet' }, P, new Date(3_600_000))!;
    expect(later.snaps.map(s => s.pane)).toContain(`p${P.tui.maxPanes}`);
  });

  test('next TUI checks the composer rather than submitted conversation', () => {
    const s = snap('dsp-clean');
    const screen = '│ › submitted question │\n❯ unsent draft';
    const result = detectTui([{ ...s, text: screen }], {}, new Set(), P, NOW);
    const finding = result.findings.find(item => item.shape === 'tui-unsent-input');
    expect(finding?.evidence).toContain('unsent draft');
    expect(finding?.evidence).not.toContain('submitted question');
    const empty = detectTui([{ ...s, text: '│ › submitted question │\n❯ ' }], {}, new Set(), P, NOW);
    expect(empty.findings.some(item => item.shape === 'tui-unsent-input')).toBe(false);
  });

  test('the unsent-input pattern itself leaves an empty box alone, cursor or not (the policy regex, not only the stripped path)', () => {
    expect(P.tui.unsentInput.test('│ › ▏Enter 보내기 · Shift+Enter 줄바꿈 · Esc 지우기                            │')).toBe(false);
    expect(P.tui.unsentInput.test('│ › Enter 보내기 · Shift+Enter 줄바꿈 · Esc 지우기                             │')).toBe(false);
    expect(P.tui.unsentInput.test('│ › 지금 칸 BRD-RATE 다시 봐 줘                                                │')).toBe(true);
  });

  test('edge — a listed pane with no pane id is named as not read (partial), never silently skipped', () => {
    const reading = readTui({ ls: () => ({ panes: [{ title: 'ghost', status: { state: 'WORKING' } }, { pane: 'p1', seat: 'TC', status: { state: 'IDLE' } }] }), read: () => 'quiet' }, P)!;
    expect(reading.failed).toEqual(['(no pane id: ghost)']);
    expect(sweepTui(P, { reading, prev: readSweepState('/nonexistent'), actionless: new Set(), now: NOW }).status).toBe('partial');
  });

  test('a blinking cursor is not a changed screen', () => {
    expect(screenHash('│ › ▏Enter')).toBe(screenHash('│ › Enter'));
  });

  test('edge — els silent → the layer is skipped (never «all clear»)', () => {
    const r = sweepTui(P, { reading: null, prev: readSweepState('/nonexistent'), actionless: new Set(), now: NOW });
    expect([r.status, r.findings.length]).toEqual(['skipped', 0]);
  });
});

// ── record: ledger rows · fold · cells · one COS mail ──────────────────────────────────────────────────────────
describe('record — one row per (elan · shape) · repeat folds · a shape seen twice = one cell · one COS mail', () => {
  const layer = (findings: Finding[]): LayerResult => ({ layer: 'live', status: 'ok', why: null, findings, seen: { elans: 3 } });
  const F = (elan: string, shape: string, subject = 's'): Finding => ({ elan, shape, subject, evidence: `${elan} ${shape}`, severity: severityOf(P, shape), source: 'live' });
  const map = { actors: new Map([['TC', { up: 'OP' }], ['WATCHERS-CHECK', { up: 'GUARDIAN' }]]) } as never;

  test('sweep 1 fresh · sweep 2 folds and makes cells · sweep 3 quiet (no duplicate cell, no mail)', () => {
    const root = mkdtempSync(join(tmpdir(), 'sweep-rec-'));
    const cells: string[] = [];
    const board: CellBoard = { has: id => cells.includes(id), add: c => { cells.push(c.id); } };
    const mails: { to: string; body: string }[] = [];
    const ports = { board, mail: (to: string, _f: string, _k: string, body: string) => { mails.push({ to, body }); return true; } };
    const fs = [F('TC', 'orphan-address'), F('TC', 'orphan-address', 'p2'), F('WATCHERS-CHECK', 'tick-no-action'), F('HAND-02', 'tui-restart-needed')];

    const r1 = recordSweep([layer(fs)], P, { stateRoot: root, map, now: NOW, ports });
    expect(r1.rows.map(r => [r.key, r.seen, r.fresh])).toEqual([['TC|orphan-address', 1, true], ['WATCHERS-CHECK|tick-no-action', 1, true], ['HAND-02|tui-restart-needed', 1, true]]);
    expect(r1.rows[0]!.subject).toBe('s,p2');
    expect(cells).toEqual([]);
    expect(mails.map(m => m.to)).toEqual([P.mail.to]);
    expect(mails[0]!.body).toContain('새 꼴 3');

    const t2 = new Date(NOW.getTime() + 3_600_000);
    const r2 = recordSweep([layer(fs)], P, { stateRoot: root, map, now: t2, ports });
    expect(r2.rows.map(r => r.seen)).toEqual([2, 2, 2]);
    // low severity (restart-needed) never becomes a cell · owner = the Elan's liaison up
    expect(r2.cells).toEqual([
      { id: cellIdOf(P, { elan: 'TC', shape: 'orphan-address' }), owner: 'OP', key: 'TC|orphan-address' },
      { id: cellIdOf(P, { elan: 'WATCHERS-CHECK', shape: 'tick-no-action' }), owner: 'GUARDIAN', key: 'WATCHERS-CHECK|tick-no-action' },
    ]);
    expect(mails).toHaveLength(2);

    const r3 = recordSweep([layer(fs)], P, { stateRoot: root, map, now: new Date(t2.getTime() + 3_600_000), ports });
    expect(r3.cells).toEqual([]);
    // the cell is carried on the folded row from then on (the low one never had one)
    expect(r3.rows.map(r => [r.key, r.seen, r.cell !== null])).toEqual([['TC|orphan-address', 3, true], ['WATCHERS-CHECK|tick-no-action', 3, true], ['HAND-02|tui-restart-needed', 3, false]]);
    expect(mails).toHaveLength(2); // nothing new, no cell → quiet hour
    expect(readRows(ledgerPaths(root, P).findings)).toHaveLength(9);
    expect(readSweepState(ledgerPaths(root, P).state).cellsToday).toBe(2);
  });

  test('a mail the door refused is sent with the next sweep (not dropped by only_when_new)', () => {
    const root = mkdtempSync(join(tmpdir(), 'sweep-mail-'));
    let up = false;
    const sent: string[] = [];
    const ports = { board: null, mail: (_t: string, _f: string, _k: string, body: string) => { if (!up) return false; sent.push(body); return true; } };
    const r1 = recordSweep([layer([F('TC', 'zombie')])], P, { stateRoot: root, map: null, now: NOW, ports });
    expect([r1.mailed, readSweepState(ledgerPaths(root, P).state).mailPending !== null]).toEqual([false, true]);
    up = true;
    const r2 = recordSweep([layer([F('TC', 'zombie')])], P, { stateRoot: root, map: null, now: new Date(NOW.getTime() + 3_600_000), ports });
    expect(r2.mailed).toBe(true);
    expect(sent[0]).toContain('TC zombie');
    expect(readSweepState(ledgerPaths(root, P).state).mailPending).toBeNull();
  });

  test('no mail door this run → the mail is kept and the next run with a door sends it', () => {
    const root = mkdtempSync(join(tmpdir(), 'sweep-nodoor-'));
    recordSweep([layer([F('UX', 'zombie')])], P, { stateRoot: root, map: null, now: NOW, ports: { board: null, mail: null } });
    expect(readSweepState(ledgerPaths(root, P).state).mailPending).toContain('UX zombie');
    const sent: string[] = [];
    recordSweep([], P, { stateRoot: root, map: null, now: new Date(NOW.getTime() + 3_600_000), ports: { board: null, mail: (_t, _f, _k, b) => { sent.push(b); return true; } } });
    expect(sent.join('')).toContain('UX zombie');
  });

  test('overlapping records are serialized — a live lock refuses the second writer (no double spend of the day\'s cell room)', () => {
    const root = mkdtempSync(join(tmpdir(), 'sweep-lock-'));
    mkdirSync(ledgerPaths(root, P).dir, { recursive: true });
    const lock = join(ledgerPaths(root, P).dir, 'record.lock');
    // a live holder (this very process stands in for the other writer) is never displaced
    writeFileSync(lock, `${process.pid}\n`);
    expect(() => recordSweep([layer([F('TC', 'zombie')])], P, { stateRoot: root, map: null, now: NOW, ports: { board: null, mail: null } })).toThrow(/another record/u);
    expect(readRows(ledgerPaths(root, P).findings)).toEqual([]);
    // a dead writer's lock is broken once and the record goes on
    writeFileSync(lock, '2147483646\n');
    expect(recordSweep([layer([F('TC', 'zombie')])], P, { stateRoot: root, map: null, now: NOW, ports: { board: null, mail: null } }).rows).toHaveLength(1);
    expect(existsSync(lock)).toBe(false);
  }, 30_000);

  test('two records racing on the same state (two processes) — each cell exactly once · the day room spent once', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sweep-race-'));
    const fs = [F('TC', 'orphan-address'), F('WATCHERS-CHECK', 'tick-no-action')];
    recordSweep([layer(fs)], P, { stateRoot: root, map, now: NOW, ports: { board: null, mail: null } }); // seen 1 — the next sweep may make cells
    const boardFile = join(root, 'board.jsonl');
    writeFileSync(boardFile, '');
    const script = join(root, 'race.ts');
    writeFileSync(script, `
      import { appendFileSync, readFileSync } from 'node:fs';
      import { recordSweep } from ${JSON.stringify(join(import.meta.dir, 'sweep.ts'))};
      import { loadSweepPolicy } from ${JSON.stringify(join(import.meta.dir, 'policy.ts'))};
      const P = loadSweepPolicy();
      const ids = () => readFileSync(${JSON.stringify(boardFile)}, 'utf8').split('\\n').filter(Boolean);
      const F = (elan, shape) => ({ elan, shape, subject: 's', evidence: elan + ' ' + shape, severity: shape === 'orphan-address' ? 'high' : 'medium', source: 'live' });
      const board = { has: id => ids().includes(id), add: c => { Bun.sleepSync(300); appendFileSync(${JSON.stringify(boardFile)}, c.id + '\\n'); } };
      const map = { actors: new Map([['TC', { up: 'OP' }], ['WATCHERS-CHECK', { up: 'GUARDIAN' }]]) };
      try { recordSweep([{ layer: 'live', status: 'ok', why: null, findings: [F('TC','orphan-address'), F('WATCHERS-CHECK','tick-no-action')], seen: {} }], P,
        { stateRoot: ${JSON.stringify(root)}, map, now: new Date(${NOW.getTime() + 3_600_000}), ports: { board, mail: null } }); console.log('recorded'); }
      catch (e) { console.log('refused ' + e.message); }
    `);
    const run = () => Bun.spawn(['bun', script], { stdout: 'pipe', stderr: 'pipe' });
    const [a, b] = [run(), run()];
    const outs = await Promise.all([a, b].map(async x => { await x.exited; return (await new Response(x.stdout).text()).trim(); }));
    const cells = readFileSync(boardFile, 'utf8').split('\n').filter(Boolean);
    expect(cells.sort()).toEqual([cellIdOf(P, { elan: 'TC', shape: 'orphan-address' }), cellIdOf(P, { elan: 'WATCHERS-CHECK', shape: 'tick-no-action' })].sort());
    expect(outs.filter(o => o === 'recorded').length).toBeGreaterThanOrEqual(1);
    expect(readSweepState(ledgerPaths(root, P).state).cellsToday).toBe(2);
  }, 60_000);

  test('layer files are isolated per run id — a Play of one node or an overlapping sweep never mixes runs', () => {
    const root = mkdtempSync(join(tmpdir(), 'sweep-run-'));
    writeLayer(root, P, layer([F('TC', 'zombie')]), NOW, 'run-a');
    writeLayer(root, P, layer([F('UX', 'zombie')]), NOW, 'run-b');
    expect(readLayers(root, P, NOW, 60, 'run-a').flatMap(l => l.findings.map(f => f.elan))).toEqual(['TC']);
    expect(readLayers(root, P, NOW, 60, 'manual')).toEqual([]);
  });

  test('dry run writes nothing', () => {
    const root = mkdtempSync(join(tmpdir(), 'sweep-dry-'));
    const r = recordSweep([layer([F('TC', 'zombie')])], P, { stateRoot: root, map: null, now: NOW, ports: { board: null, mail: null }, dryRun: true });
    expect(r.rows).toHaveLength(1);
    expect(existsSync(ledgerPaths(root, P).dir)).toBe(false);
  });

  test('live layer carries file sizes into the state (the growth reading of the next sweep)', () => {
    const root = mkdtempSync(join(tmpdir(), 'sweep-carry-'));
    const r = sweepLive(P, { stateRoot: root, map: null, prev: readSweepState('/nonexistent'), now: NOW, readings: [reading({ id: 'a', address: 'A', files: [{ path: '/x.jsonl', bytes: 7 }] })] });
    recordSweep([r], P, { stateRoot: root, map: null, now: NOW, ports: { board: null, mail: null } });
    expect(readSweepState(ledgerPaths(root, P).state).sizes['/x.jsonl']!.bytes).toBe(7);
  });
});

// ── the scenes layer and the Weave ─────────────────────────────────────────────────────────────────────────────
describe('scenes layer · replay layer · the Weave', () => {
  test('every registered scene runs on this tree — pass is counted, nothing is a finding', async () => {
    const r = await sweepScenes(P, REPO);
    expect(r.status).toBe('ok');
    expect(r.seen.files).toBeGreaterThan(0);
    expect(r.findings).toEqual([]);
  }, 120_000);

  test('unsupported scenes produce one low blind finding per Elan, not per scene', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'sweep-blind-'));
    try {
      mkdirSync(join(repo, 'graphs/policies'), { recursive: true });
      writeFileSync(join(repo, 'graphs/policies/elan-sim.yaml'), readFileSync(join(REPO, 'graphs/policies/elan-sim.yaml')));
      const dir = join(repo, 'src/ux-sim/elan-sim/scenes/brd');
      mkdirSync(dir, { recursive: true });
      const text = readFileSync(join(REPO, 'src/ux-sim/elan-sim/scenes/brd/BRD-RATE-VS-STOCK.yaml'), 'utf8').replace('llm: stub', 'llm: replay');
      writeFileSync(join(dir, 'one.yaml'), text);
      writeFileSync(join(dir, 'two.yaml'), text);
      const r = await sweepScenes(P, repo);
      expect([r.seen.unsupported, r.seen.fail, r.seen.error]).toEqual([2, 0, 0]);
      expect(r.findings.map(f => [f.elan, f.shape, f.severity, f.source])).toEqual([['BRD', 'scene-sim-blind', 'low', 'scene']]);
    } finally { rmSync(repo, { recursive: true, force: true }); }
  });

  test('edge — a missing scenes root is skipped, never «0 scenes, all clear»', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'sweep-noscenes-'));
    mkdirSync(join(repo, 'graphs/policies'), { recursive: true });
    writeFileSync(join(repo, 'graphs/policies/elan-sim.yaml'), readFileSync(join(REPO, 'graphs/policies/elan-sim.yaml'), 'utf8'));
    const r = await sweepScenes(P, repo);
    expect([r.status, r.findings.length]).toEqual(['skipped', 0]);
  });

  test('edge — one unreadable scene file is a scene-error and the rest still run', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'sweep-badscene-'));
    mkdirSync(join(repo, 'graphs/policies'), { recursive: true });
    writeFileSync(join(repo, 'graphs/policies/elan-sim.yaml'), readFileSync(join(REPO, 'graphs/policies/elan-sim.yaml'), 'utf8'));
    const dir = join(repo, 'src/ux-sim/elan-sim/scenes/federation');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'A-OK.yaml'), readFileSync(join(REPO, 'src/ux-sim/elan-sim/scenes/federation/HOLD-PINGPONG-SPLIT1-HAND04.yaml'), 'utf8'));
    mkdirSync(join(dir, 'B-LOCKED.yaml')); // unreadable as a file for every user, root included
    const r = await sweepScenes(P, repo);
    expect(r.seen.pass).toBe(1);
    expect(r.findings.map(f => f.shape)).toEqual(['scene-error']);
  });

  test('--expect-clear TC|tui-mismatch needs the live reading too — tui alone is no proof (fake els on PATH)', async () => {
    const bin = mkdtempSync(join(tmpdir(), 'sweep-els-'));
    writeFileSync(join(bin, 'els'), `#!/bin/sh\nif [ "$1" = ls ]; then echo '{"panes":[{"pane":"p1","seat":"TC","status":{"state":"IDLE"}}]}'; else echo 'quiet screen'; fi\n`);
    chmodSync(join(bin, 'els'), 0o755);
    const was = { path: process.env.PATH, dir: process.env.ELANOUS_STATE_DIR };
    process.env.PATH = `${bin}:${was.path}`;
    process.env.ELANOUS_STATE_DIR = mkdtempSync(join(tmpdir(), 'sweep-mm-'));
    try {
      expect(await runSweepCli({ only: 'tui', dryRun: true, expectClear: 'TC|tui-mismatch', json: true })).toBe(2);
      const home = join(process.env.ELANOUS_STATE_DIR, 'loop-agents', 'x');
      mkdirSync(home, { recursive: true });
      writeFileSync(join(home, 'cases.jsonl'), JSON.stringify({ at: new Date().toISOString(), kind: 'act', why: 'a' }) + '\n');
      expect(await runSweepCli({ only: 'live,tui', dryRun: true, expectClear: 'TC|tui-mismatch', json: true })).toBe(0);
      // a live reading that is only partial («?» for one Elan) is no proof either
      // (a directory where the ledger file should be is unreadable for every user, root included)
      mkdirSync(join(process.env.ELANOUS_STATE_DIR, 'loop-agents', 'y', 'cases.jsonl'), { recursive: true });
      expect(await runSweepCli({ only: 'live,tui', dryRun: true, expectClear: 'TC|tui-mismatch', json: true })).toBe(2);
    } finally {
      process.env.PATH = was.path;
      if (was.dir === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = was.dir;
    }
  });

  test('--expect-clear is no proof when its layer did not observe (skipped · left out by --only) → rc 2', async () => {
    const was = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = mkdtempSync(join(tmpdir(), 'sweep-clear-'));
    try {
      expect(await runSweepCli({ only: 'live', dryRun: true, expectClear: 'TC|zombie', json: true })).toBe(2);     // no Elan home → live skipped
      expect(await runSweepCli({ only: 'replay', dryRun: true, expectClear: 'TC|tick-no-action', json: true })).toBe(2); // live left out
    } finally { if (was === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = was; }
  });

  test('replay layer says it is skipped while the replay brain is not installed (never «no flip»)', () => {
    const r = sweepReplay(mkdtempSync(join(tmpdir(), 'sweep-replay-')));
    expect([r.status, r.findings.length]).toEqual(['skipped', 0]);
  });

  test('the Weave parses · one node per layer · every recipe exists · hourly · ordinary share (not reserve · not reflex)', () => {
    const text = oldFormText(readFileSync(join(REPO, 'graphs/triggers/elan-sim-fed-sweep.yaml'), 'utf8'), join(REPO, 'graphs/triggers/elan-sim-fed-sweep.yaml'));
    expect(parseGraphTemplateYaml(text, 'elan-sim-fed-sweep').errors).toEqual([]);
    const g = parseYaml(text) as { loop: { trigger: { cron: string }; lane?: string }; nodes: { node_id: string; recipe: string }[] };
    expect(g.nodes.map(n => n.node_id)).toEqual(['scenes', 'live', 'tui', 'replay', 'directives', 'record', 'done', 'failed']);
    const recipes = parseYaml(readFileSync(join(REPO, 'graphs/triggers/recipes.yaml'), 'utf8')) as Record<string, unknown>;
    for (const n of g.nodes.filter(x => x.recipe.startsWith('cmd:'))) expect(recipes[n.recipe.slice(4)]).toBeDefined();
    expect(g.loop.trigger.cron).toMatch(/^\d+ \* \* \* \*$/u);
    expect(g.loop.lane).toBeUndefined();
    expect(readFileSync(join(REPO, 'graphs/policies/trigger-registry.yaml'), 'utf8')).not.toContain('elan-sim-fed-sweep');
  });
});
