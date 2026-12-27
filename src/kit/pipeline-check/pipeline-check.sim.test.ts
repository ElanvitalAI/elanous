// PIPELINE-CHECK sim scenes — synthetic state roots (files ⊕ fake git/ssh ports) through the real graph (graphs/pipeline/check.yaml).
// Scenes: all healthy · supply empty ⊕ idle host · rail stuck · review no-verdict spike · train 1-car only · ssh host down ·
// ledger unreadable (fail-closed: «unknown», no action). Contract: the trigger cron = the policy cadence.
import { readGraphFile } from '../../graph-v2/graph-document.js';
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { checkSeverity, cronOf, foldRefusals, judge, loadPipelineCheckPolicy, REPO_ROOT } from './index.js';
import type { HostFactLite, ProbePorts, ProbeRoots } from './probes.js';
import { runPipelineCheck } from './run.js';
import { resolveBoardTokens } from '../../release-loop/release-line.js';

// A literal board view — the sim never reads the live release line (RELEASE-LINE-SINGLE-SOURCE · the policy carries tokens).
const BOARD_VIEW = { current: '0.9.1', working: '0.9.1', lastReleased: '0.9.0', next: [{ version: '0.9.2' }] };
const policy = loadPipelineCheckPolicy(undefined, (doc) => resolveBoardTokens(doc, BOARD_VIEW));
const NOW = new Date('2026-12-06T06:30:00.000Z');
const iso = (minAgo: number): string => new Date(NOW.getTime() - minAgo * 60_000).toISOString();

interface World {
  queue?: number;
  repairs?: number; idle?: boolean; hostDown?: boolean; sshFails?: string[]; lands60?: number; cars?: number[]; noVerdict?: number;
  railFailed?: boolean; sinceInstall?: number; corruptConductor?: boolean; greens?: number;
  /** a fresh board after a flip — its goal-file reserve not authored yet (no fleet-goals-<working> directory) */
  freshBoard?: boolean;
}

function build(w: World): { roots: ProbeRoots; ports: ProbePorts; dir: string } {
  const base = mkdtempSync(join(tmpdir(), 'pipeline-check-'));
  const stateRoot = join(base, 'state'); const seatState = join(base, 'seat'); const home = join(base, 'home');
  const mk = (p: string) => { mkdirSync(p, { recursive: true }); return p; };
  writeFileSync(join(mk(join(stateRoot, 'loop-agents', 'dsp')), 'idle-hands.json'), JSON.stringify({ at: iso(1), idle_hands: 0 }));
  const conductor = mk(join(stateRoot, 'loop-agents', 'fleet-conductor'));
  const goals: Record<string, unknown> = {};
  for (let i = 0; i < (w.queue ?? 20); i += 1) goals[`G-${i}`] = { status: 'verified' };
  for (let i = 0; i < (w.repairs ?? 0); i += 1) goals[`LAND-REPAIR-${i}`] = { status: 'verified' };
  const batches = w.idle ? {} : { b1: { state: 'placed', host: 'msb1' } };
  writeFileSync(join(conductor, 'ledger.json'), w.corruptConductor ? '{not json' : JSON.stringify({ goals, batches, pregates: {}, hostHolds: {} }));
  if (!w.freshBoard) {
    const gf = mk(join(seatState, 'OP', `fleet-goals-${policy.act.supply.version}`));
    writeFileSync(join(gf, 'impl-001.json'), JSON.stringify([{ id: 'NEW-1', goal: 'x' }, { id: 'NEW-2', goal: 'y' }]));
  }
  const green = mk(join(seatState, 'RES', 'evidence', 'PREGATE-GREEN'));
  for (let i = 0; i < (w.greens ?? 20); i += 1) { const d = mk(join(green, `${43000 + i}-abc-minim5`)); utimesSync(d, NOW, NOW); }
  const rr = mk(join(stateRoot, 'review-results'));
  for (let i = 0; i < 6; i += 1) { const p = join(rr, `pr-${i}-aa.json`); writeFileSync(p, JSON.stringify({ verdict: i < (w.noVerdict ?? 0) ? undefined : 'pass' })); utimesSync(p, NOW, NOW); }
  const lg = mk(join(stateRoot, 'land-graph'));
  writeFileSync(join(lg, 'review-waiver-tick.json'), JSON.stringify({ completedAt: iso(5) }));
  mk(join(lg, 'train')); writeFileSync(join(lg, 'train', 'hq-lane.queue'), '43001|pipeline\n');
  const cars = w.cars ?? [3, 2, 4];
  const train = cars.map((n, i) => JSON.stringify({ at: iso(10 + i), event: 'train.compose', cars: Array.from({ length: n }, (_, k) => 43000 + k) }));
  for (let i = 0; i < (w.noVerdict ?? 0); i += 1) train.push(JSON.stringify({ at: iso(5), event: 'train.parked', pr: 43100 + i, why: 'hold: security-4 review gave no verdict (reviewer unavailable)' }));
  train.push(JSON.stringify({ at: iso(20), event: 'train.conflict', pr: 42979, why: 'merge-tree conflict with main ⊕ main' }));
  writeFileSync(join(lg, 'train.jsonl'), `${train.join('\n')}\n`);
  writeFileSync(join(lg, 'ledger.jsonl'), `${JSON.stringify({ at: iso(15), event: 'refused', pr: 43012, cls: 'merge-conflict', why: 'guard error' })}\n`);
  for (const a of policy.health.agents) mk(join(stateRoot, 'graph-runs', a));
  mk(join(home, 'current')); writeFileSync(join(home, 'current', 'install.json'), JSON.stringify({ commit: 'a'.repeat(40) }));
  const rail = mk(join(seatState, 'OP', 'evidence', '20261127'));
  writeFileSync(join(rail, 'rail-every-2h.log'), w.railFailed ? 'rail landseq failed rc=1; no els restart\n' : '14:52 rail landseq RAIL_RC=0 UPDATE_RC=0 14:52\n');
  const roots: ProbeRoots = { stateRoot, seatState, elanousHome: home, gitDir: join(base, 'repo.git'), home };
  const hosts: HostFactLite[] = [{ host: 'msb1', down: false, loadPerCpu: 0.3, local: false }, { host: 'minih', down: !!w.hostDown, loadPerCpu: null, local: false }];
  const lands = w.lands60 ?? 32;
  const ports: ProbePorts = {
    now: () => NOW,
    hosts: () => hosts,
    prevBranches: () => ['refs/heads/OP/old'],
    exec: async (argv) => {
      const a = argv.join(' ');
      if (argv[0] === 'ssh') {
        const host = argv[argv.length - 2]!;
        if (w.sshFails?.includes(host)) return null;
        return w.idle ? '0\n0\n' : '1\n6\n';
      }
      if (a.includes('ls-remote')) return Array.from({ length: 20 }, (_, i) => `sha\trefs/heads/OP/b${i}`).join('\n');
      if (a.includes('rev-list')) return String(w.sinceInstall ?? 3);
      if (a.includes('--format=%ct')) return [iso(10), iso(30)].map(t => Date.parse(t) / 1000).join('\n');
      if (a.includes('log')) {
        const n = a.includes(new Date(NOW.getTime() - 30 * 60_000).toISOString()) ? Math.floor(lands / 2) : lands;
        return Array.from({ length: n }, (_, i) => `[OP] fix: x (#${42000 + i})`).join('\n');
      }
      return null;
    },
  };
  return { roots, ports, dir: join(stateRoot, policy.run.stateDir) };
}

async function scene(w: World) {
  const { roots, ports, dir } = build(w);
  const r = await runPipelineCheck({ roots, ports, policy });
  return { r, dir };
}

describe('pipeline check — sim scenes', () => {
  test('all healthy → bottleneck none · one ledger row · table', async () => {
    const { r, dir } = await scene({});
    expect(r.path).toEqual(['probe', 'verify', 'judge', 'record', 'done']);
    expect(r.row?.bottleneck).toBe('none');
    const rows = readFileSync(join(dir, 'ledger.jsonl'), 'utf8').trim().split('\n');
    expect(rows.length).toBe(1);
    expect(r.table).toContain('bottleneck: none');
    expect(JSON.parse(readFileSync(join(dir, 'last.json'), 'utf8')).row.measures.lands_60m).toBe(32);
  });

  test('repair backlog does not conceal feature supply starvation', async () => {
    const { r } = await scene({ queue: 0, repairs: 15, idle: true });
    expect(r.facts?.measures.conductor_queue).toBe(15);
    expect(r.facts?.measures.conductor_feature_queue).toBe(0);
    expect(r.row?.bottleneck).toBe('supply');
    expect(r.judgement?.supplyDispatch).toBe(true);
  });

  test('supply empty ⊕ idle msb1 → supply bottleneck (DSP) · dispatch flagged · goal file named', async () => {
    const { r } = await scene({ queue: 0, idle: true });
    expect(r.row?.bottleneck).toBe('supply');
    expect(r.row?.owner).toBe('DSP');
    expect(r.judgement?.supplyDispatch).toBe(true);
    expect(r.facts?.idleHosts).toContain('msb1');
    expect(r.facts?.goalFileNext).toEqual({ file: 'impl-001.json', goals: 2 });
  });

  test('fresh board after a flip (no goal files for the working board) → empty reserve, not unreadable · no dispatch', async () => {
    const { r } = await scene({ queue: 0, idle: true, freshBoard: true });
    expect(r.facts?.goalFileNext).toBeNull();
    expect(r.facts?.measures.goal_files_left).toBe(0);
    expect(r.facts?.unreadable.goal_files).toBeUndefined();
    expect(r.judgement?.supplyDispatch).toBe(false);
  });

  test('rail stuck (landed since install ≥ min and last rail failed) → rail → RELEASE-ROCKET', async () => {
    const { r } = await scene({ railFailed: true, sinceInstall: 40 });
    expect(r.row?.measures.ops_install_lag_min).toBe(30);
    expect(r.row?.measures.rail_stale).toBe(1);
    expect(r.row?.bottleneck).toBe('rail');
    expect(r.row?.owner).toBe('RELEASE-ROCKET');
  });

  test('review no-verdict spike → review → REVIEW-LOOP', async () => {
    const { r } = await scene({ noVerdict: 6 });
    expect(r.row?.bottleneck).toBe('review');
    expect(r.row?.owner).toBe('REVIEW-LOOP');
  });

  test('train 1-car only (lands short) → land → TRAIN-MANAGER', async () => {
    const { r } = await scene({ cars: [1, 1, 1, 1], lands60: 10 });
    expect(r.row?.measures.train_cars_avg).toBe(1);
    expect(r.row?.bottleneck).toBe('land');
    expect(r.row?.owner).toBe('TRAIN-MANAGER');
  });

  test('ssh host down → skipped (guardian down never dialled) · the run still judges · no host answers → «unknown», not healthy', async () => {
    const { r } = await scene({ hostDown: true });
    expect(r.facts!.hosts.find(h => h.host === 'minih')).toMatchObject({ reachable: false, why: 'guardian: down' });
    expect(r.facts!.hosts.find(h => h.host === 'msb1')?.reachable).toBe(true);
    expect(r.row?.bottleneck).toBe('none');
    const all = await scene({ hostDown: true, sshFails: ['msb1'] });
    expect(all.r.facts!.hosts.find(h => h.host === 'msb1')).toMatchObject({ reachable: false, why: 'probe failed or timed out' });
    expect(all.r.facts!.measures.capsules).toBeNull();   // no host answered → unknown, never 0
    expect(all.r.row?.bottleneck).toBe('unknown');
    expect(all.r.judgement?.unknownStages).toContain('implement');
  });

  test('ledger unreadable → fail-closed: «unknown», record only, no action', async () => {
    const { r } = await scene({ corruptConductor: true });
    expect(r.path).toEqual(['probe', 'verify', 'record', 'done']);
    expect(r.row?.bottleneck).toBe('unknown');
    expect(r.row?.decidedBy).toBe('fail-closed');
    expect(r.row?.actions.every(a => a.kind === 'record' && !a.mailed)).toBe(true);
    expect(r.row?.unreadable).toContain('conductor');
  });
});

describe('pipeline check — pure parts', () => {
  test('the board comes from the release line — {board.working} resolves in the goal dir and the supply version', () => {
    expect(policy.act.supply.version).toBe('0.9.1');
    const raw = parseYaml(readFileSync(join(REPO_ROOT, 'graphs', 'policies', 'pipeline-check.yaml'), 'utf8')) as { sources: { goal_files_dir: string }; act: { supply: { version: string } } };
    expect(raw.act.supply.version).toBe('{board.working}');
    expect(raw.sources.goal_files_dir).toEndWith('/fleet-goals-{board.working}');
    expect(resolveBoardTokens(raw, BOARD_VIEW).sources.goal_files_dir).toEndWith('/fleet-goals-0.9.1');
  });

  test('severity: at_least / at_most / null', () => {
    expect(checkSeverity({ measure: 'x', atLeast: 30 }, 15)).toBe(0.5);
    expect(checkSeverity({ measure: 'x', atMost: 0 }, 2)).toBe(1);
    expect(checkSeverity({ measure: 'x', atMost: 30 }, 45)).toBe(0.5);
    expect(checkSeverity({ measure: 'x', atLeast: 6 }, null)).toBeNull();
  });

  test('refusal fold: cls first · numbers folded · intake refusals counted and deferrals excluded · window bound', () => {
    const rows = [
      { at: iso(5), event: 'refused', cls: 'merge-conflict' }, { at: iso(6), event: 'refused', cls: 'merge-conflict' },
      { at: iso(7), event: 'train.intake-skip', skipped: [
        { pr: 1, why: 'review fail on #42966 head abc1234' },
        { pr: 2, kind: 'defer', reason: 'busy-files', why: 'files overlap an in-flight train' },
        { pr: 3, kind: 'defer', reason: 'busy-files', why: 'files overlap an in-flight train' },
        { pr: 4, kind: 'defer', reason: 'busy-files', why: 'files overlap an in-flight train' },
      ] },
      { at: iso(200), event: 'refused', cls: 'old' }, { at: iso(3), event: 'train.compose' },
    ];
    const f = foldRefusals(rows, NOW.getTime() - 60 * 60_000, policy.refusals);
    expect(f.top).toEqual([
      { reason: 'merge-conflict', n: 2 },
      { reason: 'review fail on #N head SHA', n: 1 },
    ]);
  });

  test('judge ties go upstream (pipeline order)', () => {
    const measures: Record<string, number | null> = { conductor_feature_queue: 0, idle_hosts: 0, pregate_greens_30m: 0, pregate_wait_p50_min: 0, review_no_verdict_30m: 0, review_waiver_age_min: 0, lands_60m: 30, train_cars_avg: 2 };
    const j = judge({ at: iso(0), measures, hosts: [], idleHosts: [], refusalsTop: [], agents: [], goalFileNext: null, rail: { installed: null, lastLine: null, lastOk: null }, unreadable: {} }, policy);
    expect(j.bottleneck).toBe('supply');
  });

  test('contract: every stage owner is a liaison-map actor · the trigger cron is the policy cadence', () => {
    const lm = parseYaml(readFileSync(join(REPO_ROOT, 'graphs', 'policies', 'liaison-map.yaml'), 'utf8')) as { actors: Record<string, unknown> };
    for (const s of policy.stages) expect(Object.keys(lm.actors)).toContain(s.owner);
    const trig = readGraphFile(join(REPO_ROOT, 'graphs', 'triggers', 'pipeline-check.yaml')) as { loop: { trigger: { cron: string } } };
    expect(trig.loop.trigger.cron).toBe(cronOf(policy));
    expect(policy.run.cronMinutes.length * policy.run.everyMin).toBe(60);
    const recipes = parseYaml(readFileSync(join(REPO_ROOT, 'graphs', 'triggers', 'recipes.yaml'), 'utf8')) as Record<string, { timeout_ms: number }>;
    expect(recipes['pipeline-check']!.timeout_ms).toBeGreaterThan(policy.run.budgetSec * 1000);
  });
});
