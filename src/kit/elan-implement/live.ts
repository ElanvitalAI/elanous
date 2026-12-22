// kit/elan-implement live — the Elan's supervise tick (graphs/elans/elan-implement.yaml through runGraph · in-process handlers over
// the world ports) and the live body doors. The pure decision is index.ts.
// Doors (the ones that already exist — nothing new is spawned beside them):
//   main-thread   = seatAssign(POOL) (src/seat/seat-assign.ts · the same door as `eln seat assign POOL <cell>`) — a tab's main thread
//                   is one per tab: the assign door refuses a busy hand (wip-1) · stop = unassign the cell back to the board
//   harness-child = local fleet batch · subagent = native remote mission placed by the conductor.
//   Pre-upgrade conductor and local mission handles remain observable until their leases end.
// Ledger: <stateRoot>/elan/implement/<actor>/ledger.jsonl (one row per action · the harvest row = pr · head · commits · body) ⊕ state.json.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { runGhCliWithResult } from '../../git-fs/gh-cli.js';
import { acquireLockAsync } from '../../storage/file-lock.js';
import { localHarnessDoor } from './local-harness.js';
import { spawnElanousSync } from '../../instance/spawn-elanous.js';
import { join } from 'node:path';
import type { InProcessHandler } from '../../graph-runner/in-process-registry.js';
import {
  adoptableTasks, applyActions, elanImplementTick, formatAction, implementBrief, loadElanImplementPolicy, openPrForCell, repairBrief, rxTasks,
  type BodyObservation, type BodyRecord, type CellView, type DoorStart, type ElanImplementAction, type ElanImplementPolicy,
  type ElanImplementState, type Lease, type PrescriptionKind, type PrView, type RxTaskInput,
} from './index.js';

export const ELAN_IMPLEMENT_GRAPH = join(import.meta.dir, '../../../graphs/elans/elan-implement.yaml');
/** The proof a capsule body's goal contract names (this kit's scene test). */
export const ELAN_IMPLEMENT_PROOF = 'src/ux-sim/sim-world/supervisors/GOAL-ELAN-IMPLEMENTS-VIA-BODY-PROOF.sim.test.ts';

/** A body door: start one run for a task · observe it · stop it. */
export interface BodyDoorPort {
  start(t: { cell: string; pr: number | null; kind?: PrescriptionKind; version: string; brief: string; brain?: string; branch: string; head: string }): Promise<DoorStart>;
  observe(l: Lease): Promise<Pick<BodyObservation, 'state' | 'note'>>;
  stop(l: Lease, why: string): Promise<void>;
}
export interface ElanImplementWorld {
  now(): Date;
  /** the current board's version ⊕ its cells · null = unreadable (no tick) */
  board(): { version: string; cells: readonly CellView[] } | null;
  /** open PRs · null = unreadable (no tick) */
  openPrs(): ReadonlyMap<number, PrView> | null;
  /** commits on the PR's head since `startHead` ⊕ the head · null = unknown */
  commitsSince(pr: number, startHead: string, head: string): number | null;
  /** live body-fallback weights (the LLM pace rubric) · null = unknown */
  weights(): Readonly<Record<string, number>> | null;
  /** Optional override for owed prescriptions; omitted = read live organ Rx ledgers in stateRoot (owedRx). */
  prescriptions?(): readonly RxTaskInput[] | null;
  doors: Readonly<Record<'main-thread' | 'harness-child' | 'subagent', BodyDoorPort>>;
}

export const implementHome = (stateRoot: string, actor: string): string => join(stateRoot, 'elan', 'implement', actor.toLowerCase());
const readJson = <T>(p: string, fb: T): T => { try { return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) as T : fb; } catch { return fb; } };
const EMPTY: ElanImplementState = { leases: [], closed: [] };

/** Recent outcomes per body from the ledger (harvest ÷ ended inside the window). */
export function bodyRecord(home: string, now: Date, windowH: number): BodyRecord {
  const out: Record<string, { harvest: number; ended: number }> = {};
  let text = '';
  try { text = readFileSync(join(home, 'ledger.jsonl'), 'utf8'); } catch { return out; }
  const since = now.getTime() - windowH * 3_600_000;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let r: { at?: string; do?: string; body?: string };
    try { r = JSON.parse(line) as typeof r; } catch { continue; }
    if (!r.body || !(Date.parse(r.at ?? '') >= since)) continue;
    if (r.do === 'harvest' || r.do === 'relet-from' || r.do === 'giveup') {
      const b = (out[r.body] ??= { harvest: 0, ended: 0 });
      b.ended++; if (r.do === 'harvest') b.harvest++;
    }
  }
  return out;
}

export interface ElanImplementTickResult { readonly runId?: string; readonly status: 'ok' | 'idle' | 'unmeasured' | 'failed'; readonly lines: readonly string[]; readonly state: ElanImplementState }

/** One supervise tick of `actor` (an Elan address in policy.actors) — the lease graph through runGraph. */
export async function runElanImplementTick(stateRoot: string, actor: string, w: ElanImplementWorld, policy: ElanImplementPolicy = loadElanImplementPolicy(),
  eligible?: ReadonlyMap<number, string>): Promise<ElanImplementTickResult> {
  const home = implementHome(stateRoot, actor);
  mkdirSync(home, { recursive: true });
  const lock = await acquireLockAsync(join(home, 'tick.lock'), { breakDeadHolder: true });
  try { return await lockedTick(stateRoot, actor, w, policy, eligible); }
  finally { lock.release(); }
}

async function lockedTick(stateRoot: string, actor: string, w: ElanImplementWorld, policy: ElanImplementPolicy,
  eligible?: ReadonlyMap<number, string>): Promise<ElanImplementTickResult> {
  const home = implementHome(stateRoot, actor);
  mkdirSync(home, { recursive: true });
  const statePath = join(home, 'state.json');
  let state = readJson<ElanImplementState>(statePath, EMPTY);
  if (!policy.actors.includes(actor.toUpperCase())) return { status: 'idle', lines: [`${actor} is not an elan-implement actor`], state };
  const now = w.now();
  const lines: string[] = [];
  let version = ''; let cells = new Map<string, CellView>(); let prs: ReadonlyMap<number, PrView> = new Map();
  let rxRows: readonly RxTaskInput[] = [];
  const observed = new Map<string, BodyObservation>();
  let actions: ElanImplementAction[] = [];
  let unmeasured = '';
  const rows: Record<string, unknown>[] = [];
  const row = (r: Record<string, unknown>) => rows.push({ at: now.toISOString(), elan: actor, ...r });
  const closePrescribed = async (rx: { readonly id: string; readonly organ: string } | undefined, outcome: 'done' | 'no-effect', why: string): Promise<void> => {
    if (!rx) return;
    try {
      const { closeRx } = await import('../elan-ledger/index.js');
      closeRx(stateRoot, 'organ', { organ: rx.organ }, { rx: rx.id, by: actor, outcome, why }, now);
    } catch { /* synthetic or already-closed prescription */ }
  };
  const handlers: Record<string, InProcessHandler> = {
    'elan-implement-observe': async () => {
      const b = w.board(); const p = w.openPrs();
      if (!b || !p) { unmeasured = !b ? 'board unreadable' : 'open-PR snapshot unreadable'; return { ok: true, outcome: 'fail' }; }
      version = b.version; cells = new Map(b.cells.map(c => [c.id, c] as const)); prs = p;
      try {
        rxRows = w.prescriptions ? (w.prescriptions() ?? []) : (await import('../elan-organ/rx-actor.js')).owedRx(stateRoot, actor).rows;
      } catch { rxRows = []; }
      for (const l of state.leases) {
        const pr = l.pr !== null ? prs.get(l.pr) : openPrForCell(l.cell, prs) ?? undefined;
        let o: Pick<BodyObservation, 'state' | 'note'>;
        if (l.pending) { observed.set(l.run, { state: 'gone', commits: 0, head: pr?.head ?? null }); continue; }
        try { o = await w.doors[l.door].observe(l); } catch (e) { o = { state: 'working', note: `observe failed: ${String(e).slice(0, 120)}` }; }
        const commits = l.pr !== null
          ? (pr ? (pr.head === l.startHead ? 0 : w.commitsSince(l.pr, l.startHead, pr.head)) : null)
          : (pr ? 1 : 0);
        observed.set(l.run, { ...o, commits, head: pr?.head ?? null });
      }
      return { ok: true, outcome: 'ok' };
    },
    'elan-implement-decide': async () => {
      const cellList = [...cells.values()];
      const prescribed = rxTasks(rxRows, actor, version, cellList, prs, policy);
      const seen = new Set(prescribed.map(t => t.cell));
      const tasks = [...prescribed, ...adoptableTasks(cellList, prs, policy, now).filter(t => !seen.has(t.cell))]
        .filter(t => !eligible || (t.pr !== null && eligible.get(t.pr) === prs.get(t.pr)?.head));
      actions = elanImplementTick({ state, tasks, cells, prs, observe: l => observed.get(l.run) ?? { state: 'working', commits: null, head: null },
        weights: w.weights(), record: bodyRecord(home, now, policy.successWindowH), now, policy });
      return { ok: true, outcome: actions.some(a => a.do !== 'keep') || actions.length ? 'act' : 'idle' };
    },
    'elan-implement-act': async () => {
      const started = new Map<string, DoorStart>();
      for (const a of actions) {
        lines.push(formatAction(a));
        if (a.do === 'keep') continue;
        if (a.do !== 'lease') {
          const from = a.from;
          if (from && !from.pending && a.do !== 'harvest') { try { await w.doors[from.door].stop(from, `${a.do}: ${'why' in a ? a.why : ''}`); } catch { /* the stop is best effort — the ledger row names the run */ } }
          if (from && a.do === 'harvest' && from.door !== 'main-thread') { try { await w.doors[from.door].stop(from, 'harvested'); } catch { /* cleanup only */ } }
          if (a.do === 'relet' && !a.from.pending) row({ do: 'relet-from', cell: a.cell, pr: a.pr, kind: a.from.kind, ...(a.from.rx ? { rx: a.from.rx.id } : {}), body: a.from.body, brain: a.from.brain ?? null, run: a.from.run, why: a.why });
          if (a.do === 'harvest') { const from = a.from; row({ do: 'harvest', cell: a.cell, pr: a.pr, kind: from.kind, ...(from.rx ? { rx: from.rx.id } : {}), body: from.body, brain: from.brain ?? null, run: from.run, head: a.head, commits: a.commits, leases: from.n }); }
          if (a.do === 'giveup' || a.do === 'yield') {
            row({ do: a.do, cell: a.cell, pr: a.pr, ...(from?.rx ? { rx: from.rx.id } : {}), body: from && !from.pending ? from.body : null, run: from?.run ?? null, why: a.why });
            if (a.do === 'giveup') await closePrescribed(from?.rx, 'no-effect', a.why);
          }
          if (a.do !== 'relet') continue;
        }
        let branch = ''; let head = ''; let brief = '';
        if (a.pr !== null) {
          const pr = prs.get(a.pr);
          if (!pr) { started.set(a.cell, { refused: 'PR not open' }); continue; }
          branch = pr.branch; head = pr.head;
          const unitLine = (await import('../elan-organ/form-source.js')).landRepairUnitGoal(a.pr, pr.head, 'land-repair', cells.get(a.cell)?.id ?? a.cell);
          brief = repairBrief({ pr: a.pr, branch: pr.branch, head: pr.head, cls: 'land-repair', why: pr.title ?? a.cell, elan: actor, cell: a.cell, proofRef: ELAN_IMPLEMENT_PROOF, unitLine });
        } else {
          brief = implementBrief({ cell: a.cell, version, symptom: a.rx?.symptom ?? a.cell, elan: actor, proofRef: ELAN_IMPLEMENT_PROOF });
        }
        let r: DoorStart;
        try { r = await w.doors[a.pick.door].start({ cell: a.cell, pr: a.pr, kind: a.kind, version, brief, ...(a.pick.brain ? { brain: a.pick.brain } : {}), branch, head }); }
        catch (e) { r = { refused: String(e).slice(0, 200) }; }
        started.set(a.cell, r);
        row({ do: a.do === 'lease' ? 'lease' : 'relet', cell: a.cell, pr: a.pr, kind: a.kind, ...(a.rx ? { rx: a.rx.id } : {}), body: a.pick.body, lineage: policy.bodies.find(b => b.id === a.pick.body)?.lineage ?? null, brain: a.pick.brain ?? null, n: a.n,
          ...('run' in r ? { run: r.run, holder: r.holder ?? null } : { refused: r.refused }) });
        if ('run' in r && a.do === 'lease') await closePrescribed(a.rx, 'done', `leased ${a.pick.body} (${r.run})`);
        if ('refused' in r) lines.push(`  ${a.pick.key} refused: ${r.refused}`);
      }
      state = applyActions(state, actions, started, observed, prs, now);
      return { ok: true, outcome: 'ok' };
    },
    'elan-implement-verify': async () => {
      const live = new Set(state.leases.map(l => l.cell));
      const closedNow = actions.filter(a => a.do === 'harvest' || a.do === 'giveup' || a.do === 'yield').map(a => a.cell);
      const ok = closedNow.every(c => !live.has(c)) && rows.length >= actions.filter(a => a.do !== 'keep').length;
      return { ok: true, outcome: ok ? 'ok' : 'fail' };
    },
    'elan-implement-end': async () => ({ ok: true, outcome: 'ok' }),
  };
  const { runGraph } = await import('../../graph-runner/runner.js');
  const runId = `elan-implement-${actor.toLowerCase()}-${now.getTime()}`;
  const run = await runGraph(ELAN_IMPLEMENT_GRAPH, {
    runId, input: { vars: { actor } }, quiet: true,
    deps: { root: home, inProcessHandlers: handlers },
  });
  if (rows.length) appendFileSync(join(home, 'ledger.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  const tmp = `${statePath}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 1)); renameSync(tmp, statePath);
  const last = run.path.at(-1);
  if (unmeasured) return { runId, status: 'unmeasured', lines: [unmeasured], state };
  if (last !== 'done') return { runId, status: 'failed', lines: [...lines, `graph ${run.status} at ${last ?? '?'}`], state };
  return { runId, status: lines.length ? 'ok' : 'idle', lines, state };
}

// ── live world ────────────────────────────────────────────────────────────────────────────────────────────────────────────────

// The installed CLI in the production universe; a test universe runs this tree's bin (spawnElanous stamps the child universe).
const eln = (args: readonly string[], cwd?: string, timeoutMs = 60_000) =>
  spawnElanousSync(args, { executable: process.env.ELANOUS_ELN_BIN ?? 'eln', encoding: 'utf8', timeout: timeoutMs, ...(cwd ? { cwd } : {}) }) as SpawnSyncReturns<string>;

/** The live world of an Elan (`actor`) on this host. */
export async function liveElanImplementWorld(stateRoot: string, actor: string): Promise<ElanImplementWorld> {
  const { readOpenPrSnapshotFile } = await import('../gh-governor/open-pr-snapshot.js');
  const { readBoardPointer } = await import('../../ops-dashboard/current-version.js');
  const { listChecklist, unassignItem } = await import('../../release-loop/checklist.js');
  const { liveFallbackWeights } = await import('../../graph-runner/body-handler.js');
  const { livePaths } = await import('../../land-graph/train/live.js');
  const repo = livePaths().repo;
  const git = (args: readonly string[], cwd = repo, timeoutMs = 120_000) => spawnSync('git', args as string[], { cwd, encoding: 'utf8', timeout: timeoutMs });
  const runs = join(implementHome(stateRoot, actor), 'runs');
  const overflow = (() => {
    try { return liveRepairConductorFleet(stateRoot); } catch { return null; }
  })();
  const missionState = (id: string): { status?: string; workerState?: { state?: string } } | null => {
    const r = eln(['mission', 'status', id]);
    try { return r.status === 0 ? JSON.parse(r.stdout) as { status?: string; workerState?: { state?: string } } : null; } catch { return null; }
  };
  const doors: ElanImplementWorld['doors'] = {
    'main-thread': {
      async start(t) {
        const { seatAssign } = await import('../../seat/seat-assign.js');
        const { liveSeatAssignDeps } = await import('../../seat/seat-assign-live.js');
        const r = await seatAssign({ seat: 'POOL', cellId: t.cell, actor, version: t.version, caller: 'elan-implement',
          why: `${actor} 엘란이 ${t.cell} 을 손탭 메인 쓰레드에 임대 — 커밋 진척 감독 · 멈추면 캡슐 몸으로 재임대` }, liveSeatAssignDeps());
        return r.ok ? { run: `seat:${r.seat}:${t.cell}`, holder: r.seat } : { refused: `${r.code}: ${r.reason}`.slice(0, 200) };
      },
      async observe(l) {
        const c = listChecklist(readBoardPointer() ?? '').items.find(i => i.id === l.cell);
        const holder = (c?.writer?.seat ?? c?.claimedBy ?? c?.owner ?? '').toUpperCase();
        return holder && holder === (l.holder ?? '').toUpperCase() ? { state: 'working' } : { state: 'ended', note: holder ? `cell now ${holder}` : 'hand released the cell' };
      },
      async stop(l, why) {
        const v = readBoardPointer();
        const c = v ? listChecklist(v).items.find(i => i.id === l.cell) : undefined;
        if (v && c && (c.owner ?? '').toUpperCase() === (l.holder ?? '').toUpperCase()) unassignItem(v, l.cell, { actor, reason: `${actor} elan-implement: ${why}`.slice(0, 200) });
      },
    },
    'harness-child': localHarnessDoor(repo, runs, actor, overflow),
    subagent: {
      async start(t) {
        if (!t.brain || !loadElanImplementPolicy().brainDoors.includes(t.brain)) return { refused: 'no eligible mission brain' };
        if (!overflow) return { refused: 'fleet conductor repair door unavailable' };
        const r = await overflow.spawn({ goal: t.brief, owner: actor, cellId: t.cell, target: 'conductor', params: { elan: actor.toLowerCase(), missionAgent: t.brain } });
        return r.ok ? { run: r.workerId } : { refused: r.refused };
      },
      async observe(l) {
        if (l.run.startsWith('mission:')) {
          const s = missionState(l.run.split(':')[1]!);
          return { state: !s || s.status === 'running' ? 'working' : 'ended' };
        }
        if (!overflow) return { state: 'working', note: 'conductor unreadable' };
        const c = await overflow.collect(l.run);
        if ('refused' in c) return { state: 'gone', note: c.refused };
        return c.final ? { state: 'ended', note: c.result?.summary?.slice(0, 160) ?? c.state } : { state: 'working', note: c.tail ?? undefined };
      },
      async stop(l, why) {
        if (l.run.startsWith('mission:')) {
          const [, id, ...parts] = l.run.split(':');
          if (missionState(id!)?.status === 'running') eln(['mission', 'cancel', id!]);
          const dir = parts.join(':');
          if (dir && existsSync(dir)) git(['worktree', 'remove', '--force', dir]);
        } else if (overflow) await overflow.stop(l.run, why);
      },
    },
  };
  return {
    now: () => new Date(),
    board: () => {
      const v = readBoardPointer();
      if (!v) return null;
      try {
        return { version: v, cells: listChecklist(v).items.map(i => ({ id: i.id, status: i.status, owner: i.owner ?? null, claimedBy: i.claimedBy ?? null, writer: i.writer?.seat ?? null, updatedAt: i.updatedAt })) };
      } catch { return null; }
    },
    openPrs: () => {
      try {
        const s = readOpenPrSnapshotFile(stateRoot, { slug: null, cwd: repo });
        if (!s) return null;
        return new Map(s.prs.map(p => [p.number, { number: p.number, head: p.headRefOid, branch: p.headRefName ?? '', title: p.title }] as const));
      } catch { return null; }
    },
    commitsSince: (_pr, startHead, head) => {
      const r = runGhCliWithResult(['api', `repos/{owner}/{repo}/compare/${startHead}...${head}`, '--jq', '.ahead_by'], { cwd: repo, timeoutMs: 30_000 });
      const out = r.stdout.toString('utf8').trim();
      const n = Number(out);
      return r.ok && out !== '' && Number.isInteger(n) ? n : null;
    },
    weights: () => liveFallbackWeights(),
    doors,
  };
}

/** The conductor's repair door as an Elan uses it (the same wiring the task Elans' code organ uses — elan-template-run overflowFleet). */
export function liveRepairConductorFleet(stateRoot: string) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { conductorOverflowFleet } = require('../fleet-conductor/external-goal.js') as typeof import('../fleet-conductor/external-goal.js');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { loadFleetConductorPolicy } = require('../fleet-conductor/graph-nodes.js') as typeof import('../fleet-conductor/graph-nodes.js');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { loadRepairCellPolicy, repairCellContract, repairClaimOf } = require('../../land-graph/repair-cell.js') as typeof import('../../land-graph/repair-cell.js');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { loadWorkerFleetPolicy } = require('../../worker/fleet-policy.js') as typeof import('../../worker/fleet-policy.js');
  const fc = loadFleetConductorPolicy();
  const rk = fc.board.kinds.find(k => k.repairsPr);
  const rp = loadRepairCellPolicy();
  if (!rk) throw new Error('fleet-conductor.yaml has no repairs_pr kind');
  const claim = (pr: number, cls: string): string | null => repairClaimOf(rp, pr, cls);
  const repair = { prefix: rk.prefix, kind: rk.kind,
    contract: (id: string, pr: number, cls: string) => repairCellContract(id, pr, cls, claim(pr, cls)),
    done: (pr: number, cls: string) => claim(pr, cls) ?? `#${pr} passes the light pregate at a new head, is no longer refused for ${cls} and leaves draft` };
  return conductorOverflowFleet({ dir: join(stateRoot, 'loop-agents', 'fleet-conductor'), staleMin: fc.lock.staleMin, policy: loadWorkerFleetPolicy(), world: 'ops', version: 'elan', repair });
}

/** The DSP tick node `dsp.elan-implement` (fail-open: never blocks the tick). */
export async function liveElanImplement(stateRoot: string, actor = 'DSP'): Promise<string> {
  const policy = loadElanImplementPolicy();
  if (!policy.actors.includes(actor.toUpperCase())) return `elan-implement: ${actor} not an actor`;
  const r = await runElanImplementTick(stateRoot, actor, await liveElanImplementWorld(stateRoot, actor), policy);
  return `elan-implement ${actor}: ${r.status} · leases ${r.state.leases.length}${r.lines.length ? `\n  ${r.lines.join('\n  ')}` : ''}`;
}
