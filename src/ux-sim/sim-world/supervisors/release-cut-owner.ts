// SIM-WORLD supervisors · RELEASE-CUT-OWNER (0.4.1 P0 · 대표 11-30 05:2x «컷 한순간 전체가 0.4.1 일을 시작»).
// The 11-30 shape: release.graph.version sat on the previous version, nobody owned the knob, the 0.3.40 cut at 04:00 had no
// run · eln OP cut by hand at 04:28 · the graph's cut then failed on the existing worktree (exit 128) · the cut-time rollover
// copied the yellow cells to 0.3.41 (+1) instead of the scheduled 0.4.1.
// Per seed (ctx.seed … ctx.seed+4) one test universe (config-dir override — no operating ledger or config is opened): a
// literal [previous, cut, next] triple (numeric order on purpose · two triples where next ≠ +1), schedule rows with the cut
// one minute ago, config release.graph = live ⊕ previous, the board record on the cut version, ready cells on both boards.
// Two kinds of night per seed, each through the REAL code (rocket body ⊕ its live deps · knob · createRun · tickRelease
// with the REAL defaultExecDeps wiring — only the step processes, mail and the wake spawn are fake):
//   graph cut  — tick 1 rocket → start-cut-run:<cut> (knob previous → cut · one ledger row · run createdBy release-rocket) ·
//                graph tick → the cut command starts once · next tick → done · rollover → the NEXT SCHEDULED board
//   hand cut   — the cut worktree ⊕ cut.sha already in place (no cut.json) before the rocket: same start-cut-run · the graph
//                adopts it (by release-graph(adopt-hand-cut) · zero cut commands · cut.json written · no hard stop)
//   both       — rocket → wake-after-cut:<cut> exactly once over the following ticks (marker) · working version = next with
//                no dev-bump/publish (cut evidence ⊕ schedule) · the real board walk hands out the next board's cells (its own
//                ⊕ carried), then the LATER board's cell (fallthrough · next board 0 claimable), then «일감 0» · one run
// Expected values are literals or come from how the world was built (rule 11) — never from the code under test.
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { effectiveInstanceRoot } from '../../../instance/resolve.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { createBody as releaseRocketBody, liveDeps as rocketLiveDeps } from '../../../loop-agent/bodies/release-rocket.js';
import { addItem, listChecklist, swapOwnerIf } from '../../../release-loop/checklist.js';
import { setBoard } from '../../../release-loop/current-board.js';
import { writeSchedule } from '../../../release-loop/feature-store.js';
import { defaultHandCut, listRuns, loadRun, readLedger, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import { cutWakeMarker, knobLedgerPath, readGraphKnob, releaseGraphConfigPath } from '../../../release-loop/release-graph-knob.js';
import { liveWorkingVersion } from '../../../release-loop/working-version.js';
import { type BoardCell, type WorkNextDeps } from '../../../steward/space/work-next.js';
import { livePullPolicy, pullBoards } from '../../../kit/work-pull/index.js';
import { workNextAcrossBoards } from '../../../kit/work-pull/board-walk.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

/** Per seed: [previous, cut, next, later] — literal (0.3.99 → 0.4.1 and 0.4.9 → 0.4.10: the next board is the schedule, not
 *  +1 · `later` = the fallthrough board once the next board has 0 claimable). */
const VERSIONS: ReadonlyArray<readonly [string, string, string, string]> = [
  ['0.3.39', '0.3.40', '0.4.1', '0.4.2'],
  ['0.3.40', '0.4.1', '0.4.2', '0.4.3'],
  ['0.4.8', '0.4.9', '0.4.10', '0.4.11'],
  ['0.9.9', '1.0.0', '1.0.1', '1.0.2'],
  ['0.3.98', '0.3.99', '0.4.1', '0.4.2'],
];
const MIN = 60_000;
const SHA = (seed: number) => `${seed.toString(16).padStart(8, '0')}${'c0ffee'.repeat(5)}ab`.slice(0, 40);

interface Night { readonly ok: boolean; readonly why: string; readonly row: Record<string, unknown> }

/** One night: fresh universe → rocket → graph ticks → rocket → hands. `hand` = a hand cut is already in place. */
async function night(ctx: SimWorldScenarioContext, seed: number, hand: boolean): Promise<Night> {
  const [prev, cut, next, later] = VERSIONS[((seed % 5) + 5) % 5]!;
  const root = join(ctx.universeRoot, `s${seed}-${hand ? 'hand' : 'graph'}`);
  mkdirSync(root, { recursive: true });
  setElanousConfigDir(root, 'programmatic');
  const stateRoot = effectiveInstanceRoot();
  const t0 = new Date(Math.floor(Date.now() / MIN) * MIN);
  const iso = (min: number) => new Date(t0.getTime() + min * MIN).toISOString();
  // the cut was due one minute ago; publish in two hours; the previous night is a day older; the next one a day later
  writeSchedule(prev, { rehearsalAt: iso(-1441 - 360), cutAt: iso(-1441), publishAt: iso(-1441 + 120) }, 'SIM');
  writeSchedule(cut, { rehearsalAt: iso(-1 - 360), cutAt: iso(-1), publishAt: iso(119) }, 'SIM');
  writeSchedule(next, { rehearsalAt: iso(1439 - 360), cutAt: iso(1439), publishAt: iso(1439 + 120) }, 'SIM');
  writeSchedule(later, { rehearsalAt: iso(2879 - 360), cutAt: iso(2879), publishAt: iso(2879 + 120) }, 'SIM');
  // the previous version is published (its release.json) and the board flipped to the cut version at that publish
  mkdirSync(join(root, 'release', prev), { recursive: true });
  writeFileSync(join(root, 'release', prev, 'release.json'), `${JSON.stringify({ version: prev, publishedAt: iso(-1441 + 121) })}\n`);
  setBoard({ to: cut, by: 'SIM', cause: `sim RELEASE-CUT-OWNER s${seed}` });
  writeFileSync(releaseGraphConfigPath(), `${JSON.stringify({ release: { graph: { mode: 'live', version: prev } } })}\n`);
  const cutReady = [`RCO-CUT-${seed}-0`, `RCO-CUT-${seed}-1`];
  const nextReady = [`RCO-NXT-${seed}-0`];
  const laterReady = [`RCO-LTR-${seed}-0`];
  // P0 = critical: no waiver proposal inside the two-hour window (that is SUP-RELEASE-ROCKET's scene, not this one)
  for (const id of cutReady) addItem(cut, { id, title: `cut board ${id}`, priority: 'P0', doneCriterion: 'focused test green' });
  for (const id of nextReady) addItem(next, { id, title: `next board ${id}`, priority: 'P1', doneCriterion: 'focused test green' });
  for (const id of laterReady) addItem(later, { id, title: `later board ${id}`, priority: 'P1', doneCriterion: 'focused test green' });
  const wt = join(root, 'repo', '.claude', 'wt', `release-${cut}`);
  const home = join(root, 'release', cut);
  if (hand) { mkdirSync(wt, { recursive: true }); writeFileSync(join(wt, 'HEAD.sim'), `${SHA(seed)}\n`); mkdirSync(home, { recursive: true }); writeFileSync(join(home, 'cut.sha'), `${SHA(seed)}\n`); }

  // the rocket: REAL body ⊕ REAL live deps; only mail and the wake spawn are fake (the marker is the real one)
  const card = loadCard('release-rocket');
  const memory = fileAgentMemory(join(stateRoot, 'agents'), card.id, card.supervisor);
  const posts: string[] = []; const wakes: string[] = [];
  const ports: AgentPorts = { memory, post: (key) => { posts.push(key); return posts.length; }, beat: () => {}, speak: () => {}, llm: null };
  const live = rocketLiveDeps(stateRoot, card);
  const body = releaseRocketBody({ stateRoot, card }, {
    ...live, post: (key) => { posts.push(key); return posts.length; },
    wakeAfterCut: (v, now) => {
      const marker = cutWakeMarker(stateRoot, v);
      if (existsSync(marker)) return { ok: false, line: 'already' };
      mkdirSync(join(stateRoot, 'release-graph', v), { recursive: true }); writeFileSync(marker, `${JSON.stringify({ at: now.toISOString() })}\n`, { flag: 'wx' });
      wakes.push(v); return { ok: true, line: `wake ${v}` };
    },
  });
  // the graph: the REAL defaultExecDeps wiring (mode from the universe config · rollover to the next scheduled board · hand-cut
  // probe) with fake step processes; the fake cut does what the cut command does (worktree ⊕ cut.sha ⊕ cut.json)
  const { defaultExecDeps } = await import('../../../cli/release-graph-cli.js');
  const started: string[] = []; const mails: string[] = []; let clock = t0;
  const exec = (): ExecDeps => defaultExecDeps(stateRoot, {
    now: () => clock, detect: async () => null, alive: () => false,
    post: (_to, _kind, b) => { mails.push(b); return `msg#${mails.length}`; },
    planOptions: { seatState: root, repo: join(root, 'repo'), instanceRoot: root, cli: 'elanous' },
    readNextNotes: () => '## What you get\nsim\n',
    handCut: defaultHandCut({ worktree: () => wt, verify: () => null, head: (w) => { try { return readFileSync(join(w, 'HEAD.sim'), 'utf8').trim(); } catch { return null; } } }),
    cutCommit: () => ({ sha: SHA(seed), tip: SHA(seed), behind: 0 }),
    preAuthGo: async () => ({ ok: false, reason: 'sim' }),
    start: (step, _cmd, logPath, rcPath) => {
      started.push(step.id);
      if (step.id === 'cut') { mkdirSync(wt, { recursive: true }); writeFileSync(join(wt, 'HEAD.sim'), `${SHA(seed)}\n`); mkdirSync(home, { recursive: true }); writeFileSync(join(home, 'cut.sha'), `${SHA(seed)}\n`); writeFileSync(join(home, 'cut.json'), `${JSON.stringify({ sha: SHA(seed) })}\n`); }
      writeFileSync(logPath, 'sim\n'); writeFileSync(rcPath, '0\n'); return 4242;
    },
  });
  const fail = (why: string, row: Record<string, unknown> = {}): Night => ({ ok: false, why, row: { seed, hand, prev, cut, next, ...row } });

  // ① 04:01 — the rocket opens the cut run
  const r1 = await tickAgent(card, body, ports, new Date(t0.getTime() + 0 * MIN));
  if (JSON.stringify(r1.acted) !== JSON.stringify([`start-cut-run:${cut}`])) return fail(`acted ${JSON.stringify(r1.acted)}`);
  const knob = readGraphKnob();
  if (knob.version !== cut || knob.mode !== 'live') return fail(`knob ${JSON.stringify(knob)}`);
  const knobRows = readFileSync(knobLedgerPath(stateRoot), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { from: string; to: string; by: string });
  if (knobRows.length !== 1 || knobRows[0]!.from !== prev || knobRows[0]!.to !== cut || knobRows[0]!.by !== 'release-rocket') return fail(`knob ledger ${JSON.stringify(knobRows)}`);
  if (loadRun(stateRoot, cut)?.createdBy !== 'release-rocket' || loadRun(stateRoot, cut)?.profile !== 'quick-surgery') return fail('run not by release-rocket / not quick-surgery');
  // the executor rewrites its heartbeat file on every tick (RELEASE-ROCKET-TICK-WATCHDOG) — the sim executor does the same at the sim clock
  const beat = (at: Date): void => {
    const file = join(stateRoot, 'release-graph', 'last-tick.json');
    mkdirSync(join(stateRoot, 'release-graph'), { recursive: true }); writeFileSync(file, `${at.toISOString()}\n`); utimesSync(file, at, at);
  };
  // ② graph ticks (2 min grain) — the cut runs once, or the hand cut is adopted; rollover to the next scheduled board
  for (let m = 1; m <= 7; m += 2) { clock = new Date(t0.getTime() + m * MIN); await tickRelease(cut, exec()); beat(clock); }
  const run = loadRun(stateRoot, cut)!;
  const cutRuns = started.filter((s) => s === 'cut').length;
  if (run.steps.cut?.status !== 'done') return fail(`cut ${run.steps.cut?.status}`);
  if (cutRuns !== (hand ? 0 : 1)) return fail(`cut commands ${cutRuns} ≠ ${hand ? 0 : 1}`);
  if (hand && run.steps.cut.by !== 'release-graph(adopt-hand-cut)') return fail(`cut by ${run.steps.cut.by}`);
  if (run.hardStop) return fail(`hard stop ${run.hardStop.reason}`);
  if (!existsSync(join(home, 'cut.json'))) return fail('no cut.json');
  if (!run.rolloverAtCutDone) return fail('rollover not done');
  const carried = listChecklist(next).items.filter((i) => cutReady.includes(i.id)).map((i) => i.id).sort();
  if (JSON.stringify(carried) !== JSON.stringify([...cutReady].sort())) return fail(`rollover to ${next}: ${carried.join(',')}`);
  // ③ the rocket after the cut — one wake, never twice; nothing else to start
  const acted: string[] = [];
  for (let m = 8; m <= 20; m += 2) { beat(new Date(t0.getTime() + m * MIN)); acted.push(...(await tickAgent(card, body, ports, new Date(t0.getTime() + m * MIN))).acted); }
  if (JSON.stringify(acted) !== JSON.stringify([`wake-after-cut:${cut}`])) return fail(`after-cut acted ${JSON.stringify(acted)}`);
  if (JSON.stringify(wakes) !== JSON.stringify([cut])) return fail(`wakes ${JSON.stringify(wakes)}`);
  // ④ hands (no dev-bump, no publish yet): the working version is the next board, and the REAL board walk (pullBoards over the
  // schedule ⊕ the REAL work-pull policy fallthrough.next_boards) hands out every next-board cell first (its own ⊕ carried),
  // then — the next board at 0 claimable — the later board's cell (fallthrough), then «일감 0».
  const wv = liveWorkingVersion({ nowMs: t0.getTime() + 20 * MIN });
  if (wv.version !== next || wv.reason !== 'cut-done') return fail(`working ${wv.line}`);
  const nextBoards = livePullPolicy().policy.fallthroughBoards;
  const boards = pullBoards(wv.version, [prev, cut, next, later], nextBoards);
  if (JSON.stringify(boards) !== JSON.stringify(nextBoards >= 1 ? [next, later] : [next])) return fail(`boards ${JSON.stringify(boards)} (next_boards ${nextBoards})`);
  const depsFor = (v: string): WorkNextDeps => ({ now: () => Date.now(), version: v, cells: () => listChecklist(v).items as readonly BoardCell[],
    scopeOf: (x) => x.split('-')[0]!, lastActiveMs: () => Date.now(), isCoordinator: (x) => x === 'TC', isJudge: () => false,
    swap: (id, input) => swapOwnerIf(v, id, input) });
  const pulls = ['TC-1', 'TC-2', 'TC-3', 'TC-4', 'TC-5'].map((seat) => workNextAcrossBoards(seat, { versions: boards, depsFor }));
  const onNext = pulls.slice(0, 3).map((r) => (r.code === 0 && r.version === next ? r.cell.id : `x${r.code}@${r.version}`)).sort();
  if (JSON.stringify(onNext) !== JSON.stringify([...nextReady, ...cutReady].sort())) return fail(`next-board pulls ${onNext.join(',')}`);
  const fall = pulls[3]!;
  if (fall.code !== 0 || fall.version !== later || fall.cell.id !== laterReady[0] || !String(fall.versionReason ?? '').startsWith('fallthrough:')) return fail(`fallthrough pull ${fall.code} ${fall.version} ${fall.versionReason ?? ''}`);
  if (pulls[4]!.code !== 3) return fail(`5th pull ${pulls[4]!.code} ≠ 3 (일감 0)`);
  const res = pulls[0]!;
  if (JSON.stringify(listRuns(stateRoot).filter((v) => v === cut)) !== JSON.stringify([cut])) return fail(`runs ${listRuns(stateRoot).join(',')}`);
  if (posts.some((k) => k.startsWith('kpi-breach'))) return fail(`L0 post ${posts.join(',')}`);
  const kinds = readLedger(stateRoot, cut).map((r) => r.kind);
  return { ok: true, why: 'ok', row: { seed, hand, prev, cut, next, cutCommands: cutRuns, cutBy: run.steps.cut.by, adopted: kinds.filter((k) => k === 'cut-adopted').length,
    knob: `${knobRows[0]!.from}→${knobRows[0]!.to}`, createdBy: run.createdBy, rolledTo: next, wakes: wakes.length, workNext: res.code === 0 ? res.cell.id : null, fallthrough: `${fall.version}:${fall.cell.id}` } };
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const prevDir = getElanousConfigDirOverride();
  const rows: Array<Record<string, unknown>> = [];
  try {
    for (let k = 0; k < 5; k++) {
      const seed = (ctx.seed + k) >>> 0;
      for (const hand of [false, true]) {
        const n = await night(ctx, seed, hand);
        rows.push(n.row);
        if (!n.ok) { ctx.recorder.event('release-cut-owner', { rows }); return { ok: false, reason: `${hand ? 'hand' : 'graph'}-cut`, diff: `seed ${seed} ${hand ? 'hand' : 'graph'}: ${n.why}` }; }
      }
    }
  } finally { resetElanousConfigDir(); if (prevDir) setElanousConfigDir(prevDir, 'programmatic'); }
  ctx.recorder.event('release-cut-owner', { rows });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELEASE-CUT-OWNER',
  title: 'cut time → the release manager moves release.graph.version to the cut version and opens the quick-surgery run (by release-rocket) · the graph cuts once, or adopts a hand cut already in place (no second cut) · rollover to the next SCHEDULED board · one wake · work next = the next board',
  run,
}];
