// GREEN-BY-SCENE-PROOF: one machine proof per cell (the scene is red without the product change, green on main) and one reading of what
// the scene looks at take the place of an undo record per contract row. This file says what a proof is, stores it sealed, and decides.
import { createHash } from 'node:crypto';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitAt } from '../../git-fs/smart-run.js';
import type { GoalContract } from '../goal-contract/index.js';
import { sceneRef } from '../goal-contract/settled.js';
import { sealRecord, sealedOnly } from '../undo-records/seal.js';
import { currentHashes, undoStoreRoot } from '../undo-records/store.js';
import { isUndoProductPath } from '../undo-records/product-path.js';
import { changedSince, commitsOf } from './commits-of.js';
import { LOAN_MS, placeStands, SHARED_BY_ALL_SCENES } from './unmeasured.js';

export interface SceneResult { readonly scene: string; readonly green: boolean; /** the run said nothing about the promise: the code did not load, or no receipt came back */ readonly crash: boolean; readonly line: string; readonly seconds: number; readonly events?: readonly string[] }
export interface ProveAsk {
  readonly v: 1; readonly cell: string; readonly version: string; readonly contractHash: string; readonly pr: number;
  readonly commit: string; readonly parent: string; readonly main: string; readonly scenes: readonly string[];
  /** product files the landing changed or deleted · product files it added */
  readonly reverted: readonly string[]; readonly kept: readonly string[];
  /** product line(s) proposed as a counterfactual break; at most three */
  readonly breaks?: readonly { readonly file: string; readonly from: string; readonly to: string }[];
  /** universe rows which must be observed by the scene recorder (kept optional for old asks) */
  readonly syntheticRows?: readonly string[];
  /** the landing of the product change, when its scene landed later: `commit` is then the later landing, where only this change is taken back */
  readonly change?: { readonly commit: string; readonly parent: string };
  /** the pair of runs at the landing, when only main moved since and it did not touch the lines of the landing: main alone is run again */
  readonly prior?: { readonly with: readonly SceneResult[]; readonly without: readonly SceneResult[]; readonly undone?: string };
}
export type ProofOutcome = 'proved' | 'scene-does-not-measure' | 'main-red' | 'cannot-measure';
export interface CellProof extends ProveAsk {
  readonly kind: 'proof'; readonly askHash: string; readonly outcome: ProofOutcome; readonly cause: string;
  readonly with: readonly SceneResult[]; readonly without: readonly SceneResult[]; readonly onmain: readonly SceneResult[];
  /** the single changes taken out when the whole files could not be: the rest of the landing stayed */
  readonly undone?: string; readonly seconds: number; readonly host?: string; readonly at?: string;
  /** hashes on `main`, written by headquarters */
  readonly sceneFiles?: Readonly<Record<string, string>>; readonly productFiles?: Readonly<Record<string, string>>;
}
export type Hole = 'none' | 'edge' | 'critical';
export interface RowReading { readonly row: string; readonly seen: boolean; readonly line: string; readonly hole: Hole; readonly text: string }
export type ReadingVerdict = 'enough' | 'edge-hole' | 'critical' | 'no-answer';
export interface OneReading { readonly brain: string; readonly conversation: string; readonly verdict: ReadingVerdict; readonly rows: readonly RowReading[];
  /** the promise beside the title and the done-when of the cell: `less` = the main result of the goal is missing (critical), `detail` = a further point of it is (a follow-up) */
  readonly goal?: { readonly covers: 'whole' | 'detail' | 'less'; readonly text: string } }
export interface CellReading {
  readonly v: 1; readonly kind: 'reading'; readonly cell: string; readonly contractHash: string; readonly proofCommit: string;
  readonly sceneFiles: Readonly<Record<string, string>>; readonly readers: readonly OneReading[]; readonly verdict: ReadingVerdict;
  readonly fu: readonly string[]; readonly at: string;
}
/** EARLIER-FINDING-GONE-FROM-MAIN: what conversations that do not know of each other said about the findings of one landing, beside the code of main. */
export interface GoneSaid { readonly brain: string; readonly conversation: string; readonly now: 'gone' | 'alive' | 'unknown'; /** the line of main that makes the defect impossible */ readonly file: string; readonly line: string; readonly why: string;
  /** written by the door: the landing after the reviewed one that brought this line */ readonly brought?: { readonly pr: number; readonly commit: string } }
export interface GoneFindings { readonly v: 1; readonly kind: 'gone'; readonly pr: number; readonly head: string; readonly main: string; readonly findings: readonly { readonly text: string; readonly readers: readonly GoneSaid[] }[]; readonly at?: string }
export type ProofRecord = CellProof | CellReading | GoneFindings | InstalledRunReceipt;
const QUOTE = 12; // not-policy: a shorter line, a bracket for one, shows nothing about a defect
const flat = (text: string): string => text.replace(/\s+/gu, ' ').trim();
/** Does the quoted line stand in this text? */
export const quoteStands = (line: string, text: string | null): boolean => text !== null && flat(line).length >= QUOTE && flat(text).includes(flat(line));
/** Which product files a finding names. None when it names no path. */
export const namedFiles = (text: string): string[] => [...new Set((text.match(/[\w@.-]+(?:\/[\w@.-]+)*\.(?:tsx?|m?js|ya?ml|cs|ps1|swift|py|sh|json|css|html)\b/gu) ?? []))];
const CRITICAL = 'a reader sees a critical gap';
export const READERS = 2; // not-policy: two conversations that do not know of each other; one critical answer refuses

const sha = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export interface PromiseRow { readonly id: string; readonly text: string; readonly scene: string | undefined; readonly kind: string }
/** Every promise of a contract. The reserved row that only says «build the sim device» promises nothing about the product. */
export function promiseRows(contract: GoalContract): PromiseRow[] {
  const row = (id: string, text: string, proof: GoalContract['core'][number]['proof']): PromiseRow => ({ id, text: text.trim(), scene: sceneRef(proof), kind: proof.kind });
  return [...contract.core.filter(r => !(r.id === 'C0' && r.proof.ref.endsWith('/BUILD-SIM-DEVICE'))).map(r => row(r.id, r.claim, r.proof)),
    ...contract.edges.map(r => row(r.id, r.case, r.proof)), ...(contract.universe ?? []).map(r => row(r.id, r.event, r.proof))];
}
export const contractHash = (contract: GoalContract): string => sha(promiseRows(contract).map(r => [r.id, r.text]));
export const promiseScenes = (contract: GoalContract): string[] => [...new Set(promiseRows(contract).flatMap(r => r.scene ? [r.scene] : []))].sort();
export const askHash = (ask: ProveAsk): string => {
  const old = [ask.cell, ask.contractHash, ask.pr, ask.commit, ask.parent, ask.main, ask.scenes, ask.reverted, ask.kept, ask.change ?? null];
  // Preserve the bytes and meaning of records written before breaks existed.
  return sha(ask.breaks === undefined ? old : [...old, ask.breaks]);
};

/** One reading is as good as its worst row. A core row that no check looks at is never an edge. */
export function readingVerdict(rows: readonly RowReading[], ids: readonly string[], goal: OneReading['goal']): ReadingVerdict {
  const of = new Map(rows.map(r => [r.row, r]));
  if (!ids.length || ids.some(id => !of.has(id))) return 'no-answer';
  const read = ids.map(id => of.get(id)!);
  if (goal?.covers === 'less') return 'critical';
  if (read.some(r => r.hole === 'critical' || (r.row.startsWith('C') && !r.seen))) return 'critical';
  if (!goal) return 'no-answer';
  return goal.covers === 'detail' || read.some(r => r.hole === 'edge' || !r.seen) ? 'edge-hole' : 'enough';
}
export function jointVerdict(readers: readonly OneReading[]): ReadingVerdict {
  if (readers.some(r => r.verdict === 'critical')) return 'critical';
  if (new Set(readers.map(r => r.conversation)).size < READERS || readers.some(r => r.verdict === 'no-answer')) return 'no-answer';
  return readers.some(r => r.verdict === 'edge-hole') ? 'edge-hole' : 'enough';
}

export const proofsFile = (root: string): string => join(root, 'undo-records', 'cell-proofs.jsonl');

/** A run made from an installed package is still a cell proof, but it has a stricter, explicit receipt.
 * The receipt is deliberately kept beside ordinary proofs and sealed with the same per-universe key. */
export interface InstalledRunReceipt {
  readonly v: 1; readonly kind: 'installed-run'; readonly cell: string; readonly buildCommit: string;
  readonly scenes: Readonly<Record<string, string>>; readonly productFiles?: Readonly<Record<string, string>>; readonly seeds: readonly number[];
  readonly result: 'pass' | 'fail'; readonly at: string; readonly logSha256: string; readonly log: string;
  readonly landingPullRequests?: readonly number[];
}
export type InstalledRunAnswer = { readonly ok: true; readonly receipt: InstalledRunReceipt; readonly log: string; readonly stateRoot: string }
  | { readonly ok: false; readonly reason: 'missing-build' | 'missing-scene' | 'build-before-landing' | 'red-seed' | 'changed-receipt' | 'missing-log' | 'invalid-cell'; readonly detail: string };

const installedReceiptFile = (root: string, cell: string): string => join(root, 'undo-records', `installed-run-${cell}.json`);
const installedLogFile = (root: string, cell: string): string => join(root, 'undo-records', `installed-run-${cell}.log`);
const sha256Bytes = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
export const readInstalledRunReceipt = (root: string, cell: string): InstalledRunReceipt | null => {
  try {
    const records = readProofRecords(root);
    const receipt = records.filter((record): record is InstalledRunReceipt => record.kind === 'installed-run' && record.cell === cell).at(-1);
    if (!receipt || !readFileSync(receipt.log).length || receipt.logSha256 !== sha256Bytes(readFileSync(receipt.log))) return null;
    return receipt;
  } catch { return null; }
};
/** Verify a receipt and the files it names. A changed receipt, scene, product, or log is not evidence. */
export function installedRunReceiptHolds(root: string, repo: string, receipt: InstalledRunReceipt, main?: string): { readonly ok: boolean; readonly reason?: string } {
  const accepted = readInstalledRunReceipt(root, receipt.cell);
  if (!accepted) return { ok: false, reason: 'changed-receipt' };
  const comparable = (value: unknown): unknown => Array.isArray(value) ? value.map(comparable) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([key]) => key !== 'seal').sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, comparable(item)])) : value;
  if (JSON.stringify(comparable(accepted)) !== JSON.stringify(comparable(receipt))) return { ok: false, reason: 'changed-receipt' };
  try {
    if (!existsSync(receipt.log) || sha256Bytes(readFileSync(receipt.log)) !== receipt.logSha256) return { ok: false, reason: 'missing-log' };
    const git = gitAt(repo);
    for (const [path, hash] of Object.entries(receipt.scenes)) {
      const bytes = main ? git(['show', `${main}:${path}`]) : null;
      if (!bytes || bytes.status !== 0 || sha256Bytes(Buffer.from(bytes.stdout)) !== hash) return { ok: false, reason: 'scene-changed' };
    }
    for (const [path, hash] of Object.entries(receipt.productFiles ?? {})) {
      const bytes = main ? git(['show', `${main}:${path}`]) : null;
      if (!bytes || bytes.status !== 0 || sha256Bytes(Buffer.from(bytes.stdout)) !== hash) return { ok: false, reason: 'product-changed' };
    }
  } catch { return { ok: false, reason: 'changed-scene' }; }
  return { ok: receipt.result === 'pass', ...(receipt.result === 'pass' ? {} : { reason: 'red-seed' }) };
}

/** The installed receipt is valid against a moving main when main still has the exact scene/product bytes and
 * the installed commit is an ancestor of every landed PR head named by the cell. */
export function installedRunCanProve(root: string, repo: string, main: string, cell: string, prs: readonly { pr: number; landedHead: string | null }[]): { readonly ok: boolean; readonly why: string } {
  const receipt = readInstalledRunReceipt(root, cell);
  if (!receipt) return { ok: false, why: 'missing or changed installed-run receipt/log' };
  const held = installedRunReceiptHolds(root, repo, receipt, main);
  if (!held.ok) return { ok: false, why: held.reason ?? 'installed-run receipt does not hold' };
  if (!/^[0-9a-f]{40}$/u.test(receipt.buildCommit)) return { ok: false, why: 'installed build commit is missing' };
  const git = gitAt(repo);
  for (const fact of prs) {
    if (!fact.landedHead) return { ok: false, why: `#${fact.pr} landing is unknown` };
    if (git(['merge-base', '--is-ancestor', fact.landedHead, receipt.buildCommit]).status !== 0)
      return { ok: false, why: `installed build ${receipt.buildCommit.slice(0, 12)} is older than landing #${fact.pr}` };
  }
  if (git(['merge-base', '--is-ancestor', receipt.buildCommit, main]).status !== 0)
    return { ok: false, why: `installed build ${receipt.buildCommit.slice(0, 12)} is not on main` };
  return { ok: true, why: `installed build ${receipt.buildCommit.slice(0, 12)} contains every landed pull request and its files are unchanged` };
}
/** Only the two measuring commands write here, on headquarters; each line is sealed. */
export function writeProofRecord(root: string, record: ProofRecord): void {
  mkdirSync(join(root, 'undo-records'), { recursive: true, mode: 0o700 });
  appendFileSync(proofsFile(root), JSON.stringify(sealRecord(root, record)) + '\n', { mode: 0o600 });
}
export function readProofRecords(root: string): ProofRecord[] {
  let text: string;
  try { text = readFileSync(proofsFile(root), 'utf8'); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []; throw e; }
  const lines = text.split('\n').filter(Boolean).flatMap(line => { try { return [JSON.parse(line) as ProofRecord]; } catch { return []; } });
  return sealedOnly(root, lines).records;
}

export type ProofState = { readonly state: 'accepted'; readonly at: string; readonly note: string; readonly scenes: readonly string[]; /** names this reading for the person who confirms it */ readonly mark: string; /** main moved elsewhere since this main, and the scene was not run again */ readonly proven?: string }
  /** measured and found wanting: no other road signs this cell either */
  | { readonly state: 'refused'; readonly why: string }
  /** no answer that holds now; other roads stay open, and the reason is told beside theirs */
  | { readonly state: 'waits'; readonly why: string; /** what the grid does about it (kit/grid/green-verify.ts) · absent = nothing: a landing or a binding has to change first */ readonly next?: 'prove' | 'read' | 'repair' }
  | { readonly state: 'none' };
export interface ProofRound {
  /** `loan`: a proof of the last hours may sign although main moved, as long as it did not move at the place of the landing */
  (cell: string, contract: GoalContract, prs: readonly number[], onBoard: (id: string) => boolean, loan?: { readonly now: Date }): ProofState;
  /** what a measurement written after `since`, on `from` or a later main, says about the scene of this cell */
  readonly measured: (cell: string, since: string, from: string) => 'green' | 'red' | undefined;
  /** what the store says about a cell and the findings of its landings, so that a new proof opens a remembered refusal */
  readonly fingerprint: (cell: string, prs?: readonly number[]) => string;
  /** the one of these landings that reached main last · undefined when one of them is not found there */
  readonly lastLanded: (prs: readonly number[]) => number | undefined;
  /** two conversations found every one of these findings gone from main, and the lines they quoted still stand there.
   *  `last`: the finding is on the last landing itself, so each quoted line must have come to main with a later landing. */
  readonly gone: (pr: number, head: string, open: readonly string[], last?: boolean) => boolean;
}
const equal = (a: Readonly<Record<string, string>> | undefined, b: Readonly<Record<string, string>> | undefined): boolean =>
  !!a && !!b && Object.keys(a).length > 0 && Object.keys(a).length === Object.keys(b).length && Object.keys(b).every(k => a[k] === b[k]);
const all = (runs: readonly SceneResult[], scenes: readonly string[]): boolean => scenes.length > 0 && scenes.every(s => runs.some(r => r.scene === s && r.green));
/** Red says something about the promise only when the code loaded and the check spoke. */
const measuresIt = (p: CellProof): boolean => {
  if (p.reverted.length > 0 && (!p.reverted.every(isUndoProductPath) || !p.without.some(r => !r.green && !!r.line.trim()) || p.without.some(r => r.crash))) return false;
  if (p.breaks !== undefined) {
    if (p.breaks.length < 1 || p.breaks.length > 3 || p.breaks.some(b => !isUndoProductPath(b.file) || !b.from || b.from === b.to)) return false; // not-policy: the contract permits one to three break entries
    if (p.without.some(r => r.crash) || !p.without.some(r => !r.green && !!r.line.trim())) return false;
    // Recorded event ids are evidence for the readers, not a machine gate. Older scenes
    // and scenes that record nothing remain judgeable by the two independent readings.
  }
  return p.reverted.length > 0 || p.breaks !== undefined;
};
export const proofHolds = (p: CellProof): boolean => p.outcome === 'proved' && all(p.with, p.scenes) && all(p.onmain, p.scenes) && measuresIt(p);
const short = (commit: string): string => commit.slice(0, 12); // not-policy: length of a short commit name

/** The files of a cell's scenes and of its product change at one commit. */
export function proofHashes(repo: string, commit: string, scenes: readonly string[], product: readonly string[]): { sceneFiles: Record<string, string>; productFiles: Record<string, string> } {
  const sceneFiles: Record<string, string> = {}, productFiles: Record<string, string> = {};
  for (const scene of scenes) { const h = currentHashes(repo, commit, scene, product, { omitUnreadableProducts: true, skipTypeImports: true }); Object.assign(sceneFiles, h.sceneFiles); Object.assign(productFiles, h.productFiles); }
  return { sceneFiles, productFiles };
}

/** One view of the store per judge round. `onBoard` says whether a follow-up cell is on the board; the signature itself reads it again. */
export function cellProofRound(repo: string, main: string, storeRoot: () => string = undoStoreRoot): ProofRound {
  let records: ProofRecord[] = [];
  try { records = readProofRecords(storeRoot()); } catch { /* an unreadable store signs nobody */ }
  const proofs = new Map<string, CellProof>(), readings = new Map<string, CellReading>(), asked = new Map<number, GoneFindings[]>();
  for (const r of records) if (r.kind === 'gone') asked.set(r.pr, [...asked.get(r.pr) ?? [], r]); else if (r.kind === 'proof') { if (r.outcome !== 'cannot-measure' || !proofs.has(r.cell)) proofs.set(r.cell, r); } else if (r.kind === 'reading') readings.set(r.cell, r);
  const git = gitAt(repo), prints = new Map<string, string>(), changed = new Map<string, ReadonlySet<string> | null>();
  /** Files that differ between the main of a proof and the main of this round: one comparison for all cells proven on the same main. */
  const since = (from: string): ReadonlySet<string> | null => {
    // All of them in one start of git, the first time one is asked: 90 cells were proven on 90 mains, and a start of git for each took 80 s of a round.
    if (!changed.size) for (const [at, files] of changedSince(git, [...new Set([...proofs.values()].map(p => p.main))], main)) changed.set(at, files);
    if (!changed.has(from)) { const d = from === main ? { status: 0, stdout: '' } : git(['diff', '--name-only', '--no-renames', from, main]); changed.set(from, d.status === 0 ? new Set(d.stdout.split('\n').filter(Boolean)) : null); }
    return changed.get(from)!;
  };
  const onMain = commitsOf(git, main);
  /** SIGN-WITHOUT-A-NEW-RUN: green on main within the hours of a loan · the landing's place unchanged since. */
  const stillStands = (p: CellProof, moved: ReadonlySet<string>, now: Date): boolean => {
    const born = git(['show', '-s', '--format=%ct', p.main]), age = +now - Number(born.stdout.trim()) * 1000;
    return born.status === 0 && age >= 0 && age < LOAN_MS && [...p.reverted, ...p.kept, ...(p.breaks ?? []).map(b => b.file)].filter(f => moved.has(f)).every(f => placeStands(git, p.change ?? p, f, p.main, main));
  };
  const again = (why: string): ProofState => ({ state: 'waits', why: `${why} after the scene proof: measure it again`, next: 'prove' });
  /** What of a proof moved on main. `loan`: only shared files or the product did, so a loan is possible. */
  const movedOf = (p: CellProof): { readonly why: string; readonly loan: boolean } | undefined => {
    const moved = since(p.main)!, scene = Object.keys(p.sceneFiles!).map(f => f.split('#')[0]!).filter(f => moved.has(f));
    if (scene.length) return { why: 'the scene changed', loan: proofHolds(p) && scene.every(f => SHARED_BY_ALL_SCENES.has(f)) };
    return [...p.reverted, ...p.kept, ...(p.breaks ?? []).map(b => b.file)].some(f => moved.has(f)) ? { why: 'the product changed', loan: proofHolds(p) } : undefined;
  };
  const round = (cell: string, contract: GoalContract, prs: readonly number[], onBoard: (id: string) => boolean, loan?: { readonly now: Date }): ProofState => {
    const p = proofs.get(cell), read = readings.get(cell);
    if (!p) return { state: 'none' };
    if (p.contractHash !== contractHash(contract)) return again('the promise changed');
    if (promiseScenes(contract).some(ref => !p.scenes.includes(ref))) return again('the scene of a row changed');
    const moved = since(p.main);
    if (!moved || !p.sceneFiles || !p.productFiles) return { state: 'waits', why: 'the files of the scene proof cannot be compared with main' };
    const stale = movedOf(p);
    if (!stale) return standing(p, read, contract, prs, onBoard);
    // A scene that does not look at the promise does not begin to because the product moved: it is repaired first, and then its change asks for the new run.
    if (stale.why === 'the product changed') { const was = standing(p, read, contract, prs, onBoard); if (was.state === 'refused' && was.why.startsWith(CRITICAL) || was.state === 'waits' && was.next === 'repair') return was; }
    const said = loan && stale.loan ? standing(p, read, contract, prs, onBoard) : undefined;
    return said?.state === 'accepted' && stillStands(p, moved, loan!.now) ? { ...said, proven: p.main, note: `${said.note}, main moved elsewhere since: signed without a new run, to be measured within three hours` } : again(stale.why);
  };
  /** The answer of a proof whose files are those of main. */
  const standing = (p: CellProof, read: CellReading | undefined, contract: GoalContract, prs: readonly number[], onBoard: (id: string) => boolean): ProofState => {
    if (p.outcome === 'main-red') return { state: 'refused', why: `its scene is red on main: ${p.onmain.find(r => !r.green)?.line.split('\n')[0] || p.cause}` };
    if (!proofHolds(p)) return { state: 'waits', why: p.outcome === 'scene-does-not-measure' ? 'its scene stays green without the product change' : `the scene proof could not be measured: ${p.cause}`, next: p.outcome === 'scene-does-not-measure' ? 'repair' : 'prove' };
    if (!prs.includes(p.pr)) return { state: 'waits', why: `the scene proof is of #${p.pr}, which is not bound to the cell` };
    if (!onMain(p.commit)) return { state: 'waits', why: `the proven landing ${short(p.commit)} is not on main` };
    if (!read || read.contractHash !== p.contractHash || !equal(read.sceneFiles, p.sceneFiles)) return { state: 'waits', why: 'the scene proof is not read yet', next: 'read' };
    const ids = promiseRows(contract).map(r => r.id), verdict = jointVerdict(read.readers.map(r => ({ ...r, verdict: r.verdict === 'critical' ? 'critical' : readingVerdict(r.rows, ids, r.goal) })));
    if (verdict === 'critical') return { state: 'refused', why: `${CRITICAL}: ${read.readers.find(r => r.goal?.covers === 'less')?.goal?.text || read.readers.flatMap(r => r.rows).find(r => r.hole === 'critical' || (r.row.startsWith('C') && !r.seen))?.text || 'a core promise is not looked at'}` };
    if (verdict === 'no-answer') return { state: 'waits', why: `the scene proof needs ${READERS} readings`, next: 'read' };
    if (verdict === 'edge-hole' || read.verdict === 'edge-hole') {
      if (!read.fu.length) return { state: 'refused', why: 'its scene has an edge gap and no follow-up cell is registered' };
      const lost = read.fu.filter(id => !onBoard(id));
      if (lost.length) return { state: 'refused', why: `the follow-up cell ${lost.join(', ')} is not on the board` };
    }
    return { state: 'accepted', at: p.at ?? read.at, scenes: p.scenes, mark: readingMark(read),
      note: `scene proof of #${p.pr}: ${p.breaks?.length ? `red with ${p.breaks.length} product break(s)` : `red without ${p.reverted.length} product file(s)`}, green on main ${short(p.main)}, ${read.readers.length} readings${read.fu.length ? `, follow-up ${read.fu.join(' ')}` : ''}` };
  };
  const texts = new Map<string, string | null>();
  const onMainNow = (file: string): string | null => { if (!texts.has(file)) { const r = git(['show', `${main}:${file}`]); texts.set(file, r.status === 0 ? r.stdout : null); } return texts.get(file)!; };
  let order: Map<number, number> | undefined;
  const lastLanded = (prs: readonly number[]): number | undefined => {
    if (!order) {
      order = new Map();
      const log = git(['log', '--first-parent', '--format=%s', main]);
      for (const [i, subject] of (log.status === 0 ? log.stdout.split('\n') : []).entries()) { const pr = Number(/\(#(\d+)\)$/u.exec(subject)?.[1] ?? /^Merge pull request #(\d+)\b/u.exec(subject)?.[1]); if (pr && !order.has(pr)) order.set(pr, i); }
    }
    return prs.length && prs.every(pr => order!.has(pr)) ? [...prs].sort((a, b) => order!.get(a)! - order!.get(b)!)[0] : undefined;
  };
  const gone = (pr: number, head: string, open: readonly string[], last = false): boolean => {
    const of = (text: string) => (asked.get(pr) ?? []).filter(r => r.head === head).flatMap(r => r.findings).filter(f => flat(f.text) === flat(text)).at(-1);
    return open.length > 0 && open.every(text => {
      const said = of(text)?.readers ?? [];
      return new Set(said.map(r => r.conversation)).size >= READERS && said.every(r => r.now === 'gone' && quoteStands(r.line, onMainNow(r.file)) && (!last || !!r.brought));
    });
  };
  const measured = (cell: string, sinceAt: string, from: string): 'green' | 'red' | undefined => {
    const p = proofs.get(cell);
    if (!p?.at || p.at <= sinceAt || git(['merge-base', '--is-ancestor', from, p.main]).status !== 0) return undefined;
    return p.outcome === 'main-red' ? 'red' : proofHolds(p) ? 'green' : undefined;
  };
  return Object.assign(round, { lastLanded, gone, measured, fingerprint: (cell: string, prs: readonly number[] = []) => {
    const p = proofs.get(cell);
    if (!p) return '';
    if (!prints.has(cell)) prints.set(cell, sha([p, readings.get(cell) ?? null]));
    const findings = prs.flatMap(pr => asked.get(pr) ?? []);
    return findings.length ? sha([prints.get(cell)!, findings]) : prints.get(cell)!;
  } });
}
export const readingMark = (r: CellReading): string => sha([r.cell, r.contractHash, r.sceneFiles, r.readers.map(x => [x.rows, x.goal])]).slice(0, 12); // not-policy: length of a short mark
