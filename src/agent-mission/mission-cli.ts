// U4b — agent-mission mission CLI 액션 글루(테스트 가능 seam).
//
// index.ts 의 인라인 액션 로직(backend 검증·mission-file/text·evidence 구성·spec 빌드·runDevPipeline 실행)을
// 주입 가능한 함수로 추출 → process.exit/console 없이 전 글루를 단위 검증한다(성공경로·모든 옵션·에러경로).
// 액션은 이 함수를 호출하고 I/O(print/exit)만 담당.

import { readFileSync } from 'node:fs';
import type { AgentBackend, AgentMissionResult, EvidenceMode } from './driver.js';
import { runAgentMissionDuo, type DuoDeps, type DuoResult } from './duo.js';
import type { AgentCli, AgentCliDetection, AgentCliPreparation } from './tool-install.js';
import { buildAgentMissionDevSpec, executeAgentMissionReroute, type runDevPipeline } from '../self-dev/dev-pipeline.js';
import { parsePositiveInt } from '../self-dev/dev-cli.js';
import { parsePluginRef } from './in-agent-plugin.js';

export interface MissionCliOpts {
  missionFile?: string;
  branch: string;
  base?: string;
  backend?: string;
  chain?: string;
  duo?: boolean;
  headless?: boolean;
  followUp?: string;
  plugin?: string;
  resources?: 'on' | 'off';
  evidence?: string; // 'doc' | 'tsc' | 'test'
  docDir?: string;
  docGlob?: string;
  testPath?: string;
  file?: string;
  maxRounds?: string;
  commit?: boolean; // commander --no-commit → false
  screens?: string;
  deliverable?: string;
  enhance?: boolean; // commander --no-enhance → false
}

export interface MissionCliDeps {
  resolveBackend: (name?: string) => AgentBackend;
  detectAgentCli?: (agent: 'claude' | 'codex') => AgentCliDetection;
  prepareAgentCli?: (agent: AgentCli) => Promise<AgentCliPreparation>;
  onStatus?: (line: string) => void;
  signal?: AbortSignal;
  readFile?: (path: string) => string;
  runDevPipeline?: typeof runDevPipeline;
  duoDeps?: DuoDeps;
  /** WORKER-UNIFY-ONE-DOOR — one lease row per mission goal in the one assignment ledger (src/worker/assign.ts missionDoor ·
   *  worker `mission-<branch>` · the backend). Absent = no row (tests). A throw never stops the mission. */
  noteAssignment?: (input: { readonly branch: string; readonly backends: readonly string[] }) => void;
}

export type MissionCliOutcome =
  | { ok: false; message: string; exitCode: number }
  | { ok: true; result: AgentMissionResult; duo?: DuoResult; exitCode: number };

/** mission CLI 글루 — 검증/구성/실행. process.exit·console 없음(호출부가 I/O). */
export async function runAgentMissionCliCommand(
  textParts: string[],
  opts: MissionCliOpts,
  deps: MissionCliDeps,
): Promise<MissionCliOutcome> {
  // ── backend 검증(fail-fast·단일 resolve) ──
  const chain = opts.chain?.split(',').map((item) => item.trim());
  if (chain && (opts.commit === false || !['codex,claude,elanous', 'codex,claude,codex,elanous'].includes(chain.join(',')) || (opts.backend && opts.backend !== 'codex') || opts.headless || opts.followUp !== undefined)) {
    return { ok: false, message: '--chain 은 codex,claude[,codex],elanous 형식이며 --backend 는 첫 backend 와 같아야 하고 --headless/--follow-up/--no-commit 은 함께 쓸 수 없습니다', exitCode: 1 };
  }
  if (opts.duo && (chain || opts.backend || opts.headless || opts.followUp !== undefined || opts.plugin || opts.enhance === false)) {
    return { ok: false, message: '--duo 는 Codex·Claude 병렬 기본값만 지원하며 --chain/--backend/--headless/--follow-up/--plugin/--no-enhance 와 함께 쓸 수 없습니다', exitCode: 1 };
  }
  let agentBackend: AgentBackend;
  try { agentBackend = deps.resolveBackend(chain?.[0] ?? opts.backend); }
  catch (e) { return { ok: false, message: String((e as { message?: string })?.message ?? e), exitCode: 1 }; }
  if (opts.headless && agentBackend.name !== 'claude') {
    return { ok: false, message: '--headless 는 --backend claude 전용입니다', exitCode: 1 };
  }
  if (opts.followUp !== undefined && !opts.followUp.trim()) {
    return { ok: false, message: '--follow-up 은 비어 있지 않은 후속 프롬프트가 필요합니다', exitCode: 1 };
  }
  if (opts.followUp !== undefined && !['claude', 'codex'].includes(agentBackend.name)) {
    return { ok: false, message: '--follow-up 은 Claude 또는 Codex backend 전용입니다', exitCode: 1 };
  }
  const plugin = opts.plugin ? parsePluginRef(opts.plugin) : null;
  if (opts.plugin !== undefined && (!plugin || !['codex', 'claude'].includes(agentBackend.name) || opts.headless || opts.followUp !== undefined)) {
    return { ok: false, message: '--plugin 은 codex/claude 대화형 backend 에서 <name>@<market> 형식이어야 합니다', exitCode: 1 };
  }
  if (opts.resources !== undefined && opts.resources !== 'on' && opts.resources !== 'off') {
    return { ok: false, message: '--resources 는 on|off 여야 합니다', exitCode: 1 };
  }

  // ── mission 텍스트(verbatim: --mission-file 우선) ──
  const readFile = deps.readFile ?? ((p: string) => readFileSync(p, 'utf8'));
  let mission: string;
  if (opts.missionFile) {
    try { mission = readFile(opts.missionFile); }
    catch (e) { return { ok: false, message: `--mission-file 읽기 실패: ${String((e as { message?: string })?.message ?? e)}`, exitCode: 1 }; }
  } else {
    mission = Array.isArray(textParts) ? textParts.join(' ') : String(textParts ?? '');
  }
  if (!mission.trim()) return { ok: false, message: '미션 텍스트가 비었다 — <text...> 또는 --mission-file 필요', exitCode: 1 };

  // ── evidence 모드 ──
  let evidence: EvidenceMode;
  if (opts.evidence === 'doc') {
    evidence = { kind: 'doc', dirRel: opts.docDir ?? 'docs/plans', glob: new RegExp(opts.docGlob || '^PLAN-.*\\.md$', 'i') };
  } else if (opts.evidence === 'test') {
    if (!opts.testPath) return { ok: false, message: 'test 모드엔 --test-path 필요', exitCode: 1 };
    evidence = { kind: 'test', testPath: opts.testPath, ...(opts.file ? { fileRel: opts.file } : {}) };
  } else {
    evidence = { kind: 'tsc' };
  }

  let maxRounds: number | undefined;
  try {
    // CAPSULE-RUN-TO-COMPLETION — no --max-rounds = undefined: the driver reads the policy (rounds) and the headless turn cap.
    maxRounds = opts.maxRounds === undefined ? undefined : parsePositiveInt(opts.maxRounds, '--max-rounds');
  } catch (e) {
    return { ok: false, message: String((e as { message?: string })?.message ?? e), exitCode: 1 };
  }

  // ── spec 빌드 + 통일 진입점 실행(재라우팅) ──
  const spec = buildAgentMissionDevSpec({
    mission,
    backend: agentBackend.name,
    ...(chain ? { chain: chain as ('codex' | 'claude' | 'elanous')[] } : {}),
    ...(plugin ? { plugin } : {}),
    resources: opts.resources ?? 'on',
    ...(opts.backend ? { backendExplicit: opts.backend } : {}),
    ...(opts.headless ? { headless: true } : {}),
    ...(opts.followUp !== undefined ? { followUp: opts.followUp } : {}),
    branch: opts.branch,
    ...(opts.base ? { base: opts.base } : {}),
    ...(opts.enhance === false ? { enhanceOff: true } : {}),
    evidence,
    ...(maxRounds !== undefined ? { maxRounds } : {}),
    commit: opts.commit !== false,
    ...(opts.deliverable ? { deliverableHint: opts.deliverable } : {}),
    ...(opts.screens ? { screensDir: opts.screens } : {}),
  });
  // The production CLI injects the host probe; injected tests can assert this preflight
  // without spawning an agent CLI. For a chain, inspect each external CLI before any launch.
  const externalAgents: Array<'claude' | 'codex'> = opts.duo ? ['codex', 'claude'] : [...new Set((chain ?? [agentBackend.name]).filter(
    (name): name is 'claude' | 'codex' => name === 'claude' || name === 'codex',
  ))];
  if (deps.prepareAgentCli) {
    for (const agent of externalAgents) {
      const prepared = await deps.prepareAgentCli(agent);
      if (!prepared.ready) return { ok: false, message: prepared.message, exitCode: 1 };
    }
  } else {
    const detections = deps.detectAgentCli ? externalAgents.map((agent) => deps.detectAgentCli!(agent)) : [];
    const statusLine = detections.map(({ message }) => message).join(' · ');
    if (statusLine) deps.onStatus?.(statusLine);
    const notReady = detections.find(({ installed, login }) => installed !== true || login !== 'ready');
    if (notReady) {
      const message = notReady.installed === false
        ? `${notReady.message}; 공식 설치 후 다시 실행`
        : notReady.installed === null
          ? `${notReady.message}; 설치 상태를 확인한 뒤 다시 실행`
          : notReady.login === 'api-key'
            ? `${notReady.message}; API 키 요금 고지와 동의 화면이 아직 없어 미션을 시작하지 않습니다 — Codex 구독 로그인(codex login) 후 다시 실행`
            : notReady.login === 'needed'
              ? `${notReady.message}; ${notReady.agent} login 후 다시 실행`
              : `${notReady.message}; 로그인 상태를 확인한 뒤 다시 실행`;
      return { ok: false, message, exitCode: 1 };
    }
  }
  try { deps.noteAssignment?.({ branch: opts.branch, backends: opts.duo ? ['codex', 'claude'] : [chain?.[0] ?? agentBackend.name] }); }
  catch { /* the ledger row is observation — never a reason to stop the mission */ }
  if (opts.duo) {
    const duo = await runAgentMissionDuo([mission], {
      left: 'codex', right: 'claude', branch: opts.branch, ...(opts.base ? { base: opts.base } : {}),
      evidence: opts.evidence, ...(opts.docDir ? { docDir: opts.docDir } : {}), ...(opts.docGlob ? { docGlob: opts.docGlob } : {}),
      ...(opts.testPath ? { testPath: opts.testPath } : {}), ...(opts.file ? { file: opts.file } : {}),
      maxRounds: opts.maxRounds, commit: opts.commit,
    }, { ...deps.duoDeps, resolveBackend: deps.duoDeps?.resolveBackend ?? deps.resolveBackend });
    const result = duo.sides.find((side) => side.result)?.result ?? {
      ok: false, worktree: '', branch: null, rounds: 0, evidencePath: null, committed: false,
      usedOmniCrawl: false, detail: duo.lines.join('\n'),
    };
    return { ok: true, result, duo, exitCode: duo.exitCode };
  }
  const { result, exitCode } = await executeAgentMissionReroute(
    spec, agentBackend,
    { ...(deps.runDevPipeline ? { runDevPipeline: deps.runDevPipeline } : {}), ...(deps.signal ? { signal: deps.signal } : {}) },
  );
  return { ok: true, result, exitCode };
}
