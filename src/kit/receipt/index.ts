// kit/receipt — RECEIPT-KIT-ONE (0.4.3 P2 · single reader/writer for pregate, judgment, and land receipts).
// Consolidates duplicated PREGATE-GREEN / PREGATE-RED receipt scanning and JSON parsing across:
//   - land-graph (`src/cli/land-graph-cli.ts`)
//   - judge-butler (`src/judge-butler/live.ts` via landDeps.receipt)
//   - throughput-controller (`src/loops/throughput-controller-live.ts`)
//   - steward space sources (`src/steward/space/sources.ts`)
//   - feature-overlap (`src/kit/feature-overlap/live.ts`)
//   - run-lifecycle-shared (`src/loop-agent/bodies/run-lifecycle-shared.ts`)
//
// 세 얼굴:
//   관측 = typed PregateReceipt · PregateSummaryRow · RecentPregateReceipt · JSONL receipt rows
//   판단 근거 = single receipt.json / SUMMARY.json schema validation (fail-closed null on malformed/mismatched PR)
//   수복과 인계 = atomic writePregateReceipt + appendReceiptRow for isolated test universes & live writers
import { mainReceiptFieldsWhy, type RawMainReceiptFields } from '../../land-graph/receipt-rules.js';
import { customerNameRefusal } from './customer-name.js';
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { greenPregateSteps, loadReceiptDeltaPolicy, type PregateDeltaLink } from '../../cli/receipt-delta.js';
import type { Receipt } from '../../land-graph/land-graph.js';
import { withFileLockSync } from '../../storage/file-lock.js';
import { contractFromDocument } from '../goal-contract/index.js';
import { appendWithPrIndex, isValidPr, lookupPrCard, type ReceiptPrCard } from './pr-index.js';

export type PregateLane = 'PREGATE-GREEN' | 'PREGATE-RED';

export interface PregateStepRow {
  readonly name: string;
  readonly exit: number | null;
}

export interface PregateReceipt extends Receipt {
  readonly pr?: number;
  readonly status?: string;
  readonly tscExit?: number | null;
  readonly deltaDepth?: number;
  readonly mtimeMs?: number;
}

export interface PregateLaneSummary {
  readonly id: string;
  readonly dir: string;
  readonly pr: number | null;
  readonly head: string;
  readonly host: string;
  readonly at: number;
  readonly status: string;
  readonly mode: string | null;
  readonly minutes: number | null;
  readonly stages: readonly string[];
}

export interface RecentPregateReceipt {
  readonly dir: string;
  readonly name: string;
  readonly pr: number;
  readonly head: string;
  readonly head12: string;
  readonly host: string;
  readonly status: string;
  readonly atMs: number;
  readonly tscExit: number | null;
  readonly hasTscStep: boolean;
  readonly unreadable: boolean;
}

interface RawPregateReceipt extends RawMainReceiptFields {
  readonly delta?: unknown;
  readonly measuredMain?: unknown;
  readonly landingMeasured?: { readonly commit?: unknown };
  pr?: unknown;
  head?: unknown;
  base?: unknown;
  host?: unknown;
  retryOfHost?: unknown;
  status?: unknown;
  focused?: unknown;
  rawDir?: unknown;
  steps?: unknown;
  rawSha256?: unknown;
  grade?: unknown;
  focusedBaseline?: unknown;
  failure?: unknown;
  patchId?: unknown;
  patchIdVerbatim?: unknown;
  contractScenes?: unknown;
  coreProof?: unknown;
}

const pregateDirPattern = /^(\d+|x)-([0-9a-f]{6,40})-([a-z0-9._-]+?)(?:-(\d{6}))?$/iu;
const sha40Pattern = /^[0-9a-f]{40}$/u;
const head12Len = 12; // 출처: 내부 문서 `YAML-SYSTEM` §3 (12-hex pregate receipt dir prefix)

/** `<seatState>/RES/evidence` */
export function pregateEvidenceDir(seatState: string): string {
  return join(seatState, 'RES', 'evidence');
}

/** `<seatState>/RES/evidence/<PREGATE-GREEN|PREGATE-RED>` */
export function pregateLaneDir(lane: PregateLane, seatState: string): string {
  return join(pregateEvidenceDir(seatState), lane);
}

/** LAND-GATE-REQUIRE-CONTRACT-SCENE: the receipt's contract-scene verdict.
 *  A worker records `{ status }` · a launcher core-proof RED records the absent line in `failure` ·
 *  anything else was never checked, so a scene-less PR cannot read as proved. */
export function contractScenesOf(r: { readonly contractScenes?: unknown; readonly coreProof?: unknown; readonly failure?: unknown; readonly steps?: unknown }): 'green' | 'red' | 'absent' | undefined {
  const recorded = r.contractScenes;
  const status = recorded && typeof recorded === 'object' && !Array.isArray(recorded)
    ? (recorded as { status?: unknown }).status : recorded;
  // Said in the receipt for the judge of the cell (coreSceneNote): missing, red on main too, or not measured. It stops no landing.
  if (status === 'noted') return undefined;
  if (status === 'red' || status === 'unmeasured') return 'red';
  if (typeof r.failure === 'string' && r.failure.includes('core-proof-absent:')) return 'red';
  const steps = Array.isArray(r.steps) ? r.steps as Array<{ name?: unknown; exit?: unknown }> : [];
  if (steps.some(step => (step?.name === 'core-proof' || step?.name === 'contract-scenes') && step.exit !== 0)) return 'red';
  if (status === 'green') return 'green';
  if (r.coreProof === 'pass' && status === 'none-planned') return 'green';
  // The check ran (a token or a pass was recorded) but named no green scene — not proved.
  if (r.coreProof !== undefined || recorded !== undefined) return 'absent';
  return undefined;
}

/** The head-vs-main comparison of a receipt's focused stage, as `{ mine, onMain, newFailures[] }`.
 *  JUDGE-READS-DESK-BASELINE (12-22 18:03 KST: 14 cells refused «focused exit 0 (N pass M fail)» on a passing receipt whose own
 *  comparison said 0 new): the desk's light pregate wrote the same measurement as `{ newRed[], preexisting[] }` and no reader took it.
 *  Those names are read here. An errored, partly unknown or malformed comparison stays unread, and so does «0 new» on a receipt that
 *  did not pass — another stage failed there, and the failures counted in its log may be that stage's. */
export function focusedBaselineOf(v: unknown, passed: boolean): NonNullable<Receipt['focusedBaseline']> | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const o = v as Record<string, unknown>;
  const names = (x: unknown): x is string[] => Array.isArray(x) && x.every(n => typeof n === 'string');
  if (o.error !== undefined || (o.unknown !== undefined && !(Array.isArray(o.unknown) && !o.unknown.length))) return undefined;
  if (typeof o.mine === 'number' && typeof o.onMain === 'number' && Array.isArray(o.newFailures)) {
    const newFailures = o.newFailures.map(String);
    // Since #50562 the desk writes both spellings of the one list; remote pregate writes `newRed` as a count. If they disagree, neither can be trusted.
    const validNewRed = o.newRed === undefined
      || (typeof o.newRed === 'number' ? o.newRed === newFailures.length
        : names(o.newRed) && JSON.stringify([...o.newRed].sort()) === JSON.stringify([...newFailures].sort()));
    if (!validNewRed) return undefined;
    if (!newFailures.length && !passed) return undefined;
    return { mine: o.mine, onMain: o.onMain, newFailures };
  }
  if ('mine' in o || 'newFailures' in o) return undefined;
  if (!names(o.newRed) || !names(o.preexisting) || (!o.newRed.length && !passed)) return undefined;
  return { mine: o.newRed.length + o.preexisting.length, onMain: o.preexisting.length, newFailures: [...o.newRed] };
}

/** Why `focusedBaselineOf` could not use the comparison, for the person the held cell is handed to. */
export function baselineUnreadWhy(v: unknown, passed: boolean): string {
  if (!v || typeof v !== 'object') return 'the receipt has no comparison with main';
  const o = v as Record<string, unknown>, names = (x: unknown) => Array.isArray(x) && x.every(n => typeof n === 'string');
  if (o.error !== undefined) return `the comparison with main failed: ${String(o.error).slice(0, 120)}`;
  if (o.unknown !== undefined && !(Array.isArray(o.unknown) && !o.unknown.length)) {
    const unknown = Array.isArray(o.unknown) ? o.unknown : [o.unknown];
    return `not compared with main: ${unknown.slice(0, 2).map(String).join(', ')}`;
  }
  const desk = !('mine' in o || 'newFailures' in o);
  for (const k of desk ? ['newRed', 'preexisting'] : ['newFailures']) {
    if (o[k] === undefined) return `the comparison with main has no \`${k}\``;
    if (!names(o[k])) return `\`${k}\` in the comparison with main is not a list of test names`;
  }
  return passed ? 'the comparison with main contradicts itself' : 'another stage failed, so «no new failure» proves nothing';
}

/** Validate the retained GREEN chain before admitting its child. Both the
 * parent bytes and their lane summary must still bind to the same PR. */
function verifiedDeltaDepth(dir: string, child: RawPregateReceipt, remaining: number): number | null {
  if (remaining <= 0) return null;
  const delta = child.delta as Partial<PregateDeltaLink> | null;
  if (!delta || typeof delta.parentLane !== 'string' || !sha40Pattern.test(delta.parentHead ?? '') ||
      delta.parentHead === child.head || !sha40Pattern.test(delta.measuredMain ?? '') ||
      delta.measuredMain !== child.measuredMain || !greenPregateSteps(child.steps) ||
      !Array.isArray(delta.files) || !delta.files.length ||
      !delta.parentLane.startsWith(`${child.pr}-${delta.parentHead!.slice(0, head12Len)}-`) ||
      basename(delta.parentLane) !== delta.parentLane) return null;
  const parentDir = join(dirname(dir), delta.parentLane);
  const bytes = readFileSync(join(parentDir, 'receipt.json'));
  if (createHash('sha256').update(bytes).digest('hex') !== delta.parentDigest) return null;
  const summary = JSON.parse(readFileSync(join(parentDir, 'SUMMARY.json'), 'utf8'));
  const parent = JSON.parse(bytes.toString()) as RawPregateReceipt;
  if (summary.receiptSha256 !== delta.parentDigest || parent.pr !== child.pr ||
      parent.head !== delta.parentHead || parent.measuredMain !== child.measuredMain ||
      parent.status !== 'LIGHT_PASS_NOT_FULL_GATE' || parent.failure) return null;
  if (parent.delta === undefined) return greenPregateSteps(parent.steps, true) ? 1 : null;
  const depth = verifiedDeltaDepth(parentDir, parent, remaining - 1);
  return depth === null ? null : depth + 1;
}

/** Read and validate a single pregate receipt directory (`<dir>/receipt.json`). Returns null when unreadable or PR mismatches. */
export function readPregateReceipt(
  dir: string,
  opts: { red?: boolean; expectedPr?: number; defaultHost?: string } = {},
  verifiedSource?: string,
): PregateReceipt | null {
  try {
    const file = join(dir, 'receipt.json');
    const r = JSON.parse(verifiedSource ?? readFileSync(file, 'utf8')) as RawPregateReceipt;
    if (typeof r.head !== 'string' || (opts.expectedPr !== undefined && r.pr !== opts.expectedPr)) return null;
    if (mainReceiptFieldsWhy(r)) return null;
    const unmeasured = typeof r.failure === 'string' && /^(?:FOCUSED_BASELINE_UNMEASURED_|HOST_LOAD_)/u.test(r.failure);
    if (!opts.red && unmeasured) return null;
    if (!opts.red && typeof r.pr === 'number' && basename(dirname(dir)) === 'PREGATE-GREEN'
      && customerNameRefusal(join(dirname(dirname(dir)), 'PREGATE-RED'), r.pr, r.head)) return null;
    const deltaDepth = !opts.red && r.delta !== undefined ? verifiedDeltaDepth(dir, r, loadReceiptDeltaPolicy().max_depth) : undefined;
    if (deltaDepth === null) return null;
    const steps = Array.isArray(r.steps) ? r.steps as Array<{ name?: unknown; exit?: unknown; rawExit?: unknown }> : [];
    const focusedStep = steps.find(x => x && x.name === 'focused');
    const tscStep = steps.find(x => x && typeof x.name === 'string' && /tsc/u.test(x.name));
    const sha = r.rawSha256 && typeof r.rawSha256 === 'object'
      ? (r.rawSha256 as Record<string, unknown>)['focused.raw']
      : undefined;
    let mtimeMs: number | undefined;
    try { mtimeMs = statSync(file).mtimeMs; } catch { mtimeMs = undefined; }
    const contractScenes = contractScenesOf(r);
    // A RED receipt still carries its comparison: «0 new» on a focused failure is preexisting-only (host-environment),
    // and a named new failure is the PR's own repair. Only a passing receipt may hide a zero-new comparison, and only
    // when another stage failed — that stage's log lines are not the focused stage's (JUDGE-READS-DESK-BASELINE).
    const focusedFailed = steps.some(x => x?.name === 'focused' && typeof x.exit === 'number' && x.exit !== 0);
    const passed = r.status === 'LIGHT_PASS_NOT_FULL_GATE' && !r.failure && steps.length > 0
      && steps.every(x => x?.exit === 0 || x?.name === 'baseline-focused' || x?.name === 'baseline-ratchets');
    const focusedBaseline = unmeasured ? undefined : focusedBaselineOf(r.focusedBaseline, passed || focusedFailed);
    const baselineUnread = !focusedBaseline && !unmeasured && focusedStep && (focusedStep.exit !== 0 || focusedStep.rawExit) ? baselineUnreadWhy(r.focusedBaseline, passed || focusedFailed) : undefined;
    return {
      dir,
      ...(deltaDepth !== undefined ? { deltaDepth } : {}),
      head: r.head,
      ...(typeof r.measuredOn === 'string' ? { measuredOn: r.measuredOn, servers: r.servers as string[],
        tests: Array.isArray(r.tests) ? r.tests.filter((f): f is string => typeof f === 'string') : [],
        scenes: Array.isArray(r.scenes) ? r.scenes.filter((f): f is string => typeof f === 'string') : [] } : {}),
      ...(r.landingMeasured !== undefined ? { landingCommit: String(r.landingMeasured?.commit) } : {}),
      ...(!r.host && opts.defaultHost ? { inferredHost: true } : {}),
      ...(typeof r.retryOfHost === 'string' ? { retryOfHost: r.retryOfHost } : {}),
      passedSteps: steps.flatMap(s => s?.exit === 0 && typeof s.name === 'string' ? [s.name] : []),
      host: typeof r.host === 'string' && r.host ? r.host : (opts.defaultHost ?? ''),
      focused: Array.isArray(r.focused) ? r.focused.filter((x): x is string => typeof x === 'string') : [],
      rawDir: typeof r.rawDir === 'string' ? r.rawDir : '',
      focusedExit: focusedStep && typeof focusedStep.exit === 'number' ? focusedStep.exit : null,
      ...(typeof r.pr === 'number' ? { pr: r.pr } : {}),
      ...(typeof r.status === 'string' ? { status: r.status } : {}),
      ...(tscStep ? { tscExit: typeof tscStep.exit === 'number' ? tscStep.exit : null } : {}),
      ...(mtimeMs !== undefined ? { mtimeMs } : {}),
      ...(typeof sha === 'string' ? { focusedSha: sha } : {}),
      ...(typeof r.grade === 'string' ? { grade: r.grade } : {}),
      ...(focusedBaseline ? { focusedBaseline } : {}), ...(baselineUnread ? { baselineUnread } : {}),
      ...(typeof r.patchId === 'string' && sha40Pattern.test(r.patchId) ? { patchId: r.patchId } : {}),
      // LAND-NO-SPIN (a): the main the receipt merged and measured on (pregate `base`) — a carried receipt is dropped when main
      // since then touched its focused / own files (graphs/policies/land-no-spin.yaml pregate_carry).
      ...(typeof r.base === 'string' && sha40Pattern.test(r.base) ? { base: r.base } : {}),
      ...(typeof r.patchIdVerbatim === 'string' && sha40Pattern.test(r.patchIdVerbatim) ? { patchIdVerbatim: r.patchIdVerbatim } : {}),
      ...(contractScenes ? { contractScenes } : {}),
      ...(opts.red ? {
        red: {
          failed: unmeasured ? [{ name: 'infra-error', exit: 1 }] : steps
            .filter(x => x && typeof x.name === 'string' && typeof x.exit === 'number' && x.exit !== 0)
            .map(x => ({ name: x.name as string, exit: x.exit as number })),
          ...(typeof r.failure === 'string' ? { failure: r.failure } : {}),
          // A receipt without a step list says nothing about what ran, so only an empty list counts.
          ...(!unmeasured && Array.isArray(r.steps) && !r.steps.length && contractScenes !== 'red' ? { noStep: true as const } : {}),
        },
      } : {}),
    };
  } catch {
    return null;
  }
}

/** List all receipt directory paths matching `<pr>-*` under one lane. */
export function listPregateReceiptDirs(pr: number, lane: PregateLane, seatState: string): string[] {
  const root = pregateLaneDir(lane, seatState);
  if (!existsSync(root)) return [];
  return readdirSync(root).filter(n => n.startsWith(`${pr}-`)).map(n => join(root, n));
}

/** Index all receipt directory paths in one lane by PR number (one readdir per call). */
export function indexPregateReceiptDirs(seatState: string, lane: PregateLane, root = pregateLaneDir(lane, seatState)): Map<number, string[]> {
  const out = new Map<number, string[]>();
  if (!existsSync(root)) return out;
  for (const name of readdirSync(root)) {
    const pr = Number(name.split('-')[0]);
    if (Number.isInteger(pr) && pr > 0) {
      out.set(pr, [...(out.get(pr) ?? []), join(root, name)]);
    }
  }
  return out;
}

/**
 * TRAIN-REBOARD-RECEIPT-MISS (12-07 13:38Z · #43843 · #43882): a lane index memoised for the LIFE of its holder. The land train
 * serve holds one land deps object for the whole process, so a receipt written after its first lookup was never seen: the intake
 * (fresh deps each pick) admitted the car and the pre-land check sent it back «no GREEN receipt for current head» until a restart.
 * This index is still one readdir per lane while the lane is unchanged (a tick reads it once), and it reads the lane again as soon
 * as the lane directory changed (a receipt dir was added, renamed or removed) — one stat per lookup.
 */
export function freshPregateReceiptIndex(seatState: () => string, o: {
  stamp?: (dir: string) => number | null;
  /** A lane root other than `<seat-state>/RES/evidence/<lane>` (undefined = that default). */
  root?: (lane: PregateLane, seatState: string) => string | undefined;
  /** Lists one lane (a scene counts the calls). */
  list?: typeof indexPregateReceiptDirs;
} = {}): (pr: number, lane?: PregateLane) => string[] {
  const stamp = o.stamp ?? ((dir: string) => { try { return statSync(dir).mtimeMs; } catch { return null; } });
  const memo = new Map<PregateLane, { root: string; at: number | null; index: Map<number, string[]> }>();
  return (pr, lane = 'PREGATE-GREEN') => {
    const state = seatState();
    const root = o.root?.(lane, state) ?? pregateLaneDir(lane, state);
    const at = stamp(root);
    let m = memo.get(lane);
    if (!m || m.root !== root || m.at !== at || at === null) {
      m = { root, at, index: (o.list ?? indexPregateReceiptDirs)(state, lane, root) };
      memo.set(lane, m);
    }
    return m.index.get(pr) ?? [];
  };
}

/** Return the newest same-head pregate receipt for `(pr, head)` from a lane root (or explicit dir list). */
export function findSameHeadPregateReceipt(
  seatState: string,
  pr: number,
  head: string,
  opts: { lane?: PregateLane; defaultHost?: string; dirs?: (pr: number, lane: PregateLane) => readonly string[] } = {},
): PregateReceipt | null {
  const lane = opts.lane ?? 'PREGATE-GREEN';
  const dirs = (opts.dirs?.(pr, lane) ?? listPregateReceiptDirs(pr, lane, seatState))
    .filter(d => d.split('/').pop()!.startsWith(`${pr}-${head.slice(0, head12Len)}-`))
    .map(d => {
      try { return { d, m: statSync(join(d, 'receipt.json')).mtimeMs }; }
      catch { return { d, m: 0 }; }
    })
    .sort((a, b) => b.m - a.m);
  for (const item of dirs) {
    const receipt = readPregateReceipt(item.d, {
      red: lane === 'PREGATE-RED',
      expectedPr: pr,
      ...(opts.defaultHost !== undefined ? { defaultHost: opts.defaultHost } : {}),
    });
    if (receipt && receipt.head === head) return receipt;
  }
  return null;
}

/** Same-head PREGATE-RED receipts ordered newest first. */
export function readPregateRedReceipts(
  dirs: readonly string[],
  head: string,
  pr?: number,
  defaultHost?: string,
): PregateReceipt[] {
  const prefix = `-${head.slice(0, head12Len)}-`;
  return dirs
    .filter(d => d.split('/').pop()!.includes(prefix) && existsSync(join(d, 'receipt.json')))
    .map(d => {
      try { return { d, m: statSync(join(d, 'receipt.json')).mtimeMs }; }
      catch { return { d, m: 0 }; }
    })
    .sort((a, b) => b.m - a.m)
    .map(x => readPregateReceipt(x.d, {
      red: true,
      ...(pr !== undefined ? { expectedPr: pr } : {}),
      ...(defaultHost !== undefined ? { defaultHost } : {}),
    }))
    .filter((r): r is PregateReceipt => !!r && r.head === head);
}

export interface PregateGreenPass {
  readonly status: string;
  readonly mtimeMs?: number;
}

/** Verified same-head GREEN receipts naming `pr` and `head`, with their status and receipt.json mtime. */
export function readPregateGreenPasses(
  dirs: readonly string[],
  pr: number,
  head: string,
  defaultHost?: string,
): PregateGreenPass[] {
  const prefix = `${pr}-${head.slice(0, head12Len)}-`;
  const out: PregateGreenPass[] = [];
  for (const d of dirs) {
    if (!d.split('/').pop()!.startsWith(prefix)) continue;
    const r = readPregateReceipt(d, {
      expectedPr: pr,
      ...(defaultHost !== undefined ? { defaultHost } : {}),
    });
    if (!r || r.head !== head) continue;
    let status: string | null = null;
    for (const f of ['SUMMARY.json', 'receipt.json']) {
      try {
        const st = (JSON.parse(readFileSync(join(d, f), 'utf8')) as { status?: unknown }).status;
        if (typeof st === 'string' && st) { status = st; break; }
      } catch { /* next file */ }
    }
    if (status) out.push({ status, ...(r.mtimeMs !== undefined ? { mtimeMs: r.mtimeMs } : {}) });
  }
  return out;
}

/** SUMMARY.json (fallback receipt.json) status of a same-head GREEN receipt naming `pr` and `head`. */
export function readPregateGreenStatus(
  dirs: readonly string[],
  pr: number,
  head: string,
  defaultHost?: string,
): string | null {
  return readPregateGreenPasses(dirs, pr, head, defaultHost)[0]?.status ?? null;
}

/** Scan one pregate lane directory for recent receipts within `maxAgeMs` (used by throughput controller & steward sources). */
export function scanRecentPregateReceipts(
  laneDir: string,
  opts: { nowMs: number; maxAgeMs: number; includeUnreadable?: boolean; prs?: { has(pr: number): boolean } },
): RecentPregateReceipt[] {
  if (!existsSync(laneDir)) return [];
  const out: RecentPregateReceipt[] = [];
  for (const name of readdirSync(laneDir)) {
    const m = pregateDirPattern.exec(name);
    if (opts.prs && m && m[1] !== 'x' && !opts.prs.has(Number(m[1]))) continue; // the name tells the PR: no disk read for the others
    const dir = join(laneDir, name);
    const file = join(dir, 'receipt.json');
    let mtimeMs: number;
    try {
      mtimeMs = statSync(file).mtimeMs;
    } catch {
      if (opts.includeUnreadable && m && m[1] !== 'x') {
        out.push({
          dir, name, pr: Number(m[1]), head: m[2]!, head12: m[2]!.slice(0, head12Len),
          host: m[3]!, status: 'unreadable', atMs: 0, tscExit: null, hasTscStep: false, unreadable: true,
        });
      }
      continue;
    }
    if (opts.nowMs - mtimeMs > opts.maxAgeMs) continue;
    try {
      const r = JSON.parse(readFileSync(file, 'utf8')) as RawPregateReceipt;
      const pr = typeof r.pr === 'number' ? r.pr : (m && m[1] !== 'x' ? Number(m[1]) : NaN);
      if (!Number.isInteger(pr) || pr <= 0) continue;
      const head = typeof r.head === 'string' ? r.head : (m?.[2] ?? '');
      const head12 = (m?.[2] ?? head).slice(0, head12Len);
      const host = typeof r.host === 'string' && r.host ? r.host : (m?.[3] ?? '?');
      const status = typeof r.status === 'string' && r.status ? r.status : 'unknown';
      const steps = Array.isArray(r.steps) ? r.steps as Array<{ name?: unknown; exit?: unknown }> : [];
      const tsc = steps.find(s => s && typeof s.name === 'string' && /tsc/u.test(s.name));
      out.push({
        dir, name, pr, head, head12, host, status, atMs: mtimeMs,
        tscExit: tsc && typeof tsc.exit === 'number' ? tsc.exit : null,
        hasTscStep: Boolean(tsc),
        unreadable: false,
      });
    } catch {
      if (opts.includeUnreadable && m && m[1] !== 'x') {
        out.push({
          dir, name, pr: Number(m[1]), head: m[2]!, head12: m[2]!.slice(0, head12Len),
          host: m[3]!, status: 'unreadable', atMs: 0, tscExit: null, hasTscStep: false, unreadable: true,
        });
      }
    }
  }
  return out;
}

/** Scan one pregate lane directory for deduplicated SUMMARY.json rows since `sinceMs`. Returns null when unreadable. */
export function scanPregateLaneSummaries(laneDir: string, sinceMs: number, opts: { strict?: boolean } = {}): PregateLaneSummary[] | null {
  let names: string[];
  try { names = readdirSync(laneDir); } catch { return null; }
  const byId = new Map<string, PregateLaneSummary>();
  for (const name of names) {
    const m = pregateDirPattern.exec(name);
    if (!m) continue;
    const dir = join(laneDir, name);
    let at: number;
    try { at = statSync(dir).mtimeMs; } catch { if (opts.strict) return null; continue; }
    if (at < sinceMs) continue;
    const id = `${m[1]}-${m[2]}-${m[3]}`;
    const prev = byId.get(id);
    if (prev && prev.at >= at) continue;
    let j: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(readFileSync(join(dir, 'SUMMARY.json'), 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) { if (opts.strict) return null; }
      else j = parsed as Record<string, unknown>;
    } catch (error) {
      // SUMMARY.json is optional in legacy receipts; a present but damaged file is not evidence.
      if (opts.strict && (error as NodeJS.ErrnoException).code !== 'ENOENT') return null;
    }
    byId.set(id, {
      id,
      dir,
      pr: m[1] === 'x' ? null : Number(m[1]),
      head: typeof j.head === 'string' ? j.head : m[2]!,
      host: typeof j.host === 'string' ? j.host : m[3]!,
      at,
      status: typeof j.status === 'string' ? j.status : '?',
      mode: typeof j.mode === 'string' ? j.mode : null,
      minutes: typeof j.minutes === 'number' ? j.minutes : null,
      stages: Array.isArray(j.stages) ? j.stages.filter((s): s is string => typeof s === 'string') : [],
    });
  }
  return [...byId.values()].sort((a, b) => b.at - a.at);
}

/** Atomic write of a pregate receipt directory (`receipt.json` + optional `SUMMARY.json`). */
export function writePregateReceipt(
  dir: string,
  payload: Record<string, unknown>,
  summary?: Record<string, unknown>,
): string {
  mkdirSync(dir, { recursive: true });
  const writeAtomic = (file: string, data: Record<string, unknown>): string => {
    const tmp = `${file}.${process.pid}.tmp`;
    const text = `${JSON.stringify(data, null, 2)}\n`;
    writeFileSync(tmp, text);
    renameSync(tmp, file);
    return text;
  };
  const receiptPath = join(dir, 'receipt.json');
  const receiptText = writeAtomic(receiptPath, payload);
  // The land graph admits a receipt only when SUMMARY.json names it and carries the sha256 of its exact bytes
  // (land-graph/review-hold verifyReceiptSecurity · #42888). Bind every summary written here to the receipt it describes.
  if (summary) {
    writeAtomic(join(dir, 'SUMMARY.json'), {
      ...summary,
      receipt: receiptPath,
      receiptSha256: createHash('sha256').update(receiptText).digest('hex'),
    });
  }
  return receiptPath;
}

const carryRefusal = 'carry rows require receipt-carry';

/** Audit format only. Even a well-formed row never authorizes admission. */
function validCarryAudit(row: Record<string, unknown>): boolean {
  const sha = (s: unknown) => typeof s === 'string' && /^[a-f0-9]{40}$/u.test(s);
  return row.writer === 'receipt-carry' && row.goal === null && isValidPr(row.pr) &&
    sha(row.odi) && sha(row.head) && sha(row.ref) && (row.status === 'carry' || row.status === 'rerun' || row.status === 'rerun-same-head-suppressed') &&
    typeof row.why === 'string' && !!row.why.trim() && !/[\r\n]/u.test(row.why) &&
    typeof row.at === 'string' && Number.isFinite(Date.parse(row.at));
}

/** Append one judgment/land receipt row as JSONL. */
export function appendReceiptRow(ledgerPath: string, row: Record<string, unknown>): void {
  if (row.kind === 'carry') throw new Error(carryRefusal);
  appendReceiptRowInternal(ledgerPath, row);
}

/** Read the latest materialized card for a PR in the life-chain receipt ledger. */
export function readReceiptPrCard(ledgerPath: string, pr: number): ReceiptPrCard | null {
  if (!isValidPr(pr) || !existsSync(ledgerPath)) return null;
  return withFileLockSync(`${ledgerPath}.lock`, () => lookupPrCard(ledgerPath, pr, () => readReceiptRows(ledgerPath)));
}

function appendLedgerRecord(ledgerPath: string, row: Record<string, unknown>, carryAuthorized = false): void {
  // Check the actual bytes too: legacy append accepts arbitrary records, including custom toJSON.
  const json = JSON.stringify(row);
  if (!carryAuthorized && JSON.parse(json)?.kind === 'carry') throw new Error(carryRefusal);
  const append = () => appendFileSync(ledgerPath, `${json}\n`);
  if (basename(ledgerPath) === 'receipts.jsonl') {
    appendWithPrIndex(ledgerPath, row, append, () => readReceiptRows(ledgerPath));
  } else {
    append();
  }
}

/** Inside the ledger lock, before the row is written: `skip` = an equal row already holds this receipt (its id is returned);
 *  extra fields are merged into the row. */
type ReceiptDecision = { readonly skip: string } | { readonly extra: Record<string, unknown> } | undefined;

function appendReceiptRowInternal(ledgerPath: string, row: Record<string, unknown>,
  decide?: (previous: readonly Record<string, unknown>[]) => ReceiptDecision, carryAuthorized = false): { id?: string; written: boolean; dupOf?: number[] } {
  mkdirSync(dirname(ledgerPath), { recursive: true });
  // goal = the contract's goal id, or null for a PR without a contract (its rows still chain on {pr, odi}) — never absent or blank
  const prValid = (Number.isSafeInteger(row.pr) && (row.pr as number) > 0) || (row.kind === 'proof' && row.pr === null);
  if (row.odi !== undefined && (!(row.goal === null || (typeof row.goal === 'string' && row.goal.trim())) || typeof row.odi !== 'string' || !/^[a-f0-9]{40}$/u.test(row.odi) ||
      !prValid || typeof row.kind !== 'string' || !/^[a-z][a-z0-9.-]*$/u.test(row.kind))) {
    throw new Error('receipt life-chain row requires goal (id or null), positive pr, 40-hex odi and kind');
  }
  return withFileLockSync(`${ledgerPath}.lock`, () => {
    // Legacy rows share the same serialization boundary as life-chain rows.
    if (row.odi === undefined) {
      appendLedgerRecord(ledgerPath, row);
      return { written: true };
    }
    const prefix = `${row.kind}:${(row.odi as string).slice(0, 8)}:`;
    const previous = readReceiptRows<Record<string, unknown>>(ledgerPath).filter(item => item !== null && typeof item === 'object');
    const decision = decide?.(previous);
    if (decision && 'skip' in decision) return { id: decision.skip, written: false };
    // every life-chain writer (train · land · contract · put) marks another PR that carries the same own diff
    const dupOf = [...new Set(previous.filter(item => item.odi === row.odi && typeof item.pr === 'number' && item.pr !== row.pr).map(item => item.pr as number))].sort((a, b) => a - b);
    const seq = previous.reduce((max, item) => {
      if (typeof item.id !== 'string' || !item.id.startsWith(prefix)) return max;
      const suffix = item.id.slice(prefix.length);
      const n = /^\d+$/u.test(suffix) ? Number(suffix) : 0;
      return Number.isSafeInteger(n) ? Math.max(max, n) : max;
    }, 0) + 1;
    const id = `${prefix}${seq}`;
    appendLedgerRecord(ledgerPath, { ...row, ...(decision?.extra ?? {}), ...(dupOf.length ? { dupOf } : {}), id }, carryAuthorized);
    return { id, written: true, dupOf };
  });
}

/** RECEIPT-LEDGER-ONE · the outcome of one put: the row id that holds this receipt · `twin` = an equal receipt of the same PR
 *  (kind · odi · status) already held it, so nothing was written · `duplicateOf` = other PRs carrying the same own diff. */
export interface ReceiptPutOutcome { readonly id: string; readonly written: boolean; readonly twin: boolean; readonly duplicateOf: readonly number[] }

/** The one write door of receipts.jsonl (`eln receipt put` · pregate · review): kinds from graphs/policies/receipt-ledger.yaml,
 *  twin receipts of one PR fold into one row, another PR on the same own diff is recorded as `dupOf`. */
export function putReceiptRow(ledgerPath: string, row: { kind: string; goal: string | null; pr: number | null; odi: string; head: string; status?: string; ref?: string } & Record<string, unknown>,
  shape: { readonly kinds: readonly string[]; readonly rowFields: readonly string[] }, carryBudget?: { limit: number; windowMs: number }): ReceiptPutOutcome {
  if (!shape.kinds.includes(row.kind)) throw new Error(`receipt kind ${row.kind} is not declared in receipt-ledger.yaml (${shape.kinds.join(', ')})`);
  if (typeof row.head !== 'string' || !/^[a-f0-9]{7,40}$/u.test(row.head)) throw new Error('receipt put requires the head it measured');
  const stamped = { ...row, at: row.at ?? new Date().toISOString() };
  if (stamped.kind === 'carry') {
    const { isPendingCarryAudit } = require('../receipt-carry/index.js') as typeof import('../receipt-carry/index.js');
    if (!isPendingCarryAudit(row)) throw new Error(carryRefusal);
    if (!validCarryAudit(stamped)) throw new Error('receipt-carry requires valid heads, ref, status and why');
  }
  // the row is exactly the declared fields (id and dupOf are added by the door)
  const undeclared = Object.keys(stamped).filter(key => !shape.rowFields.includes(key));
  if (undeclared.length) throw new Error(`receipt row field(s) not declared in receipt-ledger.yaml row_fields: ${undeclared.join(', ')}`);
  let twin = false;
  let heldDup: number[] = [];
  const out = appendReceiptRowInternal(ledgerPath, stamped, (previous) => {
    // Count and reserve in the same ledger lock, including across competing processes.
    const budget = row.kind === 'carry' && row.status === 'rerun' ? carryBudget : undefined;
    const cutoff = budget ? Date.now() - budget.windowMs : 0;
    let count = 0;
    const held = previous.find(item => item.kind === row.kind && item.pr === row.pr && item.odi === row.odi && (item.status ?? null) === (row.status ?? null) && typeof item.id === 'string' &&
      (!budget || (Date.parse(String(item.at)) >= cutoff && ++count >= budget.limit)));
    if (!held) return undefined;
    // Resolve the provisional cause under the same lock as deduplication. A racing
    // pending observation must never overwrite an exact verdict. Keep the row id.
    if (row.kind === 'carry' && row.status === 'rerun-same-head-suppressed' && held.why !== row.why &&
        /^ · prior=(pass|fail|waived) · /.test(String(row.why).slice(row.status.length))) {
      const lines = readFileSync(ledgerPath, 'utf8').split('\n');
      const index = lines.findIndex(line => {
        try {
          const item = JSON.parse(line);
          return item?.kind === 'carry' && item.id === held.id && item.odi === held.odi && item.status === held.status;
        } catch { return false; }
      });
      if (index < 0) throw Error('missing suppression row');
      lines[index] = JSON.stringify({ ...held, why: row.why, ref: row.ref });
      const tmp = `${ledgerPath}.${randomUUID()}.tmp`;
      try {
        writeFileSync(tmp, lines.join('\n'), { flag: 'wx', mode: 0o600 });
        renameSync(tmp, ledgerPath);
      } finally { rmSync(tmp, { force: true }); }
    }
    twin = true;
    // a twin still reports the other PRs on its own diff (the held row's dupOf ⊕ any PR that put the same odi since)
    heldDup = [...new Set([...(Array.isArray(held.dupOf) ? held.dupOf as number[] : []),
      ...previous.filter(item => item.odi === row.odi && typeof item.pr === 'number' && item.pr !== row.pr).map(item => item.pr as number)])].sort((a, b) => a - b);
    return { skip: held.id as string };
  }, stamped.kind === 'carry');
  return { id: out.id!, written: out.written, twin, duplicateOf: twin ? heldDup : out.dupOf ?? [] };
}

/** Bind a parsed PR contract to its measured own-diff identity without moving the source document. */
export function appendGoalContract(ledgerPath: string, input: { document: string; pr: number; odi: string; head: string }): boolean {
  const parsed = contractFromDocument(input.document);
  if ('error' in parsed || !parsed.value.goal) return false;
  const contract = parsed.value;
  const contract_sha = createHash('sha256').update(JSON.stringify(contract)).digest('hex').slice(0, 8);
  return appendReceiptRowInternal(ledgerPath, {
    kind: 'contract', goal: contract.goal, pr: input.pr, odi: input.odi, head: input.head,
    core: contract.core.map(item => item.id), edges: contract.edges.map(item => item.id), contract_sha,
  }, (previous) => {
    const held = previous.find(item => item.kind === 'contract' && item.goal === contract.goal && item.pr === input.pr && item.odi === input.odi && item.contract_sha === contract_sha);
    return held ? { skip: String(held.id) } : undefined;
  }).written;
}

/** Read JSONL judgment/land receipt rows (skips malformed trailing lines fail-safely). */
export function readReceiptRows<T = Record<string, unknown>>(ledgerPath: string): T[] {
  if (!existsSync(ledgerPath)) return [];
  const out: T[] = [];
  for (const line of readFileSync(ledgerPath, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    if (row?.kind === 'carry' && (!validCarryAudit(row) || typeof row.id !== 'string' ||
        !row.id.startsWith(`carry:${row.odi.slice(0, 8)}:`) || !/^carry:[a-f0-9]{8}:[1-9]\d*$/u.test(row.id))) {
      console.warn('receipt-carry: ignored invalid audit row');
      continue;
    }
    out.push(row as T);
  }
  return out;
}
