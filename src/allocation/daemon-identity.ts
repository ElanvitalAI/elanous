/**
 * LLM-SPEND-METERING — 오래 사는 데몬(nexus run · telegram run · els side serve ·
 * steward space tick)은 자리·그래프 문맥 밖에서 시작된다(신원 env 없음 + cwd 가 seats/ 밖).
 * 그 상태로 LLM 호출을 하면 계량이 «unattributed» 로 남는다(2026-12-02 실측:
 * 24h codex 미귀속 321/6,205 = 5.17% — 전부 consumer='seat-turn'이며 발화자는 이 데몬들).
 * 시작 시점에 ELANOUS_AGENT_ID 를 찍으면 resolveCallerIdentity 가
 * loop-agent:daemon-<component> 로 귀속한다. 이 env 를 읽는 곳은 identity.ts 하나뿐이라
 * 다른 하위 시스템에 파급이 없다. 어떤 신원 env든 이미 있으면 아무것도 하지 않는다 —
 * 호출자가 들고 온 신원(예: graph:guardian/<runId>)이 항상 이긴다.
 */
export const SPEND_IDENTITY_ENV_KEYS = [
  'ELANOUS_TRACK',
  'ELANOUS_SEAT',
  'ELANOUS_SEAT_ID',
  'ELANOUS_ACTOR',
  'ELANOUS_LOOP_ID',
  'ELANOUS_LOOP_NAME',
  'ELANOUS_AGENT_ID',
  'ELANOUS_GRAPH_RUN_ID',
  'ELANOUS_RUN_ID',
  'ELANOUS_PARENT_RUN_ID',
  'ELANOUS_TASK_CARD_ID',
  'COORD_ID',
] as const;

/** 데몬 시작 신원 스탬프. 신원 env 가 전부 비어 있을 때만 ELANOUS_AGENT_ID 를 찍는다. */
export function ensureDaemonSpendIdentity(
  component: string,
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  if (SPEND_IDENTITY_ENV_KEYS.some((key) => (env[key] ?? '').trim().length > 0)) return env.ELANOUS_AGENT_ID;
  const id = `daemon-${component}`;
  env.ELANOUS_AGENT_ID = id;
  return id;
}
