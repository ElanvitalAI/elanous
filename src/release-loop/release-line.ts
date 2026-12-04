// RELEASE-LINE-SINGLE-SOURCE (0.4.5 P0 · 대표 12-04 17:46 «함대 정책 파일 포함해서 판을 올리고 나서 다 한 번에 일괄 수정을 해야 하는데,
// 퀵 버전이든 정식이든 매뉴얼이든 이것이 분산되어 있으면 놓치는 부분이 있을 것 같다»).
//
// S: the board pointer already has one record (release/current-board.json · CURRENT-RELEASE-ONE-SOURCE) — the release graph
//    flips it after every publish (daily 06:00 or a quick/urgent run) and `eln release current set` is the hand bump.
// C: config files never read it. graphs/policies/fleet-conductor.yaml said `versions: ['0.4.5']`, so after the flip the fleet
//    would have kept goaling a published board — every bump needed a hand edit nobody owned, and the next/cut/released
//    facts each lived in a different module.
// Q: one view of the line that code AND YAML derive from, so a bump touches one place?
// A: `releaseLine()` = { current (the board record) · working (past a done cut) · next N · cut · lastReleased } — read
//    fresh, composed only from the existing sources (no new state). YAML says `{board.current}` / `{board.working}` /
//    `{board.next:N}` / `{board.released}` and its loader runs `resolveBoardTokens` at load. `eln release line --json` shows it.
//    test/release-line-literal-guard.test.ts refuses a literal board version in a consumer file.
//
// 세 얼굴: 관측 = `eln release line` (every field + where it came from) ·
//          판단 근거 = the board record ⊕ schedule rows ⊕ cut evidence ⊕ release.json (facts only · no LLM) ·
//          수복과 인계 = an unreadable fact falls back exactly like the existing readers (record → graph → package); a token
//          that cannot resolve throws at load, so a policy never runs on a half-filled value.
import { activeBoardVersion, rawBoardVersion, readBoardPointer } from '../ops-dashboard/current-version.js';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { releaseLedgerRoot } from '../instance/resolve.js';
import { compareBoardVersions, isBoardVersion, readBoardRecord, type BoardRecord } from './current-board.js';
import { readSchedules, releasedVersion } from './feature-store.js';
import { nextReleaseAfter, type NextReleaseSource } from './release-next.js';
import { liveCutEvidence, liveWorkingVersion, type CutEvidence, type WorkingVersionReason } from './working-version.js';

export interface ReleaseLine {
  /** The current board (record → release.graph.version → package) — release tooling's «current». */
  readonly current: string;
  readonly source: 'board' | 'graph' | 'package';
  /** The board hands work on: past a done cut it is the next scheduled release (WORK-NEXT-AFTER-CUT). */
  readonly working: string;
  readonly workingReason: WorkingVersionReason;
  /** The releases after `working`, in order (policy transition → schedule → next patch per step). */
  readonly next: ReadonlyArray<{ readonly version: string; readonly source: NextReleaseSource }>;
  /** The release schedule rows above `working` (ascending) — the boards that exist to be read (an unscheduled +1 is not one). */
  readonly scheduled: readonly string[];
  /** The newest done cut walked past, or the current board's own cut when it already happened. null = not cut yet. */
  readonly cut: { readonly version: string; readonly evidence: CutEvidence } | null;
  /** The newest published release (release.json with publishedAt) · null = none in this universe. */
  readonly lastReleased: string | null;
  readonly record: BoardRecord | null;
  /** One human line. */
  readonly line: string;
}

export interface ReleaseLineDeps {
  readonly ledgerRoot?: string;
  readonly current?: () => string;
  readonly pointerSource?: () => ReleaseLine['source'];
  readonly working?: (board: string) => { version: string; reason: WorkingVersionReason; passed: readonly { version: string; evidence: CutEvidence }[] };
  readonly next?: (after: string) => { version: string; source: NextReleaseSource };
  readonly cutEvidence?: (version: string) => CutEvidence | null;
  readonly released?: () => string;
  readonly schedules?: () => readonly string[];
}

/** The whole line, read fresh on every call. `nextCount` = how many releases after `working` to list (≥ 0). */
export function releaseLine(nextCount = 3, deps: ReleaseLineDeps = {}): ReleaseLine {
  const ledgerRoot = deps.ledgerRoot ?? releaseLedgerRoot();
  const record = readBoardRecord(ledgerRoot);
  const pointer = deps.current ? null : readBoardPointer(ledgerRoot);
  const current = deps.current ? deps.current() : rawBoardVersion(() => pointer);
  // no record but a pointer = the legacy release.graph.version answered (readBoardPointer's second source)
  const source = deps.pointerSource ? deps.pointerSource() : record ? 'board' : pointer ? 'graph' : 'package';
  let w: { version: string; reason: WorkingVersionReason; passed: readonly { version: string; evidence: CutEvidence }[] };
  try { w = deps.working ? deps.working(current) : liveWorkingVersion({ board: current, ledgerRoot }); }
  catch { w = { version: current, reason: 'board', passed: [] }; }
  const nextOf = deps.next ?? ((v: string) => nextReleaseAfter(v, { ledgerRoot }));
  const next: Array<{ version: string; source: NextReleaseSource }> = [];
  let at = w.version;
  for (let i = 0; i < Math.max(0, Math.floor(nextCount)); i++) { const n = nextOf(at); next.push(n); at = n.version; }
  const passed = w.passed.at(-1);
  let cut: ReleaseLine['cut'] = passed ? { version: passed.version, evidence: passed.evidence } : null;
  if (!cut) {
    let ev: CutEvidence | null = null;
    try { ev = (deps.cutEvidence ?? ((v: string) => liveCutEvidence(v)))(current); } catch { ev = null; }
    if (ev) cut = { version: current, evidence: ev };
  }
  let rows: readonly string[] = [];
  try {
    rows = deps.schedules ? deps.schedules() : existsSync(join(ledgerRoot, 'release', 'features.sqlite')) ? readSchedules(ledgerRoot).map((r) => r.version) : [];
  } catch { rows = []; }
  const scheduled = [...new Set(rows.map((v) => v.trim()))].filter((v) => isBoardVersion(v) && compareBoardVersions(v, w.version) > 0).sort(compareBoardVersions);
  let lastReleased: string | null = null;
  try { lastReleased = (deps.released ?? (() => releasedVersion(ledgerRoot)))() || null; } catch { lastReleased = null; }
  const line = `현재 판 ${current} (${source}) · 작업 판 ${w.version}${w.reason === 'board' ? '' : ` (${w.reason})`} · 다음 ${next.map(n => n.version).join(' → ') || '-'}`
    + ` · 컷 ${cut ? `${cut.version} (${cut.evidence})` : '-'} · 마지막 발행 ${lastReleased ?? '-'}`;
  return { current, source, working: w.version, workingReason: w.reason, next, scheduled, cut, lastReleased, record, line };
}

/** The boards a reader walks: the working board, then the next `lookahead` SCHEDULED boards (the fleet conductor's boards ·
 *  the same walk as `eln work next` · kit/work-pull pullBoards). Throws nothing; an unreadable schedule = the working board. */
export function releaseBoards(lookahead: number, line: Pick<ReleaseLine, 'working' | 'scheduled'> = releaseLine(0)): string[] {
  return [line.working, ...(isBoardVersion(line.working) ? line.scheduled.slice(0, Math.max(0, Math.floor(lookahead))) : [])];
}

// ── YAML tokens ──────────────────────────────────────────────────────────────────────────────────────────────────────
/** `{board.current}` · `{board.working}` · `{board.released}` · `{board.next}` (= next:1) · `{board.next:N}`. */
export const BOARD_TOKEN = /\{board\.(current|working|released|next)(?::(\d+))?\}/gu;
const WHOLE_TOKEN = /^\{board\.(current|working|released|next)(?::(\d+))?\}$/u;

/** The view a token reads. `releaseLine()` satisfies it; tests pass a literal one. */
export type BoardTokenView = Pick<ReleaseLine, 'current' | 'working' | 'lastReleased'> & { readonly next: ReadonlyArray<{ readonly version: string }> };

function tokenValues(view: BoardTokenView, name: string, n: string | undefined): string[] {
  if (name === 'current') return [view.current];
  if (name === 'working') return [view.working];
  if (name === 'released') {
    if (!view.lastReleased) throw new Error('release line: {board.released} — nothing published in this universe');
    return [view.lastReleased];
  }
  const count = n === undefined ? 1 : Number(n);
  if (!Number.isInteger(count) || count < 1) throw new Error(`release line: {board.next:${n}} — N must be ≥ 1`);
  if (view.next.length < count) throw new Error(`release line: {board.next:${count}} — only ${view.next.length} next releases known`);
  return view.next.slice(0, count).map(x => x.version);
}

/** How many next releases a document asks for (so the loader reads just enough of the line). */
export function boardTokensNextDepth(doc: unknown): number {
  let depth = 0;
  const walk = (v: unknown): void => {
    if (typeof v === 'string') { for (const m of v.matchAll(BOARD_TOKEN)) if (m[1] === 'next') depth = Math.max(depth, m[2] ? Number(m[2]) : 1); }
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(doc);
  return depth;
}

/**
 * Resolve board tokens in a parsed YAML/JSON document (a new value; the input is not changed). A list item that is exactly
 * one token is spliced with all its versions (`['{board.working}', '{board.next:2}']` → three versions); inside any other
 * string a token becomes its versions joined by `,` (`{board.next:N}` in a scalar = the first N). Keys are not touched.
 */
export function resolveBoardTokens<T>(doc: T, view: BoardTokenView): T {
  const inString = (s: string): string => s.replace(BOARD_TOKEN, (_m, name: string, n: string | undefined) => tokenValues(view, name, n).join(','));
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return inString(v);
    if (Array.isArray(v)) return v.flatMap((item) => {
      const whole = typeof item === 'string' ? WHOLE_TOKEN.exec(item) : null;
      return whole ? tokenValues(view, whole[1]!, whole[2]) : [walk(item)];
    });
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(doc) as T;
}

/** The live load: resolve `doc`'s board tokens against `releaseLine()` (read only when the document has a token). */
export function resolveBoardTokensLive<T>(doc: T, line: () => BoardTokenView = () => releaseLine(Math.max(1, boardTokensNextDepth(doc)))): T {
  if (!JSON.stringify(doc ?? null).match(BOARD_TOKEN)) return doc;
  return resolveBoardTokens(doc, line());
}

/** Readers that want the plain current board keep `activeBoardVersion()`; re-exported so a consumer has one import. */
export { activeBoardVersion };
