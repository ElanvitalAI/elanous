// kit/elan-implement live — the Elan's supervise tick (graphs/elans/elan-implement.yaml through runGraph · in-process handlers over
// the world ports) and the live body doors. The pure decision is index.ts.
// Doors (the ones that already exist — nothing new is spawned beside them):
//   main-thread   = seatAssign(POOL) (src/seat/seat-assign.ts · the same door as `eln seat assign POOL <cell>`) — a tab's main thread
//                   is one per tab: the assign door refuses a busy hand (wip-1) · stop = unassign the cell back to the board
//   harness-child = local fleet batch · subagent = exactly one body for one lease: a PR-branch worktree XOR a CLI child
//   (M5-SUBAGENT-BODY-DOOR). A pre-upgrade handle that names both is a CLI child; its worktree is not a second body.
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
  type ElanImplementState, type PendingRxOutcome, type Lease, type PrescriptionKind, type PrView, type RxTaskInput,
} from './index.js';

export const ELAN_IMPLEMENT_GRAPH = join(import.meta.dir, '../../../graphs/elans/elan-implement.yaml');
/** The proof a capsule body's goal contract names (this kit's scene test). */
export const ELAN_IMPLEMENT_PROOF = 'src/ux-sim/sim-world/supervisors/GOAL-ELAN-IMPLEMENTS-VIA-BODY-PROOF.sim.test.ts';

/** One subagent lease uses exactly one body. `pr-worktree` checks out the PR branch and does not start a CLI child.
 *  `cli-child` starts one CLI child and does not check out a worktree. A handle cannot name both. */
export type SubagentBody = 'pr-worktree' | 'cli-child';

export function subagentBodyFor(input: { pr: number | null; brain?: string | null }): SubagentBody {
  return input.pr !== null && !input.brain ? 'pr-worktree' : 'cli-child';
}

export interface SubagentDoorPorts {
  readonly runs: string;
  readonly allowedBrains: readonly string[];
  readonly exists: (path: string) => boolean;
  readonly mkdir: (path: string) => void;
  /** PR-branch worktree only. A CLI child never calls this. */
  readonly git: (args: readonly string[]) => { status: number; stderr: string };
  /** CLI child only. A PR-branch worktree never calls this. */
  readonly cli: (t: { cell: string; brief: string; brain: string }) => Promise<DoorStart>;
}

/** Start one subagent lease on exactly one body. The other body's port is not called. */
export async function startSubagentBody(t: { cell: string; pr: number | null; brief: string; brain?: string; branch: string; head: string },
  ports: SubagentDoorPorts): Promise<DoorStart> {
  if (subagentBodyFor(t) === 'pr-worktree') {
    if (!t.branch || !/^[0-9a-f]{7,64}$/i.test(t.head)) return { refused: 'PR branch worktree needs a branch and a commit' };
    const dir = join(ports.runs, `pr-${t.pr}`);
    if (ports.exists(dir)) return { refused: 'this lease already has a PR branch worktree' };
    ports.mkdir(ports.runs);
    const fetched = ports.git(['fetch', '--quiet', 'origin', `+refs/heads/${t.branch}:refs/elan-implement/${t.pr}`]);
    if (fetched.status !== 0) return { refused: `fetch ${t.branch}: ${fetched.stderr.trim().slice(0, 160)}` };
    const added = ports.git(['worktree', 'add', '--detach', dir, `refs/elan-implement/${t.pr}`]);
    if (added.status !== 0) {
      ports.git(['worktree', 'remove', '--force', dir]);
      return { refused: `worktree: ${added.stderr.trim().slice(0, 160)}` };
    }
    return { run: `worktree:${dir}` };
  }
  if (!t.brain || !ports.allowedBrains.includes(t.brain)) return { refused: 'no eligible mission brain' };
  return ports.cli({ cell: t.cell, brief: t.brief, brain: t.brain });
}

/** A stored run handle → its one body. A pre-upgrade `mission:<id>:<worktree>` names the CLI child only. */
export function subagentRunBody(run: string): { body: SubagentBody; id: string; dir: string | null } {
  if (run.startsWith('worktree:')) return { body: 'pr-worktree', id: '', dir: run.slice('worktree:'.length) || null };
  if (run.startsWith('mission:')) {
    const [, id] = run.split(':');
    return { body: 'cli-child', id: id ?? '', dir: null };
  }
  return { body: 'cli-child', id: run, dir: null };
}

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
/** The implement ledger append edge (scenes inject write failures here). */
export const implementFilePort = { appendLedger: (path: string, text: string): void => { appendFileSync(path, text); } };
const readJson = <T>(p: string, fb: T): T => { try { return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) as T : fb; } catch { return fb; } };
const writeState = (statePath: string, state: ElanImplementState): void => {
  const tmp = `${statePath}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 1));
  renameSync(tmp, statePath);
};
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
  let rxWriteFailed = false;
  let ledgerWriteFailed = false;
  const flushPendingLedger = (items: readonly Record<string, unknown>[]): boolean => {
    if (!items.length) return true;
    try {
      implementFilePort.appendLedger(join(home, 'ledger.jsonl'), items.map(r => JSON.stringify(r)).join('\n') + '\n');
      return true;
    } catch (e) {
      ledgerWriteFailed = true;
      lines.push(`ledger.jsonl write failed: ${String(e).slice(0, 200)}`);
      return false;
    }
  };
  if (state.pendingLedger?.length && flushPendingLedger(state.pendingLedger)) {
    const recoveredCount = state.pendingLedger.length;
    const { pendingLedger: _flushed, ...clean } = state;
    state = clean;
    writeState(statePath, state);
    lines.push(`ledger.jsonl write recovered (${recoveredCount} row(s))`);
  }
  // Observation: failed writes name the Rx in both tick output and ledger. Recovery: durable queue, retried before adoption.
  const closePrescribed = async (item: PendingRxOutcome): Promise<void> => {
    const { rx, outcome, why, successionOnFailure } = item;
    const retrying = (state.pendingRx ?? []).some(r => r.rx.id === rx.id);
    state = { ...state, pendingRx: (state.pendingRx ?? []).filter(r => r.rx.id !== rx.id) };
    const seen: { readonly actor: string; readonly step?: number; readonly startedAt?: string } = { actor: rx.actor ?? actor, ...(rx.step !== undefined ? { step: rx.step } : item.startedAt ? { startedAt: item.startedAt } : {}) };
    try {
      const { closeRx } = await import('../elan-ledger/index.js');
      const { resolveOrganAlias } = await import('../../loop-agent/organ-id.js');
      const res = closeRx(stateRoot, 'organ', { organ: rx.organ }, { rx: rx.id, by: actor, outcome, why, seen,
        ...(successionOnFailure ? { successionOnFailure: true as const } : {}) }, now);
      const targetStatus = outcome === 'done' ? 'done' : 'failed';
      const conflicted = resolveOrganAlias(res.actor).toUpperCase() !== resolveOrganAlias(seen.actor).toUpperCase()
        || (seen.step !== undefined
          ? res.step !== seen.step
          : res.status !== targetStatus || (seen.startedAt !== undefined && res.at !== now.toISOString() && Date.parse(res.at) > Date.parse(seen.startedAt)));
      if (conflicted) {
        row({ do: 'rx-close-conflict', cell: item.cell, rx: rx.id, outcome, seenActor: seen.actor, seenStep: seen.step ?? null, actualActor: res.actor, actualStep: res.step, actualStatus: res.status });
        lines.push(`Rx ${rx.id} ${outcome} skipped (conflict: seen ${seen.actor}@${seen.step ?? '?'}, now ${res.actor}@${res.step} ${res.status})`);
      } else if (retrying) {
        row({ do: 'rx-close-recovered', cell: item.cell, rx: rx.id, outcome });
        lines.push(`Rx ${rx.id} ${outcome} write recovered`);
      }
    } catch (e) {
      rxWriteFailed = true;
      state = { ...state, pendingRx: [...(state.pendingRx ?? []), item] };
      const error = String(e).slice(0, 200);
      row({ do: 'rx-close-failed', cell: item.cell, rx: rx.id, outcome, error });
      lines.push(`Rx ${rx.id} ${outcome} write failed; retry next tick: ${error}`);
    }
  };
  const handlers: Record<string, InProcessHandler> = {
    'elan-implement-observe': async () => {
      for (const item of state.pendingRx ?? []) await closePrescribed(item);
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
        const commits = l.pr !== null && (l.kind !== 'implement' || l.startHead !== '')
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
          if (a.do === 'harvest') {
            const from = a.from;
            row({ do: 'harvest', cell: a.cell, pr: a.pr, kind: from.kind, ...(from.rx ? { rx: from.rx.id } : {}), body: from.body, brain: from.brain ?? null, run: from.run, head: a.head, commits: a.commits, leases: from.n });
            if (from.rx) await closePrescribed({ cell: a.cell, rx: from.rx, outcome: 'done', why: `harvested PR #${a.pr}`, startedAt: from.startedAt });
          }
          if (a.do === 'giveup' || a.do === 'yield') {
            row({ do: a.do, cell: a.cell, pr: a.pr, kind: from?.kind ?? null, ...(from?.rx ? { rx: from.rx.id } : {}), body: from && !from.pending ? from.body : null, run: from?.run ?? null, why: a.why });
            if (a.do === 'giveup' && from?.rx) {
              const exhausted = a.cause === 'exhausted' || (!a.cause && a.why !== 'PR closed or merged' && a.why !== 'cell gone or done');
              await closePrescribed({ cell: a.cell, rx: from.rx, outcome: exhausted ? 'no-effect' : 'done', why: a.why, startedAt: from.startedAt, ...(exhausted ? { successionOnFailure: true } : {}) });
            }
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
  const pendingLedger = [...(state.pendingLedger ?? []), ...rows];
  if (pendingLedger.length) {
    state = { ...state, pendingLedger };
    writeState(statePath, state);
    if (!ledgerWriteFailed && flushPendingLedger(pendingLedger)) {
      const { pendingLedger: _flushed, ...clean } = state;
      state = clean;
      writeState(statePath, state);
    }
  } else {
    writeState(statePath, state);
  }
  const last = run.path.at(-1);
  if (unmeasured) return { runId, status: rxWriteFailed || ledgerWriteFailed ? 'failed' : 'unmeasured', lines: [...lines, unmeasured], state };
  if (rxWriteFailed || ledgerWriteFailed) return { runId, status: 'failed', lines, state };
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
        return startSubagentBody(t, {
          runs, allowedBrains: loadElanImplementPolicy().brainDoors, exists: existsSync, mkdir: path => mkdirSync(path, { recursive: true }),
          git: args => { const r = git(args); return { status: r.status ?? 1, stderr: r.stderr || '' }; },
          cli: async task => {
            if (!overflow) return { refused: 'fleet conductor repair door unavailable' };
            const r = await overflow.spawn({ goal: task.brief, owner: actor, cellId: task.cell, target: 'conductor', params: { elan: actor.toLowerCase(), missionAgent: task.brain } });
            return r.ok ? { run: r.workerId } : { refused: r.refused };
          },
        });
      },
      async observe(l) {
        const held = subagentRunBody(l.run);
        if (held.body === 'pr-worktree') {
          return held.dir && existsSync(held.dir) ? { state: 'working', note: 'PR branch worktree' } : { state: 'gone', note: 'PR branch worktree missing' };
        }
        if (l.run.startsWith('mission:')) {
          const s = missionState(held.id);
          return { state: !s || s.status === 'running' ? 'working' : 'ended' };
        }
        if (!overflow) return { state: 'working', note: 'conductor unreadable' };
        const c = await overflow.collect(held.id);
        if ('refused' in c) return { state: 'gone', note: c.refused };
        return c.final ? { state: 'ended', note: c.result?.summary?.slice(0, 160) ?? c.state } : { state: 'working', note: c.tail ?? undefined };
      },
      async stop(l, why) {
        const held = subagentRunBody(l.run);
        if (held.body === 'pr-worktree') {
          if (held.dir && existsSync(held.dir)) git(['worktree', 'remove', '--force', held.dir]);
          return;
        }
        if (l.run.startsWith('mission:')) {
          if (held.id && missionState(held.id)?.status === 'running') eln(['mission', 'cancel', held.id]);
          return;
        }
        if (overflow) await overflow.stop(held.id, why);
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
