// PREGATE-RESUBMIT-ORPHAN-HEAD — the steward's pregate rows without the retired eln OP TUI.
// S: 12-18 17:2x 93 non-draft open PRs had no pregate receipt on their current head. The steward that re-asks a pregate when a
//    head moves was mounted only inside the eln OP TUI (retired 12-07), and even there it mailed the author seat (OP · a hand
//    with no body) — the request evaporated.
// A: a pregate-only sweep on an existing LLM-0 tick (graphs/triggers/pregate-receipt-collect.yaml · every 3 min · after the HQ
//    receipt pull): open PRs ⊕ HQ PREGATE-GREEN lanes → pregate rows (matching-table pregateRows · the full table's own rule) →
//    one pregate-light job per (pr, head) on the gate desk (steward-live requestPregate · by = author seat · UNKNOWN → steward).
// 세 얼굴: 관측 = the sweep's JSON line (rows · submitted · reused · failed) ⊕ desk events `submitted` by the author seat ·
//   판단 근거 = no same-head GREEN lane at HQ for a non-draft PR · 수복과 인계 = a desk refusal falls back to the old mail (fail-open)
//   and is counted `failed`; the desk itself reaps · retries · expires (job-kinds.yaml pregate-light).
import { readdirSync, statSync } from 'node:fs';
import type { PrIn } from './matching-table.js';
import { pregateRows } from './matching-table.js';
import { liveStewardRequests, type StewardDeskSubmit, type StewardSentLookup } from './steward-live.js';

export interface PregateSweepDeps {
  readonly reserve?: (heads: import('./pregate-reservations.js').ReservedHead[]) => void;
  readonly prs: readonly PrIn[];
  readonly greenLanes: readonly string[];
  readonly knownSeats: ReadonlySet<string>;
  readonly desk: StewardDeskSubmit;
  /** NEW desk jobs per tick (an already-open job for the same head does not count). */
  readonly maxNew: number;
  /** Fallback mail when the desk throws (the old steward request · the msg ledger). Absent = no mail. */
  readonly post?: Parameters<typeof liveStewardRequests>[0];
  /** Ledger dedupe of the fallback mail (same PR head inside pregate_same_head_window_min = not mailed again). */
  readonly sent?: StewardSentLookup;
  readonly log?: (event: string, data: Record<string, unknown>) => void;
}

export interface PregateSweepResult {
  readonly rows: number;
  readonly submitted: ReadonlyArray<{ pr: number; head: string; by: string; key: string }>;
  readonly reused: number;
  readonly failed: ReadonlyArray<{ pr: number; why: string }>;
  readonly deferred: number;
}

/** One pass: every pregate row → the desk (oldest PR first) until `maxNew` new jobs. Never throws. */
export function runStewardPregateSweep(d: PregateSweepDeps): PregateSweepResult {
  const rows = pregateRows(d.prs, d.greenLanes, d.knownSeats);
  const submitted: Array<{ pr: number; head: string; by: string; key: string }> = [];
  const failed: Array<{ pr: number; why: string }> = [];
  const unsubmitted: typeof rows[number][] = [];
  let reused = 0;
  let deferred = 0;
  // The desk outcome of the current row, read back from the wrapped door (requestPregate keeps its boolean contract).
  let last: { key: string; reused: boolean; requeued: boolean; by: string } | null = null;
  let lastError: string | null = null;
  const desk: StewardDeskSubmit = (job) => {
    try { const r = d.desk(job); last = { ...r, by: job.by }; return r; }
    catch (error) { lastError = String((error as Error)?.message ?? error).slice(0, 160); throw error; }
  };
  const steward = liveStewardRequests(d.post ?? (() => undefined), 'OP', {}, d.sent ? { sent: d.sent, ...(d.log ? { log: d.log } : {}) } : undefined, desk);
  for (const [i, row] of rows.entries()) {
    if (submitted.length >= d.maxNew) { deferred = rows.length - i; break; }
    last = null; lastError = null;
    try { steward.requestPregate!({ id: `PG-${row.pr}`, ...row }); }
    catch (error) { lastError = String((error as Error)?.message ?? error).slice(0, 160); }
    const outcome = last as { key: string; reused: boolean; requeued: boolean; by: string } | null;
    if (outcome && !outcome.reused) submitted.push({ pr: row.pr, head: row.head, by: outcome.by, key: outcome.key });
    else if (outcome) reused += 1;
    else {
      failed.push({ pr: row.pr, why: lastError ?? 'no full head sha' });
      unsubmitted.push(row);
    }
  }
  if (d.reserve) {
    try { d.reserve(unsubmitted.concat(rows.slice(rows.length - deferred)).map(r => ({ pr: r.pr, head: r.headSha ?? '' }))); }
    catch (error) { if (d.maxNew === 0) throw error; d.log?.('pregate-reservations-unwritten', { error: String(error) }); }
  }
  return { rows: rows.length, submitted, reused, failed, deferred };
}

/** Every open PR, all pages, oldest first (REST `pulls` · created asc) — `gh pr list --limit N` returns the NEWEST N, so past N
 *  open PRs the oldest would never be read (r1 must ③). One JSON object per line (`--jq`). */
export const OPEN_PR_PAGES_ARGS = ['api', '--paginate', 'repos/{owner}/{repo}/pulls?state=open&sort=created&direction=asc&per_page=100',
  '--jq', '.[] | {number, branch: .head.ref, headSha: .head.sha, isDraft: .draft, title}'] as const;

/** The `--jq` lines → PRs. A line that is not a PR object throws (a half-read listing must not look like «fewer PRs»). */
export function parseOpenPrPages(stdout: string): PrIn[] {
  return stdout.split('\n').filter((l) => l.trim()).map((line) => {
    const o = JSON.parse(line) as { number?: unknown; branch?: unknown; headSha?: unknown; isDraft?: unknown; title?: unknown };
    if (typeof o.number !== 'number' || typeof o.branch !== 'string' || typeof o.headSha !== 'string' || typeof o.isDraft !== 'boolean')
      throw new Error(`open PR page: not a PR line (${line.slice(0, 80)})`);
    return { number: o.number, branch: o.branch, headSha: o.headSha, isDraft: o.isDraft, title: typeof o.title === 'string' ? o.title : '' };
  });
}

/** HQ receipt lanes. A missing or unreadable dir throws (r1 must ②: «no dir» is not «no receipts» — every PR would be resubmitted). */
export function readGreenLaneDir(dir: string): string[] {
  if (!statSync(dir).isDirectory()) throw new Error(`receipt dir is not a directory: ${dir}`);
  return readdirSync(dir);
}

export interface PregateSweepIo {
  listPrs(): Promise<readonly PrIn[]>;
  readGreenLanes(): Promise<readonly string[]>;
  knownSeats(): Promise<ReadonlySet<string>>;
  maxNew(): number;
  readonly reserve?: PregateSweepDeps['reserve'];
  readonly desk: StewardDeskSubmit;
  readonly post?: PregateSweepDeps['post'];
  readonly sent?: StewardSentLookup;
  readonly log?: (event: string, data: Record<string, unknown>) => void;
}
export type PregateSweepIoResult = PregateSweepResult & { readonly unmeasured: readonly string[] };

const short = (error: unknown): string => String((error as Error)?.message ?? error).split('\n')[0]!.slice(0, 80);

/** One tick through its IO: any unreadable source (PRs · receipt lanes · policy) = nothing submitted, named in `unmeasured`.
 *  Unreadable org seats only lose the author attribution (by = steward). Never throws. */
export async function runPregateSweepIo(io: PregateSweepIo): Promise<PregateSweepIoResult> {
  const unmeasured: string[] = [];
  const blind: PregateSweepResult = { rows: 0, submitted: [], reused: 0, failed: [], deferred: 0 };
  let prs: readonly PrIn[] = [];
  let greenLanes: readonly string[] = [];
  let knownSeats: ReadonlySet<string> = new Set();
  let maxNew = 0;
  try { prs = await io.listPrs(); } catch (error) { unmeasured.push(`prs(${short(error)})`); }
  try { greenLanes = await io.readGreenLanes(); } catch (error) { unmeasured.push(`green-lanes(${short(error)})`); }
  try { maxNew = io.maxNew(); } catch (error) { unmeasured.push(`policy(${short(error)})`); }
  try { knownSeats = await io.knownSeats(); } catch (error) { io.log?.('steward-pregate-seats-unread', { error: short(error) }); }
  if (unmeasured.length) { io.log?.('steward-pregate-blind', { unmeasured }); return { ...blind, unmeasured }; }
  const result = runStewardPregateSweep({ prs, greenLanes, knownSeats, reserve: io.reserve, desk: io.desk, maxNew, ...(io.post ? { post: io.post } : {}), ...(io.sent ? { sent: io.sent } : {}), ...(io.log ? { log: io.log } : {}) });
  return { ...result, unmeasured };
}
