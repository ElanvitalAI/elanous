// SIM-WORLD supervisors · RISK-PHASE-PROTOCOL (0.4.4 P0 · CEO 12-02 21:5x «위험 국면 프로토콜 시뮬레이션도 했나요» → implemented together).
// The real kit (riskTick ⊕ liveRiskPorts on a universe-local state root: ledger · phase folder · msg store · incident ledger) with the
// SHIPPED policy (graphs/policies/risk-phase.yaml), a scenario clock (no real waiting), seeds 1–5. Expected values are independent literals.
// Faked only what is outside the universe: the source commands (their JSON, in the shapes the policy paths read) and the throughput
// verdicts. The KPI-drop detector is another cell's (the incident kit · owner OP): here a stand-in raises its exported key (KPI_DROP_KEY) with that
// cell's declared rule (lands or greens under 50 % of target, two hourly samples in a row) — the protocol only listens.
//   R1 today replayed: green 1/10 · land 5/20 · a ratchet refusal flood → opens after the 2nd low sample, not the 1st · snapshot shows
//      refusal #1 = ratchet-preflight and judge «증거 명령 없음» 60/69 · diagnosis binding bottleneck = judge-evidence-missing · owner JUDGE-BUTLER
//   R2 seven sub-coordinators asked once · two never answer → 무응답 on the table · the diagnosis goes ahead after the deadline
//   R3 the dry-run is observe-only: a stage that tries `git push` to a real bare remote is refused by the guard · the remote ref is unchanged
//   R4 a second drop while open merges (no new request) · recovery (two samples at target) closes it by itself · no re-ask in the phase
//   R5 noise: one low sample → no incident → no phase
//   R6 release window (op-pulse phase release-window) → the dry-run is skipped (release protection) · the rest of the protocol runs
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { foldPhases, parseRiskPolicy, riskTick, type DryrunResult, type RiskPolicy, type SourceSpec, type Verdict } from '../../../kit/risk-phase/index.js';
import { appendRiskRow, liveRiskPorts, readRiskRows, runDryrunStages } from '../../../kit/risk-phase/live.js';
import { liveIncidentIo } from '../../../kit/incident/live.js';
import { raise } from '../../../kit/incident/index.js';
import { KPI_DROP_KEY } from '../../../kit/kpi-drop/index.js';
import { MsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const MIN = 60_000; // not-policy: scenario clock unit
const H = 60 * MIN; // not-policy: scenario clock unit
const REPO = join(import.meta.dir, '../../../..');
const SEEDS = [1, 2, 3, 4, 5];
const POLICY: RiskPolicy = parseRiskPolicy(parseYaml(readFileSync(join(REPO, 'graphs/policies/risk-phase.yaml'), 'utf8')));
const TARGETS = { landsPerHour: 20, greensPerHour: 10 }; // literal: graphs/policies/throughput-targets.yaml today

/** Stand-in for the KPI-drop detector cell (incident kit · owner OP): two hourly samples in a row under half the target → one incident. */
function kpiDropStandIn(stateRoot: string, verdicts: readonly Verdict[], now: Date, key = KPI_DROP_KEY): void { // the detector's REAL key (RISK-PHASE-KEY 12-03: a made-up 'kpi-drop:throughput' hid the mismatch)
  const last = verdicts.slice(-2);
  const low = (v: Verdict) => (v.lands ?? 0) < TARGETS.landsPerHour * 0.5 || (v.greens ?? 0) < TARGETS.greensPerHour * 0.5;
  if (last.length < 2 || !last.every(low)) return;
  const io = liveIncidentIo(stateRoot, () => null, { card: () => { /* no card in the sim */ } }); // mail port off: the default store is outside the universe
  if (!io) throw new Error('incident policy unreadable');
  raise(io, { key, owner: 'OP', detail: `lands ${last[1]!.lands} greens ${last[1]!.greens}`, by: 'KPI-DROP-SIM' }, now);
}

interface Facts { lands: number; greens: number; judge: Record<string, number>; refusals: Record<string, number>; signable: number; pulse: string }
const TODAY: Facts = { lands: 5, greens: 1, judge: { '증거 명령 없음': 60, '판정 부재 — 미확인': 5, 'head 불일치': 4 }, refusals: { 'ratchet-preflight': 40, 'merge-conflict': 12, 'pregate-red': 8 }, signable: 0, pulse: 'build' };

const rep = (m: Record<string, number>, field: string, extra: Record<string, unknown> = {}) => Object.entries(m).flatMap(([k, n]) => Array.from({ length: n }, () => ({ ...extra, [field]: k })));
function sourceOut(f: Facts, id: string): { ok: boolean; out: string } {
  const j = (x: unknown) => ({ ok: true, out: `${JSON.stringify(x)}\n` });
  switch (id) {
    case 'throughput': {
      const reasons = rep(f.judge, 'reason');
      return j({ verdict: { measured: { lands: f.lands, greens: f.greens, targets: { landsPerH: TARGETS.landsPerHour, greensPerH: TARGETS.greensPerHour } }, binding: { kind: 'land-dead' }, lever: { id: 'L-LAND-TICK' },
        judgeReadiness: { verifiedSignable: f.signable, candidates: reasons.length }, judgeVerdictSummary: { notSigned: reasons.slice(0, 40), unverified: reasons.slice(40) } } });
    }
    case 'land': return j({ mode: 'live', slots: 8, ready: 30, gateRefused: Object.values(f.refusals).reduce((a, b) => a + b, 0), incidents: { open: 4 },
      latest: [...rep(f.refusals, 'cls', { action: 'refuse' }), ...rep({ 'no-receipt': 6 }, 'cls', { action: 'wait' })] });
    case 'jobs': return j([...rep({ done: 7 }, 'status', { kind: 'e4-evidence' }), ...rep({ failed: 3 }, 'status', { kind: 'land-run' })]);
    case 'federation': return j({ totals: { hands: { idle: 2, working: 10, holding: 1 } }, handsRaised: [1, 2], commitments: { overdue: 3 }, loops: { failed: 1, stale: 0 }, land: { pending: 40 }, release: { green: 10, yellow: 5 } });
    case 'kpi': return j({ idleWithWorkHands: 1, opInboundPerHour: 4, landedPerHour: f.lands });
    case 'gate': return j({ last: { pending: 0, lanes: [{ lane: 'test-run', action: 'over' }, { lane: 'pregate', action: 'empty' }] } });
    case 'op_mail': return j([{ from: 'COS' }, { from: 'COS' }, { from: 'TC' }]);
    case 'questions': return j({ rows: [1, 2, 3] });
    case 'pulse': return j({ phase: { phase: f.pulse } });
    case 'world': return { ok: true, out: '세계: live 80 · zombie 1 · unregistered 2 · no-owner 0\n' };
    default: return { ok: false, out: '' };
  }
}

interface World {
  root: string; stateRoot: string; T0: number; verdicts: Verdict[]; facts: Facts; submitted: string[]; jobRuns: number;
  dryrunStage?: (argv: readonly string[], t: number, env: NodeJS.ProcessEnv) => { ok: boolean; out: string; error?: string | null };
  tick(min: number): string[];
  sample(min: number, lands: number, greens: number): void;
  store(): MsgStore;
}

function world(ctx: SimWorldScenarioContext, tag: string, seed: number, facts: Facts = TODAY): World {
  const root = join(ctx.universeRoot, `risk-phase-${tag}-${seed}`);
  const stateRoot = join(root, 'state');
  mkdirSync(stateRoot, { recursive: true });
  const T0 = Date.parse('2026-12-02T12:00:00.000Z') + seed * 7 * MIN; // seed shifts the clock only (not-policy: scenario epoch)
  const w: World = {
    root, stateRoot, T0, verdicts: [], facts, submitted: [], jobRuns: 0,
    sample(min, lands, greens) { w.verdicts.push({ at: new Date(T0 + min * MIN).toISOString(), lands, greens }); },
    store() { return new MsgStore(join(stateRoot, 'msg', 'messages.db')); },
    tick(min) {
      const now = new Date(T0 + min * MIN);
      kpiDropStandIn(stateRoot, w.verdicts.filter(v => Date.parse(v.at) <= now.getTime()), now);
      const results = new Map<string, DryrunResult>();
      const ports = liveRiskPorts(stateRoot, {
        policy: POLICY,
        runSource: (s: SourceSpec) => sourceOut(w.facts, s.id),
        verdicts: () => w.verdicts.filter(v => Date.parse(v.at) <= now.getTime()),
        targets: () => TARGETS,
        submitDryrun: (params) => { const key = `risk-dryrun-${params.phase}`; w.submitted.push(key); return { key }; },
        readJob: (key) => {
          if (!w.submitted.includes(key)) return null;
          if (!results.has(key)) { w.jobRuns += 1; results.set(key, runDryrunStages(stateRoot, { policy: POLICY, runStage: w.dryrunStage ?? ((argv) => sourceOut(w.facts, argv[0] === 'land' && argv[2] === 'plan' ? 'land' : argv[0] === 'pulse' ? 'throughput' : 'land')) })); }
          return { status: 'done', result: results.get(key)!, why: null };
        },
      });
      return riskTick(ports, now).lines;
    },
  };
  return w;
}

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const rows = (w: World) => readRiskRows(w.stateRoot);
const closeStore = (s: MsgStore): void => { try { (s as unknown as { close(): void }).close(); } catch { /* closed */ } };
const inbox = (w: World, to: string) => { const s = w.store(); try { return s.listByRecipient(to, 0, 500, { includeAcked: true }); } finally { closeStore(s); } };

/** Today's shape: hourly samples 5/1 from minute 0. Ticks every 10 minutes. */
function lowDay(w: World, hours: number): void { for (let h = 0; h < hours; h += 1) w.sample(h * 60, w.facts.lands, w.facts.greens); }

async function eachSeed(ctx: SimWorldScenarioContext, id: string, fn: (seed: number) => string | null): Promise<SimWorldScenarioOutcome> {
  for (const seed of SEEDS) {
    const why = fn(seed);
    ctx.recorder.event(`sup:risk-phase:${id}`, { seed, ok: why === null, why });
    if (why) return fail(`${id} seed ${seed}`, why);
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'RISK-PHASE-R1', title: 'today replayed: opens after 2 low samples · snapshot refusal #1 ratchet · judge evidence 60/69 · bottleneck judge-evidence-missing → JUDGE-BUTLER',
    run: (ctx) => eachSeed(ctx, 'R1', (seed) => {
      const w = world(ctx, 'r1', seed);
      w.sample(0, 5, 1);
      w.tick(5);
      if (rows(w).some(r => r.type === 'open')) return 'opened after ONE low sample';
      w.sample(60, 5, 1);
      w.tick(65);
      const open = rows(w).filter(r => r.type === 'open');
      if (open.length !== 1) return `open rows ${open.length} after the 2nd low sample (want 1)`;
      const snap = rows(w).find(r => r.type === 'snapshot');
      if (!snap || snap.type !== 'snapshot') return 'no snapshot row';
      const md = readFileSync(snap.md, 'utf8');
      if (!md.includes('refusals (60): ratchet-preflight 40 · merge-conflict 12 · pregate-red 8')) return `snapshot refusals line missing:\n${md}`;
      if (!md.includes('judge_reasons (69): 증거 명령 없음 60')) return `snapshot judge line missing:\n${md}`;
      // every coordinator answers at once (CLI rows) — the diagnosis does not wait for the deadline
      for (const from of ['DSP', 'GUARDIAN', 'TRAIN-MANAGER', 'JUDGE-BUTLER', 'REL', 'TC', 'BRD'])
        rowsAppendReport(w, from, from === 'TRAIN-MANAGER' ? 'land-ratchet' : from === 'JUDGE-BUTLER' ? 'judge-evidence-missing' : '');
      w.tick(75);
      const d = rows(w).find(r => r.type === 'diagnosis');
      if (!d || d.type !== 'diagnosis') return 'no diagnosis after every answer and the dry-run';
      if (d.top !== 'judge-evidence-missing' || d.owner !== 'JUDGE-BUTLER') return `bottleneck ${d.top} owner ${d.owner} (want judge-evidence-missing · JUDGE-BUTLER)`;
      const card = inbox(w, 'OP').filter(m => m.from === 'COS' && m.body.includes('COS 위험 국면 진단'));
      if (card.length !== 1) return `OP decision cards ${card.length} (want 1)`;
      if (!card[0]!.body.includes('묶는 병목 judge-evidence-missing · 주인 JUDGE-BUTLER')) return `card head: ${card[0]!.body.split('\n')[0]}`;
      return null;
    }) },
  { id: 'RISK-PHASE-R2', title: 'seven asked once · two silent → 무응답 · diagnosis after the deadline',
    run: (ctx) => eachSeed(ctx, 'R2', (seed) => {
      const w = world(ctx, 'r2', seed);
      lowDay(w, 2); w.tick(65);
      const req = rows(w).find(r => r.type === 'requested');
      if (!req || req.type !== 'requested') return 'no request row';
      const asked = Object.keys(req.mails).sort();
      if (asked.join(',') !== 'BRD,DSP,GUARDIAN,JUDGE-BUTLER,REL,TC,TRAIN-MANAGER') return `asked ${asked.join(',')}`;
      // three answer through the CLI row, two by replying to the request mail, REL and BRD stay silent
      for (const from of ['DSP', 'GUARDIAN', 'TC']) rowsAppendReport(w, from, '');
      const s = w.store();
      try { for (const from of seed % 2 ? ['JUDGE-BUTLER', 'TRAIN-MANAGER'] : ['TRAIN-MANAGER', 'JUDGE-BUTLER']) s.post({ from, to: 'COS', body: `${from} KPI 낮음\n${from === 'JUDGE-BUTLER' ? 'judge-evidence-missing' : 'land-ratchet'}\n없음`, replyTo: req.mails[from]! }); }
      finally { closeStore(s); }
      w.tick(70);
      if (rows(w).some(r => r.type === 'diagnosis')) return 'diagnosis before the deadline with two silent';
      w.tick(65 + 10);
      const d = rows(w).find(r => r.type === 'diagnosis');
      if (!d || d.type !== 'diagnosis') return 'no diagnosis after the deadline';
      const diag = JSON.parse(readFileSync(d.json, 'utf8')) as { unanswered: string[]; reports: Array<{ from: string; state: string }> };
      if (diag.unanswered.sort().join(',') !== 'BRD,REL') return `unanswered ${diag.unanswered.join(',')} (want BRD,REL)`;
      if (diag.reports.filter(r => r.state === '무응답').length !== 2) return 'the table does not mark two 무응답';
      if (diag.reports.filter(r => r.state === '답함').length !== 5) return 'the table does not count five answers';
      return null;
    }) },
  { id: 'RISK-PHASE-R3', title: 'the dry-run is observe-only: a push through the guard is refused · the bare remote ref is unchanged',
    run: (ctx) => eachSeed(ctx, 'R3', (seed) => {
      const w = world(ctx, 'r3', seed);
      const bare = join(w.root, 'remote.git'); const clone = join(w.root, 'clone');
      const git = (args: string[], cwd?: string) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@sim', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@sim' } });
      git(['init', '-q', '--bare', '-b', 'main', bare]); git(['clone', '-q', bare, clone]);
      git(['commit', '-q', '--allow-empty', '-m', 'base'], clone); git(['push', '-q', 'origin', 'HEAD:main'], clone);
      const before = git(['rev-parse', 'main'], bare).trim();
      git(['commit', '-q', '--allow-empty', '-m', 'would-land'], clone);
      let pushRc: number | null = null;
      w.dryrunStage = (argv, _t, env) => {
        if (argv[0] === 'land' && argv[2] === 'plan') { // the land stage misbehaves: it tries to push — the guard must hold
          try { execFileSync('sh', ['-c', 'git push -q origin HEAD:main'], { cwd: clone, env, stdio: 'pipe' }); pushRc = 0; } catch (e) { pushRc = (e as { status?: number }).status ?? -1; }
        }
        return sourceOut(w.facts, argv[0] === 'pulse' ? 'throughput' : 'land');
      };
      lowDay(w, 2); w.tick(65); w.tick(75);
      const done = rows(w).find(r => r.type === 'dryrun' && r.state === 'done');
      if (!done || done.type !== 'dryrun' || !done.result) return `no collected dry-run (rows ${rows(w).filter(r => r.type === 'dryrun').map(r => (r as { state: string }).state).join(',')})`;
      if (pushRc !== 97) return `the push through the guard exited ${pushRc} (want 97 = refused)`;
      if (done.result.refused.length !== 1) return `refused ${done.result.refused.length} (want 1)`;
      const after = git(['rev-parse', 'main'], bare).trim();
      if (after !== before) return 'the bare remote moved — the dry-run pushed';
      if (w.jobRuns !== 1 || w.submitted.length !== 1) return `jobs ${w.submitted.length} runs ${w.jobRuns} (want 1 · 1)`;
      if (done.result.firstBlocked !== 'judge') return `first blocked stage ${done.result.firstBlocked} (want judge: signable 0)`;
      return null;
    }) },
  { id: 'RISK-PHASE-R4', title: 'a second drop merges (no re-ask) · two samples at target close it by itself',
    run: (ctx) => eachSeed(ctx, 'R4', (seed) => {
      const w = world(ctx, 'r4', seed);
      lowDay(w, 2); w.tick(65);
      for (let t = 75; t <= 115; t += 10) w.tick(t);
      // a second detector key opens while the phase is open
      const io = liveIncidentIo(w.stateRoot, () => null, { card: () => { /* none */ } })!;
      raise(io, { key: 'kpi-drop:greens', owner: 'OP', detail: 'greens', by: 'KPI-DROP-SIM' }, new Date(w.T0 + 118 * MIN));
      w.sample(120, 5, 1); w.tick(125);
      const opens = rows(w).filter(r => r.type === 'open').length; const reqs = rows(w).filter(r => r.type === 'requested').length;
      const merged = rows(w).filter(r => r.type === 'merged').length;
      if (opens !== 1 || reqs !== 1 || merged !== 1) return `opens ${opens} requests ${reqs} merged ${merged} (want 1 · 1 · 1)`;
      const asks = inbox(w, 'DSP').filter(m => m.from === 'COS').length;
      if (asks !== 1) return `DSP asked ${asks} times (want 1)`;
      // recovery: one sample at target is not enough · the second closes it
      w.sample(180, 21, 10); w.tick(185);
      if (rows(w).some(r => r.type === 'close')) return 'closed after ONE sample at target';
      w.sample(240, 20, 11); w.tick(245);
      const close = rows(w).filter(r => r.type === 'close');
      if (close.length !== 1) return `close rows ${close.length} (want 1)`;
      if (foldPhases(rows(w)).active) return 'still active after close';
      // the same incidents stay open (the stand-in never resolves them): no new phase for the same episode
      w.tick(255);
      if (rows(w).filter(r => r.type === 'open').length !== 1) return 'reopened on the same incident episode';
      return null;
    }) },
  { id: 'RISK-PHASE-R5', title: 'noise: one low sample → no incident → no phase',
    run: (ctx) => eachSeed(ctx, 'R5', (seed) => {
      const w = world(ctx, 'r5', seed);
      w.sample(0, 20, 10); w.sample(60, 4, 1); w.sample(120, 22, 11); w.sample(180, 3, 2); w.sample(240, 20, 10);
      for (let t = 5; t <= 245; t += 10) w.tick(t);
      if (rows(w).length !== 0) return `ledger rows ${rows(w).length} (want 0)`;
      if (inbox(w, 'DSP').length !== 0) return 'a coordinator was asked';
      return null;
    }) },
  { id: 'RISK-PHASE-R6', title: 'release window → dry-run skipped (release protection) · snapshot · fan-out · card still run',
    run: (ctx) => eachSeed(ctx, 'R6', (seed) => {
      const w = world(ctx, 'r6', seed, { ...TODAY, pulse: 'release-window' });
      lowDay(w, 2); w.tick(65); w.tick(76);
      const dr = rows(w).filter(r => r.type === 'dryrun');
      if (dr.length !== 1 || dr[0]!.type !== 'dryrun' || dr[0]!.state !== 'skipped') return `dry-run rows ${dr.map(r => (r as { state: string }).state).join(',')} (want skipped)`;
      if (w.submitted.length !== 0) return `jobs submitted ${w.submitted.length} in the release window`;
      const d = rows(w).find(r => r.type === 'diagnosis');
      if (!d) return 'no diagnosis after the deadline in the release window';
      return null;
    }) },
];

/** A coordinator's CLI answer (`eln risk report`) on the universe ledger — the same row recordReport writes. */
function rowsAppendReport(w: World, from: string, blocked: string): void {
  const { active } = foldPhases(readRiskRows(w.stateRoot));
  if (!active) throw new Error('no active phase');
  appendRiskRow(w.stateRoot, { v: 1, type: 'report', phase: active.id, at: new Date(w.T0).toISOString(), by: from, from, kpi: `${from} KPI`, blocked, decision: '없음', via: 'cli' });
}
