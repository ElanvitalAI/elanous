// CELL-PROVE-COMMANDS. S: a scene proof needs four runs of a scene in three states of the repository. C: a program outside the product made
// them, so no graph could. Q: what does a server need to answer for one cell? A: one ask, git and the scene door; the board and the sealed
// store stay at headquarters. Observation: every run with its red text. Decision: the outcome below. Recovery: the same ask again gives the
// same work, and `cannot-measure` says why.
import { sensitiveContract } from './sensitive.js';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { posix } from 'node:path';
import { bindPlannedScenes } from '../requirement-judge/contract-evidence.js';
import type { GoalContract } from '../goal-contract/index.js';
import { isUndoProductPath } from '../undo-records/product-path.js';
import type { SceneRun } from '../undo-records/measure.js';
import { NOT_STARTED, askHash, contractHash, promiseScenes, proofHashes, proofHolds, type CellProof, type ProofOutcome, type ProveAsk, type SceneResult } from './index.js';
import { TOOL_MISSING, UNMEASURED } from '../../ux-sim/sim-world/scene-tools.js';

const FULL = /^[0-9a-f]{40}$/u;
/** The run says nothing about the promise: code that is not there, a name that is gone, no receipt. */
const BROKEN = /Cannot find (?:module|package)|SyntaxError|Parse error|Export named|ResolveMessage|BuildMessage|Could not resolve|TypeError|ReferenceError|is not a function|is not defined|undefined is not an object|missing sim receipt|module load failed|does not load|ENOENT|not registered|unknown (?:scene|scenario|command|option)/iu;
const FILES_ALONE = 8, CHANGES_ALONE = 12; // not-policy: how many single tries one cell gets when the build needs the whole change
type Git = (args: readonly string[], cwd?: string, input?: string) => { readonly ok: boolean; readonly out: string };
const gitOf = (repo: string): Git => (args, cwd = repo, input) => {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', input, timeout: 120_000, maxBuffer: 64 * 1024 * 1024 });
  return { ok: r.status === 0 && !r.error, out: r.status === 0 ? r.stdout : (r.stderr || r.error?.message || '').trim() };
};

export const ADDED_PRODUCT_BREAK = 'the pull requests of the cell only added product files';
export const addedProductBreakAnswer = (files: readonly string[]): string => `${ADDED_PRODUCT_BREAK} (${files.slice(0, 3).join(', ')}); name 1–3 lines of them, or of the place that calls them, in breaks`;
export interface AskCell { readonly id: string; readonly contract?: GoalContract | null; readonly breaks?: readonly { readonly file: string; readonly from: string; readonly to: string }[]; readonly sensitive?: boolean }
interface Landing { readonly pr: number; readonly commit: string; readonly parent: string; readonly all: ReadonlySet<string>; readonly reverted: string[]; readonly kept: string[] }
/** The landing a run of this cell takes back, and whether the landing that brought its scene is still to be found · a word = there is none. */
export function takenBackNow(cell: AskCell, prs: readonly number[], repo: string, main: string, sceneFile: (ref: string) => string | null, landed?: (pr: number) => string | undefined): { readonly landing: Landing; readonly files: readonly string[]; readonly scenes: readonly string[]; readonly contract: GoalContract; /** the scene came with another landing */ readonly apart?: true } | string {
  if (!cell.contract) return 'the cell has no promise';
  if (cell.breaks !== undefined && (cell.breaks.length < 1 || cell.breaks.length > 3)) return 'a break needs between one and three product lines'; // not-policy: the contract permits one to three break entries
  if (cell.breaks?.length && (cell.sensitive || sensitiveContract(cell.contract))) return 'sensitive promises keep the trace or person road';
  const git = gitOf(repo), contract = bindPlannedScenes(cell.contract, cell.id), scenes = promiseScenes(contract);
  if (!scenes.length) return 'no row of the promise names a scene';
  const files = scenes.map(sceneFile);
  if (files.some(f => !f || !git(['cat-file', '-e', `${main}:${f}`]).ok)) return `the scene ${scenes.filter((_s, i) => !files[i] || !git(['cat-file', '-e', `${main}:${files[i]}`]).ok).join(', ')} is not on main`;
  const landings = prs.flatMap(pr => {
    const line = landed ? landed(pr) : git(['log', '--first-parent', '--format=%H %P %s', '-E', `--grep=(\\(#${pr}\\)$|^Merge pull request #${pr} )`, main]).out.split('\n').find(l => new RegExp(`\\(#${pr}\\)\\s*$| Merge pull request #${pr}\\b`, 'u').test(l));
    const [commit, parent] = line?.split(' ') ?? [];
    if (!commit || !parent) return [];
    const rows = git(['diff', '--name-status', '--no-renames', parent, commit]).out.split('\n').filter(Boolean).map(l => l.split('\t') as [string, string]);
    const product = rows.filter(([, f]) => isUndoProductPath(f));
    return [{ pr, commit, parent, all: new Set(rows.map(([, f]) => f)), reverted: product.filter(([s]) => s !== 'A').map(([, f]) => f), kept: product.filter(([s]) => s === 'A').map(([, f]) => f) }];
  });
  const places = new Map<string, number>(), order = (commit: string): number => places.get(commit) ?? (places.set(commit, Number(git(['rev-list', '--count', '--first-parent', commit]).out)), places.get(commit)!);
  const of = { files: files as string[], scenes, contract };
  const whole = landings.find(l => l.reverted.length && files.every(f => l.all.has(f!)));
  if (whole) return { landing: whole, ...of };
  // A scene-only landing has no product file to take back. A validated break supplies the
  // counterfactual instead, so bind the ask to the newest landing that brought its scene.
  if (cell.breaks?.length) {
    const sceneLanding = landings.filter(l => scenes.some(scene => { const file = sceneFile(scene); return !!file && files.includes(file) && l.all.has(file); })).sort((a, b) => order(b.commit) - order(a.commit))[0];
    if (sceneLanding) return { landing: sceneLanding, ...of };
  }
  const last = landings.filter(l => l.reverted.length).sort((a, b) => order(b.commit) - order(a.commit))[0];
  if (!last) {
    const added = [...new Set(landings.flatMap(l => l.kept))];
    if (added.length && !cell.sensitive && !sensitiveContract(cell.contract)) return addedProductBreakAnswer(added);
    return 'no pull request of the cell changed a product file on main';
  }
  return { landing: last, ...of, apart: true };
}

/** What to measure for one cell: its landing, the scenes its promise names and the product files of that landing. A sentence = why it cannot be asked. */
/** `landed`: the line `%H %P %s` of the first-parent commit of main that landed a pull request, for somebody who read that history once for many cells. */
export function proveAsk(cell: AskCell, version: string, prs: readonly number[], repo: string, main: string, sceneFile: (ref: string) => string | null, landed?: (pr: number) => string | undefined): ProveAsk | string {
  const taken = takenBackNow(cell, prs, repo, main, sceneFile, landed); if (typeof taken === 'string') return taken;
  const { landing: last, files, scenes, contract } = taken, git = gitOf(repo), order = (commit: string): number => Number(git(['rev-list', '--count', '--first-parent', commit]).out);
  const base = (l: Landing) => ({ v: 1 as const, cell: cell.id, version, contractHash: contractHash(contract), pr: l.pr, main, scenes, reverted: l.reverted, kept: l.kept,
    ...(cell.breaks ? { breaks: cell.breaks } : {}), syntheticRows: (contract.universe ?? []).map(row => row.id) });
  if (!taken.apart) return { ...base(last), commit: last.commit, parent: last.parent };
  // the scene came with another landing: the later of the two is the state in which only the product change is taken back
  const added = files.map(f => git(['log', '--first-parent', '--diff-filter=A', '--format=%H', main, '--', f]).out.trim().split('\n').at(-1) ?? '');
  if (added.some(c => !FULL.test(c))) return 'when the scene landed cannot be read';
  const late = added.reduce((a, b) => (order(a) >= order(b) ? a : b));
  return order(late) <= order(last.commit) ? { ...base(last), commit: last.commit, parent: last.parent }
    : { ...base(last), commit: late, parent: last.parent, change: { commit: last.commit, parent: last.parent } };
}

export { sensitiveContract } from './sensitive.js';
const relativeImport = /(?:from\s*|import\s*\(\s*|require\s*\(\s*)['"](\.[^'"]+)['"]/gu;
const MAX_REACHABLE_FILES = 512; // not-policy: a scene proof may inspect at most this many reachable files per round
/** What one commit holds, for somebody who asks about many scenes of the same commit. Only the last commit is kept. */
let commitTexts: { readonly key: string; readonly known: ReadonlySet<string>; readonly text: Map<string, string | null> } | undefined;
function textsOf(repo: string, commit: string): NonNullable<typeof commitTexts> | null {
  const key = `${repo} ${commit}`; if (commitTexts?.key === key) return commitTexts;
  const tree = gitOf(repo)(['ls-tree', '-r', '--name-only', commit, '--', 'src', 'apps', 'packages', 'scripts', 'bin']);
  return tree.ok ? commitTexts = { key, known: new Set(tree.out.split('\n').filter(Boolean)), text: new Map() } : null;
}
/** Texts come from the commit, never from a checkout: the folder of headquarters stands on another branch and lacks the scenes of today. */
function loadTexts(repo: string, commit: string, at: NonNullable<typeof commitTexts>, files: readonly string[]): void {
  const want = files.filter(f => !at.text.has(f)); if (!want.length) return;
  const batch = spawnSync('git', ['-C', repo, 'cat-file', '--batch'], { input: want.map(file => `${commit}:${file}\n`).join(''), timeout: 120_000, maxBuffer: 128 * 1024 * 1024 });
  const out = Buffer.isBuffer(batch.stdout) ? batch.stdout : Buffer.from(batch.stdout ?? ''); let from = 0;
  for (const file of want) {
    const end = out.indexOf(10, from), match = end < 0 ? null : /^[0-9a-f]+ blob (\d+)$/u.exec(out.toString('utf8', from, end));
    if (end >= 0) from = end + 1;
    if (!match) { at.text.set(file, null); continue; }
    const size = Number(match[1]); at.text.set(file, out.subarray(from, from + size).toString('utf8')); from += size + 1;
  }
}
/** Every file the scenes load, the nearest first. */
export function reachableProductFiles(repo: string, commit: string, scenes: readonly string[]): Set<string> {
  const seen = new Set<string>(), at = textsOf(repo, commit); if (!at) return seen;
  let level = [...new Set(scenes.flatMap(ref => ref.startsWith('src/') ? [ref] : Object.keys(proofHashes(repo, commit, [ref], []).sceneFiles).map(f => f.split('#')[0]!)))].filter(f => /\.tsx?$/u.test(f) && at.known.has(f));
  while (level.length && seen.size < MAX_REACHABLE_FILES) {
    loadTexts(repo, commit, at, level); const next = new Set<string>();
    for (const file of level) {
      const text = at.text.get(file); if (typeof text !== 'string' || seen.size >= MAX_REACHABLE_FILES) continue; seen.add(file);
      for (const match of text.matchAll(relativeImport)) {
        const raw = posix.normalize(posix.join(posix.dirname(file), match[1]!));
        const found = [raw, raw.replace(/\.js$/u, '.ts'), raw.replace(/\.jsx?$/u, '.tsx'), `${raw}.ts`, `${raw}.tsx`, `${raw}/index.ts`, `${raw}/index.tsx`].find(f => /\.tsx?$/u.test(f) && at.known.has(f));
        if (found && !seen.has(found)) next.add(found);
      }
    }
    level = [...next].filter(f => !seen.has(f));
  }
  return seen;
}

const inQuotedText = (line: string, needle: string): boolean => {
  for (const match of line.matchAll(/(['"`])(?:\\.|(?!\1).)*\1/gu)) if (match.index !== undefined && match.index <= line.indexOf(needle) && line.indexOf(needle) < match.index + match[0].length) return true;
  return false;
};
const nonBehaviourLine = (line: string, needle: string): boolean => {
  const trimmed = line.trim();
  if (/^(?:\/\/|\/\*|\*|\*\/|type\b|interface\b|import\b)/u.test(trimmed)) return true;
  return inQuotedText(line, needle) || trimmed.replace(/(['"`])(?:\\.|(?!\1).)*\1/gu, '').trim().length === 0;
};
/** HQ and workers share the same fail-closed validation of a proposed counterfactual. */
export function validateBreaks(repo: string, ask: Pick<ProveAsk, 'main' | 'scenes' | 'breaks'>): string | null {
  if (ask.breaks === undefined) return null;
  if (ask.breaks.length < 1 || ask.breaks.length > 3) return 'a break needs between one and three product lines'; // not-policy: the contract permits one to three break entries
  const reachable = reachableProductFiles(repo, ask.main, ask.scenes);
  for (const b of ask.breaks) {
    if (!isUndoProductPath(b.file)) return `the break is not a product file: ${b.file}`;
    if (reachable.has(b.file) === false) return `the scene does not reach the break file: ${b.file}`;
    const git = gitOf(repo), text = git(['show', `${ask.main}:${b.file}`]);
    if (!text.ok) return `the break file is not on main: ${b.file}`;
    const count = text.out.split(b.from).length - 1;
    if (!b.from || count !== 1) return `the break text must stand exactly once in ${b.file}`;
    if (b.from === b.to) return `the break does not change product behaviour in ${b.file}`;
    const line = text.out.split('\n').find(x => x.includes(b.from)) ?? '';
    if (nonBehaviourLine(line, b.from)) return `the break does not change product behaviour in ${b.file}`;
    if (ask.scenes.includes(b.file)) return 'the scene file itself cannot be broken';
  }
  return null;
}

/** A saved counterfactual is tied to the promise, scenes and exact product blobs, not to a moving main commit name. */
export function breakProposalCurrent(repo: string, main: string, scenes: readonly string[], proposal: {
  readonly sceneFiles?: Readonly<Record<string, string>>;
  readonly breaks?: readonly unknown[];
  readonly mainText?: Readonly<Record<string, string>>;
  readonly why?: string;
} | undefined): boolean {
  if (!proposal || proposal.why || !proposal.breaks?.length || proposal.breaks.length > 3 || proposal.breaks.some((x: unknown) => !x || typeof x !== 'object' || typeof (x as { file?: unknown }).file !== 'string' || typeof (x as { from?: unknown }).from !== 'string' || typeof (x as { to?: unknown }).to !== 'string')) return false;
  const current = proofHashes(repo, main, scenes, []).sceneFiles;
  const old = proposal.sceneFiles ?? {}, keys = Object.keys(current).sort(), oldKeys = Object.keys(old).sort();
  if (!keys.length || keys.length !== oldKeys.length || keys.some((key, i) => key !== oldKeys[i] || current[key] !== old[key])) return false;
  const git = gitOf(repo), blobs = proposal.mainText ?? {};
  return proposal.breaks.every(x => {
    const b = x as { readonly file: string };
    const blob = git(['rev-parse', `${main}:${b.file}`]);
    return blob.ok && blobs[b.file] === blob.out.trim();
  });
}

type Hunk = { readonly at: number; readonly lines: number; readonly to: number; readonly toLines: number };
const hunksOf = (git: Git, from: string, to: string, file: string): Hunk[] | null => {
  const d = git(['diff', '-U0', '--no-renames', '--no-color', from, to, '--', file]);
  return d.ok ? [...d.out.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gmu)].map(m => ({ at: +m[1]!, lines: m[2] === undefined ? 1 : +m[2], to: +m[3]!, toLines: m[4] === undefined ? 1 : +m[4] })) : null;
};
/** Did main, between the two commits, change a line that the landing wrote (or the place where it only took lines out)? An unreadable comparison counts as changed. */
export function landingTouched(repo: string, landing: { readonly commit: string; readonly parent: string }, files: readonly string[], from: string, to: string): boolean {
  const git = gitOf(repo);
  return files.some(file => {
    const own = hunksOf(git, landing.parent, landing.commit, file), before = hunksOf(git, landing.commit, from, file), since = hunksOf(git, from, to, file);
    if (!own || !before || !since) return true;
    if (!since.length) return false;
    /** where a line of the landing stands at `from` · a line already changed in `before` maps to its replacement lines (or deletion neighbours) */
    const now = (line: number): number[] => {
      let shift = 0;
      for (const h of before) {
        if (h.lines && line >= h.at && line < h.at + h.lines) return h.toLines ? Array.from({ length: h.toLines }, (_, i) => h.to + i) : [h.to, h.to + 1];
        if (h.lines ? line >= h.at + h.lines : line > h.at) shift += h.toLines - h.lines;
      }
      return [line + shift];
    };
    // a change that only takes lines out leaves its two neighbours to stand for the place
    const lines = [...new Set(own.flatMap(h => h.toLines ? Array.from({ length: h.toLines }, (_, i) => h.to + i) : [h.to, h.to + 1]).flatMap(now))];
    return since.some(h => lines.some(line => h.lines ? line >= h.at && line < h.at + h.lines : line === h.at || line === h.at + 1) && (h.lines > 0 || (lines.includes(h.at) && lines.includes(h.at + 1))));
  });
}
/** The ask for a cell that was proved before. The runs at the landing are not made again while main left the lines of the landing alone. */
export function askAgain(ask: ProveAsk, last: CellProof | undefined, repo: string): ProveAsk {
  if (!last || !proofHolds(last) || last.contractHash !== ask.contractHash || last.commit !== ask.commit || last.pr !== ask.pr || !last.sceneFiles
    || JSON.stringify(last.scenes) !== JSON.stringify(ask.scenes) || JSON.stringify(last.breaks ?? null) !== JSON.stringify(ask.breaks ?? null)) return ask;
  const landing = last.change ?? last, scenes = proofHashes(repo, ask.main, ask.scenes, []).sceneFiles;
  if (JSON.stringify(Object.entries(scenes).sort()) !== JSON.stringify(Object.entries(last.sceneFiles).sort())) return ask;
  if (landingTouched(repo, landing, [...ask.reverted, ...ask.kept, ...(ask.breaks ?? []).map(b => b.file)], last.main, ask.main)) return ask;
  return { ...ask, reverted: last.reverted, prior: { with: last.with, without: last.without, ...(last.undone ? { undone: last.undone } : {}) } };
}

export interface ProvePorts { readonly repo: string; readonly run: (checkout: string, scene: string, seeds: readonly number[]) => SceneRun; readonly now: () => number; readonly wallMs: number; readonly host?: string }
type Try = { readonly files: readonly string[]; readonly runs: readonly SceneResult[]; readonly undone?: string };
class OutOfTime extends Error {}
/** What the runner says when this server has not what the scene needs (ux-sim/sim-world/scene-tools.ts). Nothing was measured: it is neither red nor a proof of red. */
const LACKS = UNMEASURED;
class NotHere extends Error {}

/** One cell on one server. Nothing is stored here: headquarters checks the answer against git and seals it. */
export function proveCell(ask: ProveAsk, ports: ProvePorts): CellProof {
  const started = ports.now(), git = gitOf(ports.repo), tmp = mkdtempSync(join(tmpdir(), 'cell-prove-')), at = join(tmp, 'checkout');
  const seconds = (): number => Math.round((ports.now() - started) / 100) / 10;
  let withIt: SceneResult[] = [], without: readonly SceneResult[] = [], onmain: SceneResult[] = [], reverted: readonly string[] = [], undone: string | undefined, added = false, stayed = false;
  const { prior, ...plain } = ask;
  const answer = (outcome: ProofOutcome, cause: string): CellProof => ({ ...plain, reverted: reverted.length ? reverted : ask.reverted, kind: 'proof', askHash: askHash(ask), outcome, cause, with: withIt, without, onmain,
    ...(undone ? { undone } : {}), seconds: seconds(), ...(ports.host ? { host: ports.host } : {}) });
  const runAll = (): SceneResult[] => ask.scenes.map(scene => {
    if (ports.now() - started > ports.wallMs) throw new OutOfTime();
    const from = ports.now(), r = ports.run(at, scene, [1]), line = r.firstRedLine.slice(0, 3000); // not-policy: length of one red text
    if (r.status !== 'green' && LACKS.test(line)) throw new NotHere(line.replace(TOOL_MISSING, '').slice(0, 200)); // not-policy: length of one cause
    const events = [...new Set([...(r.events ?? []), ...(r.eventIds ?? [])])];
    return { scene, green: r.status === 'green', crash: r.status === 'error' || (r.status === 'red' && (BROKEN.test(line) || NOT_STARTED.test(line))), line, seconds: Math.round((ports.now() - from) / 100) / 10, ...(events.length ? { events } : {}) };
  });
  const state = (commit: string): boolean => git(['checkout', '-q', '-f', '--detach', commit], at).ok && git(['clean', '-fdq', 'src', 'apps', 'graphs', 'scripts'], at).ok;
  const change = ask.change ?? ask;
  const applyBreaks = (): boolean => (ask.breaks ?? []).every(b => {
    const r = git(['show', `${ask.main}:${b.file}`]); if (!r.ok || r.out.split(b.from).length - 1 !== 1) return false;
    const next = r.out.replace(b.from, b.to);
    try { writeFileSync(join(at, b.file), next); return true; } catch { return false; }
  });
  /** A file that did not move since the landing gets its old text; one that did gets only this change taken out. */
  const takeBack = (file: string): boolean => {
    if (!ask.change || git(['rev-parse', `${change.commit}:${file}`]).out === git(['rev-parse', `${ask.commit}:${file}`]).out) return git(['checkout', '-q', change.parent, '--', file], at).ok;
    return git(['apply', '-R', '--recount', '-'], at, git(['diff', change.parent, change.commit, '--', file]).out).ok;
  };
  const notBegun = (runs: readonly SceneResult[]): boolean => runs.some(r => !r.green && NOT_STARTED.test(r.line));
  const red = (runs: readonly SceneResult[]): boolean => !runs.some(r => r.crash) && runs.some(r => !r.green && !!r.line.trim());
  const tries: Try[] = [];
  const attempt = (files: readonly string[], undo: () => boolean, text?: string): boolean => {
    if (!state(ask.commit)) return false;
    const runs = undo() ? runAll() : ask.scenes.map(scene => ({ scene, green: false, crash: true, line: 'the change cannot be taken back alone', seconds: 0 }));
    tries.push({ files, runs, ...(text ? { undone: text } : {}) });
    return red(runs);
  };
  const removed = (): boolean => {
    const files = ask.reverted;
    if (attempt(files, () => files.every(takeBack))) return true;
    if (!tries.at(-1)!.runs.some(r => r.crash)) return false;      // it loaded and stayed green: the scene does not see the change
    if (files.length > 1) for (const file of files.slice(0, FILES_ALONE)) if (attempt([file], () => takeBack(file))) return true;
    // the build needs the whole files: what they newly export stays, and the places that use it go back
    const parts = files.flatMap(file => {
      const [head, ...hunks] = git(['diff', '-U3', change.parent, change.commit, '--', file]).out.split(/^(?=@@ )/mu);
      return hunks.map(hunk => ({ file, patch: `${head}${hunk}`, hunk, quiet: !/^[+-]\s*(?:import|export)\b/mu.test(hunk) }));
    });
    const quiet = parts.filter(p => p.quiet), out = (p: (typeof parts)[number]): boolean => git(['apply', '-R', '--recount', '-'], at, p.patch).ok;
    if (quiet.length > 1) {
      const gone: typeof parts = [];
      if (attempt([], () => { for (const p of [...quiet].reverse()) if (out(p)) gone.push(p); return gone.length > 0; })) {
        tries.push({ files: [...new Set(gone.map(p => p.file))].sort(), runs: tries.at(-1)!.runs, undone: gone.map(p => p.hunk).join('\n').slice(0, 6000) }); // not-policy: length kept for the reader
        return true;
      }
    }
    for (const p of [...quiet, ...parts.filter(x => !x.quiet)].slice(0, CHANGES_ALONE)) if (attempt([p.file], () => out(p), p.hunk.slice(0, 6000))) return true; // not-policy: same length
    return false;
  };
  try {
    if (![ask.commit, ask.parent, ask.main, change.commit, change.parent].every(c => FULL.test(c) && git(['cat-file', '-e', `${c}^{commit}`]).ok)) return answer('cannot-measure', 'a commit of the ask is not on this server');
    const breakWhy = validateBreaks(ports.repo, ask); if (breakWhy) return answer('cannot-measure', breakWhy);
    if (!ask.breaks?.length && (!ask.reverted.length || !ask.reverted.every(isUndoProductPath))) return answer('cannot-measure', 'the ask names no product file to take back');
    if (!git(['worktree', 'add', '-q', '--detach', at, ask.commit]).ok) return answer('cannot-measure', 'no folder could be made for the runs');
    added = true;
    let proved = !!prior;
    if (ask.breaks?.length) {
      if (!state(ask.main)) return answer('cannot-measure', 'main could not be laid out');
      withIt = runAll();
      if (!withIt.every(r => r.green)) return answer('cannot-measure', 'the scene is not green on main');
      if (!state(ask.main)) return answer('cannot-measure', 'main could not be laid out');
      const second = runAll();
      if (!second.every(r => r.green)) return answer('cannot-measure', 'the scene is not green twice on main');
      if (!state(ask.main) || !applyBreaks()) return answer('cannot-measure', 'the proposed product break could not be applied');
      without = runAll(); proved = red(without); stayed = !proved && without.every(r => r.green && !r.crash);
      if (!state(ask.main)) return answer('cannot-measure', 'main could not be restored after the break');
      onmain = [...second, ...runAll()];
    } else if (prior) { withIt = [...prior.with]; without = prior.without; undone = prior.undone; }
    else {
      withIt = runAll();
      if (!withIt.every(r => r.green)) return answer('cannot-measure', notBegun(withIt) ? 'the scene does not start at its own landing' : 'the scene is not green at its own landing');
      proved = removed(); const last = proved ? tries.at(-1)! : tries[0]!;
      without = last.runs; reverted = proved ? last.files : ask.reverted; undone = proved ? last.undone : undefined;
    }
    if (!ask.breaks?.length) stayed = !proved && tries.some(t => t.runs.every(r => r.green)) && !tries[0]!.runs.some(r => r.crash);
    if (!ask.breaks?.length) {
      if (!state(ask.main)) return answer('cannot-measure', 'main could not be laid out');
      onmain = runAll();
    }
    if (!onmain.every(r => r.green)) {
      if (onmain.some(r => r.crash)) return answer('cannot-measure', notBegun(onmain) ? 'the scene does not start on main' : 'the scene does not run on main');
      if (!state(ask.main)) return answer('cannot-measure', 'main could not be laid out');
      const again = runAll();
      if (again.every(r => r.green)) return answer('cannot-measure', 'red once and green once on main');
      return again.some(r => r.crash) ? answer('cannot-measure', 'the scene does not run on main') : answer('main-red', 'red on main now');
    }
    return proved ? answer('proved', '') : stayed ? answer('scene-does-not-measure', 'stays green without the product change') : answer('cannot-measure', notBegun(without) ? 'the scene does not start without the change' : 'the build breaks without the change');
  } catch (e) {
    return answer('cannot-measure', e instanceof OutOfTime ? 'out of time' : e instanceof NotHere ? `this server lacks what the scene needs: ${e.message}` : `the program failed: ${String(e).slice(0, 200)}`); // not-policy: length of one cause
  } finally {
    if (added) git(['worktree', 'remove', '--force', at]);
    rmSync(tmp, { recursive: true, force: true });
  }
}
