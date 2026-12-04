// CHAIN-CUT-5 — the agent-mission contract types (moved verbatim from driver.ts, which re-exports them).
// Importers that only name a backend, a spec or a result import this file, not the 2,700-line driver and its graph.
import type { verdictForFinalPtyScreen } from '../cli/pty-drive-verdict.js';
import type { PluginRequest } from './in-agent-plugin.js';
import type { IngestionEntry } from '../agent-substrate/execution/ingestion-policy.js';

export type EvidenceMode =
  | { kind: 'doc'; glob: RegExp; dirRel: string }          // 문서 산출(플랜 등)
  | { kind: 'tsc' }                                         // 변경 + tsc 0
  | { kind: 'test'; testPath: string; fileRel?: string };   // 변경 + tsc 0 + 특정 test pass

export interface AgentBackend {
  name: 'codex' | 'claude' | 'agy' | 'grok' | 'aside' | 'openclaw' | 'hermes';
  /** PTY 실행 커맨드/인자. */
  cmd: string;
  args: string[];
  /** 구독 모드 위해 스크럽할 env 키(API 과금 회피). */
  scrubEnv?: string[];
  /** 이 실행에만 덧씌울 env(스크럽 뒤 · 바깥 값을 «덮는다»). CODEX-CREDITS-STEP 재시도가 크레딧 계정의 `CODEX_HOME` 을 싣는다. */
  env?: Readonly<Record<string, string>>;
  /** 초기 신뢰/권한 프롬프트 처리 — 스크린 보고 필요 시 키 입력. 처리했으면 true. */
  handleTrust?(screen: string, write: (s: string) => void): boolean;
}

export interface AgentMissionSpec {
  /** 에이전트에 보낼 미션 프롬프트(마지막 줄에 MISSION-COMPLETE 지시 포함 권장). */
  mission: string;
  /** repo 루트(기본: CWD 에서 resolveMainRepoRoot). */
  repo?: string;
  /** 새 worktree 브랜치명. workdir 모드에서는 관측 라벨(선택). */
  branch?: string;
  /** 저장소 worktree 대신 직접 실행할 비-git 작업 폴더. */
  workdir?: string;
  /** 호출자의 벽시계 마감/취소 신호. */
  signal?: AbortSignal;
  /** 분기 base(기본 HEAD). 이전 미션 산출 위에 쌓으려면 그 브랜치명. */
  base?: string;
  /** 완료 증거 판정. */
  evidence: EvidenceMode;
  /** RFC 최대 라운드(기본 16). */
  maxRounds?: number;
  /** 화면 무변화 회복 문턱(ms, 기본 45초). */
  recoverAfterMs?: number;
  /** 완료 시 자동 commit(기본 true). */
  commit?: boolean;
  /** 스크린 캡처 저장 디렉토리. */
  screensDir?: string;
  /** omni-crawl main.ts 경로. */
  omniCrawlPath?: string;
  /** 구동할 에이전트 backend(기본 codexBackend). claude/agy/grok 확장점. */
  agent?: AgentBackend;
  /** Claude CLI 비대화형 stream-json 실행. 다른 backend 에서는 거부. */
  headless?: boolean;
  /** Optional second user turn sent by resuming the same Claude/Codex CLI session. */
  followUp?: string;
  /** Install in the agent's own UI before sending the mission. */
  plugin?: Pick<PluginRequest, 'plugin' | 'marketplace'>;
  /** Pre-mission resource judgment; off skips it. */
  resources?: 'on' | 'off';
  /** Only the caller's explicit backend selection, not the resolved default. */
  backendExplicit?: string;
  /** Explicit backend sequence; transitions use the same handoff coordinator as brain decisions. */
  chain?: readonly ('codex' | 'claude' | 'elanous')[];
  /**
   * ★ elanous 내부 프롬프트 인핸싱(가산·anti-drift) — 원문 verbatim 보존 + 커버리지 체크리스트 부착.
   * 명시 override(undefined 면 entry 정책이 결정: elanous-apparatus→ON·external-verbatim→OFF·§6e capability 구동).
   * 켜면 mission 을 파일(.mission-prompt.md)로 떨궈 에이전트에 read 지시(TUI 멀티라인 페이스트 위험 회피).
   */
  enhance?: boolean;
  /** ★ 진입 클래스(§6e·capability 구동) — enhance mode-gating. 기본 elanous-apparatus(elanous 가 원문 prep→ON).
   *  외부 에이전트가 프롬프트를 직접 크래프트했거나 상위 elanous 중첩이면 external-verbatim(→OFF). */
  entry?: IngestionEntry;
  /** 인핸싱 산출물 유형 힌트(예: 'PPT 발표덱', 'PLAN 문서'). */
  deliverableHint?: string;
  /**
   * ★ entry-independent 기억 주입(PLAN §6e FIX) — elanous 기억을 가산 grounding 컨텍스트로(프롬프트 무접촉·
   * 인핸싱과 독립). 어떤 진입이든 기본 ON(false 로만 끔). external-verbatim(인핸싱 OFF)에서도 원문 안 건드림.
   */
  memory?: boolean;
  /** PTY 닉네임(휴먼 리더블·goto 로 나중 접근). 기본 branch. */
  nickname?: string;
  /**
   * True only when this mission is itself a nested elanous launch.
   * A backend that cannot carry the depth marker is then refused.
   * Absent means an ordinary mission spawn — never refused for a missing marker.
   */
  nestedElanousLaunch?: boolean;
  /** Explicit depth-0 allow from the caller (e.g. `--nested-elanous allow`). Ignored at depth >= 1. Config `harness.nestedElanous` also counts at depth 0. */
  nestedElanousAllow?: boolean;
  /** Concurrent missions may share one decision stream alias without sharing a PTY or worktree. */
  decisionMissionId?: string;
  /** ⭐⭐ 그 브랜치를 이미 쥔 «소유» 워크트리가 있으면 지우지 말고 그대로 재사용하라고 요청한다
   *  (`createWorktree` 의 같은 이름 인자로 그대로 내려간다 · 판정은 거기 `gateWorktreeReuse` 가 한다).
   *
   *  왜: 외부 에이전트 백엔드로 PR 을 낸 뒤 그 PR 의 리뷰 수리 라운드를 «같은 브랜치»에 이어 붙이려 하면
   *  종전엔 워크트리 생성에서 막혀 사람이 손으로 지우고 다시 쏴야 했다(실측 2026-08-11).
   *
   *  ⛔ 기본은 미지정 = **종전 그대로**(재사용 요청 없음 → 이미 쥔 워크트리가 있으면 거부/리셋).
   *     안전장치를 «푸는» 스위치이므로 호출자가 명시할 때만 실린다 — 여기서 조건을 완화하지 않는다. */
  reuseOwnedWorktree?: boolean;
}
/** @deprecated codex 특정 이름 — agent-agnostic 리네임. AgentMissionSpec 을 쓰라. */
export type CodexMissionSpec = AgentMissionSpec;

export interface AgentMissionResult {
  ok: boolean;
  worktree: string;
  branch: string | null;
  reason?: 'aborted' | 'outside-write' | 'origin-not-github';
  pr?: 'skipped';
  paths?: string[];
  rounds: number;
  evidencePath: string | null;
  /** The evidence check outcome, independent of the final mission and DRIVE-OK verdicts. */
  evidenceSatisfied?: boolean;
  committed: boolean;
  usedOmniCrawl: boolean;
  detail: string;
  ptyId?: string;
  webUrl?: string | null;
  driveVerdict?: ReturnType<typeof verdictForFinalPtyScreen>['kind'];
}
/** @deprecated codex 특정 이름 — AgentMissionResult 을 쓰라. */
export type CodexMissionResult = AgentMissionResult;
