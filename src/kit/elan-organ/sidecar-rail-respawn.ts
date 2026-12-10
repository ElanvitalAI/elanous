// SIDECAR-RAIL-RESPAWN — 레일 뒤 옛 판 homeostasis 사이드카 자동 재기동.
// 배경(칸 지시 · 12-09): rail이 호스트 설치를 새 SHA로 진행해도 detached로 떠 있는
// 수호자·런닥터·열차관리자 사이드카 프로세스는 옛 설치(예: 0.4.8) 코드로 계속 뛴다
// (19h 관측). rail-now.sh는 self-update·서비스(els·nexus)는 재기동하지만 살아 있는
// loop-agent 사이드카는 재기동 대상이 아니다 — 이 칸이 메우는 갭이다.
// done-when: 장면 GREEN · 레일 뒤 버전 드리프트 사이드카 0.

export type SidecarAction = 'respawn';

export const SIDECAR_DRIFT_ACTION: SidecarAction = 'respawn';

export interface SidecarObservation {
  readonly id: string;
  /** 사이드카의 역할 — 수호자(guardian)·런닥터(run-doctor)·열차관리자(train-manager) 등 homeostasis 기관. */
  readonly role: string;
  /** 현재 구동 중인 사이드카가 로드한 설치 버전. null = 관측 불가(행 없음). */
  readonly version: string | null;
  readonly pid: number;
}

export interface SidecarRespawnAction {
  readonly kind: SidecarAction;
  readonly target: string;
  readonly from: string;
  /** 재기동 후 기대 버전(레일 pinned/desired SHA). */
  readonly to: string;
}

export interface SidecarRespawnDecision {
  readonly action: SidecarRespawnAction;
  /** 결정 근거 — 원장에 남는 이유 행(관측 값·drift 사실 포함). */
  readonly reason: string;
}

export interface SidecarRespawnRecord {
  readonly at: string;
  readonly action: SidecarAction;
  readonly target: string;
  readonly kind: 'sidecar';
  readonly ok: boolean;
  readonly line: string;
}

export interface SidecarRailRespawnInput {
  readonly observations: readonly SidecarObservation[];
  /** 레일 진행 후 호스트에 설치된(사이드카가 재기동돼야 할) 판. */
  readonly railInstalledVersion: string;
  readonly nowMs: number;
}

export interface SidecarRailRespawnPorts {
  /** 드리프트 사이드카를 새 판으로 재기동(detached spawn·unref — 기존 spawn 패턴과 동일한 문). */
  readonly respawn: (obs: SidecarObservation, to: string) => { readonly ok: boolean; readonly line: string };
  readonly recordAction: (entry: SidecarRespawnRecord) => void;
}

export interface SidecarRailRespawnTickResult {
  readonly at: string;
  readonly respawned: readonly string[];
  /** 레일 뒤에도 옛 판으로 뛰는 사이드카 — done-when: 0이어야 한다. */
  readonly drifted: readonly string[];
  readonly failed: readonly string[];
  readonly unobserved: readonly string[];
}

/**
 * 한 틱: 관측 → 드리프트 판정 → 자동 respawn 행 + 원장 행.
 * - 관측 불가(null version) = 행 없음(옛 판이라는 근거가 없다 — 재기동 금지).
 * - 버전이 레일 설치 판과 같으면 행 없음(불필요한 재기동 금지).
 * - 버전이 다르면(드리프트) respawn 행 1건 + action record + 실패 시 failure.
 */
export function runSidecarRailRespawnTick(
  input: SidecarRailRespawnInput,
  ports: SidecarRailRespawnPorts,
): SidecarRailRespawnTickResult {
  const at = new Date(input.nowMs).toISOString();
  const respawned: string[] = [];
  const drifted: string[] = [];
  const failed: string[] = [];
  const unobserved: string[] = [];

  for (const obs of input.observations) {
    if (obs.version === null) {
      unobserved.push(obs.id);
      continue;
    }
    if (obs.version === input.railInstalledVersion) {
      continue; // 이미 새 판 — 재기동 없음(불필요한 respawn 금지)
    }

    drifted.push(obs.id);
    let res: { readonly ok: boolean; readonly line: string };
    try {
      res = ports.respawn(obs, input.railInstalledVersion);
    } catch (err) {
      res = { ok: false, line: `respawn threw: ${err instanceof Error ? err.message : String(err)}` };
    }
    if (res.ok) {
      respawned.push(obs.id);
    } else {
      failed.push(obs.id);
    }
    try {
      ports.recordAction({
        at,
        action: SIDECAR_DRIFT_ACTION,
        target: obs.id,
        kind: 'sidecar',
        ok: res.ok,
        line: res.line,
      });
    } catch (err) {
      failed.push(`record:${obs.id}:${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return { at, respawned, drifted, failed, unobserved };
}
