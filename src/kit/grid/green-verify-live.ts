// GREEN-VERIFY at HQ: the board, the sealed store, and doors that are processes of their own, so they outlive a round and an install. A proving door makes the
// asks at HQ, sends them to one server and brings its answers back; that server gets no secret and no login and writes nothing. A reading stays at HQ.
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { redactSecretText } from '../../debug/secret-redaction.js';
import { gitAt } from '../../git-fs/smart-run.js';
import { elanousInvocation } from '../../instance/spawn-elanous.js';
import { addItem, listChecklist } from '../../release-loop/checklist.js';
import { evidencePrRefs } from '../../release-loop/green-triage.js';
import { startedHere } from '../../version/node-script.js';
import { asksForRun, contractHash, promiseScenes, readProofRecords, speakingProofs, type CellProof } from '../cell-proof/index.js';
import { recordCellProofs, type DoorAnswer } from '../cell-proof/door.js';
import { askAgain, breakProposalCurrent, proveAsk, takenBackNow } from '../cell-proof/prove.js';
import { readPrepareBook } from './green-prepare.js';
import type { Loan } from '../cell-proof/unmeasured.js';
import type { GoalContract } from '../goal-contract/index.js';
import { execOnHost } from '../host-exec/index.js';
import { checkoutScript, loadReadinessPolicy } from '../host-readiness/index.js';
import { bindPlannedScenes } from '../requirement-judge/contract-evidence.js';
import { sceneModule } from '../requirement-judge/sim-evidence-scenes.js';
import { proofView, stateMark, type ProofView } from './green-needs.js';
import type { BoardCell } from './green-state-live.js';
import { cellReviewArgs } from './cell-reviews.js';
import { AWAY, type VerifyCell, type VerifyPorts } from './green-verify.js';

const SCRIPT = 'src/kit/grid/green-verify-live.ts', MARGIN = 60_000;   // not-policy: the door ends before the round gives it up
export interface Ask { readonly kind: 'prove' | 'read' | 'review'; readonly host: string; readonly cells: readonly string[]; readonly version: string; readonly repo: string; readonly stampRoot: string; readonly root?: string; readonly limitMs: number }
interface Said { readonly lines: readonly unknown[]; readonly cut?: string }
const put = (path: string, value: unknown): void => { writeFileSync(`${path}.${process.pid}.tmp`, JSON.stringify(value)); renameSync(`${path}.${process.pid}.tmp`, path); };
const get = <T>(path: string): T | null => { try { return JSON.parse(readFileSync(path, 'utf8')) as T; } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw e; } };

/** Yellow cells whose scenes stand on main, with what the sealed store says about each. Before them the cells that were signed without a new run and were not
 *  measured since, the oldest first. */
/** The newest landing of each pull request, as `eln sim prove-ask` finds it: the subject ends with (#n), or it is the merge of #n. `log` = `%H %P %s` of main. */
function landingLines(log: string): ReadonlyMap<number, string> {
  const landed = new Map<number, string>();
  for (const line of log.split('\n')) { const pr = Number(/\(#(\d+)\)\s*$/u.exec(line)?.[1] ?? / Merge pull request #(\d+)\b/u.exec(line)?.[1]); if (pr && !landed.has(pr)) landed.set(pr, line); }
  return landed;
}

const sceneFileOf = (ref: string): string | null => { const [world, scene] = ref.split('/'); return sceneModule(world, scene ?? ''); };

export function verifyCells(o: { /** where a scene stands (absent = the packs) */ readonly sceneFile?: (ref: string) => string | null;  readonly board: readonly BoardCell[]; readonly repo: string; readonly main: string; readonly stampRoot: string; readonly organ: (cell: string) => string; readonly loans: readonly (Pick<Loan, 'cell' | 'at' | 'main'> & { readonly kind?: string })[]; readonly proposals?: Readonly<Record<string, { readonly promise: string; readonly main: string; readonly breaks: readonly unknown[]; readonly mainText?: Readonly<Record<string, string>>; readonly why?: string }>>;
  /** the look of this round, when somebody made it already · the cells that need nothing else before it (absent = every one) */ readonly view?: ProofView; readonly ready?: ReadonlySet<string>;
  /** the holds that name a cell now, as one word: when a person takes a hold away, a held cell is a new question and is measured at once */ readonly holds?: (cell: string) => string;
  /** the last round the judge finished and its word about a cell ('' = not named) · undefined = no finished round is known */ readonly judge?: (cell: string) => { readonly at: number; readonly why: string } | undefined }): VerifyCell[] {
  const view = o.view ?? proofView(o), { scenes, round } = view, records = o.loans.length ? readProofRecords(o.stampRoot) : [];
  // A scene that measures nothing said so: asking again brings the same, and the judge takes the signature back when its time is over.
  const dull = (cell: string, since: string): boolean => { const p = records.filter((r): r is CellProof => r.kind === 'proof' && r.cell === cell).at(-1); return p?.outcome === 'scene-does-not-measure' && (p.at ?? '') > since; };
  const lent = [...o.loans].sort((a, b) => a.at < b.at ? -1 : 1).flatMap((l): VerifyCell[] => {
    const c = o.board.find(x => x.id === l.cell); if (c?.status !== 'green' || !c.contract || round.measured(l.cell, l.at, l.main, l.kind === 'behind') || dull(l.cell, l.at)) return [];
    return [{ cell: c.id, promise: contractHash(bindPlannedScenes(c.contract as GoalContract, c.id)), organ: o.organ(c.id), lent: true, state: { state: 'waits', next: 'prove', why: `signed ${l.at} ${l.kind === 'behind' ? 'by the receipt of its pull request' : 'without a new run'}` } }];
  });
  // What brings the most first: a cell nobody measured yet whose landing changed the product, then one that was proven and only moved on main, then one that could not be
  // measured, then the rest. 12-26: with the moved ones in front the doors proved 134 to 198 cells an hour and 7 to 10 of them for the first time.
  const rank = (c: VerifyCell): number => c.state.state === 'waits' ? c.state.why.startsWith('the scene proof could not be measured') ? 2 : 1 : asksForRun(c.state) && c.state.state === 'refused' ? 1 : c.organ ? 0 : 3;
  let landings: ReadonlyMap<number, string> | undefined;
  const yellow = o.board.filter(c => c.status === 'yellow' && c.contract).flatMap(c => {
    const { contract, prs, state } = view.of(c), wants = promiseScenes(contract); if (!wants.length || wants.some(s => !scenes.has(s))) return [];
    const proposal = o.proposals?.[c.id], hasBreak = !!proposal && proposal.promise === contractHash(contract) && breakProposalCurrent(o.repo, o.main, wants, proposal);
    if (!o.organ(c.id) && asksForRun(state) && !hasBreak) return [];
    // The same question on the same files has its answer: another scene, another change or a break comes first.
    const breaks = hasBreak ? proposal.breaks as CellProof['breaks'] : undefined;
    const answered = asksForRun(state) && round.answered(c.id, contract, () => { const taken = takenBackNow({ ...(c as Parameters<typeof proveAsk>[0]), ...(breaks ? { breaks } : {}) }, evidencePrRefs(c.evidence ?? ''), o.repo, o.main, o.sceneFile ?? sceneFileOf, pr => (landings ??= landingLines(gitAt(o.repo)(['log', '--first-parent', '--format=%H %P %s', o.main]).stdout)).get(pr)); return typeof taken === 'string' ? undefined : taken.landing; }, breaks);
    // Without a pull request there is no change to take back: such a cell would only fill a door.
    return !prs.length && asksForRun(state) ? [] : [{ cell: c.id, promise: contractHash(contract), organ: o.organ(c.id), state, mark: stateMark(prs, state), landings: `${prs.join(' ')}${o.holds ? ` holds ${o.holds(c.id)}` : ''}`, ...(o.judge?.(c.id) ? { judge: o.judge(c.id)! } : {}), ...(answered || o.ready && !o.ready.has(c.id) ? { first: true as const } : {}) }];
  });
  return [...lent, ...yellow.sort((a, b) => rank(a) - rank(b))];
}

/** The word of the judge about each cell in its last round, when that round came to its end. A round that was cut (partial) counts for nothing, and neither does a
 *  file nobody can read: then no cell is held (green-verify.ts). */
export function judgeWords(root: string): (cell: string) => { readonly at: number; readonly why: string } | undefined {
  const said = new Map<string, string>(); let at = NaN;
  try {
    const t = JSON.parse(readFileSync(join(root, 'loop-agents/judge-butler/last-tick.json'), 'utf8')) as { at?: string; partial?: boolean; notSigned?: { cell: string; why: string }[]; signRefused?: { cell: string; why: string }[] };
    if (t.partial !== true) { at = Date.parse(t.at ?? ''); for (const r of [...t.notSigned ?? [], ...t.signRefused ?? []]) said.set(r.cell, r.why); }
  } catch { at = NaN; }
  return cell => Number.isFinite(at) ? { at, why: said.get(cell) ?? '' } : undefined;
}

export function liveVerifyDoors(o: { readonly dir: string; readonly version: string; readonly repo: string; readonly stampRoot: string; readonly board: () => readonly BoardCell[] }): Pick<VerifyPorts, 'prove' | 'read' | 'said' | 'record'> & { readonly review: (id: string, cell: string, limitMs: number) => void } {
  mkdirSync(o.dir, { recursive: true });
  const at = (id: string, kind: string): string => join(o.dir, `${id}.${kind}.json`);
  const start = (id: string, ask: Pick<Ask, 'kind' | 'host' | 'cells' | 'limitMs'>): void => {
    put(at(id, 'ask'), { ...ask, version: o.version, repo: o.repo, stampRoot: o.stampRoot, root: join(o.dir, '../../..') } satisfies Ask);
    const run = elanousInvocation(['node-script', SCRIPT, at(id, 'ask'), at(id, 'answer')], { stateDir: o.stampRoot }), child = spawn(run.command, run.args, { detached: true, stdio: 'ignore', env: run.env });
    if (child.pid === undefined) throw new Error('the process did not start'); child.unref(); put(at(id, 'pid'), child.pid);
  };
  return {
    prove: (id, host, cells, limitMs) => start(id, { kind: 'prove', host, cells, limitMs }), read: (id, cell, limitMs) => start(id, { kind: 'read', host: '', cells: [cell], limitMs }), review: (id, cell, limitMs) => start(id, { kind: 'review', host: '', cells: [cell], limitMs }),
    said: id => {
      const got = get<Said>(at(id, 'answer')); if (got) return got;
      const pid = get<number>(at(id, 'pid')); if (pid === null) return { lines: [], cut: 'the door did not start' };
      try { process.kill(pid, 0); return 'runs'; } catch { return get<Said>(at(id, 'answer')) ?? { lines: [], cut: 'the door ended without an answer' }; }
    },
    record: lines => {
      const board = o.board();
      // The reading command may have stored its own reading: then it is there, and nothing is written twice.
      const own = lines.flatMap(l => { const r = l as { kind?: string; cell?: string; stored?: boolean; verdict?: string }; return r.kind !== 'proof' && r.stored === true ? [{ cell: String(r.cell), kind: 'reading', stored: true as const, outcome: String(r.verdict) }] : []; });
      // A proving door stores its answers itself, at its end (storedByDoor): the round only takes in what the store said.
      const door = storedByDoor(lines); if (door) return door;
      return own.length ? own : recordCellProofs(lines, { repo: o.repo, root: o.stampRoot, now: () => new Date(), cell: id => board.find(c => c.id === id) as never, register: input => { addItem(o.version, { ...input, origin: input.origin ?? { by: 'generator', generator: 'green-verify', purpose: 'work' } }); }, onBoard: id => o.board().some(c => c.id === id) });
    },
  };
}

/** One command of our own at HQ; the last line that is JSON is its answer. */
function ourOwn(args: readonly string[], a: Ask): { readonly line?: Record<string, unknown>; readonly why: string } {
  const run = elanousInvocation([...args], { stateDir: a.stampRoot }), r = spawnSync(run.command, run.args, { cwd: a.repo, env: run.env, encoding: 'utf8', timeout: a.limitMs - MARGIN, maxBuffer: 1 << 26 });
  const line = jsonLines(r.stdout ?? '').at(-1) ?? firstOfList(r.stdout ?? ''); return { ...(line ? { line } : {}), why: r.status === 0 ? 'it gave no answer' : redactSecretText(r.stderr || String(r.error ?? `rc ${r.status}`)).trim().split('\n').at(-1)!.slice(0, 200) };
}
/** `self review --json` says a list, with one entry for one cell. */
const firstOfList = (text: string): Record<string, unknown> | undefined => { const last = text.trim().split('\n').at(-1) ?? ''; if (!last.startsWith('[')) return undefined; try { return (JSON.parse(last) as Record<string, unknown>[])[0]; } catch { return undefined; } };
export const jsonLines = (text: string): Record<string, unknown>[] => text.split('\n').flatMap(l => { if (!l.startsWith('{')) return []; try { return [JSON.parse(l) as Record<string, unknown>]; } catch { return []; } });
/** What one server is told: one ask after the other, and a cell that fails holds no other. */
export const proveCommand = (asks: readonly unknown[]): string => `d=$(mktemp -d) || exit 1; trap 'rm -rf "$d"' EXIT; printf %s '${Buffer.from(asks.map(a => JSON.stringify(a)).join('\n') + '\n').toString('base64')}' | base64 -d > "$d/asks"; while IFS= read -r a; do printf '%s' "$a" > "$d/ask.json"; eln sim prove-cell --ask "$d/ask.json" --json </dev/null || true; done < "$d/asks"`;

/** What the store said to the answers a proving door stored itself · null = these lines were not stored by a door. */
export function storedByDoor(lines: readonly unknown[]): DoorAnswer[] | null {
  const said = lines.map(l => l as { kind?: string; cell?: string; outcome?: string; stored?: boolean; why?: string });
  if (!said.length || said.some(r => r.kind !== 'proof' || typeof r.stored !== 'boolean')) return null;
  return said.map((r): DoorAnswer => r.stored ? { cell: String(r.cell), kind: 'proof', stored: true, outcome: String(r.outcome) } : { cell: String(r.cell), kind: 'proof', stored: false, why: r.why || 'the store said nothing' });
}
/** What headquarters does for a proving door, beside the server: the asks of its cells, and the storing of the answers. A scene gives its own. */
export interface DoorHq {
  /** One look at the board, the store and the history of main for all cells of the door. `lines`: cells that cannot be asked, with the cause. */
  readonly asks: (a: Ask) => { readonly lines: readonly Record<string, unknown>[]; readonly asks: readonly Record<string, unknown>[]; readonly cut: string };
  /** Carry only missing ask commits to the checkout used by prove-cell. */
  readonly sync?: (a: Ask, asks: readonly Record<string, unknown>[], execute?: typeof execOnHost) => { readonly ok: true; readonly missing: number } | { readonly ok: false; readonly why: string };
  /** The one door into the sealed store, for the answers of this door. */
  readonly record: (a: Ask, lines: readonly unknown[]) => readonly DoorAnswer[];
}
const short = (e: unknown): string => redactSecretText(String(e instanceof Error ? e.message : e)).split('\n')[0]!.slice(0, 200); // not-policy: length of one cause

type MainSync = { readonly ok: true; readonly missing: number } | { readonly ok: false; readonly why: string };
const shellQuote = (s: string): string => `'${s.replaceAll("'", "'\\''")}'`;
const fullCommit = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{40}$/u.test(value);

/** Ask the server for its missing objects, then carry one verified bundle into a private ref.
 * The bundle is sent only after the short preflight says something is absent.  A failed
 * preflight or transfer is returned to the door as an operational cause; no proof command runs. */
export function syncMeasuredMain(a: Ask, asks: readonly Record<string, unknown>[], execute: typeof execOnHost = execOnHost): MainSync {
  const commits = [...new Set(asks.flatMap(ask => [ask.main, ask.commit, ask.parent, (ask.change as { commit?: unknown } | undefined)?.commit, (ask.change as { parent?: unknown } | undefined)?.parent].filter(fullCommit)))];
  if (!commits.length) return { ok: false, why: 'the asks name no full commits' };
  let paths: readonly string[];
  try { paths = loadReadinessPolicy().repoPaths; } catch (e) { return { ok: false, why: short(e) }; }
  const timeoutMs = Math.max(1, a.limitMs - MARGIN), deadline = Date.now() + timeoutMs;
  const remaining = (): number => Math.max(1, deadline - Date.now());
  const preflight = `${checkoutScript(paths)}; test -n "$R" || { echo 'NO_CHECKOUT'; exit 3; }; printf 'REPO:%s\\n' "$R"; for h in ${commits.map(shellQuote).join(' ')}; do git -C "$R" cat-file -e "$h^{commit}" 2>/dev/null || printf 'MISSING:%s\\n' "$h"; done; for ref in refs/remotes/origin/main refs/elanous/measured-main; do b=$(git -C "$R" rev-parse --verify "$ref^{commit}" 2>/dev/null || true); [ -n "$b" ] && printf 'BASE:%s:%s\\n' "$ref" "$b" || :; done`;
  let first: ReturnType<typeof execOnHost>;
  try { first = execute({ host: a.host, purpose: 'test-run', command: preflight, timeoutMs: remaining(), maxOutputBytes: 64 * 1024 }); }
  catch (e) { return { ok: false, why: short(e) }; }
  if (first.status !== 'ok' || first.stdoutTruncated) return { ok: false, why: `main preflight failed: ${first.status} ${short(first.stderr)}`.trim() };
  const repo = first.stdout.split('\n').find(line => line.startsWith('REPO:'))?.slice('REPO:'.length) ?? '';
  const missing = first.stdout.split('\n').filter(line => line.startsWith('MISSING:')).map(line => line.slice('MISSING:'.length));
  const serverBases = first.stdout.split('\n').filter(line => line.startsWith('BASE:')).flatMap(line => {
    const [, ref, commit] = line.split(':'); return ref && fullCommit(commit) ? [{ ref, commit }] : [];
  });
  if (!repo || !/^\/[A-Za-z0-9._/@:+-]+$/u.test(repo) || repo.includes('..')) return { ok: false, why: 'the server gave no safe measuring checkout' };
  if (!missing.length) return { ok: true, missing: 0 };
  const main = String(asks.find(ask => fullCommit(ask.main))?.main ?? '');
  if (!fullCommit(main)) return { ok: false, why: 'the asks have no main commit' };
  const scratch = mkdtempSync(join(tmpdir(), 'green-measured-main-'));
  const bundle = join(scratch, 'main.bundle');
  try {
    const setRef = spawnSync('git', ['-C', a.repo, 'update-ref', 'refs/elanous/measured-main', main], { encoding: 'utf8', timeout: remaining(), maxBuffer: 1 << 20 });
    if (setRef.status !== 0) return { ok: false, why: `main ref failed: ${short(setRef.stderr || setRef.error?.message)}` };
    // If the server has none of the asks, only a common main base may be used. Sending an
    // unbounded history hides a broken checkout and was the source of the two-hour waits.
    let bases = serverBases.filter(({ commit }) => {
      const exists = spawnSync('git', ['-C', a.repo, 'cat-file', '-e', `${commit}^{commit}`], { encoding: 'utf8', timeout: remaining() });
      if (exists.status !== 0) return false;
      return spawnSync('git', ['-C', a.repo, 'merge-base', '--is-ancestor', commit, main], { encoding: 'utf8', timeout: remaining() }).status === 0;
    });
    if (missing.length === commits.length && !bases.length) return { ok: false, why: 'server has no common main base for the missing commits' };
    if (bases.length > 1) {
      bases = bases.slice().sort((x, y) => {
        const xt = spawnSync('git', ['-C', a.repo, 'show', '-s', '--format=%ct', x.commit], { encoding: 'utf8', timeout: remaining() }).stdout.trim();
        const yt = spawnSync('git', ['-C', a.repo, 'show', '-s', '--format=%ct', y.commit], { encoding: 'utf8', timeout: remaining() }).stdout.trim();
        return Number(yt) - Number(xt);
      });
    }
    const existing = commits.filter(commit => !missing.includes(commit));
    // The newest main the server holds keeps the bundle small also when the only ask it has is an old landing.
    const exclusions = [...existing, ...bases.slice(0, 1).map(base => base.commit)].map(commit => `^${commit}`);
    const made = spawnSync('git', ['-C', a.repo, 'bundle', 'create', bundle, 'refs/elanous/measured-main', ...exclusions], { encoding: 'utf8', timeout: remaining(), maxBuffer: 1 << 20 });
    if (made.status !== 0) return { ok: false, why: `main bundle failed: ${short(made.stderr || made.error?.message)}` };
    const receive = `d=$(mktemp -d) || exit 1; trap 'rm -rf "$d"' EXIT; cat > "$d/main.bundle"; git -C ${shellQuote(repo)} bundle verify "$d/main.bundle" >/dev/null; git -C ${shellQuote(repo)} fetch -q "$d/main.bundle" +refs/elanous/measured-main:refs/elanous/measured-main; test "$(git -C ${shellQuote(repo)} rev-parse --verify refs/elanous/measured-main^{commit})" = ${shellQuote(main)}; for h in ${commits.map(shellQuote).join(' ')}; do git -C ${shellQuote(repo)} cat-file -e "$h^{commit}" 2>/dev/null || { printf 'MISSING_AFTER:%s\\n' "$h"; exit 4; }; done`;
    let second: ReturnType<typeof execOnHost>;
    try { second = execute({ host: a.host, purpose: 'test-run', command: receive, stdin: readFileSync(bundle), timeoutMs: remaining(), maxOutputBytes: 64 * 1024 }); }
    catch (e) { return { ok: false, why: short(e) }; }
    const after = second.stdout.split('\n').find(line => line.startsWith('MISSING_AFTER:'))?.slice('MISSING_AFTER:'.length);
    if (after) return { ok: false, why: `main transfer left commit ${after} missing` };
    return second.status === 'ok' && !second.stdoutTruncated ? { ok: true, missing: missing.length } : { ok: false, why: `main transfer failed: ${second.status} ${short(second.stderr)}`.trim() };
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

/** S: `eln sim prove-ask` says what a server has to measure for one cell. C (12-26): the door started it once for each of its twenty cells, and each start
 *  read the whole sealed store (29 MB), the board, and the history of main for each landing, and fetched main: 21 to 29 of the 32 to 41 minutes of a door were
 *  spent at HQ before and after the server's 5 to 20. A: the same functions in this process, with one reading of each for the whole door. Main is the one the
 *  round saw (refs/remotes/origin/main of its repository); missing ask commits are carried into refs/elanous/measured-main before the server command. */
export const liveDoorHq: DoorHq = {
  asks: a => {
    const lines: Record<string, unknown>[] = [], asks: Record<string, unknown>[] = []; let cut = '';
    const git = (...args: string[]) => spawnSync('git', ['-C', a.repo, ...args], { encoding: 'utf8', timeout: 120_000, maxBuffer: 1 << 28 });
    const head = git('rev-parse', '--verify', 'refs/remotes/origin/main^{commit}'), main = head.status === 0 ? head.stdout.trim() : '';
    if (!main) return { lines, asks, cut: 'the commit of main cannot be read' };
    const log = git('log', '--first-parent', '--format=%H %P %s', main); if (log.status !== 0) return { lines, asks, cut: 'the history of main cannot be read' };
    const landed = landingLines(log.stdout);
    const board = new Map(listChecklist(a.version).items.map(item => [item.id, item])), last = new Map<string, CellProof>();
    for (const r of readProofRecords(a.stampRoot)) if (r.kind === 'proof') last.set(r.cell, r);
    const prepare = a.root ? readPrepareBook(a.root) : undefined;
    for (const id of a.cells) try {
      const cell = board.get(id); if (!cell) { cut = `${id} is not on the board of ${a.version}`; continue; }
      const proposal = prepare?.proposals?.[id], contract = cell.contract ? bindPlannedScenes(cell.contract as GoalContract, id) : null;
      const currentProposal = proposal && contract && proposal.promise === contractHash(contract) && breakProposalCurrent(a.repo, main, promiseScenes(contract), proposal) ? proposal : undefined;
      const fresh = proveAsk({ ...(cell as Parameters<typeof proveAsk>[0]), ...(currentProposal ? { breaks: currentProposal.breaks } : {}) }, a.version, evidencePrRefs(cell.evidence ?? ''), a.repo, main, sceneFileOf, pr => landed.get(pr));
      // proved before and only other lines moved since: the server runs main alone
      if (typeof fresh === 'string') lines.push({ cell: id, ask: null, cause: fresh }); else asks.push(askAgain(fresh, last.get(id), a.repo) as unknown as Record<string, unknown>);
    } catch (e) { cut = short(e); }
    return { lines, asks, cut };
  },
  sync: (a, asks, execute) => syncMeasuredMain(a, asks, execute),
  record: (a, lines) => {
    const board = (): ReturnType<typeof listChecklist>['items'] => listChecklist(a.version).items, now = board();
    return recordCellProofs(lines, { repo: a.repo, root: a.stampRoot, now: () => new Date(), cell: id => now.find(c => c.id === id) as never, register: input => { addItem(a.version, { ...input, origin: input.origin ?? { by: 'generator', generator: 'green-verify', purpose: 'work' } }); }, onBoard: id => board().some(c => c.id === id) });
  },
};

/** The door that reviews one cell on today's main. The command writes its record itself. */
const reviewDoor = (a: Ask, own: typeof ourOwn): Said => { const got = own(cellReviewArgs(a.cells[0]!), a); return got.line ? { lines: [got.line] } : { lines: [], cut: got.why }; };
export function runDoor(a: Ask, execute: typeof execOnHost = execOnHost, own: typeof ourOwn = ourOwn, hq: DoorHq = liveDoorHq): Said {
  if (a.kind === 'review') return reviewDoor(a, own);
  if (a.kind === 'read') {
    const proof = speakingProofs(readProofRecords(a.stampRoot)).get(a.cells[0]!); if (!proof) return { lines: [], cut: 'no proof stands in the store' };
    const file = join(a.stampRoot, `verify-${process.pid}.json`); writeFileSync(file, JSON.stringify(proof), { mode: 0o600 });
    try { const got = own(['sim', 'verify-cell', a.cells[0]!, '--proof', file, '--version', a.version, '--json'], a); return got.line ? { lines: [got.line] } : { lines: [], cut: got.why }; } finally { rmSync(file, { force: true }); }
  }
  let made: ReturnType<DoorHq['asks']>; try { made = hq.asks(a); } catch (e) { return { lines: [], cut: short(e) }; }
  const { lines, asks, cut } = made;
  if (!asks.length) return { lines, ...(cut ? { cut } : {}) };
  if (hq.sync) {
    const synced = hq.sync(a, asks, execute);
    if (!synced.ok) return { lines, cut: `the server could not receive today's main: ${synced.why}` };
  }
  const r = execute({ host: a.host, purpose: 'test-run', command: proveCommand(asks), timeoutMs: a.limitMs - MARGIN, maxOutputBytes: 8 * 1024 * 1024 });
  // What the server said before it went away counts: each line is an answer of its own. HQ knows which server it asked; what a line says about it does not count.
  // Each answer goes into the sealed store here, one after the other, so that a round has nothing to do for a door but to take in what the store said. An answer
  // that says the server could not measure for a reason of its own is no record of the cell (green-verify.ts AWAY).
  const answers = jsonLines(r.stdout).map(line => {
    if (typeof line.outcome !== 'string' || line.outcome === 'cannot-measure' && AWAY.test(String(line.cause ?? ''))) return line;
    try { const said = hq.record(a, [{ ...line, kind: 'proof', host: a.host }])[0]; return said?.stored ? { ...line, stored: true } : { ...line, stored: false, why: said?.why ?? 'the store said nothing' }; }
    catch (e) { return { ...line, stored: false, why: short(e) }; }
  });
  return { lines: [...lines, ...answers], ...(r.status !== 'ok' ? { cut: `the server went away: ${r.status} ${redactSecretText(r.stderr).trim().slice(0, 120)}` } : cut ? { cut } : {}) };
}
if (startedHere(import.meta)) {
  const [from, to] = process.argv.slice(2) as [string, string]; let said: Said;
  try { said = runDoor(JSON.parse(readFileSync(from, 'utf8')) as Ask); } catch (e) { said = { lines: [], cut: redactSecretText(String(e)).slice(0, 300) }; }
  put(to, said);
}
