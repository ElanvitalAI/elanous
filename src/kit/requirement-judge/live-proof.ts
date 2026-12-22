// JUDGE-LIVE-PROOF-DECLARED (DIRECTOR 12-22) — a cell whose contract asks for a real run or a real device is not signed on
// synthetic scenes alone. The condition is a contract field (`live_proof`), never inferred from the criterion's words:
//   none      → the synthetic proof closes the cell (대표 12-06)
//   [{kind}]  → one «실제 증명 <kind>» evidence line per declared kind, else «합성 통과 · 실제 증명 대기»
//   absent    → «모름» when the criterion carries a doubt marker (it is held, not guessed); otherwise nothing is asked
// 관측 = tick report `liveProof` (counted apart from refusals) · 판단 근거 = the state's why · 수복 = declare `live_proof` with
// `eln release checklist set <cell> --contract` or attach the evidence line — the next tick re-judges on the changed inputs.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, normalize, sep } from 'node:path';
import { parse } from 'yaml';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { seatStateRoot } from '../../seat/seat-identity.js';
import { isRecord } from '../../primitives/guards.js';
import type { GoalContract } from '../goal-contract/index.js';
import { policiesDir } from '../ops-values/reader.js';
import { markerIn } from './sim-evidence-policy.js';

export interface LiveProofPolicy {
  readonly kinds: readonly string[]; readonly doubtMarkers: readonly string[];
  /** ref scheme → file under the state root («{ref}» = the written id) */
  readonly refs: Readonly<Record<string, string>>;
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
  const policy = { kinds: words(p.kinds), doubtMarkers: words(p.doubt_markers), refs };
  if (!policy.kinds.length || !policy.doubtMarkers.length || !Object.keys(refs).length) throw new Error(`${path}: live_proof needs kinds, doubt_markers and refs`);
  return policy;
}

const home = (path: string): string => (path.startsWith('~/') ? join(homedir(), path.slice(2)) : path);

/** Does the written run, or a `file:` receipt under the seat state folder, exist on this host? One read: a missing, empty or out-of-root file is no proof. What the run did is not judged here. */
export function liveProofRefExists(ref: string, policy: LiveProofPolicy, root: string = effectiveInstanceRoot()): boolean {
  const [, scheme = '', id = ''] = /^([a-z]+):(\S+)$/u.exec(ref) ?? [];
  if (id.split(/[\\/]/u).includes('..')) return false;
  let path: string | null = null;
  if (scheme === 'file') { const p = normalize(home(id)); path = p.startsWith(seatStateRoot() + sep) ? p : null; }
  else if (Object.hasOwn(policy.refs, scheme)) path = join(root, policy.refs[scheme]!.replace('{ref}', id));
  if (!path) return false;
  try { return readFileSync(path).length > 0; } catch { return false; }
}

/** «실제 증명 <kind> — <scheme>:<id> · 칸 <id> · rc 0» on its own evidence line → kinds whose run exists ⊕ refs that do not. */
export function liveProofKinds(cell: string, evidence: string, exists: (ref: string) => boolean): { have: Set<string>; missing: string[] } {
  const have = new Set<string>(); const missing: string[] = [];
  for (const line of evidence.split(/\r?\n/u)) {
    const m = /^실제 증명 (\S+) — (\S+) .*?· 칸 (\S+) · rc 0(?:\s|$)/u.exec(line);
    if (!m || m[3]!.toUpperCase() !== cell.toUpperCase()) continue;
    if (exists(m[2]!)) have.add(m[1]!); else missing.push(m[2]!);
  }
  return { have, missing };
}

/** The proof commands appended to a criterion are commands, not conditions. */
const conditionText = (criterion: string): string => criterion.split(/· 완료 증거 명령:|· 판정식:|· 필수:/u)[0]!;

export function liveProofState(
  cell: { readonly id: string; readonly contract?: GoalContract; readonly doneCriterion?: string; readonly evidence?: string },
  policy: LiveProofPolicy = loadLiveProofPolicy(),
): LiveProofState {
  const declared = cell.contract?.live_proof;
  if (declared === 'none') return { state: 'met' };
  if (declared === undefined) {
    const marker = policy.doubtMarkers.find(m => markerIn(conditionText(cell.doneCriterion ?? '').toLowerCase(), m));
    return marker === undefined ? { state: 'met' }
      : { state: 'wait', wait: 'live-unknown', kinds: [], why: `합성 통과 · 실제 증명 모름 — 완료 조건에 «${marker}» 가 있는데 계약에 live_proof 가 없음` };
  }
  const foreign = declared.filter(p => !policy.kinds.includes(p.kind)).map(p => p.kind);
  if (foreign.length) return { state: 'wait', wait: 'live-unknown', kinds: [], why: `합성 통과 · 실제 증명 모름 — 등록되지 않은 종류 ${foreign.join(', ')}` };
  const { have, missing } = liveProofKinds(cell.id, cell.evidence ?? '', ref => liveProofRefExists(ref, policy));
  const open = declared.filter(p => !have.has(p.kind));
  return open.length
    ? { state: 'wait', wait: 'live-proof', kinds: [...new Set(open.map(p => p.kind))], why: `합성 통과 · 실제 증명 대기 — ${open.map(p => `${p.kind}: ${p.what}`).join(' · ')}${missing.length ? ` · 적힌 런이나 파일을 찾을 수 없음 ${missing.join(', ')}` : ''}` }
    : { state: 'met' };
}
