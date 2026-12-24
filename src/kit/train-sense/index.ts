// TRAIN-SENSE — the train manager's reflex/sense step (TWO-TIER-CLOCK-REFLEX-THINK slice 2 · 대표 12-09 19:5x «열차 관리자 틱도 신호·반응
// 분리» · design seat-state/OP/TWO-TIER-CLOCK-1209.md). 12-09 the train manager's ONE tick sensed (queue · ledger · receipts) ⊕ decided
// (the feature overlap map over ~560 open PRs, git per PR) ⊕ acted, synchronously, and ran past its 30-min timeout (#44715/#44728).
// The sense step is cheap and deterministic (no git · no LLM): a fingerprint per car (head · draft · receipt · last land decision) diffed
// against the last tick's → «changed cars». The think step (the overlap map) runs only when a car changed, when the last think left
// work it could not act on this tick (progress floor: max_per_tick), or on the heartbeat — a main move alone flags nothing (the
// LAND-DECIDE-BUDGET-STARVE rule: main moving cannot give a car a receipt; the heartbeat re-reads conflicts against main).
//
// 세 얼굴: 관측 = the open PR snapshot ⊕ land ledger ⊕ PREGATE-GREEN names (already read by the tick) / 판단 근거 = changed cars ·
// carry-over · heartbeat age / 수복과 인계 = think skipped → one fact line «sense: 0 changed · think in N min»; an unreadable state file
// = think now (fail-open to the old behaviour).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** One car as the sense step sees it (the subset of land-graph PrInfo it reads). */
export interface SenseCar { number: number; head: string; draft: boolean; state?: string }
/** The last land decision per PR (land ledger `decision` rows). */
export interface SenseDecision { head?: string; action?: string }

export interface SenseState {
  /** PR number → fingerprint at the last tick. */
  fp: Record<string, string>;
  /** ISO time of the last think (overlap map read) · null = never. */
  thoughtAt: string | null;
  /** Overlap items the last think found (more than one tick can act on = carry the think to the next tick). */
  carry: number;
}

export interface SenseVerdict {
  changed: number[];
  gone: number[];
  think: boolean;
  why: string;
  next: Record<string, string>;
}

/** Pure: a fingerprint per open car — head ⊕ draft ⊕ «has a GREEN receipt for this head» ⊕ last decision (head · action). */
export function carFingerprints(cars: readonly SenseCar[], greens: readonly string[], lastDecision: ReadonlyMap<number, SenseDecision>): Record<string, string> {
  const out: Record<string, string> = {};
  const receipt = new Set(greens.map(n => n.split('-').slice(0, 2).join('-')));
  for (const c of cars) {
    if (c.state && c.state !== 'OPEN') continue;
    const d = lastDecision.get(c.number);
    out[String(c.number)] = [c.head.slice(0, 12), c.draft ? 'd' : 'r', receipt.has(`${c.number}-${c.head.slice(0, 12)}`) ? 'g' : '-',
      d ? `${(d.head ?? '').slice(0, 12)}:${d.action ?? ''}` : ''].join('|');
  }
  return out;
}

/** Pure: does this tick think? A changed / new car · carry-over · heartbeat due · no state → think. */
export function senseCars(prev: SenseState | null, next: Record<string, string>, nowMs: number, heartbeatMin: number): SenseVerdict {
  const changed: number[] = []; const gone: number[] = [];
  for (const [k, v] of Object.entries(next)) if (prev?.fp[k] !== v) changed.push(Number(k));
  if (prev) for (const k of Object.keys(prev.fp)) if (!(k in next)) gone.push(Number(k));
  const base = { changed, gone, next };
  if (!prev || !prev.thoughtAt) return { ...base, think: true, why: 'no sense state' };
  if (changed.length) return { ...base, think: true, why: `${changed.length} changed car(s)` };
  if (prev.carry > 0) return { ...base, think: true, why: `carry ${prev.carry} item(s) from the last think` };
  if (gone.length) return { ...base, think: true, why: `${gone.length} car(s) left` };
  const ageMin = (nowMs - Date.parse(prev.thoughtAt)) / 60_000;
  if (!Number.isFinite(ageMin) || ageMin >= heartbeatMin) return { ...base, think: true, why: `heartbeat ${heartbeatMin} min` };
  return { ...base, think: false, why: `0 changed cars · think in ${Math.max(0, Math.ceil(heartbeatMin - ageMin))} min` };
}

/** The sense state file (null = absent or unreadable → the caller thinks). */
export function readSenseState(path: string): SenseState | null {
  try {
    if (!existsSync(path)) return null;
    const j = JSON.parse(readFileSync(path, 'utf8')) as Partial<SenseState>;
    if (!j || typeof j.fp !== 'object' || j.fp === null) return null;
    return { fp: j.fp as Record<string, string>, thoughtAt: typeof j.thoughtAt === 'string' ? j.thoughtAt : null, carry: typeof j.carry === 'number' ? j.carry : 0 };
  } catch { return null; }
}

/** Atomic write (tmp ⊕ rename). */
export function writeSenseState(path: string, s: SenseState): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(s));
  renameSync(tmp, path);
}
