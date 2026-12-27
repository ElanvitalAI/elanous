// JUDGE-LIVE-PROOF-DECLARED (DIRECTOR 12-22) — a cell whose contract asks for a real run or a real device is not signed on
// synthetic scenes alone. The condition is a contract field (`live_proof`), never inferred from the criterion's words:
//   none      → the synthetic proof closes the cell (대표 12-06)
//   [{kind}]  → one «실제 증명 <kind>» evidence line per declared kind, else «합성 통과 · 실제 증명 대기»
//   absent    → «모름» when the criterion carries a doubt marker, or the criterion, a core claim or a universe event asks for a device run in so many
//               words (`device_ask`); it is held, not guessed. Otherwise nothing is asked
// REAL-DEVICE-DONE-NEEDS-DEVICE-RECEIPT (DIRECTOR 12-23): a device kind (`device_kinds`) is met only by a device receipt: which
// device, which installed build, when, and the log it came from. «N in a row» asks for N different runs, and a failure starts the count again.
// 관측 = tick report `liveProof` (counted apart from refusals) · 판단 근거 = the state's why · 수복 = declare `live_proof` with
// `eln release checklist set <cell> --contract` or attach the evidence line — the next tick re-judges on the changed inputs.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, normalize, sep } from 'node:path';
import { parse } from 'yaml';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { seatStateRoot } from '../../seat/seat-identity.js';
import { isRecord } from '../../primitives/guards.js';
import type { GoalContract } from '../goal-contract/index.js';
import { policiesDir } from '../ops-values/reader.js';
import { markerIn } from './sim-evidence-policy.js';
import { parseProvenanceEvidenceLine, provenanceEvidenceLine, runtimeUniverse } from '../../provenance/provenance.js';

export interface LiveProofPolicy {
  readonly kinds: readonly string[]; readonly doubtMarkers: readonly string[];
  /** ref scheme → file under the state root («{ref}» = the written id) */
  readonly refs: Readonly<Record<string, string>>;
  /** kinds only a device receipt can meet */
  readonly deviceKinds: readonly string[];
  /** `deviceKinds` and the kinds that need the same receipt without being a real device (`server`) */
  readonly receiptKinds: readonly string[];
  /** wording that asks for a run on a device · for a check after the release · for runs in a row (one group = the number) */
  readonly deviceAsk: RegExp; readonly releaseAsk: RegExp; readonly inARow: RegExp;
}
export type LiveProofWait = 'live-proof' | 'live-unknown';
export type LiveProofState =
  | { readonly state: 'met' }
  | { readonly state: 'wait'; readonly wait: LiveProofWait; readonly kinds: readonly string[]; readonly why: string };

const words = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0) : []);

/** A missing or unreadable policy throws: signing without the rule would turn a real-run cell green on synthetic proof. */
export function loadLiveProofPolicy(path: string = join(policiesDir(), 'judging.yaml')): LiveProofPolicy {
  const y: unknown = parse(readFileSync(path, 'utf8'));
  const p = isRecord(y) && isRecord(y.live_proof) ? y.live_proof : {};
  const refs = Object.fromEntries(Object.entries(isRecord(p.refs) ? p.refs : {}).filter((e): e is [string, string] => typeof e[1] === 'string' && e[1].includes('{ref}')));
  const wording = (key: 'device_ask' | 'release_ask' | 'in_a_row'): RegExp => {
    const v = p[key]; if (typeof v !== 'string' || !v) throw new Error(`${path}: live_proof needs ${key}`);
    return new RegExp(v, 'iu');
  };
  const policy = { kinds: words(p.kinds), doubtMarkers: words(p.doubt_markers), refs, deviceKinds: words(p.device_kinds), receiptKinds: [...words(p.device_kinds), ...words(p.receipt_kinds)],
    deviceAsk: wording('device_ask'), releaseAsk: wording('release_ask'), inARow: wording('in_a_row') };
  if (!policy.kinds.length || !policy.doubtMarkers.length || !Object.keys(refs).length || !policy.deviceKinds.length || policy.receiptKinds.some(k => !policy.kinds.includes(k))) {
    throw new Error(`${path}: live_proof needs kinds, doubt_markers, refs, and device_kinds and receipt_kinds taken from kinds`);
  }
  return policy;
}

/** Receipts live in the seat state folder of this universe (`ELANOUS_SEAT_STATE` names another one, as for the run ledger). */
const receiptRoot = (): string => process.env.ELANOUS_SEAT_STATE ?? seatStateRoot();
const home = (path: string): string => (path.startsWith('~/') ? join(homedir(), path.slice(2)) : path);

const underSeatState = (path: string): string | null => { const p = normalize(home(path)); return p.startsWith(receiptRoot() + sep) ? p : null; };

/** Does the written run, or a `file:` receipt under the seat state folder, exist on this host? One read: a missing, empty or out-of-root file is no proof. What the run did is not judged here. */
export function liveProofRefExists(ref: string, policy: LiveProofPolicy, root: string = effectiveInstanceRoot()): boolean {
  const [, scheme = '', id = ''] = /^([a-z]+):(\S+)$/u.exec(ref) ?? [];
  if (id.split(/[\\/]/u).includes('..')) return false;
  let path: string | null = null;
  if (scheme === 'file') path = underSeatState(id);
  else if (Object.hasOwn(policy.refs, scheme)) path = join(root, policy.refs[scheme]!.replace('{ref}', id));
  if (!path) return false;
  try { return readFileSync(path).length > 0; } catch { return false; }
}

const DEVICE_RECEIPT = 'real-device-receipt@1';
interface DeviceReceipt { schema: typeof DEVICE_RECEIPT; cell: string; kind: string; device: string; build: string; result: 'pass' | 'fail'; at: string; log: string; logSha256: string }
const sha256 = (data: Buffer): string => createHash('sha256').update(data).digest('hex');
const said = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;

/** The run a `file:` device receipt records, or why it proves nothing. The log is part of the evidence: it must still be there, unchanged. */
export function readDeviceRun(ref: string, cell: string, kind: string): { run: string; passed: boolean; at: number } | { unusable: string } {
  const path = ref.startsWith('file:') ? underSeatState(ref.slice(5)) : null;
  if (!path) return { unusable: 'not a device receipt' };
  try {
    const r: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (!isRecord(r) || r.schema !== DEVICE_RECEIPT) return { unusable: 'not a device receipt' };
    if (r.cell !== cell || r.kind !== kind) return { unusable: 'a receipt for another cell or device kind' };
    if (!said(r.device) || !said(r.build) || !said(r.at) || !Number.isFinite(Date.parse(r.at)) || (r.result !== 'pass' && r.result !== 'fail')) return { unusable: 'device, build, time or result missing' };
    const log = said(r.log) ? underSeatState(r.log) : null;
    const bytes = log ? readFileSync(log) : null;
    if (!bytes?.length || sha256(bytes) !== r.logSha256) return { unusable: 'its log is missing or changed' };
    return { run: sha256(bytes), passed: r.result === 'pass', at: Date.parse(r.at) };
  } catch { return { unusable: 'unreadable' }; }
}

/** Record one run on a device, failures included → the evidence line for the cell. The log is copied next to the receipt. */
export function writeDeviceReceipt(input: { cell: string; kind: string; device: string; build: string; passed: boolean; log: string; at: Date }, policy: LiveProofPolicy = loadLiveProofPolicy()): string {
  if (!policy.receiptKinds.includes(input.kind)) throw new Error(`--kind must be one of ${policy.receiptKinds.join(', ')}`);
  if (!/^[A-Z0-9][A-Z0-9-]*$/u.test(input.cell) || !said(input.device) || !said(input.build)) throw new Error('--cell, --device and --build are required');
  const bytes = readFileSync(input.log);
  if (!bytes.length) throw new Error('the log is empty');
  const dir = join(receiptRoot(), 'OP', 'evidence', 'device-receipts', input.cell);
  mkdirSync(dir, { recursive: true });
  const at = input.at.toISOString(); const base = join(dir, `${at.replace(/[:.]/gu, '')}-${input.kind}`);
  writeFileSync(`${base}.log`, bytes, { flag: 'wx' });
  const receipt: DeviceReceipt = { schema: DEVICE_RECEIPT, cell: input.cell, kind: input.kind, device: input.device, build: input.build, result: input.passed ? 'pass' : 'fail', at, log: `${base}.log`, logSha256: sha256(bytes) };
  writeFileSync(`${base}.json`, `${JSON.stringify(receipt)}\n`, { flag: 'wx' });
  return `실제 증명 ${input.kind} — file:${base}.json · 칸 ${input.cell} · rc ${input.passed ? 0 : 1}\n${provenanceEvidenceLine({ universe: runtimeUniverse(), source: 'real' })}`;
}

/**
 * «실제 증명 <kind> — <scheme>:<id> · 칸 <id> · rc <n>», one evidence line per run, oldest first → per kind the different runs passed
 * since its last failure (a kind that is no device: every run passed) ⊕ the refs that prove nothing. The same run named twice counts once. A device receipt says when it ran, so
 * attaching it again after a failure does not make it new; a run without a time is as old as its first line.
 */
export function liveProofRuns(cell: string, evidence: string, policy: LiveProofPolicy): { runs: Map<string, Set<string>>; missing: string[] } {
  const named = new Map<string, { run: string; passed: boolean; at: number | null }[]>(); const missing: string[] = [];
  for (const line of evidence.split(/\r?\n/u)) {
    const m = /^실제 증명 (\S+) — (\S+) .*?· 칸 (\S+) · rc (\d+)(?:\s|$)/u.exec(line);
    if (!m || m[3]!.toUpperCase() !== cell.toUpperCase()) continue;
    const [, kind = '', ref = '', , rc] = m;
    const add = (run: string, passed: boolean, at: number | null): void => { named.set(kind, [...(named.get(kind) ?? []), { run, passed, at }]); };
    if (policy.receiptKinds.includes(kind)) {
      const r = readDeviceRun(ref, cell, kind);
      if (!('unusable' in r)) { add(r.run, r.passed && rc === '0', r.at); continue; }
      if (rc === '0') { missing.push(`${ref} (${r.unusable})`); continue; }
    } else if (rc === '0' && !liveProofRefExists(ref, policy)) { missing.push(ref); continue; }
    add(ref, rc === '0', null);
  }
  const runs = new Map<string, Set<string>>();
  for (const [kind, rows] of named) {
    // Only a device run can be asked for several times in a row; one good run of another kind is enough, whatever ran after it.
    if (!policy.deviceKinds.includes(kind)) { runs.set(kind, new Set(rows.filter(row => row.passed).map(row => row.run))); continue; }
    const failed = rows.flatMap((row, i) => (row.passed ? [] : [{ at: row.at, i }]));
    /** Not after every failure: by the time of both runs, else by the order of the lines. */
    const old = (row: { at: number | null }, i: number): boolean => failed.some(f => (row.at !== null && f.at !== null ? row.at <= f.at : i <= f.i));
    const spent = new Set(rows.filter(old).map(row => row.run));
    runs.set(kind, new Set(rows.filter(row => !spent.has(row.run)).map(row => row.run)));
  }
  return { runs, missing };
}

/** The proof commands appended to a criterion are commands, not conditions. */
const conditionText = (criterion: string): string => criterion.split(/· 완료 증거 명령:|· 판정식:|· 필수:/u)[0]!;

/** File paths, file names, command flags and cell ids («src/x/live.ts» · «--live» · «WIN-NATIVE-LIVE-SWEEP») are names: a marker inside one asks nothing. */
const NAMES = /[\w@.-]*\/[\w@./-]+|[\w-]+\.(?:tsx?|m?js|ya?ml|jsonl?|md|sh|swift|ps1)\b|--[\w-]+|\b[A-Z0-9]+(?:-[A-Z0-9]+){2,}\b/gu;
type LiveCell = { readonly id: string; readonly contract?: GoalContract; readonly doneCriterion?: string; readonly evidence?: string };

/** The sentences of the done-when, the core claims and the universe events that ask for a run on a device, or with `after` for a check
 *  after the release too. Edge rows tell what may go wrong, so they ask nothing. */
export function deviceAsks(cell: Pick<LiveCell, 'contract' | 'doneCriterion'>, policy: LiveProofPolicy = loadLiveProofPolicy(), after = true): string[] {
  return [conditionText(cell.doneCriterion ?? ''), ...(cell.contract?.core ?? []).map(row => row.claim), ...(cell.contract?.universe ?? []).map(row => row.event)]
    .flatMap(text => text.split(/[;\n⊕]|\. /u)).map(s => s.trim()).filter(s => policy.deviceAsk.test(s) || (after && policy.releaseAsk.test(s)));
}

/** Runs in a row a text asks for · 1 = it does not say. */
const inARow = (text: string, policy: LiveProofPolicy): number => Math.max(1, Number(policy.inARow.exec(text)?.slice(1).find(Boolean) ?? 1));

export function liveProofState(
  cell: LiveCell,
  policy: LiveProofPolicy = loadLiveProofPolicy(),
): LiveProofState {
  const declared = cell.contract?.live_proof;
  if (declared === 'none') return { state: 'met' };
  const asks = deviceAsks(cell, policy);
  if (declared === undefined) {
    const marker = policy.doubtMarkers.find(m => markerIn(conditionText(cell.doneCriterion ?? '').replace(NAMES, ' ').toLowerCase(), m));
    if (marker === undefined && asks.length) return { state: 'wait', wait: 'live-unknown', kinds: [], why: `합성 통과 · 실제 증명 모름 — 계약이 실제 기기를 요구하는데 live_proof 가 없음: ${asks[0]!.slice(-160)}` };
    return marker === undefined ? { state: 'met' }
      : { state: 'wait', wait: 'live-unknown', kinds: [], why: `합성 통과 · 실제 증명 모름 — 완료 조건에 «${marker}» 가 있는데 계약에 live_proof 가 없음` };
  }
  const foreign = declared.filter(p => !policy.kinds.includes(p.kind)).map(p => p.kind);
  if (foreign.length) return { state: 'wait', wait: 'live-unknown', kinds: [], why: `합성 통과 · 실제 증명 모름 — 등록되지 않은 종류 ${foreign.join(', ')}` };
  const [onDevice] = deviceAsks(cell, policy, false);
  if (onDevice && !declared.some(p => policy.deviceKinds.includes(p.kind))) {
    return { state: 'wait', wait: 'live-unknown', kinds: [], why: `합성 통과 · 실제 증명 모름 — 계약이 실제 기기를 요구하는데 live_proof 에 기기 종류가 없음: ${onDevice.slice(-160)}` };
  }
  const { runs, missing } = liveProofRuns(cell.id, cell.evidence ?? '', policy);
  const asked = Math.max(1, ...asks.map(a => inARow(a, policy)));
  // A count in the criterion is about the device runs; it counts server runs only when no device is declared next to them.
  const counted = declared.some(p => policy.deviceKinds.includes(p.kind)) ? policy.deviceKinds : policy.receiptKinds;
  const need = (p: { kind: string; what: string }): number => Math.max(inARow(p.what, policy), counted.includes(p.kind) ? asked : 1);
  const open = declared.filter(p => (runs.get(p.kind)?.size ?? 0) < need(p));
  return open.length
    ? { state: 'wait', wait: 'live-proof', kinds: [...new Set(open.map(p => p.kind))], why: `합성 통과 · 실제 증명 대기 — ${open.map(p => `${p.kind}: ${p.what}${need(p) > 1 ? ` (연속 ${runs.get(p.kind)?.size ?? 0}/${need(p)})` : ''}`).join(' · ')}${missing.length ? ` · 적힌 런이나 파일을 쓸 수 없음 ${missing.join(', ')}` : ''}` }
    : { state: 'met' };
}

/** A failed run remains a failure until a later verified passing run of the same kind.
 * Reattaching an older device receipt cannot erase a newer failure. */
export function hasFailedLiveProof(cell: Pick<LiveCell, 'id' | 'evidence' | 'contract'>, policy: LiveProofPolicy = loadLiveProofPolicy()): boolean {
  const declared = cell.contract?.live_proof;
  if (!Array.isArray(declared)) return false;
  const kinds = new Set(declared.map(p => p.kind));
  const failures = new Map<string, number | null>();
  const seen = new Map<string, Set<string>>(), invalidated = new Map<string, Set<string>>();
  const lines = (cell.evidence ?? '').split(/\r?\n/u);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const m = /^실제 증명 (\S+) — (\S+) .*?· 칸 (\S+) · rc (\d+)(?:\s|$)/u.exec(line);
    if (!m || !kinds.has(m[1]!) || m[3]!.toUpperCase() !== cell.id.toUpperCase()) continue;
    const kind = m[1]!, rc = Number(m[4]);
    const receipt = policy.receiptKinds.includes(kind) ? readDeviceRun(m[2]!, cell.id, kind) : null;
    const at = receipt && !('unusable' in receipt) ? receipt.at : null;
    if (rc !== 0 || (receipt && !('unusable' in receipt) && !receipt.passed)) {
      const prior = failures.get(kind);
      if (!failures.has(kind) || prior === null || at === null || at > prior!) failures.set(kind, at);
      const failedRun = receipt && !('unusable' in receipt) ? receipt.run : m[2]!;
      invalidated.set(kind, new Set([...(invalidated.get(kind) ?? []), ...(seen.get(kind) ?? []), failedRun]));
    } else if ((liveProofRuns(cell.id, line, policy).runs.get(kind)?.size ?? 0) > 0) {
      const ref = receipt && !('unusable' in receipt) ? receipt.run : m[2]!, failedAt = failures.get(kind), olderRef = invalidated.get(kind)?.has(ref) ?? false;
      const runs = seen.get(kind) ?? new Set<string>(); runs.add(ref); seen.set(kind, runs);
      const provenance = parseProvenanceEvidenceLine(lines[i + 1] ?? '');
      const real = provenance?.source === 'real' && provenance.universe !== 'sim' && provenance.clock !== 'sim';
      if (real && !olderRef && (failedAt === undefined || failedAt === null || at === null || at > failedAt)) failures.delete(kind);
    }
  }
  return failures.size > 0;
}

/** Validate each referenced run before the pure grade calculation sees it. A failure
 * invalidates older passes of its boundary; reattaching one cannot promote the grade. */
export function verifiedLiveProofLines(cell: Pick<LiveCell, 'id' | 'evidence'>, policy: LiveProofPolicy = loadLiveProofPolicy()): Set<string> {
  const byKind = new Map<string, Set<string>>(), seen = new Map<string, Set<string>>(), invalidated = new Map<string, Set<string>>();
  for (const line of (cell.evidence ?? '').split(/\r?\n/u)) {
    const match = /^실제 증명 (\S+) — (\S+) .*?· 칸 (\S+) · rc (\d+)(?:\s|$)/u.exec(line);
    if (!match || match[3]!.toUpperCase() !== cell.id.toUpperCase()) continue;
    const kind = match[1]!, receipt = policy.receiptKinds.includes(kind) ? readDeviceRun(match[2]!, cell.id, kind) : null;
    if (Number(match[4]) !== 0 || (receipt && !('unusable' in receipt) && !receipt.passed)) {
      const failedRun = receipt && !('unusable' in receipt) ? receipt.run : match[2]!;
      invalidated.set(kind, new Set([...(invalidated.get(kind) ?? []), ...(seen.get(kind) ?? []), failedRun]));
      byKind.delete(kind); continue;
    }
    if ((liveProofRuns(cell.id, line, policy).runs.get(kind)?.size ?? 0) > 0) {
      const run = receipt && !('unusable' in receipt) ? receipt.run : match[2]!;
      if (invalidated.get(kind)?.has(run)) continue;
      const runs = seen.get(kind) ?? new Set<string>(); runs.add(run); seen.set(kind, runs);
      const lines = byKind.get(kind) ?? new Set<string>(); lines.add(line); byKind.set(kind, lines);
    }
  }
  return new Set([...byKind.values()].flatMap(lines => [...lines]));
}
