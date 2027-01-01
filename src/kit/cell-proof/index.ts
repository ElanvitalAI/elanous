// GREEN-BY-SCENE-PROOF: one machine proof per cell (the scene is red without the product change, green on main) and one reading of what
// the scene looks at take the place of an undo record per contract row. This file says what a proof is, stores it sealed, and decides.
import { needsRed, sensitiveContract, sensitiveGap } from './sensitive.js';
import type { SensitivityRecord } from './sensitivity-reading.js';
import { createHash } from 'node:crypto';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitAt } from '../../git-fs/smart-run.js';
import type { GoalContract } from '../goal-contract/index.js';
import { sceneRef } from '../goal-contract/settled.js';
import { sealRecord, sealedOnly } from '../undo-records/seal.js';
import { currentHashes, readScenesAhead, undoStoreRoot } from '../undo-records/store.js';
import { isUndoProductPath } from '../undo-records/product-path.js';
import { changedAmong, commitsOf } from './commits-of.js';
import { sameRunningCode, type Pair } from './same-run.js';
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
  readonly goal?: { readonly covers: 'whole' | 'detail' | 'less'; readonly text: string };
  /** What another conversation said about each critical point of this one: is it critical there too? Only for ordinary cells (sensitive.ts). */
  readonly checked?: { readonly brain: string; readonly conversation: string; readonly points: readonly CheckedPoint[] } }
export interface CheckedPoint { readonly row: string; readonly critical: boolean; /** the line of the scene that looks at the main result of the row */ readonly line: string; readonly text: string }
export interface EdgeHole { readonly row: string; readonly text: string }
export interface CellReading {
  readonly v: 1; readonly kind: 'reading'; readonly cell: string; readonly contractHash: string; readonly proofCommit: string;
  readonly sceneFiles: Readonly<Record<string, string>>; readonly readers: readonly OneReading[]; readonly verdict: ReadingVerdict;
  /** cells that carry a hole on: made before 12-31, and today only a card for a person */ readonly fu: readonly string[]; readonly at: string;
  /** EDGE-HOLES-STAND-AT-THE-CELL: what the scene does not look at yet, word for word */ readonly holes?: readonly EdgeHole[];
  /** the readers were told that the scene was not red without the change, and had to name the line that shows the promise */ readonly asked?: 'without-red';
}
/** EARLIER-FINDING-GONE-FROM-MAIN: what conversations that do not know of each other said about the findings of one landing, beside the code of main. */
export interface GoneSaid { readonly brain: string; readonly conversation: string; readonly now: 'gone' | 'alive' | 'unknown'; /** the line of main that makes the defect impossible */ readonly file: string; readonly line: string; readonly why: string;
  /** written by the door: the landing after the reviewed one that brought this line */ readonly brought?: { readonly pr: number; readonly commit: string } }
export interface GoneFindings { readonly v: 1; readonly kind: 'gone'; readonly pr: number; readonly head: string; readonly main: string; readonly findings: readonly { readonly text: string; readonly readers: readonly GoneSaid[] }[]; readonly at?: string }
/** EDGE-FINDING-READ-BY-TWO: a finding that the reviewer called an edge is still on main, and two conversations each name the rare situation it needs. */
export interface EdgeSaid { readonly brain: string; readonly conversation: string; readonly now: 'gone' | 'alive' | 'unknown'; /** does it go wrong in everyday use? null = cannot tell */ readonly everyday: boolean | null;
  /** what has to happen for it */ readonly situation: string; /** the line of main that shows it */ readonly file: string; readonly line: string }
export interface EdgeFindings { readonly v: 1; readonly kind: 'edge'; readonly cell: string; readonly pr: number; readonly head: string; readonly main: string;
  readonly findings: readonly { readonly text: string; /** the cell that carries the finding on, on the board before this line was written */ readonly fu: string; readonly readers: readonly EdgeSaid[] }[]; readonly at?: string }
/** Takes every edge answer about this landed head back; the follow-up cells stay. */
export interface EdgeUndone { readonly v: 1; readonly kind: 'edge-undone'; readonly pr: number; readonly head: string; readonly by: string; readonly why: string; readonly at?: string }
/** Rows that a review of the whole cell called broken and that its signature left open (requirement-judge/cell-review-rows.ts). */
export interface LeftRows { readonly v: 1; readonly kind: 'left'; readonly cell: string; readonly contractHash: string; readonly holes: readonly EdgeHole[]; readonly at: string }
export type ProofRecord = LeftRows | CellProof | CellReading | GoneFindings | EdgeFindings | EdgeUndone | InstalledRunReceipt | SensitivityRecord;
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

/** The points for which one reader calls a cell critical. `goal` = the promise asks for less than the goal. */
export function criticalPoints(reader: Pick<OneReading, 'rows' | 'goal'>): { readonly row: string; readonly text: string }[] {
  const bare = (r: RowReading): string => r.text.trim() || 'no check looks at the main result of this row';
  return [...reader.goal?.covers === 'less' ? [{ row: 'goal', text: reader.goal.text.trim() || 'the main result of the goal is missing in the promise' }] : [],
    ...reader.rows.filter(r => r.hole === 'critical' || r.row.startsWith('C') && !r.seen).map(r => ({ row: r.row, text: bare(r) }))];
}
/** What a critical point of an ordinary cell comes to (DIRECTOR 12-30). An edge or universe row never refuses by itself. A core row or the goal refuses when a second
 *  conversation calls it critical too; when that one shows the check that is there, the point goes into the follow-up cell. `open` = nobody was asked yet.
 *  Money, secrets, permissions, deletion, customers, in the promise or in the gap itself: one reader is enough, as before. */
export function weighed(reader: Pick<OneReading, 'rows' | 'goal' | 'conversation' | 'checked'>, ordinary: boolean): { readonly rows: readonly RowReading[]; readonly goal: OneReading['goal']; readonly open: { readonly row: string; readonly text: string }[] } {
  const points = ordinary ? criticalPoints(reader).filter(p => !sensitiveGap(p.text)) : [], open: { row: string; text: string }[] = [], small = new Set<string>();
  const said = reader.checked && reader.checked.conversation !== reader.conversation ? reader.checked.points : [];
  for (const p of points) {
    if (!p.row.startsWith('C') && p.row !== 'goal') { small.add(p.row); continue; }
    const other = said.find(x => x.row === p.row);
    if (!other) open.push(p); else if (!other.critical) small.add(p.row);
  }
  return { open, rows: reader.rows.map(r => small.has(r.row) ? { ...r, hole: 'edge' as const, seen: r.row.startsWith('C') || r.seen } : r),
    goal: reader.goal && small.has('goal') ? { ...reader.goal, covers: 'detail' } : reader.goal };
}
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
/** The verdict of one reader for this promise, with what the other conversation said about its critical points. A critical point nobody else looked at is no answer yet. */
export function readerVerdict(reader: Omit<OneReading, 'verdict'>, ids: readonly string[], ordinary: boolean): ReadingVerdict {
  const w = weighed(reader, ordinary), verdict = readingVerdict(w.rows, ids, w.goal), waiting = new Set(w.open.map(p => p.row));
  if (verdict !== 'critical' || !waiting.size) return verdict;
  // Another point of the same reading may refuse without anybody's word.
  return readingVerdict(w.rows.map(r => waiting.has(r.row) ? { ...r, hole: 'none' as const, seen: true } : r), ids, waiting.has('goal') && w.goal ? { ...w.goal, covers: 'whole' } : w.goal) === 'critical' ? 'critical' : 'no-answer';
}
export function jointVerdict(readers: readonly OneReading[]): ReadingVerdict {
  if (readers.some(r => r.verdict === 'critical')) return 'critical';
  if (new Set(readers.map(r => r.conversation)).size < READERS || readers.some(r => r.verdict === 'no-answer')) return 'no-answer';
  return readers.some(r => r.verdict === 'edge-hole') ? 'edge-hole' : 'enough';
}

/** The readings of one cell together. Two conversations that both see a critical point refuse, each is the other's second word. */
export function judgedReaders(readers: readonly Omit<OneReading, 'verdict'>[], ids: readonly string[], ordinary: boolean): { readonly readers: OneReading[]; readonly verdict: ReadingVerdict } {
  const own = readers.map(r => ({ ...r, verdict: readerVerdict(r, ids, ordinary) })), alone = own.filter(r => weighed(r, ordinary).open.length);
  if (new Set(alone.map(r => r.conversation)).size > 1) return { readers: own.map(r => alone.includes(r) ? { ...r, verdict: 'critical' as const } : r), verdict: 'critical' };
  return { readers: own, verdict: jointVerdict(own) };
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
/** The run that speaks for each cell: its newest one with an answer. A run that could not measure stands only where nothing else does.
 *  The judge, the reader and the store all ask here, so that they never look at two different runs. */
export function speakingProofs(records: readonly ProofRecord[]): Map<string, CellProof> {
  const proofs = new Map<string, CellProof>();
  for (const r of records) if (r.kind === 'proof' && (r.outcome !== 'cannot-measure' || (proofs.get(r.cell)?.outcome ?? 'cannot-measure') === 'cannot-measure')) proofs.set(r.cell, r);
  return proofs;
}
export function readProofRecords(root: string): ProofRecord[] {
  let text: string;
  try { text = readFileSync(proofsFile(root), 'utf8'); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []; throw e; }
  const lines = text.split('\n').filter(Boolean).flatMap(line => { try { return [JSON.parse(line) as ProofRecord]; } catch { return []; } });
  return sealedOnly(root, lines).records.map(r => r.kind === 'proof' ? withoutUnstarted(r) : r);
}

export type ProofState = { readonly state: 'accepted'; readonly at: string; /** when the proven change landed · told for a cell whose green was taken back */ readonly landedAt?: string; readonly note: string; readonly scenes: readonly string[]; /** names this reading for the person who confirms it */ readonly mark: string; /** main moved elsewhere since this main, and the scene was not run again */ readonly proven?: string; /** no check of the scene was red without the change: enough for an ordinary cell only */ readonly withoutRed?: true }
  /** measured and found wanting: no other road signs this cell either */
  | { readonly state: 'refused'; readonly why: string; /** a new run may say otherwise: the grid asks for it, and until it has spoken nothing signs */ readonly next?: 'prove'; /** proven and read well: only its follow-up cell is not on the board. The grid asks for it again */ readonly followUp?: true }
  /** no answer that holds now; other roads stay open, and the reason is told beside theirs */
  | { readonly state: 'waits'; readonly why: string; /** what the grid does about it (kit/grid/green-verify.ts) · absent = nothing: a landing or a binding has to change first */ readonly next?: 'prove' | 'read' | 'repair'; /** nobody read this promise with this scene yet */ readonly unread?: true }
  | { readonly state: 'none' };
/** The grid may order a run of the scene. */
export const asksForRun = (s: ProofState): boolean => s.state === 'none' || (s.state === 'waits' || s.state === 'refused') && s.next === 'prove';
export const RED_ON_MAIN = 'its scene is red on main';
export interface ProofRound {
  /** `loan`: a proof of the last hours may sign although main moved, as long as it did not move at the place of the landing */
  (cell: string, contract: GoalContract, prs: readonly number[], onBoard: (id: string) => boolean, loan?: { readonly now: Date }): ProofState;
  /** when the change of this cell's proof landed on main */
  readonly landedAt: (cell: string) => string | undefined;
  /** what a measurement written after `since`, on `from` or a later main, says about the scene of this cell */
  readonly measured: (cell: string, since: string, from: string, /** only what the scene did on main, also when the run proves nothing about the change */ onMain?: boolean) => 'green' | 'red' | undefined;
  /** what the store says about a cell and the findings of its landings, so that a new proof opens a remembered refusal */
  readonly fingerprint: (cell: string, prs?: readonly number[]) => string;
  /** The newest run of this cell says nothing else when it is made again: the promise, the scene and the product files are the same on main, and it took back the
   *  landing a run of today `takesBack` · `breaks`: a break nobody has tried yet is a new question. */
  readonly answered: (cell: string, contract: GoalContract, takesBack: () => { readonly pr: number; readonly commit: string } | undefined, breaks?: CellProof['breaks']) => boolean;
  /** the one of these landings that reached main last · undefined when one of them is not found there */
  readonly lastLanded: (prs: readonly number[]) => number | undefined;
  /** two conversations found every one of these findings gone from main, and the lines they quoted still stand there.
   *  `last`: the finding is on the last landing itself, so each quoted line must have come to main with a later landing. */
  readonly gone: (pr: number, head: string, open: readonly string[], last?: boolean) => boolean;
  /** the follow-up cell of a finding that two conversations called real but not of everyday life · undefined = it holds as before */
  readonly edge: (pr: number, head: string, finding: string) => string | undefined;
}
const equal = (a: Readonly<Record<string, string>> | undefined, b: Readonly<Record<string, string>> | undefined): boolean =>
  !!a && !!b && Object.keys(a).length > 0 && Object.keys(a).length === Object.keys(b).length && Object.keys(b).every(k => a[k] === b[k]);
const all = (runs: readonly SceneResult[], scenes: readonly string[]): boolean => scenes.length > 0 && scenes.every(s => runs.some(r => r.scene === s && r.green));
/** Red says something about the promise only when the code loaded and the check spoke. */
const measuresIt = (p: CellProof): boolean => {
  if (p.reverted.length > 0 && (!p.reverted.every(isUndoProductPath) || withoutChange(p) !== 'red')) return false;
  if (p.breaks !== undefined) {
    if (p.breaks.length < 1 || p.breaks.length > 3 || p.breaks.some(b => !isUndoProductPath(b.file) || !b.from || b.from === b.to)) return false; // not-policy: the contract permits one to three break entries
    if (withoutChange(p) !== 'red') return false;
    // Recorded event ids are evidence for the readers, not a machine gate. Older scenes
    // and scenes that record nothing remain judgeable by the two independent readings.
  }
  return p.reverted.length > 0 || p.breaks !== undefined;
};
/** The scene never began. The runner gives this as a red line, and it says nothing about the promise. */
export const NOT_STARTED = /^sandbox runner exited /u;
/** RUN-THAT-DID-NOT-START-IS-NOT-MEASURED: such a run carries no colour, wherever it stands: at the landing, without the change or on main. */
export const unstarted = (runs: readonly SceneResult[]): SceneResult[] => runs.map(r => !r.green && !r.crash && NOT_STARTED.test(r.line) ? { ...r, crash: true } : r);
/** A proof as it is read now, also one stored before that rule or sent by an older server: what never began was not measured. The record itself stays as it is. */
export function withoutUnstarted(p: CellProof): CellProof {
  if (![...p.with, ...p.without, ...p.onmain].some(r => !r.green && !r.crash && NOT_STARTED.test(r.line))) return p;
  const next = { ...p, with: unstarted(p.with), without: unstarted(p.without), onmain: unstarted(p.onmain) };
  if (p.outcome === 'main-red' && next.onmain.every(r => r.green || r.crash)) return { ...next, outcome: 'cannot-measure', cause: 'the scene does not start on main' };
  return p.outcome === 'proved' && next.without.some(r => r.crash) ? { ...next, outcome: 'cannot-measure', cause: 'the scene does not start without the change' } : next;
}
/** What really happened when the change was taken out: `nothing` = no check of the scene spoke. */
export const withoutChange = (p: Pick<CellProof, 'without'>): 'red' | 'passes' | 'nothing' => !p.without.length || unstarted(p.without).some(r => r.crash) ? 'nothing'
  : p.without.every(r => r.green) ? 'passes' : p.without.some(r => !r.green && !!r.line.trim()) ? 'red' : 'nothing';
/** Does the machine half stand? With the promise at hand the run without the change is a fact for the readers and no gate, except where a red is owed (`needsRed`). */
export const proofHolds = (p: CellProof, contract?: GoalContract): boolean => p.outcome === 'proved' && all(p.with, p.scenes) && all(p.onmain, p.scenes) && measuresIt(p)
  || !!contract && !needsRed(contract) && p.outcome !== 'main-red' && (p.reverted.length > 0 || !!p.breaks?.length) && p.reverted.every(isUndoProductPath)
    && all(p.with, p.scenes) && all(p.onmain, p.scenes) && [...p.with, ...p.onmain].every(r => r.green && !r.crash);
const short = (commit: string): string => commit.slice(0, 12); // not-policy: length of a short commit name

/** The files of a cell's scenes and of its product change at one commit. */
export function proofHashes(repo: string, commit: string, scenes: readonly string[], product: readonly string[]): { sceneFiles: Record<string, string>; productFiles: Record<string, string> } {
  const sceneFiles: Record<string, string> = {}, productFiles: Record<string, string> = {};
  for (const scene of scenes) { const h = currentHashes(repo, commit, scene, product, { omitUnreadableProducts: true, skipTypeImports: true }); Object.assign(sceneFiles, h.sceneFiles); Object.assign(productFiles, h.productFiles); }
  return { sceneFiles, productFiles };
}

/** Are the files of one scene the same on two commits, by the comparison a stored proof is held to? `files` = the ones it has on the later commit. */
export function sceneStands(repo: string, from: string, to: string, scene: string): { readonly stands: boolean; readonly files: readonly string[] } {
  const at = (commit: string): Record<string, string> => { try { return proofHashes(repo, commit, [scene], []).sceneFiles; } catch { return {}; } }, now = at(to);
  return { stands: equal(at(from), now), files: [...new Set(Object.keys(now).map(f => f.split('#')[0]!))] };
}

/** Reads the scene files of many cells together, before {@link proofHashes} is asked for them one cell at a time. */
export const proofFilesAhead = (repo: string, commit: string, scenes: readonly string[]): void => readScenesAhead(repo, commit, scenes, { skipTypeImports: true });

const redWord = (p: CellProof): string => `${RED_ON_MAIN}: ${p.onmain.find(r => !r.green)?.line.split('\n')[0] || p.cause}`;
const RED_DAY = 86_400_000;   // not-policy: a scene red on main is asked again once a day at the least
/** One view of the store per judge round. `looked`: the cells the round looks at (absent = every proven cell). `onBoard` says whether a follow-up cell is on the board; the signature itself reads it again. */
export function cellProofRound(repo: string, main: string, storeRoot: () => string = undoStoreRoot, looked?: ReadonlySet<string>): ProofRound {
  let records: ProofRecord[] = [];
  try { records = readProofRecords(storeRoot()); } catch { /* an unreadable store signs nobody */ }
  const proofs = speakingProofs(records), readings = new Map<string, CellReading>(), asked = new Map<number, GoneFindings[]>(), edges = new Map<number, (EdgeFindings | EdgeUndone)[]>();
  for (const r of records) if (r.kind === 'gone') asked.set(r.pr, [...asked.get(r.pr) ?? [], r]); else if (r.kind === 'edge' || r.kind === 'edge-undone') edges.set(r.pr, [...edges.get(r.pr) ?? [], r]); else if (r.kind === 'reading') readings.set(r.cell, r);
  /** The last two runs of each cell, whatever they said. */
  const runs = new Map<string, CellProof[]>(); for (const r of records) if (r.kind === 'proof') runs.set(r.cell, [...(runs.get(r.cell) ?? []).slice(-1), r]);
  const git = gitAt(repo), prints = new Map<string, string>(), changed = new Map<string, ReadonlySet<string> | null>();
  /** Files that differ between the main of a proof and the main of this round, of those its proofs name: one comparison for all cells proven on it. */
  const since = (from: string): ReadonlySet<string> | null => {
    // All of them in one start of git, the first time one is asked: 90 cells were proven on 90 mains, and a start of git for each took 80 s of a round.
    if (!changed.size) {
      const needs = new Map<string, Set<string>>();
      for (const p of new Set([...proofs.values(), ...[...runs.values()].map(r => r.at(-1)!)])) if (!looked || looked.has(p.cell)) {
        const named = needs.get(p.main) ?? new Set<string>(); needs.set(p.main, named);
        for (const f of [...Object.keys(p.sceneFiles ?? {}).map(f => f.split('#')[0]!), ...p.reverted, ...p.kept, ...(p.breaks ?? []).map(b => b.file)]) named.add(f);
      }
      for (const [at, files] of changedAmong(git, needs, main)) changed.set(at, files);
    }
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
  /** The scene files of a proof that differ on main, each with its two versions. */
  const movedPairs = (p: CellProof, moved: ReadonlySet<string>): Pair[] => Object.entries(p.sceneFiles ?? {}).filter(([f]) => moved.has(f.split('#')[0]!))
    .map(([f, print]) => ({ file: f.split('#')[0]!, a: { commit: p.main, print: f.includes('#') ? undefined : print }, b: { commit: main }, scene: Object.keys(p.sceneFiles!) }));
  /** The files that differ between a reading and a later proof of the same scene · undefined = they are not of the same files, or no proof tells where the read version stands. */
  const readPairs = (read: CellReading, p: CellProof): Pair[] | undefined => {
    const was = read.sceneFiles, now = p.sceneFiles ?? {}, files = Object.keys(now);
    if (!files.length || files.length !== Object.keys(was).length || files.some(f => !was[f])) return undefined;
    const differ = files.filter(f => was[f] !== now[f]); if (!differ.length) return [];
    const from = records.find((r): r is CellProof => r.kind === 'proof' && r.cell === p.cell && equal(r.sceneFiles, was))?.main;
    return from && !differ.some(f => f.includes('#')) ? differ.map(f => ({ file: f, a: { commit: from, print: was[f]! }, b: { commit: p.main, print: now[f]! }, scene: files })) : undefined;
  };
  const sameCode = sameRunningCode(git, main, () => [...proofs.values()].filter(p => !looked || looked.has(p.cell)).flatMap(p => {
    const moved = p.sceneFiles && since(p.main), read = readings.get(p.cell); return [...moved ? movedPairs(p, moved) : [], ...read ? readPairs(read, p) ?? [] : []];
  }));
  const readStands = (read: CellReading, p: CellProof): boolean => equal(read.sceneFiles, p.sceneFiles) || (readPairs(read, p) ?? []).some((_q, i, all) => i === 0 && all.every(sameCode));
  let mainBorn: number | undefined;
  const mainAt = (): number => { if (mainBorn === undefined) { const born = git(['show', '-s', '--format=%ct', main]); mainBorn = born.status === 0 ? Number(born.stdout.trim()) * 1000 : 0; } return mainBorn; };
  /** What of a proof moved on main. `loan`: only shared files or the product did, so a loan is possible. */
  const movedOf = (p: CellProof): { readonly why: string; readonly loan: boolean; /** nothing but the files every scene imports */ readonly shared?: boolean } | undefined => {
    const moved = since(p.main)!, scene = movedPairs(p, moved).filter(q => !sameCode(q)).map(q => q.file);
    const shared = scene.every(f => SHARED_BY_ALL_SCENES.has(f)); if (scene.length) return { why: 'the scene changed', loan: proofHolds(p) && shared, shared };
    return [...p.reverted, ...p.kept, ...(p.breaks ?? []).map(b => b.file)].some(f => moved.has(f)) ? { why: 'the product changed', loan: proofHolds(p) } : undefined;
  };
  /** Whatever moved since: a cell whose newest answering run was red on main is signed by no road until a new run says otherwise. Only the asking for that run changes. */
  const round: typeof judged = (cell, contract, prs, onBoard, loan) => {
    const said = judged(cell, contract, prs, onBoard, loan), p = proofs.get(cell);
    if (p?.outcome !== 'main-red') return said;
    const why = said.state !== 'waits' ? undefined : p.contractHash === contractHash(contract) && since(p.main) && p.sceneFiles && movedOf(p)?.shared ? 'a file that all scenes share changed since: measure it again' : said.why;
    if (why) return { state: 'refused', why: `${redWord(p)} · ${why}`, next: 'prove' };
    return p.at && mainAt() - Date.parse(p.at) > RED_DAY ? { state: 'refused', why: `${redWord(p)} · that run is more than a day old: measure it again`, next: 'prove' } : { state: 'refused', why: redWord(p) };
  };
  const judged = (cell: string, contract: GoalContract, prs: readonly number[], onBoard: (id: string) => boolean, loan?: { readonly now: Date }): ProofState => {
    const p = proofs.get(cell), read = readings.get(cell);
    if (!p) return { state: 'none' };
    if (p.contractHash !== contractHash(contract)) return again('the promise changed');
    if (promiseScenes(contract).some(ref => !p.scenes.includes(ref))) return again('the scene of a row changed');
    const moved = since(p.main);
    if (!moved || !p.sceneFiles || !p.productFiles) return { state: 'waits', why: 'the files of the scene proof cannot be compared with main' };
    const stale = movedOf(p);
    // Green can come back through a file the landing never touched. 12-30: 43 of 135 scenes written down as red ran green on main, and their cells stood still for up to six days.
    if (!stale) {
      const was = standing(p, read, contract, prs, onBoard);
      return was.state === 'accepted' && movedPairs(p, moved).length ? { ...was, note: `${was.note}, same running code of the scene, only types/comments changed since ${short(p.main)}` } : was;
    }
    // A scene that does not look at the promise does not begin to because the product moved: it is repaired first, and then its change asks for the new run.
    // And a scene that nobody has read to the end is read first: a reading is about the scene and the promise, and neither moved. 12-30: 934 of 2,769 runs in a day measured such a
    // cell again, mostly to grow old once more before a reader came. The signature still asks for a run on the files of that day, and it is made when the reading has passed.
    if (stale.why === 'the product changed') { const was = standing(p, read, contract, prs, onBoard); if (was.state === 'refused' && was.why.startsWith(CRITICAL) || was.state === 'waits' && (was.next === 'repair' || was.next === 'read')) return was; }
    const said = loan && stale.loan ? standing(p, read, contract, prs, onBoard) : undefined;
    return said?.state === 'accepted' && stillStands(p, moved, loan!.now) ? { ...said, proven: p.main, note: `${said.note}, main moved elsewhere since: signed without a new run, to be measured within three hours` } : again(stale.why);
  };
  /** The answer of a proof whose files are those of main. */
  const standing = (p: CellProof, read: CellReading | undefined, contract: GoalContract, prs: readonly number[], onBoard: (id: string) => boolean): ProofState => {
    if (p.outcome === 'main-red') return { state: 'refused', why: redWord(p) };
    if (p.outcome === 'scene-does-not-measure' && !p.breaks?.length && p.kept.length && !sensitiveContract(contract)) return { state: 'waits', why: `its landing only added product files; propose a break in them (${p.kept.slice(0, 3).join(', ')})`, next: 'prove' };
    if (!proofHolds(p, contract)) {
      return { state: 'waits', why: p.outcome === 'scene-does-not-measure' ? 'its scene stays green without the product change' : `the scene proof could not be measured: ${p.cause}`, next: p.outcome === 'scene-does-not-measure' ? 'repair' : 'prove' };
    }
    if (!prs.includes(p.pr)) return { state: 'waits', why: `the scene proof is of #${p.pr}, which is not bound to the cell` };
    if (!onMain(p.commit)) return { state: 'waits', why: `the proven landing ${short(p.commit)} is not on main` };
    // A reading that was told of a red says nothing about a scene that never was red.
    const seen = withoutChange(p), told = seen === 'red' || needsRed(contract) || read?.asked === 'without-red';
    if (!read || read.contractHash !== p.contractHash || !readStands(read, p) || !told) return { state: 'waits', why: 'the scene proof is not read yet', next: 'read', unread: true };
    const ids = promiseRows(contract).map(r => r.id), ordinary = !sensitiveContract(contract), verdict = judgedReaders(read.readers, ids, ordinary).verdict;
    if (verdict === 'critical') return { state: 'refused', why: `${CRITICAL}: ${read.readers.find(r => r.goal?.covers === 'less')?.goal?.text || read.readers.flatMap(r => r.rows).find(r => r.hole === 'critical' || (r.row.startsWith('C') && !r.seen))?.text || 'a core promise is not looked at'}` };
    if (verdict === 'no-answer') return { state: 'waits', why: read.readers.some(r => weighed(r, ordinary).open.length) ? 'one reader sees a critical gap: another one is asked about it' : `the scene proof needs ${READERS} readings`, next: 'read' };
    if (verdict === 'edge-hole' || read.verdict === 'edge-hole') {
      if (!read.fu.length && !read.holes?.length) return { state: 'refused', why: 'its scene has an edge gap and nothing written down says which' };
      const lost = read.fu.filter(id => !onBoard(id));
      if (lost.length) return { state: 'refused', why: `the follow-up cell ${lost.join(', ')} is not on the board`, followUp: true };
    }
    return { state: 'accepted', at: p.at ?? read.at, scenes: p.scenes, mark: readingMark(read), ...(seen !== 'red' && !needsRed(contract) ? { withoutRed: true as const } : {}),
      note: `scene proof of #${p.pr}: ${p.breaks?.length && seen === 'red' ? `red with ${p.breaks.length} product break(s)` : seen === 'red' || needsRed(contract) ? `red without ${p.reverted.length} product file(s)` : `green with the change (the run without it ${seen === 'passes' ? 'passes too' : 'says nothing'})`}, green on main ${short(p.main)}, ${read.readers.length} readings${read.readers.some(r => r.checked) ? ', a critical gap of one reader was not one for another' : ''}${read.fu.length ? `, follow-up ${read.fu.join(' ')}` : ''}${read.holes?.length ? `, ${read.holes.length} open edge(s), shown by eln release checklist holes ${p.cell}` : ''}` };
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
      return new Set(said.map(r => r.conversation.trim()).filter(Boolean)).size >= READERS && said.every(r => r.now === 'gone' && quoteStands(r.line, onMainNow(r.file)) && (!last || !!r.brought));
    });
  };
  const edge = (pr: number, head: string, finding: string): string | undefined => {
    let fu: string | undefined;
    for (const r of edges.get(pr) ?? []) if (r.head === head) fu = r.kind === 'edge-undone' ? undefined : r.findings.find(f => flat(f.text) === flat(finding))?.fu ?? fu;
    return fu;
  };
  const measured = (cell: string, sinceAt: string, from: string, onMain = false): 'green' | 'red' | undefined => {
    const p = proofs.get(cell);
    if (!p?.at || p.at <= sinceAt || git(['merge-base', '--is-ancestor', from, p.main]).status !== 0) return undefined;
    return p.outcome === 'main-red' ? 'red' : proofHolds(p) || onMain && all(p.onmain, p.scenes) ? 'green' : undefined;
  };
  const landedAt = (cell: string): string | undefined => {
    const p = proofs.get(cell), born = p && git(['show', '-s', '--format=%ct', p.commit]);
    return born?.status === 0 && born.stdout.trim() ? new Date(Number(born.stdout.trim()) * 1000).toISOString() : undefined; // not-policy: unit conversion
  };
  // 1 January 2027: 744 runs in five hours for 269 cells. 337 of them ran on the very files of the run before, 320 with the same answer, one cell 18 times, each time only because
  // main had moved elsewhere. A scene that stays green without the change says so once. A run that could not measure is made a second time: 5 of 101 such repeats proved the cell, none of them a third run.
  const answered: ProofRound['answered'] = (cell, contract, takesBack, breaks) => {
    const [last, before] = [...runs.get(cell) ?? []].reverse();
    if (!last?.sceneFiles || !last.productFiles || last.outcome !== 'scene-does-not-measure' && last.outcome !== 'cannot-measure') return false;
    if (last.contractHash !== contractHash(contract) || promiseScenes(contract).some(ref => !last.scenes.includes(ref)) || breaks && JSON.stringify(breaks) !== JSON.stringify(last.breaks)) return false;
    const now = (p: CellProof): boolean => { const moved = since(p.main); return !!moved && ![...Object.keys(p.sceneFiles!).map(f => f.split('#')[0]!), ...p.reverted, ...p.kept, ...(p.breaks ?? []).map(b => b.file)].some(f => moved.has(f)); };
    if (!now(last)) return false;
    if (!(last.outcome === 'scene-does-not-measure' || !!before && before.outcome === last.outcome && before.cause === last.cause && before.commit === last.commit && before.contractHash === last.contractHash
      && equal(before.sceneFiles ?? {}, last.sceneFiles) && equal(before.productFiles ?? {}, last.productFiles) && JSON.stringify(before.breaks) === JSON.stringify(last.breaks))) return false;
    // Another landing written on the cell later is a change nobody took back yet, also when it is an old one and no file moved.
    const landing = takesBack(); return landing?.pr === last.pr && landing.commit === (last.change ?? last).commit;
  };
  return Object.assign(round, { landedAt, lastLanded, gone, edge, measured, answered, fingerprint: (cell: string, prs: readonly number[] = []) => {
    const p = proofs.get(cell);
    if (!p) return '';
    if (!prints.has(cell)) prints.set(cell, sha([p, readings.get(cell) ?? null]));
    const findings = prs.flatMap(pr => [...asked.get(pr) ?? [], ...edges.get(pr) ?? []]);
    return findings.length ? sha([prints.get(cell)!, findings]) : prints.get(cell)!;
  } });
}
export const readingMark = (r: CellReading): string => sha([r.cell, r.contractHash, r.sceneFiles, r.readers.map(x => [x.rows, x.goal])]).slice(0, 12); // not-policy: length of a short mark

/** The edge gaps that stand open, by cell: those of its latest reading. The gaps of readings from before 12-31 stand in the words of the readers. */
export function openHoles(records: readonly ProofRecord[]): { readonly cell: string; readonly at: string; readonly holes: readonly EdgeHole[] }[] {
  const last = new Map<string, CellReading>(), left = new Map<string, LeftRows[]>();
  for (const r of records) if (r.kind === 'reading') last.set(r.cell, r); else if (r.kind === 'left') left.set(r.cell, [...left.get(r.cell) ?? [], r]);
  return [...new Set([...last.keys(), ...left.keys()])].flatMap(cell => {
    const r = last.get(cell), more = (left.get(cell) ?? []).filter(l => !r || l.contractHash === r.contractHash), at = [r?.at ?? '', ...more.map(l => l.at)].sort().at(-1)!;
    const read = r?.verdict !== 'edge-hole' ? [] : r.holes ?? [...new Map(r.readers.flatMap(x => [...x.rows.filter(row => row.hole === 'edge'), ...(x.goal?.covers === 'detail' ? [{ row: 'goal', text: x.goal.text }] : [])]).filter(h => h.text.trim()).map((h): [string, EdgeHole] => [h.text.trim(), { row: h.row, text: h.text.trim() }])).values()];
    const holes = [...new Map([...read, ...more.flatMap(l => l.holes)].map(h => [`${h.row} ${flat(h.text)}`, h])).values()];
    return holes.length ? [{ cell, at, holes }] : [];
  });
}
/** Written once: a gap that stands open at the cell already is not written again. */
export function leaveAtCell(root: string, cell: string, contract: GoalContract, holes: readonly EdgeHole[], now: Date): void {
  const open = new Set(openHoles(readProofRecords(root)).filter(h => h.cell === cell).flatMap(h => h.holes.map(x => flat(x.text)))), fresh = holes.filter(h => !open.has(flat(h.text)));
  if (fresh.length) writeProofRecord(root, { v: 1, kind: 'left', cell, contractHash: contractHash(contract), holes: fresh, at: now.toISOString() });
}
