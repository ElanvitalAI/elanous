/** Shared logs CLI types. Keep this module free of imports. */
export interface LogTargetOpts {
  /** cwd 레포의 `.elanous-test/` 스토어를 본다 (LF7-b). */
  test?: boolean;
  /** 레지스트리에 등록된 인스턴스 이름으로 타겟 (LF7-b). */
  instance?: string;
  /** 전 인스턴스 연합 조회 — read-only 병합 (LF7-b). */
  all?: boolean;
  /** --all 연합에 격리 test 인스턴스도 포함(기본 제외 · Phase A). */
  includeTest?: boolean;
}

export interface LogTarget {
  name: string;
  dbPath: string;
}

export interface LogTargetResolution {
  targets: LogTarget[];
  error?: string;
}

export interface LogsCliOpts extends LogTargetOpts {
  follow?: boolean;
  /** Value-less `-r` — default remote bookmark. Names go on `--remote <name>`. */
  r?: boolean;
  /** Named remote bookmark (`--remote <name>`). `true` means default, matching `-r`. */
  remote?: string | boolean;
  level?: string;
  surface?: string;
  /** ★ 하니스 공간 필터(2026-07-21·Docker `docker logs <id>` 동형) — kind(self-implement|dev-harness|
   *  solve-mission)면 그 공간 surface(harness:<kind>) exact, 그 외(run id·branch slug)면 전 harness 공간 +
   *  id grep(병렬 self-dev per-run 격리 조회). harness-space 장치의 관측 소비자. */
  space?: string;
  category?: string;
  exactCategory?: string;
  /** Read-side category axis expanded to exactCategories. */
  axis?: string;
  /** Without --axis, discover known axes; with --axis, show stored-category diagnostics. */
  explain?: boolean;
  /** ⭐ 「실제로 뜬 카테고리 전수」 — 계측 목록과 차집합을 내기 위한 표면(`OBS-T122`). */
  listCategories?: boolean;
  /** ⭐ 「이 카테고리에 어떤 이벤트가 뜨나」 — 카테고리 필터 하의 이벤트별 발화 수. */
  listEvents?: boolean;
  event?: string;
  grep?: string;
  /** Exact structured callId, e.g. for turn-life wakeup calls. */
  trace?: string;
  /** rework-budget data.recurrenceDisagreement 값 필터. */
  reworkRecurrenceDisagreement?: string;
  since?: string;
  topFailures?: boolean;
  threshold?: string;
  /** ⭐ 창의 **끝**을 닫는다 — `--since` 와 대칭(상대 표기·ISO·epoch). */
  until?: string;
  /**
   * ⭐ **역방향 페이지 커서** — 이 `id` **보다 오래된** 것만 준다.
   * ⛔ 없으면 `--since` 를 넓혀도 **최근 상한만큼**만 오고 과거로 못 간다(2026-07-29 실측).
   */
  before?: string;
  session?: string;
  limit?: string;
  json?: boolean;
  /** --json 출력에서 JSON data 문자열을 파싱된 값으로 내보낸다. */
  jsonData?: boolean;
  /** ⭐ 런 종료 «이후» L0 커버리지를 열린 스토어들(부모·Pod)의 걸음 행으로 다시 조인해 센다(ARG-L0-COVER). */
  recompute?: boolean;
  /** --recompute 조인 키 — runId. */
  run?: string;
  /** --recompute 조인 키 — journeyKey(Pod 자식이 물려받는 키). */
  journey?: string;
  /** --recompute 대상 그래프 id (기본 self-implement). */
  graph?: string;
}
