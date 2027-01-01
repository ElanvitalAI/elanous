// POST-LAND-FAIL-OPENS-REPAIR (DIRECTOR 12-23). «Land first, review after» is safe only when a FAIL after landing always becomes a
// repair. 12-23: of 633 lands of the day 214 were reviewed FAIL, and 95 had no repair — #48320 stopped the fleet that way. The
// post-land security pass opens a cell only for a land that carries its receipt line; every other land's FAIL was read by nobody.
//
// 세 얼굴: 관측 = <stateRoot>/land-graph/post-land-repair.json → `eln land graph status` line («수리 칸 없음 N» · 0 is normal) · 판단 근거 =
// main's own squash commits ⊕ the saved review of the head that landed ⊕ the rulings written for that head · 수복과 인계 = one P0 cell per
// PR with the findings word for word and no owner, so the fleet takes it. A read or write that fails is tried again on the next pass.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir, withOpsValues } from '../kit/ops-values/reader.js';
import { seatStateRoot } from '../seat/seat-identity.js';
import { tryAdvisoryFileLock } from '../storage/advisory-file-lock.js';
import { OTHER_BOARD, type RepairCellDeps } from './repair-cell.js';
import { lateWeakProofStatus } from './late-weak-proof.js';
import type { MainLandReads } from './post-land-main.js';

export interface PostLandRepairPolicy { readonly lookbackH: number; readonly perPass: number; readonly minGapSec: number; readonly remeasureGapSec: number }
export interface PostLandRepairPorts {
  readonly stateRoot: string;
  readonly policy: PostLandRepairPolicy;
  readonly main: MainLandReads;
  /** The review of this exact head, its findings word for word · null = none on file · 'unreadable' = on file, but it cannot be read. */
  review(pr: number, head: string): LandedReview | null | 'unreadable';
  /** PRs with a FAIL or an unreadable result (review files ⊕ review ledger) — only their heads are asked from the remote. */
  failed(prs: ReadonlySet<number>): { prs: readonly number[]; torn: ReadonlySet<number>; ledgerFails: ReadonlySet<string>; tornRows: number };
  /** A ruling written for this head says its findings do not block · null = the rulings cannot be read. */
  ruled(pr: number, head: string): boolean | null;
  readonly cells: Pick<RepairCellDeps, 'board' | 'add'>;
}
export interface LandedReview {
  readonly verdict: string; readonly findings: readonly string[]; readonly security: readonly string[];
  /** The result file is gone: the ledger kept these findings and it may have cut them. */
  readonly cut?: boolean;
}
export interface PostLandRepairState {
  readonly at: string; readonly unmeasured: string | null;
  /** Landed heads whose review is FAIL · of those with a repair cell · without one (0 is normal). */
  readonly failed: number; readonly celled: number; readonly missing: readonly number[]; readonly opened: readonly string[];
  /** Landed PRs whose head, review or findings could not be read: no cell yet, asked again. */
  readonly unread: readonly number[];
  /** Landed PRs with a FAIL on an earlier head and no review at all of the head that landed. */
  readonly unreviewed: readonly number[];
  /** Ledger rows so torn that not even their PR can be read. */
  readonly tornRows?: number;
}

const idOf = (pr: number): string => `POST-LAND-CORE-${pr}`;
const stateFile = (root: string): string => join(root, 'land-graph', 'post-land-repair.json');
/** When the last pass began. Written before it adds a cell: a pass that dies half way has used its round. */
const startFile = (root: string): string => join(root, 'land-graph', 'post-land-repair.started');
const STALE_MS = 3_600_000; // not-policy: a pass is due every minute, so an hour without one means none can run
export function readPostLandRepair(root: string): PostLandRepairState | null {
  try { return JSON.parse(readFileSync(stateFile(root), 'utf8')) as PostLandRepairState; } catch { return null; }
}
export function postLandRepairStatus(root: string, now = new Date()): string {
  const s = readPostLandRepair(root);
  if (!s) return '뒤 리뷰 불합격 미측정';
  if (!(now.getTime() - Date.parse(s.at) < STALE_MS)) return `뒤 리뷰 불합격 미측정 (마지막 점검 ${s.at})`;
  return (s.unmeasured ? `뒤 리뷰 불합격 미측정 (${s.unmeasured})` : `뒤 리뷰 불합격 ${s.failed} · 수리 칸 ${s.celled} · 수리 칸 없음 ${s.missing.length}${s.unread.length ? ` · 못 읽음 ${s.unread.length}` : ''}${s.unreviewed?.length ? ` · 착지 head 판정 없음 ${s.unreviewed.length}` : ''}${s.tornRows ? ` · 깨진 장부 줄 ${s.tornRows}` : ''}`) + lateWeakProofStatus(root);
}

export function loadPostLandRepairPolicy(path: string = join(policiesDir(), 'security-review.yaml')): PostLandRepairPolicy {
  const raw = (withOpsValues('security-review.yaml', parse(readFileSync(path, 'utf8'))) as { post_land_repair?: Record<string, unknown> } | null)?.post_land_repair ?? {};
  const num = (k: string): number => {
    const n = raw[k];
    if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) throw new Error(`security-review.yaml post_land_repair.${k} must be a positive number`);
    return n;
  };
  return { lookbackH: num('lookback_h'), perPass: num('per_pass'), minGapSec: num('min_gap_sec'), remeasureGapSec: num('remeasure_gap_sec') };
}

function saveState(stateRoot: string, now: Date, s: Omit<PostLandRepairState, 'at'>): PostLandRepairState {
  const row = { at: now.toISOString(), ...s }, file = stateFile(stateRoot);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.${process.pid}`, JSON.stringify(row)); renameSync(`${file}.${process.pid}`, file);
  return row;
}

/** One pass: a landed head whose review is FAIL, that no ruling cleared, and that has no cell yet, gets its cell. */
export function openPostLandRepairs(p: PostLandRepairPorts, now: Date): PostLandRepairState {
  const save = (s: Omit<PostLandRepairState, 'at'>): PostLandRepairState => saveState(p.stateRoot, now, s);
  const unread = (why: string) => save({ unmeasured: why, failed: 0, celled: 0, missing: [], opened: [], unread: [], unreviewed: [] });
  const lands = p.main.lands(now.getTime() - p.policy.lookbackH * 3_600_000);
  if (!lands.ok) return unread(lands.why);
  const { prs, torn, ledgerFails, tornRows } = p.failed(new Set(lands.lands.flatMap(l => l.pr ?? [])));
  const heads = p.main.heads(prs);
  if (!heads.ok) return unread(heads.why);
  const board = p.cells.board();
  if (!board) return unread('no current board');
  const bad: Array<{ pr: number; head: string } & LandedReview> = [], unreadPrs: number[] = [], unreviewed: number[] = [];
  for (const pr of prs) {
    // GitHub stops moving refs/pull/N/head when the PR is merged: the ref is the head that landed.
    const head = heads.heads.get(pr), review = head && !torn.has(pr) ? p.review(pr, head) : 'unreadable';
    if (review === 'unreadable') { unreadPrs.push(pr); continue; }
    if (!review) { (ledgerFails.has(`${pr}@${head}`) ? unreadPrs : unreviewed).push(pr); continue; }   // one torn row hides the whole ledger from its reader
    if (review.verdict.toLowerCase() !== 'fail') continue;
    if (!review.findings.length && !review.security.length) { unreadPrs.push(pr); continue; }
    const ruled = p.ruled(pr, head!);
    if (ruled === null) return unread('rulings unreadable');
    if (!ruled) bad.push({ pr, head: head!, ...review });
  }
  const missing: number[] = [], opened: string[] = [];
  let celled = 0;
  for (const b of bad) {
    const id = idOf(b.pr);
    if (board.ids.has(id)) { celled++; continue; }
    if (opened.length >= p.policy.perPass) { missing.push(b.pr); continue; }
    try { p.cells.add(board.version, repairCellInput(b)); celled++; opened.push(id); }
    catch (e) { // on another board = it has its cell · anything else is counted as missing and asked again on the next pass
      if (OTHER_BOARD.test(String(e))) celled++; else missing.push(b.pr);
    }
  }
  return save({ unmeasured: null, failed: bad.length, celled, missing, opened, unread: unreadPrs, unreviewed, tornRows });
}

/** What such a cell promises: one line for each finding, in the words of the review. The board refuses a machine's cell that does not say
 *  what is true when it is good again (12-31: 9 landed heads with a failed review stood without a cell). */
export function repairPromise(pr: number, findings: readonly string[]): { claims: string[]; doneCriterion: string } {
  const all = findings.map(f => `This finding of the review of #${pr} no longer holds on main, seen through the real entrance: ${f.replace(/\s+/gu, ' ').trim()}`);
  // A promise has at most four core rows (principles-lint core-edge-proof): the last one carries the rest.
  const claims = all.length > 4 ? [...all.slice(0, 3), all.slice(3).join(' · ')] : all; // not-policy: the shape of a goal contract
  return { claims, doneCriterion: all.join('\n') };
}

function repairCellInput(b: { pr: number; head: string } & LandedReview): Parameters<RepairCellDeps['add']>[1] {
  const id = idOf(b.pr), proof = { kind: 'sim', ref: `land/GOAL-${id}-PROOF`, status: 'new' } as const;
  const promise = repairPromise(b.pr, [...new Set([...b.findings, ...b.security])]);
  return {
    id, source: `PR #${b.pr}`, dispatchKind: 'code', priority: 'P0', origin: { by: 'generator', generator: 'post-land-core', purpose: 'work' },
    title: `Repair what the review of landed PR #${b.pr} found`,
    body: [`#${b.pr} is on main and its review of ${b.head} ended FAIL. Read each line on current main first: close it with the commit that repaired it, or repair it.`,
      ...(b.cut ? [`The review file of this head is gone and the ledger may have cut these lines. Where one ends in the middle, read the review comment on #${b.pr}.`] : []),
      '', ...b.findings.map(f => `- ${f}`),
      ...(b.security.length ? ['', 'Security findings (the repair is reviewed before it lands):', ...b.security.map(f => `- ${f}`)] : [])].join('\n'),
    doneCriterion: promise.doneCriterion,
    contract: {
      contract: 'goal-contract@1', sim: { device: 'land', status: 'exists' },
      core: promise.claims.map((claim, i) => ({ id: `C${i + 1}`, claim, security4: b.security.length ? 'unknown' as const : 'none' as const, proof })),
      edges: [{ id: 'E1', case: 'Inputs outside the reported failures keep their current results', expect: 'fixed', proof }],
      universe: [{ id: 'U1', universe: 'test', event: `Reproduce the reported failures of #${b.pr} with synthetic inputs`, proof }],
    },
  };
}

const DIR = 'review-results';
const resultFile = (stateRoot: string, pr: number, head: string): string => join(stateRoot, DIR, `pr-${pr}-${head.slice(0, 12)}.json`);
/** PRs of the set with a FAIL of any head in the result files or the review ledger · `torn` = a ledger row of theirs cannot be parsed ·
 *  `ledgerFails` = `<pr>@<head>` of the FAIL rows. */
export function failedReviews(stateRoot: string, prs: ReadonlySet<number>): { prs: number[]; torn: ReadonlySet<number>; ledgerFails: ReadonlySet<string>; tornRows: number } {
  let tornRows = 0;
  const out = new Set<number>(), torn = new Set<number>(), ledgerFails = new Set<string>();
  for (const f of existsSync(join(stateRoot, DIR)) ? readdirSync(join(stateRoot, DIR)) : []) {
    const pr = Number(/^pr-(\d+)-[0-9a-f]{12}\.json$/.exec(f)?.[1]);
    if (!prs.has(pr) || out.has(pr)) continue;
    try { if (String((JSON.parse(readFileSync(join(stateRoot, DIR, f), 'utf8')) as { verdict?: unknown }).verdict).toLowerCase() === 'fail') out.add(pr); }
    catch { out.add(pr); }
  }
  const ledger = join(stateRoot, 'stage-ledger', 'review.jsonl');
  if (existsSync(ledger)) for (const l of readFileSync(ledger, 'utf8').split('\n')) {
    if (!l.trim()) continue;
    const pr = Number(/"(?:pr"\s*:\s*"?|subject"\s*:\s*")(\d+)/.exec(l)?.[1]);
    if (pr && !prs.has(pr)) continue;
    try {
      const row = JSON.parse(l) as { subject?: unknown; meta?: { verdict?: unknown } };
      if (pr && String(row.meta?.verdict).toLowerCase() === 'fail') { out.add(pr); ledgerFails.add(String(row.subject)); }
    } catch { if (pr) torn.add(pr); else tornRows++; }
  }
  return { prs: [...new Set([...out, ...torn])], torn, ledgerFails, tornRows };
}

/** `read` decides the verdict (it cuts long findings) · the words come from the result file of that head when there is one. */
export function landedReview(stateRoot: string, pr: number, head: string,
  read: (pr: number, head: string) => { verdict: string; securityFindings: readonly string[]; mustFix?: readonly string[] } | null): LandedReview | null | 'unreadable' {
  let file: { headCommit?: unknown; verdict?: unknown; mustFix?: unknown; securityFindings?: unknown } | null = null;
  if (existsSync(resultFile(stateRoot, pr, head))) try { file = JSON.parse(readFileSync(resultFile(stateRoot, pr, head), 'utf8')); } catch { return 'unreadable'; }
  const r = read(pr, head);
  if (!r) return file ? 'unreadable' : null;   // a file that is no accepted review is not «never reviewed»
  const words = (v: unknown): string[] => (Array.isArray(v) ? v : []).flatMap(x => typeof x === 'string' ? x : typeof x?.text === 'string' ? x.text : typeof x?.title === 'string' ? x.title : []).filter(t => t.trim());
  const own = file?.headCommit === head, security = own && words(file!.securityFindings).length ? words(file!.securityFindings) : [...r.securityFindings];
  const must = own && words(file!.mustFix).length ? words(file!.mustFix) : [...r.mustFix ?? []];
  // The landed reading calls a PASS without a settled proof «fail»: with nothing open the reviewer's own word stands.
  const verdict = !security.length && !must.length && own && typeof file!.verdict === 'string' ? file!.verdict : r.verdict;
  return { verdict, findings: must, security, ...(own ? {} : { cut: true }) };
}

/** `REVIEW-<pr>-EDGE` / `-CARRY` rows name the head they were written for. */
export const rulingsPath = (): string => join(dirname(seatStateRoot()), 'seats', 'OP', 'DECISIONS-OP.tsv');
export function rulingReader(file = rulingsPath()): (pr: number, head: string) => boolean | null {
  let rows: string[] | null | undefined;
  return (pr, head) => {
    if (rows === undefined) try { rows = readFileSync(file, 'utf8').split('\n').filter(l => /REVIEW-\d+-(EDGE|CARRY)/.test(l)); } catch { rows = null; }
    return rows ? rows.some(l => new RegExp(`REVIEW-${pr}-(EDGE|CARRY)\\b`).test(l) && l.includes(head.slice(0, 10))) : null;
  };
}

/** The live pass · one process at a time, not more often than the policy's gap · null = too soon or another process is in it. A pass that
 *  could not finish says «미측정» with its reason and is tried again. */
export function runPostLandRepairs(stateRoot: string, make: (policy: PostLandRepairPolicy) => PostLandRepairPorts, now = new Date(), given?: PostLandRepairPolicy, also?: (policy: PostLandRepairPolicy) => void): PostLandRepairState | null {
  mkdirSync(join(stateRoot, 'land-graph'), { recursive: true });
  const release = tryAdvisoryFileLock(join(stateRoot, 'land-graph', 'post-land-repair.lock'));
  if (!release) return null;
  try {
    const policy = given ?? loadPostLandRepairPolicy(), last = readPostLandRepair(stateRoot);
    let began: string | undefined; try { began = readFileSync(startFile(stateRoot), 'utf8'); } catch { /* no pass yet */ }
    if ([last?.at, began].some(at => at && now.getTime() - Date.parse(at) < policy.minGapSec * 1000)) return null;
    writeFileSync(startFile(stateRoot), now.toISOString());
    const done = openPostLandRepairs(make(policy), now);
    also?.(policy);
    return done;
  } catch (e) {
    return saveState(stateRoot, now, { unmeasured: String(e).slice(0, 160), failed: 0, celled: 0, missing: [], opened: [], unread: [], unreviewed: [] });
  } finally { release(); }
}
