import { freemem, totalmem } from 'node:os';
import type { RungChoice } from './tool-ladder.js';
import type { EnvProfile } from './env-profile.js';
import type { HostFact } from '../kit/resource-facts/types.js';

/**
 * CAPSULE-LADDER-HOST-RAM-AWARE (대표 12-02 22:0x) — the ladder decision adds «the host's RAM headroom»
 * to «mission shape + per-rung cost». Measured basis: eln hand 446MB (central) · codex 252MB · TA pods 2~32GB.
 *
 * RAM model (one place, no magic numbers elsewhere):
 * - RESERVE_GB covers OS + eln base + the momentary 1~2GB test spike.
 * - Rung unit costs (GB per one concurrent worker of that rung):
 *     rung 1 (shell tool)      ~0.02   (jq/awk/ffmpeg in a shell)
 *     rung 2 (domain CLI)      ~0.25   (gh and friends)
 *     rung 3 (subagent)        ~0.45   (in-process child LLM ≈ eln hand 446MB)
 *     rung 4 (child harness)   ~0.9    (harness child: eln base + tools + test spike)
 *     rung 5 (external agent)  ~0.3    (codex 252MB measured) — but reviews need a second unit.
 * - TA pods are NOT a host-local rung: «big work → another host (guardian)».
 */
export const RESERVE_GB = 4;
export const RUNG_UNIT_GB: Readonly<Record<1 | 2 | 3 | 4 | 5, number>> = { 1: 0.02, 2: 0.25, 3: 0.45, 4: 0.9, 5: 0.3 };

/** A host-local RAM picture. All fields optional-by-source: unknown RAM is never guessed (fail-open to the base rung). */
export interface HostRamFacts {
  readonly totalGb: number | null;
  readonly freeGb: number | null;
}

/** The step-down ladder for «not enough RAM → one rung down» (code work: child harness → subagent + worktree sequential). */
const STEP_DOWN: Readonly<Record<1 | 2 | 3 | 4 | 5, 1 | 2 | 3 | 4 | 5>> = { 1: 1, 2: 1, 3: 2, 4: 3, 5: 4 };

export interface RamAwareDeps {
  /** Local machine RAM facts (node:os by default). */
  readonly localRam?: () => HostRamFacts;
  /** resource-facts hosts (the guardian's census) — used for the desktop profile and off-host routing. */
  readonly hosts?: readonly HostFact[];
  /** The hostname this decision runs on (os.hostname by default). */
  readonly hostname?: () => string;
}

export interface RamAwareChoice {
  /** The rung actually chosen after RAM adjustment (never above the base choice). */
  readonly rung: RungChoice['rung'];
  /** Max concurrent workers per rung this host may start now (1..N; step-down already applied). */
  readonly maxConcurrent: number;
  /** Why the RAM decision was what it is — one human line (the observability contract). */
  readonly reason: string;
  /** A desktop (Windows 16GB · Kyungdong Education PC) baseline profile: feathers + subagents, no pods/harness. */
  readonly desktopProfile: boolean;
  /** Big work does not run here — hand it to the guardian (another host). */
  readonly delegateToGuardian: boolean;
}

const toGb = (bytes: number): number => bytes / 1024 ** 3;
const clampInt = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, Math.round(v)));

/** Local machine RAM via node:os — the default source for a host-local decision. */
export function localRamFacts(): HostRamFacts {
  try { return { totalGb: toGb(totalmem()), freeGb: toGb(freemem()) }; } catch { return { totalGb: null, freeGb: null }; }
}

/** Desktop detection: a Windows host under 24GB total in the resource-facts census (or the os says windows + small RAM).
 *  The baseline is «feathers + subagents» — rung 1~3 only, never pods or child harnesses. */
export function isDesktopProfile(hosts: readonly HostFact[] | undefined, hostname: string, osName: string, totalGb: number | null): boolean {
  const h = (hosts ?? []).find(x => x.host === hostname);
  if (h?.note?.toLowerCase().includes('desktop')) return true;
  if (h?.note?.toLowerCase().includes('교육')) return true;
  if (/^win/i.test(osName) && totalGb !== null && totalGb < 24) return true; // win32 · Windows (darwin never starts with "win")
  return false;
}

/** CAPSULE-LADDER-HOST-RAM-AWARE core: given the base rung choice (mission shape) and this host's RAM picture,
 *  compute the rung actually used, the per-rung concurrency ceiling, the step-down reason, the desktop profile
 *  and the guardian hand-off flag. Pure: no I/O, no wall clock, no process spawn. */
export function chooseRungRamAware(base: RungChoice, deps: RamAwareDeps = {}, profile?: EnvProfile): RamAwareChoice {
  const ram = (deps.localRam ?? localRamFacts)();
  const hostname = (deps.hostname ?? (() => ''))() || 'local';
  const osName = profile?.os ?? '';
  const total = ram.totalGb;
  const free = ram.freeGb;
  const desktop = isDesktopProfile(deps.hosts, hostname, osName, total);
  const usable = free === null ? null : Math.max(0, free - RESERVE_GB);
  const unitGb = RUNG_UNIT_GB[base.rung];
  const reason = (rung: RungChoice['rung'], why: string): RamAwareChoice => {
    const cap = usable === null || usable < unitGb
      ? 1
      : clampInt(Math.floor(usable / unitGb), 1, desktop ? 3 : 12);
    return { rung, maxConcurrent: cap, reason: why, desktopProfile: desktop, delegateToGuardian: false };
  };

  // Unknown RAM (either field) → fail-open to the base rung, one-at-a-time, with the fact stated (no guessing).
  if (total === null || free === null) {
    return { rung: base.rung, maxConcurrent: 1, reason: `RAM 미실측 — 기본 런그 ${base.rung} 유지(동시 1)`, desktopProfile: desktop, delegateToGuardian: false };
  }

  // Desktop baseline (Windows 16GB · 경동기획 교육 PC): feathers + subagents — pods/child harness never start here.
  if (desktop && (base.rung === 4 || base.rung === 5)) {
    const usableGb = usable ?? 0; // free is non-null here — the null guard above returned already
    return {
      rung: 3, maxConcurrent: clampInt(Math.floor(usableGb / RUNG_UNIT_GB[3]), 1, 3),
      reason: `데스크톱 프로필(Windows ${total.toFixed(0)}GB · 깃털+서브에이전트) — 런그 ${base.rung} 강등 → 3`,
      desktopProfile: true, delegateToGuardian: false,
    };
  }

  // RAM-band step-down (16/32/512GB → 갈수록): usable headroom cannot fit even one unit → one rung down.
  let rung: RungChoice['rung'] = base.rung;
  let why = `RAM 여유 ${(usable ?? 0).toFixed(1)}GB — 런그 ${base.rung} 유지`;
  if (usable !== null && usable < unitGb) {
    rung = STEP_DOWN[base.rung];
    why = `RAM 여유 ${usable.toFixed(1)}GB < 단위 ${unitGb}GB — 런그 ${base.rung} → ${rung} 강등`;
  }
  // Big work (rung 5 on a small host) is handed to the guardian: another host, not this one.
  const delegate = base.rung === 5 && (desktop || (usable !== null && usable < RUNG_UNIT_GB[4] * 2));
  if (delegate) {
    return {
      rung, maxConcurrent: 1,
      reason: `큰 일은 이 호스트에서 수행 안 함 — 수호자(다른 호스트)로 이관 · local ${total.toFixed(0)}GB`,
      desktopProfile: desktop, delegateToGuardian: true,
    };
  }
  return reason(rung, why);
}
