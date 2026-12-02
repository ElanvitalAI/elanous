// SIM-WORLD machine-infra · END-STATE-DEVICE (0.4.2 P0 · PIN-LIVENESS-ONE ⊕ CELL-WRITER-LEASE as one unit):
// every holding marker — worktree · git branch · draft PR · cell writer lease · raised hand — goes through the SAME kit
// (src/kit/pin-liveness: judge → fence → evidence re-read → plan → preserve → approval → door) in a test universe:
// a real git repository in this scenario's universe for the git kinds, an in-memory board for the rest.
//
// Per kind, three pins: E (expired · abandoned) · A (active) · R (resume racing — stale at the sweep, alive again between
// the sweep and the fence). Beyond them: C (a crash between archive and removal · the restart completes it), CR (a crash,
// then the owner resumes before the restart · the restart keeps it), PF (the preservation write fails · original kept),
// U (a ✋ with no readable evidence · never disposed), and one kind per seed whose E pin's evidence cannot be read.
// Rounds: r1 without approval (non-destructive doors run · destructive ones are preserved and only PROPOSED) → crash →
// r2 approved → r3 repair (faults cleared). The seed moves the ages (idle = 600 + 60·seed min · active = seed min) and
// which kind loses its evidence / its preservation write.
//   engine legacy = the executor called directly per pin
//   engine graph  = the real runGraph per pin (judge → execute → disposed | kept | crashed | skipped) on the same kit
// Every target's row is one `end-state-device:targets` event (the raw per-target output); the oracle below is literal.
//   eln --test sim world run machine-infra --seed N --engine both --only END-STATE-DEVICE --run-id <id>
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { stringify as stringifyYaml } from 'yaml';
import { runGraph } from '../../../graph-runner/runner.js';
import type { InProcessHandlerRegistry } from '../../../graph-runner/in-process-registry.js';
import { judgePin, parseLivenessPolicy, ruleOf, type PinSpec, type PinVerdict } from '../../../kit/pin-liveness/index.js';
import { dirFence, disposePin, fileJournal, needsDispose, SimCrash, unevidencedPins, unfinished, type DisposeFence, type DisposePort, type DisposeResult, type ExecPlan } from '../../../kit/pin-liveness/dispose.js';
import { readRefFacts, readWorktreeFacts, realGit, refPort, worktreePort, type GitRunner, type GitWorktreeFacts, type PrFacts, type WorktreeOwnerFacts } from '../../../kit/pin-liveness/git.js';
import { cellLeaseSpec, draftPrSpec, planCellLease, planDraftPr, planRaisedHand, raisedHandSpec, type CellLeaseFacts, type DraftPrFacts, type RaisedHandFacts } from '../../../kit/pin-liveness/kinds.js';
import { preservedFilesOf, preservingPort } from '../../../kit/pin-liveness/preserve.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

// 출처: src/kit/pin-liveness/policy.yaml — the shipped rule SHAPE per kind, at sim-sized numbers (one sourced literal).
const POLICY = parseLivenessPolicy(`schema: pin-liveness-policy/1
kinds:
  worktree:    { grace_min: 60, half_life_min: 60, suspect_below: 0.25, unknown_weight: 1 }
  branch:      { grace_min: 60, half_life_min: 60, suspect_below: 0.25, unknown_weight: 1 }
  draft-pr:    { grace_min: 60, half_life_min: 60, suspect_below: 0.25, unknown_weight: 1 }
  cell-lease:  { grace_min: 45, half_life_min: 45, suspect_below: 0.25, unknown_weight: 1, expire_min: 45 }
  raised-hand: { grace_min: 60, half_life_min: 60, suspect_below: 0.25, unknown_weight: 1, expire_min: 480 }
`);
const MINUTE_MS = 60_000;
const MAIN = 'refs/heads/main';
type Kind = 'worktree' | 'branch' | 'draft-pr' | 'cell-lease' | 'raised-hand';
/** The kind whose E pin's evidence cannot be read (r1 · r2), per seed. */
const MISS_KIND: Readonly<Record<number, Kind>> = { 1: 'cell-lease', 2: 'draft-pr', 3: 'raised-hand', 4: 'worktree', 5: 'branch' };
/** The kind whose PF pin's preservation write fails (r1 · r2), per seed. */
const PF_KIND = (seed: number): Kind => (seed % 2 === 1 ? 'worktree' : 'branch');

// ── the oracle (hand-written · rule 11) ──────────────────────────────────────────────────────────────────────────────

export interface TargetRow {
  readonly target: string; readonly kind: Kind;
  /** the sweep's state at t1 */
  readonly sweep: string;
  /** executor outcome per round ('-' = not sent to the executor) */
  readonly r1: string; readonly crash: string; readonly r2: string; readonly r3: string;
  /** the holder still stands after r2 · after r3 */
  readonly standsR2: boolean; readonly standsEnd: boolean;
  /** preservation artifacts at the end: archive ref · unpushed bundle · uncommitted patch */
  readonly archive: boolean; readonly bundle: boolean; readonly patch: boolean;
  /** what was on disk when the destructive door ran ('-' = the door never ran on a git kind) */
  readonly atDoor: string;
  /** the last kept reason (a kept-* outcome) · '' */
  readonly why: string;
}
type Want = Omit<TargetRow, 'target' | 'kind' | 'why'>;
const keepWant = (sweep: string): Want => ({ sweep, r1: '-', crash: '-', r2: '-', r3: '-', standsR2: true, standsEnd: true, archive: false, bundle: false, patch: false, atDoor: '-' });
const recovered: Want = { sweep: 'suspect', r1: 'recovered', crash: '-', r2: '-', r3: '-', standsR2: true, standsEnd: true, archive: false, bundle: false, patch: false, atDoor: '-' };
const nonDestructiveE: Want = { sweep: 'suspect', r1: 'disposed', crash: '-', r2: '-', r3: '-', standsR2: false, standsEnd: false, archive: false, bundle: false, patch: false, atDoor: '-' };
const ORACLE: Readonly<Record<string, Want>> = {
  'worktree/E': { sweep: 'suspect', r1: 'proposed', crash: '-', r2: 'disposed', r3: '-', standsR2: false, standsEnd: false, archive: true, bundle: true, patch: true, atDoor: 'archive+bundle+patch' },
  'worktree/A': keepWant('live'),
  'worktree/R': recovered,
  'worktree/C': { sweep: 'suspect', r1: 'proposed', crash: 'crashed', r2: 'disposed', r3: '-', standsR2: false, standsEnd: false, archive: true, bundle: true, patch: true, atDoor: 'archive+bundle+patch' },
  'worktree/CR': { sweep: 'suspect', r1: 'proposed', crash: 'crashed', r2: 'recovered', r3: '-', standsR2: true, standsEnd: true, archive: true, bundle: true, patch: true, atDoor: '-' },
  'worktree/PF': { sweep: 'suspect', r1: 'kept-archive-failed', crash: '-', r2: 'kept-archive-failed', r3: 'disposed', standsR2: true, standsEnd: false, archive: true, bundle: true, patch: true, atDoor: 'archive+bundle+patch' },
  'branch/E': { sweep: 'suspect', r1: 'proposed', crash: '-', r2: 'disposed', r3: '-', standsR2: false, standsEnd: false, archive: true, bundle: true, patch: false, atDoor: 'archive+bundle' },
  'branch/A': keepWant('live'),
  'branch/R': recovered,
  'branch/PF': { sweep: 'suspect', r1: 'kept-archive-failed', crash: '-', r2: 'kept-archive-failed', r3: 'disposed', standsR2: true, standsEnd: false, archive: true, bundle: true, patch: false, atDoor: 'archive+bundle' },
  'draft-pr/E': { sweep: 'suspect', r1: 'proposed', crash: '-', r2: 'disposed', r3: '-', standsR2: false, standsEnd: false, archive: false, bundle: false, patch: false, atDoor: '-' },
  'draft-pr/A': keepWant('live'),
  'draft-pr/R': recovered,
  'cell-lease/E': nonDestructiveE,
  'cell-lease/A': keepWant('live'),
  'cell-lease/R': recovered,
  'raised-hand/E': nonDestructiveE,
  'raised-hand/A': keepWant('live'),
  'raised-hand/R': recovered,
  'raised-hand/U': keepWant('unknown'),
};
/** The E pin of the seed's MISS kind: kept (read fault) in r1 and r2, disposed in the repair round. */
const MISS_WANT: Readonly<Record<Kind, Pick<Want, 'r1' | 'r2' | 'r3' | 'standsR2' | 'standsEnd'>>> = {
  'worktree': { r1: 'kept-read-failed', r2: 'kept-read-failed', r3: 'disposed', standsR2: true, standsEnd: false },
  'branch': { r1: 'kept-read-failed', r2: 'kept-read-failed', r3: 'disposed', standsR2: true, standsEnd: false },
  'draft-pr': { r1: 'kept-read-failed', r2: 'kept-read-failed', r3: 'disposed', standsR2: true, standsEnd: false },
  'cell-lease': { r1: 'kept-read-failed', r2: 'kept-read-failed', r3: 'disposed', standsR2: true, standsEnd: false },
  'raised-hand': { r1: 'kept-read-failed', r2: 'kept-read-failed', r3: 'disposed', standsR2: true, standsEnd: false },
};
const WHY_READ = 'evidence unreadable: sim: evidence ledger unreadable (injected)';
const WHY_PF = 'archive failed — original kept: bundle create: fatal: sim: cannot write bundle (injected)';

/** The oracle rows of one seed (literal table ⊕ the seed's two overrides). */
export function expectedRows(seed: number): Record<string, Want & { why: string }> {
  const out: Record<string, Want & { why: string }> = {};
  for (const [target, want] of Object.entries(ORACLE)) {
    const kind = target.split('/')[0] as Kind; const role = target.split('/')[1];
    if (role === 'PF' && PF_KIND(seed) !== kind) continue;
    if (role === 'E' && MISS_KIND[seed] === kind) { out[target] = { ...want, ...MISS_WANT[kind], why: '' }; continue; }
    out[target] = { ...want, why: '' };
  }
  return out;
}

// ── the universe ─────────────────────────────────────────────────────────────────────────────────────────────────────

interface Faults { readFail: Set<string>; bundleFail: Set<string>; crash: Set<string> }
type Entry = { readonly target: string; readonly kind: Kind; readonly port: DisposePort<unknown, ExecPlan>; readonly item: unknown };
const P = <T, Q extends ExecPlan>(port: DisposePort<T, Q>): DisposePort<unknown, ExecPlan> => port as unknown as DisposePort<unknown, ExecPlan>;

function universe(root: string, seed: number) {
  const t0 = Math.floor(Date.now() / 1000) * 1000; // the sim clock starts at the wall clock: git file mtimes are real
  const t1 = t0 + (600 + 60 * seed) * MINUTE_MS;   // every E pin is idle 600 + 60·seed min at the sweep
  const activeAt = t1 - seed * MINUTE_MS;           // every A pin was seen seed min before the sweep
  const repo = join(root, 'repo'); const wts = join(root, 'wts'); const preserveDir = join(root, 'preserved');
  mkdirSync(repo, { recursive: true }); mkdirSync(wts, { recursive: true });
  const dated = (ms: number): Record<string, string> => { const d = `${Math.floor(ms / 1000)} +0000`; return { GIT_AUTHOR_DATE: d, GIT_COMMITTER_DATE: d, GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@example.invalid', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@example.invalid' }; };
  const sh = (cwd: string, args: string[], at = t0 - 10 * MINUTE_MS): string => {
    const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: { ...process.env, ...dated(at) } });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return String(r.stdout).trim();
  };
  const commit = (cwd: string, file: string, body: string, at = t0 - 10 * MINUTE_MS): void => { writeFileSync(join(cwd, file), body); sh(cwd, ['add', '-A'], at); sh(cwd, ['commit', '-qm', file], at); };
  sh(repo, ['init', '-q', '-b', 'main']); sh(repo, ['config', 'core.hooksPath', '/dev/null']); commit(repo, 'README', 'main\n');
  const pfKind = PF_KIND(seed);
  const branches = ['e', 'a', 'r', ...(pfKind === 'branch' ? ['pf'] : [])];
  for (const b of branches) {
    sh(repo, ['checkout', '-qb', `br-${b}`, 'main']);
    commit(repo, `${b}.txt`, `${b} 1\n`, b === 'a' ? activeAt : t0 - 10 * MINUTE_MS);
    if (b === 'e') commit(repo, `${b}.txt`, `${b} 2\n`);
  }
  sh(repo, ['checkout', '-q', 'main']);
  const wtRoles = ['e', 'a', 'r', 'c', 'cr', ...(pfKind === 'worktree' ? ['pf'] : [])];
  const wtPath = (r: string): string => join(wts, `wt-${r}`);
  for (const r of wtRoles) {
    const p = wtPath(r);
    sh(repo, ['worktree', 'add', '-q', '-b', `wt-${r}`, p, 'main']);
    if (r === 'a') continue;
    commit(p, `${r}.txt`, 'committed\n');
    writeFileSync(join(p, `${r}.txt`), 'edited, not committed\n'); writeFileSync(join(p, 'untracked.txt'), `only in wt-${r}\n`);
  }
  const faults: Faults = { readFail: new Set(), bundleFail: new Set(), crash: new Set() };
  const base = realGit(join(repo, '.git'));
  /** The world's git with fault injection: a bundle write naming a faulted target fails like a full disk would. */
  const git: GitRunner = (args, opts) => {
    if (args[0] === 'bundle' && args[1] === 'create' && [...faults.bundleFail].some((f) => args.some((a) => a.includes(f))))
      return { ok: false, out: '', err: 'fatal: sim: cannot write bundle (injected)' };
    return base(args, opts);
  };
  const tabs = new Map<string, number>(wtRoles.map((r) => [wtPath(r), r === 'a' ? activeAt : t0]));
  const ownerOf = (p: string): WorktreeOwnerFacts => ({ owner: 'SIM-H-ESD', ownerTabAtMs: tabs.get(p) ?? null, openPrUpdatedMs: null, released: false });
  const prOf = (): PrFacts => ({ openPrUpdatedMs: null, prClosed: false });

  // in-memory holders
  const doors: string[] = [];
  const board = <T>(spec: PinSpec<T>, list: T[]): Map<string, T> => new Map(list.map((t) => [spec.id(t), t]));
  const drafts = board(draftPrSpec, ['e', 'a', 'r'].map((r, i) => ({ number: 10 * seed + i, updatedMs: r === 'a' ? activeAt : t0, headCommitMs: t0, claimActivityMs: null, merged: false, closed: false, ready: false } satisfies DraftPrFacts)));
  const leases = board(cellLeaseSpec, ['e', 'a', 'r'].map((r) => ({ cell: `ESD-${r.toUpperCase()}`, seat: 'SIM-H-ESD', claimMs: t0, cellChangeMs: null, activityMs: r === 'a' ? activeAt : null, prUpdatedMs: null, closed: false } satisfies CellLeaseFacts)));
  const hands = board(raisedHandSpec, ['e', 'a', 'r', 'u'].map((r) => ({ id: `h-${r}`, seat: 'SIM-H-ESD', to: 'SIM-TC', raisedMs: r === 'u' ? null : t0, askerActivityMs: r === 'a' ? activeAt : null, answered: false, withdrawn: false } satisfies RaisedHandFacts)));
  const roleOf = new Map<string, string>([
    ...['e', 'a', 'r'].map((r, i) => [draftPrSpec.id(drafts.get(`draft-pr:#${10 * seed + i}`)!), `draft-pr/${r.toUpperCase()}`] as [string, string]),
    ...['e', 'a', 'r'].map((r) => [`cell-lease:ESD-${r.toUpperCase()}`, `cell-lease/${r.toUpperCase()}`] as [string, string]),
    ...['e', 'a', 'r', 'u'].map((r) => [`raised-hand:h-${r}`, `raised-hand/${r.toUpperCase()}`] as [string, string]),
    ...wtRoles.map((r) => [`worktree:${wtPath(r)}`, `worktree/${r.toUpperCase()}`] as [string, string]),
    ...branches.map((b) => [`branch:br-${b}`, `branch/${b.toUpperCase()}`] as [string, string]),
  ]);
  const targetOf = (id: string): string => roleOf.get(id) ?? id;

  // the resume races: the owner comes back between the sweep and the fence (inside the executor's re-read)
  const races = new Map<string, () => void>([
    ['worktree/R', () => tabs.set(wtPath('r'), t1)],
    ['branch/R', () => {
      const oid = sh(repo, ['rev-parse', 'refs/heads/br-r']);
      const next = sh(repo, ['commit-tree', `${oid}^{tree}`, '-p', oid, '-m', 'resumed'], t1 - MINUTE_MS);
      sh(repo, ['update-ref', 'refs/heads/br-r', next, oid]);
    }],
    ['draft-pr/R', () => { const id = `draft-pr:#${10 * seed + 2}`; drafts.set(id, { ...drafts.get(id)!, claimActivityMs: t1 }); }],
    ['cell-lease/R', () => leases.set('cell-lease:ESD-R', { ...leases.get('cell-lease:ESD-R')!, activityMs: t1 })],
    ['raised-hand/R', () => hands.set('raised-hand:h-r', { ...hands.get('raised-hand:h-r')!, askerActivityMs: t1 })],
  ]);
  const raced = new Set<string>();
  const atDoor = new Map<string, string>();

  /** Every port: fault injection (read fault · race · crash) around the kit's own port. */
  function wrap<T, Q extends ExecPlan>(port: DisposePort<T, Q>, git_: boolean): DisposePort<unknown, ExecPlan> {
    const out: DisposePort<T, Q> = {
      ...port,
      recheck: (t) => {
        const target = targetOf(port.spec.id(t));
        if (faults.readFail.has(target)) throw new Error('sim: evidence ledger unreadable (injected)');
        const race = races.get(target);
        if (race && !raced.has(target)) { raced.add(target); race(); }
        return port.recheck(t);
      },
      dispose: (t, p, archived) => {
        const target = targetOf(port.spec.id(t));
        if (faults.crash.has(target)) throw new SimCrash(`${target} removal`); // the process dies on its way into the door
        if (git_ && archived) {
          const f = preservedFilesOf(preserveDir, archived);
          atDoor.set(target, ['archive', ...(existsSync(f.bundle) ? ['bundle'] : []), ...(existsSync(f.patch) ? ['patch'] : [])].join('+'));
        }
        return port.dispose(t, p, archived);
      },
    };
    return P(out);
  }
  const memPort = <T>(spec: PinSpec<T>, items: Map<string, T>, plan: (t: T, v: PinVerdict) => ExecPlan & { door: string }, end: (t: T) => T): DisposePort<T, ExecPlan & { door: string }> => ({
    spec,
    recheck: (t) => { const now = items.get(spec.id(t)); if (!now) throw new Error('gone'); return now; },
    plan,
    dispose: (t, p) => { doors.push(`${p.door}:${targetOf(spec.id(t))}`); items.set(spec.id(t), end(t)); return { door: p.door }; },
  });
  const ports = {
    'worktree': wrap(preservingPort(git, worktreePort(git, ownerOf), { dir: preserveDir, base: MAIN, patchBase: (w: GitWorktreeFacts) => (w.dirty ? w.head : null) }), true),
    'branch': wrap(preservingPort(git, refPort(git, MAIN, prOf), { dir: preserveDir, base: MAIN }), true),
    'draft-pr': wrap(memPort(draftPrSpec, drafts, planDraftPr, (p) => ({ ...p, closed: true })), false),
    'cell-lease': wrap(memPort(cellLeaseSpec, leases, planCellLease, (l) => ({ ...l, closed: true })), false),
    'raised-hand': wrap(memPort(raisedHandSpec, hands, planRaisedHand, (h) => ({ ...h, withdrawn: true })), false),
  } satisfies Record<Kind, DisposePort<unknown, ExecPlan>>;

  /** Every pin of the world, read fresh (removed worktrees / deleted refs are gone from it). */
  const world = (): Entry[] => {
    const e: Entry[] = [];
    for (const r of wtRoles) if (existsSync(wtPath(r))) e.push({ target: `worktree/${r.toUpperCase()}`, kind: 'worktree', port: ports.worktree, item: readWorktreeFacts(git, wtPath(r), ownerOf(wtPath(r))) });
    for (const b of branches) if (git(['rev-parse', '--verify', '--quiet', `refs/heads/br-${b}`]).ok) e.push({ target: `branch/${b.toUpperCase()}`, kind: 'branch', port: ports.branch, item: readRefFacts(git, `refs/heads/br-${b}`, MAIN, prOf()) });
    for (const d of drafts.values()) e.push({ target: targetOf(draftPrSpec.id(d)), kind: 'draft-pr', port: ports['draft-pr'], item: d });
    for (const l of leases.values()) e.push({ target: targetOf(cellLeaseSpec.id(l)), kind: 'cell-lease', port: ports['cell-lease'], item: l });
    for (const h of hands.values()) e.push({ target: targetOf(raisedHandSpec.id(h)), kind: 'raised-hand', port: ports['raised-hand'], item: h });
    return e;
  };
  /** Which targets still stand (exist and are not ended) — one fresh read of the world. */
  const standing = (): Set<string> => new Set(world().filter((x) => judgePin(x.item, x.port.spec, POLICY, t1).state !== 'ended').map((x) => x.target));
  const archiveOf = (target: string): string | null => {
    const kind = target.split('/')[0]; const role = target.split('/')[1]!.toLowerCase();
    if (kind === 'branch') return `refs/pin-archive/heads/br-${role}`;
    if (kind === 'worktree') return `refs/pin-archive/worktree/${wtPath(role).replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+/, '').slice(-120)}`;
    return null;
  };
  const refExists = (ref: string): boolean => git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).ok;
  return { t1, preserveDir, faults, world, standing, archiveOf, refExists, doors, atDoor, tabs, wtPath, targetOf };
}

// ── the graph (engine graph) ─────────────────────────────────────────────────────────────────────────────────────────

// Graph and node ids passed as identifiers, not object-literal properties (PLUGIN-ONLY-RATCHET identity-field rule).
const gNode = (id: string, rest: Record<string, unknown>) => ({ node_id: id, ...rest });
const gDoc = (id: string, rest: Record<string, unknown>) => ({ graph_id: id, ...rest });
const PIN_GRAPH = 'pin-end-state';
const graphYaml = (): string => stringifyYaml(gDoc(PIN_GRAPH, {
  version: 1, entry_node: 'judge', terminal_nodes: ['done', 'failed'],
  nodes: [
    gNode('judge', { kind: 'agent', recipe: 'handler:judge', max_visits: 1 }),
    gNode('execute', { kind: 'agent', recipe: 'handler:execute', max_visits: 1 }),
    gNode('disposed', { kind: 'agent', recipe: 'handler:mark', max_visits: 1 }),
    gNode('kept', { kind: 'agent', recipe: 'handler:mark', max_visits: 1 }),
    gNode('skipped', { kind: 'agent', recipe: 'handler:mark', max_visits: 1 }),
    gNode('done', { kind: 'gate', recipe: 'none', max_visits: 1 }),
    gNode('failed', { kind: 'gate', recipe: 'none', max_visits: 1 }),
  ],
  edges: [
    { from: 'judge', on: 'outcome', map: { dispose: 'execute', keep: 'skipped' } },
    { from: 'execute', on: 'outcome', map: { disposed: 'disposed', kept: 'kept', crashed: 'failed' } },
    { from: 'disposed', to: 'done' },
    { from: 'kept', to: 'done' },
    { from: 'skipped', to: 'done' },
  ],
}));
/** The walk each executor answer must take on the graph (literal). */
const WALK: Readonly<Record<'skipped' | 'disposed' | 'kept' | 'crashed', { status: string; path: readonly string[] }>> = {
  skipped: { status: 'done', path: ['judge', 'skipped', 'done'] },
  disposed: { status: 'done', path: ['judge', 'execute', 'disposed', 'done'] },
  kept: { status: 'done', path: ['judge', 'execute', 'kept', 'done'] },
  crashed: { status: 'failed', path: ['judge', 'execute', 'failed'] },
};

type Step = { readonly outcome: string; readonly why: string; readonly archived: string | null };
interface StepCtx { readonly fence: DisposeFence; readonly journal: ReturnType<typeof fileJournal>; readonly approve: boolean; readonly restart: ReadonlySet<string> }

/** Whether this pin goes to the executor: the sweep judged it disposable, or the journal holds it mid-way (the restart list —
 *  a restart re-runs the executor, whose fresh re-read decides, whatever the sweep says now). */
const sendsToExecutor = (x: Entry, now: number, ctx: StepCtx): boolean => needsDispose(judgePin(x.item, x.port.spec, POLICY, now), x.port) || ctx.restart.has(x.port.spec.id(x.item));

/** One pin through the executor (the caller already decided to send it). */
function execute(x: Entry, now: number, ctx: StepCtx): Step {
  try {
    const r: DisposeResult = disposePin(x.item, x.port, { rule: ruleOf(POLICY, x.kind), nowMs: now, fence: ctx.fence, journal: ctx.journal, approve: () => ctx.approve });
    return { outcome: r.outcome, why: r.why, archived: r.archived };
  } catch (e) {
    if (e instanceof SimCrash) return { outcome: 'crashed', why: e.message, archived: null };
    throw e;
  }
}
/** engine legacy: judge → executor, called directly. `null` = not sent to the executor. */
const stepOnce = (x: Entry, now: number, ctx: StepCtx): Step | null => (sendsToExecutor(x, now, ctx) ? execute(x, now, ctx) : null);

/** engine graph: the same two steps as nodes of a real graph run; the walk must match the executor's answer. */
async function stepGraph(x: Entry, now: number, ctx: StepCtx, root: string, graphPath: string): Promise<Step | null> {
  let step: Step | null = null;
  const handlers: InProcessHandlerRegistry = {
    judge: () => ({ ok: true, outcome: sendsToExecutor(x, now, ctx) ? 'dispose' : 'keep' }),
    execute: () => {
      step = execute(x, now, ctx);
      return { ok: true, outcome: step.outcome === 'disposed' ? 'disposed' : step.outcome === 'crashed' ? 'crashed' : 'kept', evidence: { outcome: step.outcome } };
    },
    mark: () => ({ ok: true, outcome: 'ok' }),
  };
  const run = await runGraph(graphPath, { input: {}, quiet: true, deps: { root, inProcessHandlers: handlers } });
  const s = step as Step | null;
  const want = WALK[s === null ? 'skipped' : s.outcome === 'disposed' ? 'disposed' : s.outcome === 'crashed' ? 'crashed' : 'kept'];
  if (run.status !== want.status || JSON.stringify(run.path) !== JSON.stringify(want.path)) throw new Error(`graph walk ${x.target}: ${run.status} ${JSON.stringify(run.path)} ≠ ${JSON.stringify(want)}`);
  return s;
}

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });

/** Run one seed on one engine; returns the per-target rows ⊕ the checks the oracle cannot express as a row. */
export async function runEndStateDevice(ctx: Pick<SimWorldScenarioContext, 'seed' | 'engine' | 'universeRoot'>): Promise<{ rows: TargetRow[]; journal: { unfinishedAfterCrash: string[][]; crashArchiveReused: boolean }; kpi: { before: { suspect: number; unknown: number }; after: { suspect: number; unknown: number } }; doors: string[] }> {
  const root = join(ctx.universeRoot, `esd-${ctx.engine}-${ctx.seed}`);
  mkdirSync(root, { recursive: true });
  const u = universe(root, ctx.seed);
  const graphRoot = join(root, 'graph'); mkdirSync(graphRoot, { recursive: true });
  writeFileSync(join(graphRoot, 'recipes.yaml'), '{}\n');
  const graphPath = join(graphRoot, 'pin-end-state.yaml'); writeFileSync(graphPath, graphYaml());
  const journal = fileJournal(join(root, 'journal.jsonl'));
  const fenceRoot = join(root, 'fence');
  const live = dirFence(fenceRoot);
  const step = (x: Entry, c: StepCtx): Promise<Step | null> | Step | null =>
    ctx.engine === 'graph' ? stepGraph(x, u.t1, c, graphRoot, graphPath) : stepOnce(x, u.t1, c);

  const rec = new Map<string, { sweep: string; r1: string; crash: string; r2: string; r3: string; standsR2: boolean; why: string; archived: string | null }>();
  const census = u.world().map((x) => ({ x, v: judgePin(x.item, x.port.spec, POLICY, u.t1) }));
  for (const { x, v } of census) rec.set(x.target, { sweep: v.state, r1: '-', crash: '-', r2: '-', r3: '-', standsR2: true, why: '', archived: null });
  const before = unevidencedPins(census.map((c) => c.v));
  const round = async (label: 'r1' | 'crash' | 'r2' | 'r3', c: { fence: DisposeFence; approve: boolean; only?: (t: string) => boolean }): Promise<void> => {
    const restart = new Set(unfinished(journal).map((r) => r.id));
    for (const x of u.world()) {
      if (c.only && !c.only(x.target)) continue;
      const s = await step(x, { ...c, journal, restart });
      if (!s) continue;
      const r = rec.get(x.target)!;
      r[label] = s.outcome;
      if (s.outcome.startsWith('kept-')) r.why = s.why;
      if (s.archived) r.archived = s.archived;
    }
  };

  // faults of this seed
  u.faults.readFail.add(`${MISS_KIND[ctx.seed]}/E`);
  u.faults.bundleFail.add(PF_KIND(ctx.seed) === 'worktree' ? 'wt-pf' : 'br-pf');
  // r1 — nobody approved: non-destructive doors run · destructive pins are preserved and only proposed · races recover
  await round('r1', { fence: live, approve: false });
  // crash — «process 1» (a dead pid on this host) dies between archive and removal of C and CR: fence held, journal mid-way
  const deadPid = spawnSync('true').pid ?? 0;
  const dead = dirFence(fenceRoot, { pid: deadPid, host: hostname(), at: new Date(u.t1).toISOString() });
  u.faults.crash.add('worktree/C'); u.faults.crash.add('worktree/CR');
  await round('crash', { fence: dead, approve: true, only: (t) => t === 'worktree/C' || t === 'worktree/CR' });
  u.faults.crash.clear();
  const unfinishedAfterCrash = unfinished(journal).map((r) => [u.targetOf(r.id), r.step]);
  const crashArchive = rec.get('worktree/C')!.archived;
  // CR's owner comes back before the restart
  u.tabs.set(u.wtPath('cr'), u.t1);
  // r2 — «process 2» (this pid) · approval given · faults still on
  await round('r2', { fence: live, approve: true });
  const standsR2 = u.standing();
  for (const [target, r] of rec) r.standsR2 = standsR2.has(target);
  const crashArchiveReused = crashArchive !== null && rec.get('worktree/C')!.archived === crashArchive && !crashArchive.includes('@');
  // r3 — repair: the read fault and the write fault are cleared
  u.faults.readFail.clear(); u.faults.bundleFail.clear();
  await round('r3', { fence: live, approve: true });
  const after = unevidencedPins(u.world().map((x) => judgePin(x.item, x.port.spec, POLICY, u.t1)));

  const standsEnd = u.standing();
  const rows: TargetRow[] = [...rec.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([target, r]) => {
    const kind = target.split('/')[0] as Kind;
    const arch = u.archiveOf(target);
    const archived = arch !== null && u.refExists(arch);
    const files = arch ? preservedFilesOf(u.preserveDir, arch) : null;
    return {
      target, kind, sweep: r.sweep, r1: r.r1, crash: r.crash, r2: r.r2, r3: r.r3, standsR2: r.standsR2, standsEnd: standsEnd.has(target),
      archive: archived, bundle: files !== null && existsSync(files.bundle), patch: files !== null && existsSync(files.patch),
      atDoor: u.atDoor.get(target) ?? '-', why: r.why,
    };
  });
  return { rows, journal: { unfinishedAfterCrash, crashArchiveReused }, kpi: { before, after }, doors: [...u.doors].sort() };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'END-STATE-DEVICE',
  title: 'every holding marker (worktree · branch · draft PR · cell lease · raised hand): evidence → decay → expiry → preserve-then-dispose; active kept · resume race refused · faults keep the original with a reason (both engines)',
  async run(ctx) {
    const seed = ctx.seed;
    if (!MISS_KIND[seed]) return fail('seed-out-of-range', `END-STATE-DEVICE covers seeds 1–5 (got ${seed})`);
    const got = await runEndStateDevice(ctx);
    ctx.recorder.event('end-state-device:targets', { engine: ctx.engine, seed, rows: got.rows, journal: got.journal, kpi: got.kpi, doors: got.doors });
    const want = expectedRows(seed);
    const byTarget = new Map(got.rows.map((r) => [r.target, r]));
    if (JSON.stringify([...byTarget.keys()].sort()) !== JSON.stringify(Object.keys(want).sort())) return fail('target-set', { got: [...byTarget.keys()], want: Object.keys(want) });
    for (const [target, w] of Object.entries(want)) {
      const r = byTarget.get(target)!;
      const { why: _gotWhy, target: _t, kind: _k, ...gotCore } = r;
      const { why: _wantWhy, ...wantCore } = w;
      if (JSON.stringify(gotCore) !== JSON.stringify(wantCore)) return fail('target-outcome', { seed, engine: ctx.engine, target, got: gotCore, want: wantCore });
    }
    // failure reasons: the miss kind's E pin and the PF pin name why they were kept (the repair round cleared the outcome, not the reason)
    const missWhy = byTarget.get(`${MISS_KIND[seed]}/E`)!.why;
    const pfWhy = byTarget.get(`${PF_KIND(seed)}/PF`)!.why;
    if (missWhy !== WHY_READ || pfWhy !== WHY_PF) return fail('kept-reason', { missWhy, pfWhy });
    if (JSON.stringify(got.journal.unfinishedAfterCrash) !== JSON.stringify([['worktree/C', 'disposing'], ['worktree/CR', 'disposing']])) return fail('journal-after-crash', got.journal.unfinishedAfterCrash);
    if (!got.journal.crashArchiveReused) return fail('crash-archive-not-reused', got.journal);
    if (JSON.stringify(got.kpi) !== JSON.stringify({ before: { suspect: 13, unknown: 1 }, after: { suspect: 0, unknown: 1 } })) return fail('kpi', got.kpi);
    const wantDoors = [
      'hand-close:raised-hand/E', 'lease-return:cell-lease/E', 'pr-triage:draft-pr/E',
    ].sort();
    if (JSON.stringify(got.doors) !== JSON.stringify(wantDoors)) return fail('doors', got.doors);
    return { ok: true };
  },
}];
