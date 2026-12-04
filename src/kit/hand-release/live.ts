// HAND-RELEASE-SANITIZE — the live deps of the return ritual (kit/hand-release/index.ts releaseHand) and its two doors:
// the completion hook (fed-state/work-event.ts onHandWorkEnded) and `eln work release <cell>`.
// Every live dep touches only the hand's own things: its board claim (compare-and-swap), its seat folder's worktrees, processes
// whose cwd is inside those worktrees (exact PID · never self or an ancestor), and mail addressed to it.
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { recordFact } from '../../fed-state/ledger.js';
import {
  isInside, loadHandReleasePolicy, releaseHand, releaseHeldBoards,
  type HandBlockRow, type HandClaim, type HandMail, type HandProcess, type HandReleaseDeps, type HandReleaseEvent, type HandReleasePolicy, type HandReleaseReport, type HandWorktree,
} from './index.js';

// A pathname is not an identity. Keep the directory chain and marker identity observed during
// discovery out of the caller-controlled HandWorktree object; unknown objects fail closed.
type TreeIdentity = { hand: string; root: string; chain: string; marker: string };
const identities = new WeakMap<HandWorktree, TreeIdentity>();
function pathIdentity(hand: string, root: string, path: string): TreeIdentity {
  const realHand = trustedHandDir(hand, root);
  const target = resolve(path);
  if (!isInside(target, resolve(hand)) || target === resolve(hand)) throw new Error('worktree outside hand folder — refused');
  const parts = relative(resolve(root), target).split('/');
  let current = resolve(root);
  const stamps: string[] = [];
  for (const part of ['.', ...parts]) {
    current = resolve(current, part);
    const st = lstatSync(current);
    if (!st.isDirectory() || st.isSymbolicLink()) throw new Error('worktree path changed or contains a link — refused');
    stamps.push(`${st.dev}:${st.ino}`);
  }
  const real = realpathSync(target);
  if (!isInside(real, realHand) || real === realHand || real !== join(realHand, relative(resolve(hand), target)))
    throw new Error('worktree resolves outside hand folder — refused');
  const marker = lstatSync(join(target, '.git'));
  if (!marker.isFile() || marker.isSymbolicLink()) throw new Error('worktree marker changed — refused');
  return { hand: resolve(hand), root: resolve(root), chain: stamps.join('/'), marker: `${marker.dev}:${marker.ino}:${readFileSync(join(target, '.git'), 'utf8')}` };
}
function assertIdentity(wt: HandWorktree, expected: TreeIdentity): void {
  const now = pathIdentity(expected.hand, expected.root, wt.path);
  if (now.chain !== expected.chain || now.marker !== expected.marker) throw new Error('worktree identity changed — refused');
}

const git = (cwd: string, args: readonly string[], timeoutMs?: number): { ok: boolean; out: string; err: string } => {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', ...(timeoutMs ? { timeout: timeoutMs } : {}) });
  return { ok: r.status === 0, out: String(r.stdout ?? '').trim(), err: String(r.stderr ?? '').trim() };
};
const must = (cwd: string, args: readonly string[]): string => {
  const r = git(cwd, args);
  if (!r.ok) throw new Error(`git ${args[0]}: ${r.err.split('\n')[0] ?? 'failed'}`);
  return r.out;
};

export function ritualLedgerPath(stateRoot = elanousStateRoot()): string { return join(stateRoot, 'hand-release', 'rituals.jsonl'); }

/** Worktrees under `dir`: folders whose `.git` is a FILE (a linked worktree marker), walked a few levels (no node_modules).
 *  Symbolic links are never followed and every hit must really sit inside `dir` (realpath) — a link out of the hand's folder
 *  can never point the ritual at another tree (Terra #40824 must-fix 2). */
/** Options for readers that never remove a tree (kit/feature-overlap): `branch` picks the trees to read BEFORE any git call
 *  (the branch comes from the worktree's own HEAD file) · `light` reads head ⊕ branch only (no status · no --ignored · no ahead
 *  count — dirty / ignored read as true, unpushed as 1: the conservative values) · `timeoutMs` bounds each git call.
 *  LOOP-TICK-ORPHANS (11-30): the train-manager tick described ~600 hand worktrees × 5 git calls (status --ignored included)
 *  per claim and never finished inside its 10-minute node timeout. */
export interface FindWorktreesOpts { readonly branch?: (branch: string) => boolean; readonly light?: boolean; readonly timeoutMs?: number }

/** The branch a linked worktree has checked out, read from its HEAD file (`.git` = `gitdir: <dir>` → `<dir>/HEAD`) — no git
 *  process. null = detached, unreadable or not a branch. */
export function worktreeBranchFromFiles(path: string): string | null {
  try {
    const marker = readFileSync(join(path, '.git'), 'utf8').trim();
    if (!marker.startsWith('gitdir:')) return null;
    const gitdir = resolve(path, marker.slice('gitdir:'.length).trim());
    const head = readFileSync(join(gitdir, 'HEAD'), 'utf8').trim();
    return head.startsWith('ref: refs/heads/') ? head.slice('ref: refs/heads/'.length) : null;
  } catch { return null; }
}

export function findWorktrees(dir: string, depth: number, trustedRoot: string, opts: FindWorktreesOpts = {}): HandWorktree[] {
  const out: HandWorktree[] = [];
  const realDir = trustedHandDir(dir, trustedRoot);
  const walk = (d: string, left: number): void => {
    let names: string[] = [];
    try { names = readdirSync(d); } catch { return; }
    for (const n of names) {
      if (n === 'node_modules' || n === '.git') continue;
      const p = join(d, n);
      let isDir = false; try { const st = lstatSync(p); isDir = st.isDirectory() && !st.isSymbolicLink(); } catch { isDir = false; }
      if (!isDir) continue;
      let real = ''; try { real = realpathSync(p); } catch { continue; }
      if (!isInside(real, realDir) || real === realDir) continue;
      const marker = join(p, '.git');
      let linked = false; try { const m = lstatSync(marker); linked = m.isFile() && !m.isSymbolicLink() && readFileSync(marker, 'utf8').startsWith('gitdir:'); } catch { linked = false; }
      if (linked) {
        if (opts.branch) { const b = worktreeBranchFromFiles(p); if (!b || !opts.branch(b)) continue; }
        const identity = pathIdentity(dir, trustedRoot, p);
        const wt = opts.light ? describeWorktreeLight(p, opts.timeoutMs) : describeWorktree(p, opts.timeoutMs);
        if (wt) { assertIdentity(wt, identity); identities.set(wt, identity); out.push(wt); }
        continue;
      }
      if (left > 1) walk(p, left - 1);
    }
  };
  walk(dir, depth);
  return out;
}

/** The hand folder's real path, checked against the TRUSTED seats root (Terra #40826 r2): the folder must sit inside the root,
 *  be a real directory (not a link) and reach the root with no link on the way (realpath = root realpath + the same relative
 *  path). Anything else throws — the ritual then clears nothing (partial). */
export function trustedHandDir(dir: string, trustedRoot: string): string {
  const root = resolve(trustedRoot); const d = resolve(dir);
  if (!isInside(d, root) || d === root) throw new Error(`hand folder ${d} is not inside the seats root ${root}`);
  const st = lstatSync(d);
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`hand folder ${d} is a link or not a directory — refused`);
  const realRoot = realpathSync(root); const real = realpathSync(d);
  if (real !== join(realRoot, relative(root, d))) throw new Error(`hand folder ${d} resolves to ${real}, outside the seats root ${realRoot} — refused`);
  return real;
}

function describeWorktreeLight(path: string, timeoutMs?: number): HandWorktree | null {
  const head = git(path, ['rev-parse', 'HEAD'], timeoutMs);
  if (!head.ok) return null;
  const branch = git(path, ['symbolic-ref', '--quiet', '--short', 'HEAD'], timeoutMs);
  return { path, branch: branch.ok && branch.out ? branch.out : null, head: head.out, dirty: true, unpushed: 1, ignored: true };
}

function describeWorktree(path: string, timeoutMs?: number): HandWorktree | null {
  const head = git(path, ['rev-parse', 'HEAD'], timeoutMs);
  if (!head.ok) return null;
  const branch = git(path, ['symbolic-ref', '--quiet', '--short', 'HEAD'], timeoutMs);
  const status = git(path, ['status', '--porcelain'], timeoutMs);
  const withIgnored = git(path, ['status', '--porcelain', '--ignored'], timeoutMs);
  const ahead = git(path, ['rev-list', '--count', 'HEAD', '--not', '--remotes'], timeoutMs);
  return { path, branch: branch.ok && branch.out ? branch.out : null, head: head.out, dirty: !status.ok || status.out.length > 0, unpushed: ahead.ok ? Number(ahead.out) || 0 : 1,
    ignored: !withIgnored.ok || withIgnored.out.split('\n').some((l) => l.startsWith('!! ')) };
}

/** ② keep the tree's work: commit what is unsaved (no hooks), then a local branch at HEAD. Returns the kept sha. */
export function archiveWorktree(wt: HandWorktree, branch: string, message: string): string {
  if (wt.dirty) {
    must(wt.path, ['add', '-A']);
    must(wt.path, ['-c', 'user.name=elanous hand-release', '-c', 'user.email=hand-release@elanous.invalid', 'commit', '--no-verify', '-q', '-m', message]);
  }
  must(wt.path, ['branch', branch, 'HEAD']);
  return must(wt.path, ['rev-parse', 'HEAD']);
}

export function removeLinkedWorktree(wt: HandWorktree): void {
  const identity = identities.get(wt);
  if (!identity) throw new Error('worktree was not securely discovered — refused');
  assertIdentity(wt, identity);
  const common = resolve(wt.path, must(wt.path, ['rev-parse', '--git-common-dir']));
  assertIdentity(wt, identity);
  // Git accepts only pathnames, not a pinned directory fd: a hostile writer can still swap
  // a component after this last check and before/during git's removal. This narrows the
  // TOCTOU window; it does NOT make deletion safe against a concurrent path attacker.
  const r = spawnSync('git', [`--git-dir=${common}`, 'worktree', 'remove', '--force', wt.path], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git worktree remove: ${String(r.stderr ?? '').trim().split('\n')[0] ?? 'failed'}`);
}

/** ④ processes whose cwd is inside `roots` — `lsof -d cwd` (macOS · Linux) — minus this process and its ancestors. */
export function processesUnder(roots: readonly string[], selfPid = process.pid): HandProcess[] {
  if (!roots.length) return [];
  const ps = spawnSync(existsSync('/bin/ps') ? '/bin/ps' : 'ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' });
  const parent = new Map<number, number>();
  for (const line of String(ps.stdout ?? '').split('\n')) { const [a, b] = line.trim().split(/\s+/u).map(Number); if (a && b !== undefined) parent.set(a, b); }
  const spared = new Set<number>(); for (let p: number | undefined = selfPid; p && !spared.has(p); p = parent.get(p)) spared.add(p);
  const real = roots.map((root) => { let r = root; try { r = realpathSync(root); } catch { r = resolve(root); } return { root: resolve(root), real: r }; });
  // lsof lives in /usr/sbin on macOS — not on every PATH (the pregate runner's is one): the absolute path first.
  const bin = ['/usr/sbin/lsof', '/usr/bin/lsof'].find((b) => existsSync(b)) ?? 'lsof';
  const ls = spawnSync(bin, ['-w', '-d', 'cwd', '-Fpn'], { encoding: 'utf8' });
  if (ls.error || !String(ls.stdout ?? '').trim()) throw new Error(`lsof unavailable (${bin}: ${ls.error?.message ?? `exit ${ls.status}`})`);
  const out: HandProcess[] = []; let pid = 0;
  for (const line of String(ls.stdout ?? '').split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1)) || 0;
    else if (line.startsWith('n') && pid && !spared.has(pid)) {
      // lsof reports the real path (/private/var/… on macOS): match on real roots, report the cwd under the caller's root.
      const cwd = line.slice(1); const hit = real.find((r) => isInside(cwd, r.real));
      if (hit) out.push({ pid, cwd: hit.root + cwd.slice(hit.real.length) });
    }
  }
  return out;
}

export function stopPid(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) return false;
  try { process.kill(pid, 'SIGTERM'); return true; } catch { return false; }
}

/** Every live entry point (hook · CLI · live deps) refuses inside a test run — a test never sanitizes a real seat (must-fix 3). */
export const inTestUniverse = (): boolean => process.env.NODE_ENV === 'test';
const TEST_REFUSAL = 'refused in a test run (NODE_ENV=test) — the live ritual never touches a real seat from a test';

const firstSeat = (v: string | null | undefined): string => (v ?? '').trim().split(/[/:\s]/u)[0]!.toUpperCase();

/** The live deps (the board of the working version · the seat folder beside <seat-state> · the msg store · fed-state). */
export function liveHandReleaseDeps(policy: HandReleasePolicy, opts: { version?: string; seatStateRoot?: string; boards?: readonly string[] } = {}): HandReleaseDeps {
  if (inTestUniverse()) throw new Error(TEST_REFUSAL);
  const req = <T>(p: string): T => require(p) as T;
  const checklist = req<typeof import('../../release-loop/checklist.js')>('../../release-loop/checklist.js');
  const version = opts.version ?? req<typeof import('../../release-loop/working-version.js')>('../../release-loop/working-version.js').liveWorkingVersion().version;
  const seatStateRoot = opts.seatStateRoot ?? req<typeof import('../../knowledge/docs-roots.js')>('../../knowledge/docs-roots.js').defaultSeatStateRoot();
  const msg = req<typeof import('../../msg/msg-store.js')>('../../msg/msg-store.js');
  // HAND-RELEASE-MULTI-BOARD ① — every board the ritual reads: the one it was called for, the working board, every
  // scheduled board (releaseHeldBoards · liveCellBoard already walks the same boards for the version resolution).
  const working = version;
  const walk = req<typeof import('../work-pull/board-walk-live.js')>('../work-pull/board-walk-live.js');
  const isBoardVersion = (v: string): boolean => req<typeof import('../../release-loop/current-board.js')>('../../release-loop/current-board.js').isBoardVersion(v);
  const cb = req<typeof import('../../steward/space/cell-block.js')>('../../steward/space/cell-block.js');
  const clock = req<typeof import('../../fed-state/block-clock.js')>('../../fed-state/block-clock.js');
  const bq = req<typeof import('../work-pull/block-question.js')>('../work-pull/block-question.js');
  const boards = opts.boards ?? releaseHeldBoards(version, working, walk.liveScheduledVersions(), isBoardVersion);
  const versionOfClaim = (vs: readonly string[], cell: string): string | undefined => {
    for (const v of vs) {
      try { if ((checklist.listChecklist(v).items as Array<{ id: string }>).some((i) => i.id === cell)) return v; } catch { /* a board that cannot be read is skipped */ }
    }
    return undefined;
  };
  const cellBlockPath = (): string => cb.cellBlocksPath(effectiveInstanceRoot());
  const canon = (s: string): string => { try { return msg.canonicalSeatId(s); } catch { return s.trim().toUpperCase(); } };
  return {
    now: () => new Date(),
    // HAND-RELEASE-MULTI-BOARD ① — the ritual was called for ONE board, but the hand's claim may sit on another: read
    // the claim from every active board (the one whose cell id matches wins; a 0.4.3 fallthrough cell with the working
    // 0.4.2 board no longer answers «claim writer=not-held»).
    claim: (cell) => {
      for (const v of boards) {
        const items = checklist.listChecklist(v).items as Array<{ id: string; status: string; owner?: string; writer?: { seat: string } }>;
        const item = items.find((i) => i.id === cell);
        if (item) return { cell, status: item.status, owner: item.owner ?? null, writer: item.writer?.seat ?? null };
      }
      return null;
    },
    // HAND-RELEASE-MULTI-BOARD ① — CAS writes stay on the board the claim came from (releaseHeldBoards order = the board
    // the cell lives on first): setWriterIf/swapOwnerIf already read their own row again, so the target version is right.
    clearWriter: (c, actor) => {
      const claimVersion = versionOfClaim(boards, c.cell) ?? version;
      const out = checklist.setWriterIf(claimVersion, c.cell, { expectedOwner: c.owner, expectedWriter: c.writer, to: null, actor, reason: 'hand-release: the hand returned the cell' }).outcome;
      if (out === 'swapped' && c.writer) {
        try {
          const leaseMod = req<typeof import('../../nexus/cell-writer-lease.js')>('../../nexus/cell-writer-lease.js');
          leaseMod.releaseLease(leaseMod.fileLeaseStore(join(effectiveInstanceRoot(), 'nexus', 'cell-writer-leases.jsonl')), { version: claimVersion, cell: c.cell, seat: c.writer, nowMs: Date.now() });
        } catch { /* lease close never blocks board release */ }
      }
      return out;
    },
    returnOwner: (c, to, actor) => checklist.swapOwnerIf(versionOfClaim(boards, c.cell) ?? version, c.cell, { expectedOwner: c.owner, to, actor, reason: 'hand-release: the hand returned the cell to its coordinator' }).outcome,
    // HAND-RELEASE-MULTI-BOARD ① — every active board, not the one board: a hand holding a 0.4.5 cell while its 0.4.3
    // cell is released keeps the 0.4.5 cell's trees (othersHeld sees it, the worktree filter spares it).
    heldCells: (seat, except) => {
      const held = new Set<string>();
      for (const v of boards) {
        for (const i of checklist.listChecklist(v).items as Array<{ id: string; status: string; owner?: string; writer?: { seat: string } }>) {
          if (i.id !== except && i.status === 'yellow' && [i.owner, i.writer?.seat].some((s) => !!firstSeat(s) && canon(firstSeat(s)) === canon(seat))) held.add(i.id);
        }
      }
      return [...held];
    },
    canonSeat: canon,
    coordinatorOf: (seat, c) => {
      const owner = firstSeat(c?.owner);
      if (owner && canon(owner) !== canon(seat)) return owner;
      return req<typeof import('../../msg/hand-raise-ladder.js')>('../../msg/hand-raise-ladder.js').loadFederationLadder().parentOf(seat);
    },
    // HAND-RELEASE ③ — the seat folder sits beside seat-state. A remote hand's defaultSeatStateRoot is
    // ~/.elanous/seat-state, whose parent has no seats/ — that ENOENT made reset=unknown. Prefer the folder that
    // exists; the HQ root is defaultSeatStateRoot() with isolation off (already the registry path, no new literal).
    seatDir: (seat) => {
      const beside = join(dirname(seatStateRoot), policy.seatsDir, seat);
      if (existsSync(dirname(beside))) return beside;
      const docs = req<typeof import('../../knowledge/docs-roots.js')>('../../knowledge/docs-roots.js');
      const hq = join(dirname(docs.defaultSeatStateRoot()), policy.seatsDir, seat);
      return existsSync(dirname(hq)) ? hq : beside;
    },
    worktrees: (dir) => findWorktrees(dir, policy.worktreeDepth, join(dirname(seatStateRoot), policy.seatsDir)),
    archive: (wt, branch) => archiveWorktree(wt, branch, `hand-release: kept unsaved work (${branch})`),
    removeWorktree: removeLinkedWorktree,
    processesUnder: (roots) => processesUnder(roots),
    stop: stopPid,
    unreadMail: (seat) => {
      const store = msg.openMsgStore(msg.defaultMsgStorePath());
      try { return store.list(seat, store.getCursor(seat)).map((m) => ({ id: m.id, from: m.from, body: m.body, ...(m.refs ? { refs: m.refs } : {}) })); } finally { store.close(); }
    },
    forwardMail: (seat, m: HandMail, to, cell) => {
      const store = msg.openMsgStore(msg.defaultMsgStorePath());
      try {
        const sent = store.append({ from: seat, to, kind: 'coord', intent: 'info', refs: [cell, `msg:${m.id}`],
          body: `[hand-release] ${seat} returned ${cell} — unhandled mail #${m.id} from ${m.from}: ${m.body.slice(0, 400)}` });
        store.ackMessage(seat, m.id);
        return sent.id;
      } finally { store.close(); }
    },
    runtimeOf: (seat) => {
      const reg = req<typeof import('../../loops/seat-registry.js')>('../../loops/seat-registry.js');
      const read = reg.readSeatRegistry(reg.seatRegistryPath(seatStateRoot));
      return read.status === 'ready' ? read.registry.seats.find((b) => b.address.toUpperCase() === seat)?.runtime : undefined;
    },
    requestReset: (seat, how) => recordFact({ type: 'hand', seat, state: 'reset-requested', kind: how, source: 'hand-release' }),
    // HAND-RELEASE-BLOCK-RESUME ② — the open block on the released cell (any board · cell-blocks.jsonl at the instance
    // root). A park row is the hand's own wait: never resumed, never removed.
    openBlock: (cell): HandBlockRow | undefined => {
      const rows = cb.readCellBlockRows(cellBlockPath());
      for (const row of clock.openBlocksAllBoards(rows)) {
        // openBlocksAllBoards drops closed rows and has no park field. A wait-park is not this ledger's block row.
        if (row.cell !== cell) continue;
        const hit: HandBlockRow = {
          version: row.version, cell: row.cell, by: row.by, on: row.on, at: row.at,
          ...(row.reason ? { reason: row.reason } : {}),
          ...(row.cause ? { cause: row.cause } : {}),
          ...(row.dependsOn ? { dependsOn: row.dependsOn } : {}),
          ...(row.decisionOwner ? { decisionOwner: row.decisionOwner } : {}),
        };
        return hit;
      }
      return undefined;
    },
    // HAND-RELEASE-BLOCK-RESUME ② — one `op: 'resume'` row (closeStatus closed-unanswered · structured fields carried
    // forward via buildResumeBlockRow) appended to cell-blocks.jsonl. Fail-open: a throw becomes `false` (named in the report).
    resumeBlock: (block, actor, reason) => {
      try {
        appendFileSync(cellBlockPath(), `${JSON.stringify(bq.buildResumeBlockRow(block, { at: new Date().toISOString(), by: actor, reason, closeStatus: 'closed-unanswered' }))}\n`);
        return true;
      } catch { return false; }
    },
    listDir: (dir) => { try { return readdirSync(dir); } catch { return []; } },
    record: (report) => recordRitual(report),
  };
}

/** The path ledger row ⊕ the fed-state fact `hand:released` (ref = the archive branches). Fail-open. */
export function recordRitual(report: HandReleaseReport, ledger = ritualLedgerPath()): void {
  try {
    if (!(process.env.NODE_ENV === 'test' && !process.env.ELANOUS_FED_STATE_IN_TEST)) { mkdirSync(dirname(ledger), { recursive: true }); appendFileSync(ledger, `${JSON.stringify(report)}\n`); }
  } catch { /* fail-open */ }
  const kept = (report.worktrees ?? []).flatMap((w) => (w.archived ? [w.archived] : []));
  recordFact({ type: 'hand', seat: report.seat, cell: report.cell, state: report.status === 'skipped' ? 'release-skipped' : 'released', ...(kept.length ? { ref: kept.join(' ') } : {}), source: 'hand-release' });
}

/** The completion hook body: run the ritual for a pool hand when the policy names the event. Never throws. */
export function releaseHandLive(e: { seat: string; cell: string; event: HandReleaseEvent }): HandReleaseReport | null {
  try {
    if (inTestUniverse()) return null; // unit tests never sanitize a real seat
    const policy = loadHandReleasePolicy();
    // WORK-NEXT-ALL-ACTIVE-VERSIONS ① — the board the cell is on (a fallthrough cell lives on a later board).
    let version: string | undefined;
    try { version = (require('../work-pull/board-walk-live.js') as typeof import('../work-pull/board-walk-live.js')).liveCellBoard(e.cell).version; } catch { version = undefined; }
    return releaseHand(e, policy, liveHandReleaseDeps(policy, version ? { version } : {}));
  } catch { return null; }
}

/** Format a hand-release ritual result for CLI callers (`runWorkReleaseCli` & `hand stop`). */
export async function runWorkReleaseWithReport(cellId: string, opts: { seat?: string; version?: string; json?: boolean }): Promise<{ readonly exitCode: number; readonly report?: HandReleaseReport }> {
  if (inTestUniverse()) { console.error(`work release: ${TEST_REFUSAL}`); return { exitCode: 2 }; }
  const { resolveSeatId } = await import('../../tui/seat-mail-boot.js');
  const seat = (opts.seat ?? process.env.ELANOUS_TRACK ?? resolveSeatId(process.cwd()) ?? '').trim().toUpperCase();
  if (!seat) { console.error('work release: no seat (run from seats/<SEAT>, set ELANOUS_TRACK, or pass --seat)'); return { exitCode: 2 }; }
  let policy: HandReleasePolicy;
  try { policy = loadHandReleasePolicy(); } catch (e) { console.error(`work release: ${(e as Error).message}`); return { exitCode: 2 }; }
  // WORK-NEXT-ALL-ACTIVE-VERSIONS ① — no --version: the board the cell is on (12-01: a 0.4.3 cell answered «claim writer=not-held»
  // because the ritual read the working 0.4.2 board).
  const version = (await import('../work-pull/board-walk-live.js')).liveCellBoard(cellId, opts.version ? { version: opts.version } : {}).version;
  const report = releaseHand({ seat, cell: cellId, event: 'released' }, policy, liveHandReleaseDeps(policy, { version }));
  if (opts.json) console.log(JSON.stringify(report));
  else {
    console.log(`hand-release ${report.status} · ${seat} · ${cellId}${report.reason ? ` · ${report.reason}` : ''}`);
    if (report.status !== 'skipped') {
      if (report.othersHeld?.length) console.log(`  still holding ${report.othersHeld.join(', ')} — only ${cellId} trees cleared`);
      console.log(`  ① claim writer=${report.claim?.writer} owner=${report.claim?.owner}${report.coordinator ? ` → ${report.coordinator}` : ''} · tags dropped ${report.tagsDropped?.length ?? 0}`);
      for (const w of report.worktrees ?? []) console.log(`  ② ${w.removed ? 'removed' : 'KEPT'}${w.kept ? ` (${w.kept} — keep by hand)` : ''} ${w.path}${w.archived ? ` · kept on ${w.archived} (${w.sha?.slice(0, 12)})` : ''}${w.error ? ` · ${w.error}` : ''}`);
      console.log(`  ③ reset ${report.reset?.how ?? '?'} ${report.reset?.requested ? 'requested' : 'NOT recorded'} · ④ stopped ${report.stopped?.length ?? 0}${report.stopFailed?.length ? ` · failed ${report.stopFailed.join(',')}` : ''}`);
      console.log(`  ⑤ secret files ${report.secretFiles?.length ? report.secretFiles.join(', ') : 'none'} · ⑥ mail forwarded ${report.mailForwarded?.length ?? 0}`);
      for (const e of report.errors) console.log(`  ! ${e}`);
    }
  }
  return { exitCode: report.status === 'partial' ? 1 : 0, report };
}

export type HandReleaseStopSummaryInput = Partial<Pick<
  HandReleaseReport,
  'claim' | 'tagsDropped' | 'worktrees' | 'stopped' | 'stopFailed' | 'mailForwarded' | 'reset' | 'secretFiles' | 'errors'
>>;

/** Format a release status string for `eln hand stop` without mislabeling an already-released cell as `released (partial)`. */
export function summarizeReleaseForHandStop(exitCode: number, report?: HandReleaseStopSummaryInput): string {
  if (exitCode === 0) return 'released';
  if (exitCode === 1) {
    const unchangedNotHeld =
      report?.claim?.writer === 'not-held' &&
      report?.claim?.owner === 'not-held' &&
      (report.errors?.length ?? 0) === 0 &&
      (report.tagsDropped?.length ?? 0) === 0 &&
      (report.worktrees?.length ?? 0) === 0 &&
      (report.stopped?.length ?? 0) === 0 &&
      (report.stopFailed?.length ?? 0) === 0 &&
      (report.mailForwarded?.length ?? 0) === 0 &&
      !report.reset?.requested &&
      (report.secretFiles?.length ?? 0) === 0;
    if (unchangedNotHeld) {
      return 'already-released (unchanged)';
    }
    return 'released (partial — the ritual lines above name the step it skipped)';
  }
  return `release exit ${exitCode}`;
}

/** `eln work release <cell>` — the hand returns its cell and itself to the pool (event `released`). */
export async function runWorkReleaseCli(cellId: string, opts: { seat?: string; version?: string; json?: boolean }): Promise<number> {
  return (await runWorkReleaseWithReport(cellId, opts)).exitCode;
}
