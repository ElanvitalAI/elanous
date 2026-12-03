// CODEX-VERSION-PIN-ALL-HOSTS (0.4.4 P1 · ② pool-gate 고아 누수 수리의 정본 이관):
// Absorbed `pool-gate.py` (legacy: seat-state/RES-INFRA/pool-gate.py) decision engine.
//   - Per member ⓐ registry name / ⓑ image tag==pin / ⓒ codex credential call → GREEN gates into podPool.
//   - CODEX-PROBE-LEAK repair (Claude OP 12-02 15:4x) preserved as decision rules:
//     ⓒ single-flight — a busy probe (another one still running remotely) keeps the previous
//     verdict instead of stacking a second one; success caches for policy.credCacheMin
//     (failures retry every tick); the ops wrapper runs the probe with `timeout -k 5
//     policy.probeTimeoutS` (TERM→KILL), prefers the highest `~/.local/share/codex-pin`
//     binary, and reaps only newly-spawned ppid=1 `codex app-server` orphans — the single-flight
//     lock reclaims itself after policy.probeLockStaleMin.
//   - Release-rail gated members (ops: aws1) are never touched outside their REL permit window
//     (host contact 0) and stay excluded during the drill window.
//   - If every member is RED the fallback spec keeps a working podPool (ops: local member).
//   - Every evaluation records one explicit actor-attributed row in `actor-ledger.jsonl`.
import { appendResOpsLedger } from './actor-ledger.js';
import type { ResOpsPolicies } from './registry.js';

const MIN_MS = 60_000; // not-policy: one minute in ms

export interface PoolGateMemberProbe {
  readonly name: string;
  readonly spec: string;
  /** Release-rail gated member (ops: aws1) — requires an open REL permit window and is excluded during the drill window. */
  readonly releaseRailGated?: boolean;
  /** REL-issued permit window currently open for this member (ops: aws1-release-rail-window.json issuer=REL, start<=now<end). */
  readonly railPermit?: boolean;
  /** ⓐ `docker inspect k3d-elanous-registry` returned 0. */
  readonly registryOk: boolean;
  /** ⓑ registry serves a manifest for the current pin tag. */
  readonly imageTagPresent: boolean;
  /** ⓒ credential call outcome as interpreted by the ops wrapper ('skipped' = host untouched, e.g. rail gate closed). */
  readonly credCall: 'ok' | 'unauthorized' | 'failed' | 'busy' | 'skipped';
}

export interface PoolGateMemberState {
  readonly credOk?: boolean;
  readonly credAtMs?: number;
}

export interface PoolGateInput {
  readonly stateRoot: string;
  readonly actor: string;
  readonly nowMs: number;
  /** Drill window (ops: 23:30~06:30) — release-rail gated members are excluded even when green. */
  readonly drillWindow: boolean;
  readonly currentPodPool: readonly string[];
  readonly probes: readonly PoolGateMemberProbe[];
  readonly state: Readonly<Record<string, PoolGateMemberState>>;
  readonly policy: ResOpsPolicies['poolGate'];
  /** Kept in podPool when every member is RED (ops: the local member spec). */
  readonly fallbackSpec?: string;
  readonly dryRun?: boolean;
}

export interface PoolGateVerdict {
  readonly name: string;
  readonly registryOk: boolean;
  readonly imageOk: boolean;
  readonly credOk: boolean;
  readonly green: boolean;
  readonly inPool: boolean;
  readonly note: string;
}

export interface PoolGateDecision {
  readonly ok: boolean;
  readonly action: 'pool-gate.evaluate';
  readonly verdicts: readonly PoolGateVerdict[];
  readonly wantPodPool: readonly string[];
  readonly changed: boolean;
  readonly fallback: boolean;
  readonly reason: string;
  readonly nextState: Readonly<Record<string, PoolGateMemberState>>;
}

interface Interim {
  readonly probe: PoolGateMemberProbe;
  readonly registryOk: boolean;
  readonly imageOk: boolean;
  readonly credOk: boolean;
  readonly green: boolean;
  readonly note: string;
}

export function evaluatePoolGate(input: PoolGateInput): PoolGateDecision {
  const { nowMs, policy } = input;
  const dryRun = Boolean(input.dryRun);
  const nextState: Record<string, PoolGateMemberState> = { ...input.state };
  const marks: string[] = [];
  const interim: Interim[] = [];

  for (const probe of input.probes) {
    const prev: PoolGateMemberState = input.state[probe.name] ?? {};

    if (probe.releaseRailGated && !probe.railPermit) {
      interim.push({
        probe,
        registryOk: false,
        imageOk: false,
        credOk: false,
        green: false,
        note: '발행국 허가 창 밖 — 호스트 접촉 0',
      });
      marks.push(`${probe.name}=rail-closed`);
      continue; // state untouched: the host is never contacted
    }

    const registryOk = probe.registryOk;
    const imageOk = probe.imageTagPresent;
    const note: string[] = [];

    // ⓒ credential verdict: cache → single-flight busy → fresh probe outcome.
    const cached =
      prev.credOk === true &&
      typeof prev.credAtMs === 'number' &&
      nowMs - prev.credAtMs < policy.credCacheMin * MIN_MS;
    let credOk: boolean;
    if (cached) {
      credOk = true;
      note.push(`자격 캐시(${Math.floor((nowMs - prev.credAtMs!) / MIN_MS)}분)`);
    } else if (probe.credCall === 'busy') {
      credOk = prev.credOk === true; // single-flight: 앞 호출이 아직 원격에서 도는 중 — 이전 판정 유지
      note.push('PROBE_BUSY — 이전 판정 승계');
      nextState[probe.name] = prev; // previous verdict AND its timestamp survive untouched
    } else {
      credOk = probe.credCall === 'ok';
      nextState[probe.name] = { credOk, credAtMs: nowMs };
      if (!credOk && probe.credCall !== 'skipped') note.push(`자격 실호출 실패: ${probe.credCall}`);
    }

    let green = registryOk && imageOk && credOk;
    if (probe.releaseRailGated && input.drillWindow) {
      green = false;
      note.push('예행 창 — 제외');
    }

    interim.push({ probe, registryOk, imageOk, credOk, green, note: note.join('; ') });
    marks.push(`${probe.name}=${green ? 'GREEN' : 'RED'}`);
  }

  let wantPodPool: readonly string[] = interim.filter((row) => row.green).map((row) => row.probe.spec);
  let fallback = false;
  if (wantPodPool.length === 0 && input.fallbackSpec) {
    wantPodPool = [input.fallbackSpec]; // 전부 빨강이어도 로컬 멤버는 유지
    fallback = true;
  }
  const changed =
    [...input.currentPodPool].sort().join(',') !== [...wantPodPool].sort().join(',');
  const verdicts: PoolGateVerdict[] = interim.map((row) => ({
    name: row.probe.name,
    registryOk: row.registryOk,
    imageOk: row.imageOk,
    credOk: row.credOk,
    green: row.green,
    inPool: wantPodPool.includes(row.probe.spec),
    note: row.note || '-',
  }));

  const reason = `members ${marks.join(' ')} · podPool ${input.currentPodPool.length}→${wantPodPool.length}${
    fallback ? ' (fallback)' : ''
  }${changed ? ' changed' : ' unchanged'}`;

  appendResOpsLedger(input.stateRoot, {
    at: new Date(nowMs).toISOString(),
    actor: input.actor,
    scriptId: 'pool-gate',
    action: 'pool-gate.evaluate',
    target: 'podPool',
    status: 'ok',
    reason,
    dryRun,
    detail: {
      changed,
      fallback,
      want: wantPodPool.join(','),
      verdicts: verdicts.map((v) => `${v.name}:${v.green ? 'GREEN' : 'RED'}`).join(' '),
    },
  });

  return {
    ok: true,
    action: 'pool-gate.evaluate',
    verdicts,
    wantPodPool,
    changed,
    fallback,
    reason,
    nextState,
  };
}
