// CHAIN-CUT-5 — the agent backends (codex · claude · agy · grok · aside), backend resolution, spawn shaping and the runtime
// fallback decision, moved verbatim from driver.ts (which re-exports them). Importers that only pick or spawn a backend
// import this file, not the mission driver.
import { tmpdir } from 'node:os';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { mintPtyId, type StartOpts } from '../pty-shell/registry.js';
import { withChildPtyIdentity } from '../agent/pty-identity.js';
import { NESTED_AGENT_ENV_BLOCKLIST } from '../agent/nested-agent-env.js';
import { getNestDepth } from '../agent/nest-depth.js';
import { gateNestedElanousLaunch, nestedDepthCodexArgs, readNestedElanousDepth } from '../harness/nested-elanous-policy.js';
import { getUserConfig } from '../user-config.js';
import { debug } from '../debug/log.js';
import { classifyAuthError } from '../oauth/codex.js';
import { type FallbackStep } from '../oauth/fallback-chain.js';
import { screenNeedsTrust } from './parse.js';
import { applyCodexCliHome, type LiveCodexHomePorts } from './codex-cli-home.js';
import type { AgentBackend } from './driver-types.js';

// ── Agent backend (agent-agnostic PTY RFC) ──
//   elanous 이 PTY 로 모는 코딩 에이전트를 교체 가능하게 추상화. 지금은 codex, 이후 claude/agy/grok 확장.
//   (폴더/개념이 codex-mission 이던 것을 agent-mission 으로 일반화 — driver 는 backend 만 바꾸면 된다.)

/** codex --yolo 백엔드(구독 모드·trust=1). 첫 backend. */
export const codexBackend: AgentBackend = {
  name: 'codex',
  cmd: 'codex',
  // 🩸 09-26: 시작 때 «Update available» 창이 떴고 미션 두뇌의 Enter 가 `brew upgrade --cask codex` 를 돌려 codex 가 스스로
  //    종료했다(pty-mission-failed). 도는 중의 판 교체는 다른 codex 프로세스의 짝 바이너리(code-mode-host)까지 지운다 —
  //    같은 날 옛 app-server(0.154.0)가 «지워진 폴더»에서 짝을 찾다 도구 실행을 전부 잃었다. 자식은 업데이트를 묻지 않는다.
  args: ['--yolo', '-c', 'check_for_update_on_startup=false'],
  scrubEnv: ['OPENAI_API_KEY'],
  handleTrust: (screen, write) => {
    // Compatibility for non-sidetab callers; runVisibleAgentMission handles
    // this screen with a one-shot Escape when agent='codex' is supplied.
    if (/update available/i.test(screen) && /\besc(?:ape)?\s+(?:to\s+)?skip\b/i.test(screen)) { write('\u001b'); return true; }
    if (screenNeedsTrust(screen)) { write('1\r'); return true; }
    return false;
  },
};

// ── U3: claude/agy/grok PTY backend 실구현 ──
//   각 CLI 의 인터랙티브 PTY 모드를 auto-approve 플래그로 열어(codex --yolo 와 동형) 컨트롤 브레인이
//   화면을 보며 몰 수 있게 한다. API 키는 scrubEnv 로 제거해 구독(oauth) 모드 강제(과금 회피·codex 패턴).
//   플래그 출처(각 CLI --help): claude=--dangerously-skip-permissions · agy=--dangerously-skip-permissions ·
//   grok=--always-approve(전툴 자동승인).
//   ⚠️ handleTrust 는 codex 전용(응답키 '1\r' 은 codex 메뉴 고유) — 다른 CLI 의 첫 trust/확인 화면
//   응답키는 미검증이라 fabricate 하지 않는다(잘못된 키 주입이 무처리보다 나쁨). auto-approve 플래그가
//   툴 권한 스트림을 우회하고, 첫 확인 화면은 LLM 컨트롤 브레인이 관측·응답한다. 결정론 fast-path 는
//   백엔드별 도그푸드 후 추가(선택 실증 스코프 = 선택·spawn 정합).

// scrubEnv 는 구독(oauth) 모드를 우선시키기 위해 각 CLI 의 알려진 과금 경로 env 를 스크럽한다(대표: 과금
//   회피). 단일 API 키만 지우면 대체 인증(Anthropic AUTH_TOKEN·Bedrock/Vertex 스위치·Gemini Vertex/ADC)
//   이 새어 과금될 수 있으므로 프로바이더 스위치·대체 토큰까지 지워 남는 경로를 oauth 로그인으로 좁힌다.
//   ⚠️ "알려진 경로"까지의 보장 — CLI 가 새 과금 env 를 추가하면 추적 필요(flag/scrub drift 는 테스트로 감시).

/** claude Code 백엔드 — --dangerously-skip-permissions(권한 자동)·구독(oauth) 모드.
 *  scrub: API 키 + 대체 인증 토큰(ANTHROPIC_AUTH_TOKEN) + 프로바이더 스위치(Bedrock/Vertex/Foundry) → oauth 로 좁힘.
 *  CLAUDE_CODE_USE_BEDROCK/VERTEX/FOUNDRY 가 unset 이면 다른 provider 의 creds 가 있어도 그 경로로 라우팅되지 않는다. */
export const claudeBackend: AgentBackend = {
  name: 'claude',
  cmd: 'claude',
  args: ['--dangerously-skip-permissions'],
  env: { DISABLE_AUTOUPDATER: '1' },
  // CLAUDE_CODE_OAUTH_TOKEN: a launching Claude Code session exports its own token; the child must use the
  //   machine's stored login, never the parent session's (09-29 🅞: status read `oauth_token` → «api-key» · 대표 R2).
  scrubEnv: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'],
  // 🩸 09-29 S6: new worktree → «Accessing workspace … ❯ No, exit / Yes, I trust this folder». The default is «No», so
  //    the brain spent all 16 steps on this screen. Move to «Yes» (↓) then confirm (Enter) on the next observation —
  //    the worktree is an isolated tree elanous created (same reasoning as agy).
  handleTrust: (screen, write) => {
    const choice = claudeTrustChoice(screen);
    if (choice === 'no-selected') { write('\x1b[B'); return true; }
    if (choice === 'yes-selected') { write('\r'); return true; }
    return false;
  },
};

/** claude reads «text + Enter» arriving in one chunk as a paste, so the Enter becomes a newline and nothing is sent
 *  (09-29 실물: three brain inputs piled up in the input box). Send the text, then Enter on its own a moment later. */
export function submitSeparately(inject: (text: string) => boolean, delay: (fn: () => void) => void = (fn) => { setTimeout(fn, 250); }): (text: string) => boolean {
  return (text) => {
    if (text.length < 2 || !/\r$/.test(text)) return inject(text);
    if (!inject(text.slice(0, -1))) return false;
    delay(() => { inject('\r'); });
    return true;
  };
}

/** claude 첫 화면의 폴더 신뢰 메뉴 — 어느 줄이 선택돼 있나(기본 선택 = «No, exit»). */
export function claudeTrustChoice(screen: string): 'no-selected' | 'yes-selected' | null {
  if (!/Yes, I trust this folder/.test(screen) || !/(?:Accessing workspace|Quick safety check)/.test(screen)) return null;
  if (/^\s*[❯>]\s*(?:\d+\.\s*)?Yes, I trust this folder/m.test(screen)) return 'yes-selected';
  if (/^\s*[❯>]\s*(?:\d+\.\s*)?No, exit/m.test(screen)) return 'no-selected';
  return null;
}

/** agy 백엔드 — **Antigravity CLI(`agy`)** 를 PTY 로 몬다(대표 2026-08-18 결정 · 11-30 «agy 자동으로»).
 *  ✕ HAND-GEMINI-RETIRE — 옛 이름 `gemini` 는 별칭 없이 지웠다(내부 문서 `HAND-CONTRACT` §2·§2a).
 *
 *  ⛔⭐⭐⭐ 왜 `gemini` 가 아닌가 — ***그 CLI 는 «죽었다»***(2026-08-19 라이브 실측):
 *    `gemini -p "…"` ⇒ IneligibleTierError · ineligibleTiers=[{ reasonCode:'UNSUPPORTED_CLIENT',
 *      tierId:'free-tier', tierName:'Gemini Code Assist for individuals' }]
 *      "This client is no longer supported … migrate to the Antigravity suite of products"
 *    ⚠️ 그런데 «인증만» 보면 산다 — cloudcode-pa.googleapis.com:loadCodeAssist 는 HTTP 200 을 낸다.
 *      ⇒ 📌 ***「인증이 산다」와 「쓸 수 있다」는 다른 값이다.*** 200 을 보고 「된다」고 읽지 마라.
 *    📄 배경·측정 = 내부 문서 `RFC-gemini-to-antigravity-cli-migration-2026-08-18` §4e-0
 *
 *  ⭐ provider id·brand·budget·router 의 `gemini` 낱말은 이 backend 와 «다른 축»이라 그대로다.
 *
 *  🙋 ⛔ **사람 칸이 하나 있다** — `agy` 는 자기 OAuth 를 요구한다(client_id·redirect_uri 가 gemini-cli 와
 *    «다르다» · scope 에 aicode 포함). `~/.gemini/oauth_creds.json` 을 «안 쓴다».
 *    ⇒ 사람이 `agy` 를 한 번 띄워 로그인해야 자식이 무인으로 돈다. 그 전에는 자식이
 *      "Authentication required. Please visit the URL to log in:" 으로 «이름을 대고» 멎는다.
 *
 *  scrub: API 키(GEMINI/GOOGLE) + Vertex/ADC 트리거 → 과금 경로 차단, 남는 건 구독 로그인.
 *    ⚠️ agy 도 `GEMINI_API_KEY` 를 «본다»(CHANGELOG 1.1.13) — 그래서 이 목록이 여전히 필요하다. */
export const agyBackend: AgentBackend = {
  name: 'agy',
  cmd: 'agy',
  args: ['--dangerously-skip-permissions'],
  scrubEnv: ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENAI_USE_VERTEXAI', 'GOOGLE_APPLICATION_CREDENTIALS'],
  // 🩸 09-27(agy 1.2.12): 새 워크트리마다 «Do you trust the contents of this project?» 메뉴가 먼저 뜨고 첫 줄이
  //    «> Yes, I trust this folder» 다. 처리가 없어 미션 문장이 이 메뉴로 들어가 사라졌고, 두뇌가 약 10분 뒤에야
  //    다시 보냈다(탐침 run 06:03 → 06:13). 기본 선택(신뢰)을 Enter 로 고른다 — 워크트리는 elanous 가 만든 격리 트리다.
  handleTrust: (screen, write) => {
    if (agyNeedsTrust(screen)) { write('\r'); return true; }
    return false;
  },
};

/** agy 첫 화면의 폴더 신뢰 메뉴(기본 선택 = 신뢰). */
export function agyNeedsTrust(screen: string): boolean {
  return /Do you trust the contents of this project\?/.test(screen) && /Yes, I trust this folder/.test(screen);
}

/** xAI grok Build CLI 백엔드 — --always-approve(전툴 자동승인)·구독(grok login) 모드.
 *  scrub: XAI/GROK API 키 전부 → 남는 인증 = ~/.grok/auth.json(grok login oauth).
 *  ⚠️ 바이너리는 xAI install.sh 가 ~/.grok/bin/grok 에 둔다 — cron/launchd 최소 PATH 에선 ensure-bin-path
 *  보강 필요할 수 있음(codex 와 동일하게 cmd 는 PATH 해석). */
export const grokBackend: AgentBackend = {
  name: 'grok',
  cmd: 'grok',
  args: ['--always-approve'],
  scrubEnv: ['XAI_API_KEY', 'GROK_API_KEY', 'GROK_CODE_XAI_API_KEY'],
  // Grok Build's first-run data-use dialog can cover its composer. Keep the
  // product's default privacy setting: move to Opt out, then confirm.
  handleTrust: (screen, write) => {
    if (!/Help improve Grok/i.test(screen) || !/\[?Opt out\]?/i.test(screen) || !/\[?Opt in\]?/i.test(screen)) return false;
    write('\u001b[D\r');
    return true;
  },
};

const openclawBackend: AgentBackend = {
  name: 'openclaw',
  cmd: 'openclaw',
  args: ['chat'],
  scrubEnv: ['OPENCLAW_API_KEY', 'HERMES_API_KEY'],
};

const hermesBackend: AgentBackend = {
  name: 'hermes',
  cmd: 'hermes',
  args: [],
  scrubEnv: ['HERMES_API_KEY', 'OPENCLAW_API_KEY'],
};

/** Aside Browser agent backend — `aside exec --help` confirms `--effort low`; `ultrabrowse` enables the highest thinking level and proactive mode. */
export const asideBackend: AgentBackend = {
  name: 'aside',
  cmd: 'aside',
  args: ['exec', '--effort', 'low'],
  // Aside uses its selected account; cost control is the explicit CLI effort flag, not environment-variable scrubbing.
  scrubEnv: [],
};

const AGENT_BACKENDS: Record<string, AgentBackend> = {
  codex: codexBackend,
  claude: claudeBackend,
  agy: agyBackend,
  grok: grokBackend,
  aside: asideBackend,
  openclaw: openclawBackend,
  hermes: hermesBackend,
};

const FORCED_ENV_BY_BACKEND: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  grok: { GROK_DISABLE_API_KEY_AUTH: '1' },
};

/**
 * 선택된 backend 로 PTY spawn 에 넘길 파라미터(cmd·args·env)를 구성한다(순수·테스트 seam).
 * env 는 baseEnv 복사 후 backend.scrubEnv 키와 공용 중첩-실행 표지를 각각 제거한다. 전자는 지정 backend 의 알려진
 * 과금 경로(API 키·대체 인증·프로바이더 스위치)를 좁혀 구독(oauth) 모드를 우선하고, 후자는 부모 중첩 상태가 PTY 자식에
 * 전파되지 않게 한다. backend 강제 env 는 스크럽 뒤에 적용하되 바깥에서 설정한 값은 보존한다. driver 의 실 spawn 은 이
 * 결과에 TERM·ELANOUS_RUN_ID 만 덧댄다.
 * 이 함수로 "선택 → spawn 파라미터" 실행경로가 백엔드별로 단위 검증된다(U3 선택 실증).
 */
export function resolveBackendSpawn(
  backend: AgentBackend,
  baseEnv: Record<string, string | undefined>,
  missionWorktree?: string,
  codexHomePorts?: LiveCodexHomePorts,
): { cmd: string; args: string[]; env: Record<string, string>; unsetEnv: string[]; nestedEnvRemovedCount: number; forcedEnv: string[] } {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(baseEnv)) if (v != null) env[k] = v;
  for (const k of backend.scrubEnv ?? []) delete env[k];
  const forcedEnv: string[] = [];
  for (const [key, value] of Object.entries(FORCED_ENV_BY_BACKEND[backend.name] ?? {})) {
    if (!(key in env)) {
      env[key] = value;
      forcedEnv.push(key);
    }
  }
  for (const [key, value] of Object.entries(backend.env ?? {})) env[key] = value;
  // OpenClaw's `chat` alias runs its embedded local agent. Bind that runtime's
  // documented default workspace to the mission worktree so its file tools and
  // the evidence/handoff checks address the same tree.
  if (backend.name === 'openclaw' && missionWorktree) env.OPENCLAW_WORKSPACE_DIR = resolve(missionWorktree);
  // CODEX-CLI-BODY-ACCOUNT-HOME: a codex mission child (headless `codex exec` and PTY alike) runs on the CODEX_HOME of the placement's
  // account (ELANOUS_CODEX_ACCOUNT · else lowest pace) — backend-provided homes also pass policy admission.
  if (backend.name === 'codex' && missionWorktree) applyCodexCliHome(env, baseEnv, codexHomePorts);
  let nestedEnvRemovedCount = 0;
  for (const key of NESTED_AGENT_ENV_BLOCKLIST) {
    if (key in env) {
      delete env[key];
      nestedEnvRemovedCount += 1;
    }
  }
  // 지운 키 이름 — PTY 합성이 로그인 셸 캡처본에서 되살리지 않게 그대로 넘긴다(강제 env 로 다시 넣은 키는 뺀다).
  //   ⚠️ 과금 스크럽 키만 — 중첩 표지는 정체성 allowlist 가 다시 싣는 키가 있어 이 PR 의 범위 밖이다.
  const unsetEnv = [...new Set(backend.scrubEnv ?? [])].filter((k) => !(k in env));
  // Codex drops parent env under shell_environment_policy inherit=core, so the nested-depth
  // marker rides on argv (`-c shell_environment_policy.set.ELANOUS_NESTED_DEPTH="<child>"` — TOML 문자열).
  // Backends that cannot carry it are refused only when a nested elanous launch was requested.
  const args = [...backend.args, ...nestedDepthCodexArgs(backend.name, getNestDepth() + 1)];
  return { cmd: backend.cmd, args, env, unsetEnv, nestedEnvRemovedCount, forcedEnv };
}

/** Claude's strict MCP override is per-child; never edit the user's Claude settings. */
export function prepareClaudeChildSpawn(
  spawn: ReturnType<typeof resolveBackendSpawn>,
  options: { readonly backendName: string; readonly depth: number; readonly allowNestedElanous: boolean; readonly tempRoot?: string },
): { readonly args: string[]; readonly cleanup: () => void; readonly configPath?: string } {
  // Backend identity, not the command string — an absolute-path claude binary is still the Claude backend.
  if (options.backendName !== 'claude' || (options.depth === 0 && options.allowNestedElanous)) {
    return { args: [...spawn.args], cleanup: () => {} };
  }
  const dir = mkdtempSync(join(options.tempRoot ?? tmpdir(), 'elanous-claude-mcp-'));
  try {
    const configPath = join(dir, 'mcp.json');
    writeFileSync(configPath, JSON.stringify({ mcpServers: {} }), { mode: 0o600 });
    return { args: [...spawn.args, '--strict-mcp-config', '--mcp-config', configPath], configPath,
      cleanup: () => rmSync(dir, { recursive: true, force: true }) };
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

/**
 * Refuse a requested nested elanous launch when this backend cannot carry the depth marker.
 * Unset depth is 0. A normal mission spawn (`nestedLaunchRequested: false`) is never refused here.
 */
export function refuseNestedElanousOnBackend(input: {
  readonly backendName: string;
  readonly nestedLaunchRequested: boolean;
  readonly allow?: boolean;
  readonly configAllow?: boolean;
  readonly env?: Record<string, string | undefined>;
}): { readonly refused: boolean; readonly reason?: string; readonly depth: number } {
  const depth = readNestedElanousDepth(input.env);
  const decision = gateNestedElanousLaunch({
    backendName: input.backendName,
    depth,
    nestedLaunchRequested: input.nestedLaunchRequested,
    ...(input.allow === true ? { allow: true } : {}),
    ...(input.configAllow === true ? { configAllow: true } : {}),
  });
  if (input.nestedLaunchRequested && !decision.allowed) {
    return { refused: true, reason: decision.reason, depth };
  }
  return { refused: false, depth };
}

/** Build the mission PTY options after identity is preallocated for child env propagation. */
export function buildAgentMissionPtySpawnOptions(opts: {
  readonly backend: AgentBackend;
  readonly spawn: { cmd: string; args: string[]; env: Record<string, string>; unsetEnv?: readonly string[] };
  readonly workdir: string;
  readonly nickname: string;
}): StartOpts {
  const id = mintPtyId(opts.backend.name);
  return {
    id,
    cmd: opts.spawn.cmd,
    args: opts.spawn.args,
    workdir: opts.workdir,
    env: withChildPtyIdentity(opts.spawn.env, id),
    ...(opts.spawn.unsetEnv?.length ? { unsetEnv: opts.spawn.unsetEnv } : {}),
    cols: 110,
    rows: 40,
    kind: opts.backend.name,
    nickname: opts.nickname,
    accessMode: 'auto',
  };
}

export interface MissionCommandDeps {
  platform?: NodeJS.Platform;
  which?: (tool: string) => string | null;
}

// Bun.which applies the host PATH/PATHEXT. npm can also leave an extensionless
// POSIX shim alongside the Windows wrapper. Never pass that shim to ConPTY.
function windowsMissionCommand(cmd: string, which: NonNullable<MissionCommandDeps['which']>) {
  const found = which(cmd);
  return found && /\.(?:exe|com|cmd|bat)$/i.test(found) ? found : which(cmd + '.cmd');
}

const commandAdapters: Partial<Record<NodeJS.Platform, typeof windowsMissionCommand>> = { win32: windowsMissionCommand };

export function resolveMissionCommand(backend: AgentBackend, deps: MissionCommandDeps = {}): string | null {
  const adapter = commandAdapters[deps.platform ?? process.platform];
  if (!adapter || (backend.cmd !== codexBackend.cmd && backend.cmd !== claudeBackend.cmd && backend.cmd !== agyBackend.cmd)) return backend.cmd;
  return adapter(backend.cmd, deps.which ?? (tool => Bun.which(tool)));
}

/** 등록된 agent backend 이름들(CLI 안내·에러 메시지·확장 검증용). */
export function agentBackendNames(): string[] {
  return Object.keys(AGENT_BACKENDS);
}

/**
 * ⛔⭐⭐ **백엔드를 «미지정»으로 뒀을 때 — codex 가 소진됐으면 체인의 다음 칸으로.**
 *
 * 왜 여기인가: `resolveBackend()` 의 「미지정 → codex」가 이 저장소에서 codex 축이 끝나는
 * 유일한 «선택» 지점이다. 판정기(`fallback-chain.ts`)를 만들어 놓고 안 꽂으면 그것이
 * 이 저장소가 이름 붙인 **F38(심은 뚫려 있고 꽂는 사람이 없다)** 이다.
 *
 * ⛔ 불변식 셋(윗 모듈에서 그대로 이어받는다):
 *   ① **사람이 이름을 «명시»했으면 이 함수는 «안» 불린다** — 의도가 이긴다(호출자가 위에서 갈린다).
 *   ② **기본 체인은 `['codex-rotate', 'grok']`** 이며 claude-pty 는 명시 구성에서만 선택된다.
 *   ③ **조용히 바꾸지 않는다** — 바꿨으면 관측에 남긴다. 조용한 폴백은 이 파일이 이미
 *      거부한 형태다(위 `resolveBackend` 주석: *"조용한 codex 폴백은 애그노스틱 위반"*).
 *
 * ⛔ 판정 실패는 삼킨다 — 체인 때문에 백엔드가 «안 뜨는» 일은 없어야 한다. 그때는 codex.
 */
export function resolveDefaultBackend(
  /** ⛔ 테스트 심 — 실 스토어·실 자격 없이 판정을 주입한다. */
  deps: { readonly decide?: () => { action: string; backend?: string }; readonly configuredProvider?: string } = {},
): AgentBackend {
  try {
    const { getUserConfig } = require('../user-config.js') as typeof import('../user-config.js');
    const provider = deps.configuredProvider ?? getUserConfig().llm.provider;
    if (provider === 'grok') {
      debug.log('agent-mission.backend', 'configured-provider', { provider: 'grok', reason: 'user-configured' });
      return grokBackend;
    }
    if (provider === 'openrouter' || provider === 'glm') {
      throw new Error(`Codex required: agent mission uses a Codex/PTY backend; configured LLM provider '${provider}' is API-only`);
    }
    const decide = deps.decide
      ?? (() => {
        // ⛔ 지연 로드 — 이 모듈은 부팅 초기에 읽히는데 oauth 축은 스토어·config 를 건드린다.
        //   정적 import 로 끌어오면 「백엔드 이름 하나 물어보려다」 디스크를 깨우게 된다.
        const { resolveRunFallback } = require('../oauth/codex-account-store.js') as typeof import('../oauth/codex-account-store.js');
        return resolveRunFallback();
      });
    const decision = decide();
    if (decision.action === 'switch-backend' && (decision.backend === 'grok' || decision.backend === 'claude')) {
      debug.log('agent-mission.backend', 'fallback-switch', { from: 'codex', to: decision.backend, reason: 'codex-exhausted' });
      return decision.backend === 'claude' ? claudeBackend : grokBackend;
    }
    if (decision.action === 'switch-backend' && (decision.backend === 'openrouter' || decision.backend === 'zai')) {
      throw new Error(`Codex required: agent mission CLI cannot run API provider '${decision.backend}' as a PTY backend`);
    }
    if (decision.action === 'codex-credits') {
      // CODEX-CREDITS-STEP — 체인 마지막 칸: codex 로 «돌아와» 선불 크레딧으로 계속(판정 쪽이 이미 관측을 남겼다).
      debug.log('agent-mission.backend', 'fallback-codex-credits', { from: 'codex', to: 'codex', reason: 'chain-last-step' });
    }
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('Codex required:')) throw err;
    debug.log('agent-mission.backend', 'fallback-failed', { message: (err as Error)?.message }, { level: 'warn' });
  }
  return codexBackend;
}

/**
 * 이름으로 backend 해석. **미지정 → 디폴트 codex**(외부 에이전트 파이프라인 기본값·대표 허용).
 * ⚠️ U1(솔루션 애그노스틱) — **명시 지정한 미등록 backend 는 조용히 codex 로 폴백하지 않고 명시 에러**.
 *   조용한 폴백은 "선택 계약이 애그노스틱한 척하고 실배선은 codex 하나"인 것을 은폐한다(대표 지적:
 *   "지정해도 못 쓰는 게 결함"). U3 에서 claude/gemini/grok 실등록 완료 · HAND-GEMINI-RETIRE 로 gemini → agy(codex/claude/agy/grok).
 *   설계 = [[PLAN-unified-selfdev-cli-runDevPipeline-2026-07-25]] §3/§7 U1/U3.
 */
export function resolveBackend(name?: string): AgentBackend {
  const key = name?.trim();
  if (!key) return resolveDefaultBackend(); // 미지정/빈값/공백 = 디폴트 codex (⊕ 소진 시 체인)
  const b = AGENT_BACKENDS[key];
  if (!b) {
    throw new Error(
      `알 수 없는 agent backend '${key}'. 등록된 backend: ${agentBackendNames().join(', ')}. ` +
      `조용한 codex 폴백은 애그노스틱 위반이라 차단.`,
    );
  }
  return b;
}

/** ⛔ export 하지 않는다 — 소비자가 «이 파일 안»뿐이다(무인 리뷰 must-fix).
 *  ⭐ 이 저장소가 오늘 여러 번 본 형태다: 「만들었는데 아무도 안 부르는 공개 표면」.
 *  외부 계약이 «실제로» 필요해지면 그때 export 한다. */
interface RuntimeFallbackState {
  readonly attemptedSteps: ReadonlySet<FallbackStep>;
  readonly descents: number;
  readonly maxDescents: number;
}

export interface RuntimeFallbackContext extends RuntimeFallbackState {
  readonly fallbackEligible: boolean;
}

/** 초기 백엔드의 체인 위치부터 남은 칸만 재시도한다. 실제 전환은 각 칸의 판정이 허용해야 한다. */
export function initialRuntimeFallback(backend: AgentBackend, chain: readonly FallbackStep[]): RuntimeFallbackContext {
  const step: FallbackStep = backend.name === 'grok' ? 'grok' : backend.name === 'claude' ? 'claude-pty' : 'codex-rotate';
  const position = chain.indexOf(step);
  return {
    fallbackEligible: true,
    attemptedSteps: new Set<FallbackStep>([step]),
    descents: 0,
    // 초기 칸이 체인에 «없으면»(예: chain=['grok'] 인데 기본 codex 로 떴다) 체인 전체가 남은 칸이다 —
    // 종전(codex 면 1칸)보다 줄이지 않는다.
    maxDescents: position < 0 ? chain.filter((s) => s !== step).length : chain.length - position - 1,
  };
}

/** 한도 실패에만 재판정한다. 새·미시도 체인 칸과 최초 남은 칸 상한을 모두 만족해야 이동한다. */
export function decideRuntimeFallback(
  failure: unknown,
  currentStep: FallbackStep,
  state: RuntimeFallbackState,
  decide: (input: { currentStep: FallbackStep; currentCredentialRateLimited: true }) => { action: string; backend?: string; to?: { readonly name: string; readonly home: string } },
): AgentBackend | null {
  if (classifyAuthError(failure).errorKind !== 'rate-limited' || state.descents >= state.maxDescents) return null;
  const decision = decide({ currentStep, currentCredentialRateLimited: true });
  // CODEX-CREDITS-STEP — grok 등이 한도로 죽고 체인의 다음 칸이 `codex-credits` 면 codex 로 돌아온다(크레딧 · 한 번만).
  if (decision.action === 'codex-credits') {
    if (state.attemptedSteps.has('codex-credits')) return null;
    // 판정이 고른 크레딧 계정(잔액 많은 순)의 홈으로 자식 codex 를 띄운다 — 없으면 호스트 CODEX_HOME 그대로.
    const home = decision.to?.home?.trim();
    return home ? { ...codexBackend, env: { CODEX_HOME: home } } : codexBackend;
  }
  if (decision.action !== 'switch-backend') return null;
  if (decision.backend === 'openrouter' || decision.backend === 'zai') {
    debug.log('agent-mission.backend', 'runtime-fallback-unsupported-api-backend', {
      currentStep, backend: decision.backend, attemptedChainSteps: [...state.attemptedSteps],
    }, { level: 'warn' });
    return null;
  }
  const nextStep = decision.backend === 'grok' ? 'grok' : decision.backend === 'claude' ? 'claude-pty' : null;
  if (!nextStep || state.attemptedSteps.has(nextStep)) return null;
  return nextStep === 'claude-pty' ? claudeBackend : grokBackend;
}
