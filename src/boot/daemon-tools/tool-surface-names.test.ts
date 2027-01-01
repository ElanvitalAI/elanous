// turn 조립기 통일 Phase 3 — 데몬 toolSurface(c) 이름배열 골든룰 스냅샷 가드.
//
// 전체 아크의 골든룰("조립기 specs 이름배열 이행 전후 diff=0")은 각 서피스마다 이름배열 스냅샷을
// 전제한다 — a(telegram)=autonomous-tools.test, b(CLI/continuation)=coding-core-tools.test 는 있었으나
// c(데몬 toolSurface·PWA/iOS/discord/TUI 채팅의 라이브 표면)엔 이름배열 스냅샷이 전무했다. 여기서
// none/readonly/chat/webterm 4 서피스의 tool 이름배열을 못박아, Phase 4(코딩코어 실구현 병합·file_path↔
// path 스키마·대표 go-ahead) 및 향후 어떤 조립기 리팩토링에도 라이브 데몬 표면의 회귀망이 되게 한다.
//
// ⚠️ 환경 의존 통제: finance 팩은 cfg.finance.enabled 게이트(Phase 0)라 cfg 를 명시 주입해 결정화하고,
//    webterm 의 PtyShell* 는 ptyAvailable() 게이트라 조건부 단언한다. nest-cap 은 정상 테스트 프로세스
//    (미-nested)에서 off 이므로 delegate/자율tool 이 노출됨을 전제.
//    ElsControl(#39087)은 ELANOUS_ELS_SOCKET 게이트라 '' 로 고정해 결정화한다 — 데몬 라이브 셸에 소켓이
//    있으면 챗 서피스 배열 끝에 ElsControl 이 끼어들어 정확배열 단언이 호스트 환경에 좌우된다.

import { describe, test, expect, spyOn } from 'bun:test';
import type { UserConfig } from '../../user-config/types.js';
import { debug } from '../../debug/log.js';
import { buildFinanceTools } from '../../domains/finance-tools.js';
import { toolSurface } from './index.js';
import * as ptyRegistry from '../../pty-shell/registry.js';
import { ptyAvailable } from '../../pty-shell/registry.js';
import { isDevHarnessModelSurfaceEnabled } from '../../skills/tools/dev-harness.js';
import * as elsControlTool from '../../els/els-control-tool.js';
import * as registry from '../../tool-runtime/registry.js';
import { createChildPluginRoutes, routeOnlyHostToolSpecs } from '../../cli/child-plugin-runtime.js';
import { DAEMON_MEMBER_ROUTE_TOOL_ALLOWLIST } from './plugin-routes.js';

// finance 게이트를 결정화하는 최소 cfg(구조적 부분집합 — financeEnabled 는 finance.enabled 만 읽음).
const financeOff = { finance: { enabled: false } } as unknown as UserConfig;
const financeOn = { finance: { enabled: true } } as unknown as UserConfig;

const READONLY = ['Read', 'Grep', 'WebSearch', 'Plan', 'MarkStepDone', 'NotesSearch', 'NotesRead', 'PlacesNear'];   // DEMO-1121-VAULT-NOTES-READ: the notes folder, read-only
// chat = readonly + 코딩코어 편집/실행(Edit/Write/Bash) + delegate + L2 core(schedule_manage…mission_decide).
const CREATIVE_CLI = ['creative_generate', 'creative_cost', 'creative_account', 'creative_jobs', 'creative_upload', 'creative_soul_id', 'creative_workflow'];
const CHAT_CORE = [
  'creative_widget_generate',
  'NotificationQuietHours',
  'convene_organ',
  // DESKTOP-APPS-FIND-RUN PR3 — «Open Photo Booth» → an app card with Run.
  'app_card',
  // WORK-PART-CHAT — a page of this chat takes bookings or requests.
  'PagePart',
  // PAGE-PICTURE-IS-WHOLE — a photo for a page of this chat.
  'PagePicture',
  // CHAT-EDITS-A-PICTURE — a picture of this chat is changed into a new one.
  'EditPicture',
  // BROWSER-NOTES-AND-KOREAN — a note goes to 갈무리 when there is no notes folder.
  'NoteKeep',
  // #37807 pack-only query and parent #37791 discovery are intentional chat/webterm tools.
  'KnowledgeQuery', 'capability_search',
  ...READONLY,
  'Edit', 'Write', 'Bash', ...(process.platform === 'win32' ? ['PowerShell'] : []), 'work_together', 'delegate_code_agent',
  'SelfImplement', 'AskUserQuestion', 'AcpSessionCreate', 'AcpSessionSend', 'AcpSessionClose',
  'AcpSessionList', 'AcpSessionResume', 'AcpSessionSpawnSub', 'AcpSessionStartBackground',
  'AcpSessionStatus', 'AcpSessionCancel', 'AcpSessionJoin', 'AcpPlanThenExecute',
  // Parent's Firecrawl plugin is callable on both finance-off and finance-on surfaces.
  'firecrawl',
  // propose_schedule (chat Automation card) · author_weave (CANVAS-CHAT-TO-CANVAS chat Weave card) — core chat card tools.
  // The chat surface golden list includes the reminder tool.
  // MOTION-TRIMS-TALK-BY-WORDS: film_trim — the person's own film, in an ordinary chat; not one of the coding profile either.
  // #64548 «내일 9시에 알려 줘»: a reminder on the person's own phone (remind_me) — an ordinary chat tool, not one of the coding profile.
  // Keep the reminder tool in the chat surface snapshot.
  'schedule_manage', 'propose_schedule', 'remind_me', 'film_trim', 'watch_promise', 'author_weave', 'session_manage', 'memory_recall', 'memory_save', 'fact_check', 'self_recall', 'context_now',
  'autopilot_missions', 'ops_status', 'se_build', 'logs_query', 'app_code', 'app_fix', 'mission_decide', 'coo_admin',
  // SYNC1 ① #23007 — owner-only read tools; names are listed, dispatch refuses without a server-verified owner (like release_change).
  'release_status', 'release_change', 'ops_seats', 'decisions_pending', 'proact_meter', 'elanous_skills_list', 'skill_exec',
  // #38924 WEBCHAT-APP-BUILD-PLUGIN-BRIDGE: shared-app-tools now carries the app-build pair right before app_deploy
  // (so their route copies are dropped as duplicates) — MAIN-BASELINE-RED-CLEAR ①.
  'app_build_plan', 'app_build', 'app_deploy',
  // #42881 quoted Higgsfield creative CLI tools ride shared-app-tools after app_deploy.
  ...CREATIVE_CLI,
];
// Live MCP tools are appended after each static catalog, so they are not part of the chat prefix.
function staticNames(kind: 'chat' | 'webterm'): string[] {
  const runtimes = spyOn(registry, 'listToolRuntimes').mockReturnValue([]);
  try {
    return toolSurface(kind, financeOff).specs.map(spec => spec.name);
  } finally {
    runtimes.mockRestore();
  }
}
const CHAT_PTY_EXTRA = ['ElanousHold', 'PtyControl'];
// APP-BUILD-TOOLS-IN-DAEMON-TURN — the plugin route tools merged from the same bridge and helper the Next TUI
// uses (one source, R-TST38), limited on member turns to DAEMON_MEMBER_ROUTE_TOOL_ALLOWLIST (OP security verdict
// 11-18). app_deploy is already on the surface (shared-app-tools), so its route copy is dropped (no duplicates).
const TUI_ROUTE_TOOLS = createChildPluginRoutes().hostTools;
const CHAT_PLUGIN_ROUTES = routeOnlyHostToolSpecs(
  TUI_ROUTE_TOOLS.filter((tool) => DAEMON_MEMBER_ROUTE_TOOL_ALLOWLIST.has(tool.name)), new Set(CHAT_CORE),
).map((spec) => spec.name);
const APP_BUILD_FAMILY = ['app_build_plan', 'app_build', 'app_deploy'];
// Route tools with external side effects, out-of-cell scope that a
// member turn must never receive.
const MEMBER_DENIED_NAMES = ['scrap_add', 'brief_today', 'gcp_architect_expand'];
const MEMBER_DENIED_PREFIXES = ['bookforge_', 'Observe', 'Release', 'suggest_'];
// webterm 이 chat 위에 항상 더하는 것(pty 무관) — 자율tool 3종(nest-cap off 전제) + 웹터미널/카메라.
const WEBTERM_ALWAYS_EXTRA = [
  // ⭐ 2026-08-27 (#13417) — 자율(ACP) 턴이 브라우저를 «읽기»로 몰 수 있게 데몬 표면이 담는다.
  //    ⛔ BrowserOpen · BrowserScreenshot · BrowserClose 는 safety:['process'] 라 «담지 않는다».
  //    근거·머리말 = src/tool-surface.ts · src/boot/daemon-tools/index.ts
  'BrowserNavigate', 'BrowserRead',
  ...(isDevHarnessModelSurfaceEnabled() ? ['RunDevHarness'] : []),
  'WebTerminalList', 'WebTerminalSnapshot', 'WebTerminalInput', 'WebTerminalScreenshot',
  'LiveCameraFrame',
];
// pty 가용 시 webterm 이 추가로 더하는 PtyShell/헤드리스 코딩/relay.
const WEBTERM_PTY_EXTRA = [
  'PtyShellStart', 'PtyShellPoll', 'PtyShellSend', 'PtyShellKill', 'PtyShellList',
  'PtyShellSnapshot', 'PtyShellResize', 'PtyShellScreenshot',
  'SpawnCodingAgentHeadless', 'DriveCodingAgentHeadless', 'RelayShellPrompt',
];

describe('daemon toolSurface — Phase 3 골든룰(이름배열 diff=0·서피스 c)', () => {
  test("'none' 서피스 = 빈 카탈로그", () => {
    expect(toolSurface('none').specs.map((s) => s.name)).toEqual([]);
  });

  test('PowerShell stands beside Bash on Windows alone; elsewhere the list and the words of Bash are as before', () => {
    const here = Object.getOwnPropertyDescriptor(process, 'platform')!, seen = new Map<string, ReturnType<typeof toolSurface>['specs']>();
    try {
      for (const value of ['win32', 'darwin', 'linux']) { Object.defineProperty(process, 'platform', { ...here, value }); seen.set(value, toolSurface('chat', financeOff).specs); }
    } finally { Object.defineProperty(process, 'platform', here); }
    const names = (value: string) => seen.get(value)!.map((spec) => spec.name), bash = (value: string) => seen.get(value)!.find((spec) => spec.name === 'Bash')!.description;
    expect(names('win32')[names('win32').indexOf('Bash') + 1]).toBe('PowerShell');
    for (const value of ['darwin', 'linux']) { expect(names(value)).not.toContain('PowerShell'); expect(bash(value)).not.toContain('PowerShell'); }
    expect(bash('win32')).toContain('is for the PowerShell tool');
  });

  test('each daemon catalog records complete membership with its own surface and static assembler reference', () => {
    const log = spyOn(debug, 'log').mockImplementation(() => {});
    try {
      const catalogs = (['none', 'readonly', 'chat', 'webterm'] as const).map((kind) =>
        toolSurface(kind, financeOff),
      );
      const events = log.mock.calls.filter(([category, name]) =>
        category === 'capability.resolve' && name === 'tool-catalog-assembled',
      );

      expect(events).toHaveLength(catalogs.length);
      for (const [index, catalog] of catalogs.entries()) {
        const event = events[index];
        expect(event?.[2]).toEqual({
          sessionId: null,
          surface: 'daemon-tools',
          assembler: toolSurface.name,
          toolCount: catalog.specs.length,
          tools: catalog.specs.map((spec) => spec.name),
        });
        expect((event?.[2] as { surface: string }).surface).not.toBe('tui-dashboard');
        expect(event?.[3]).toEqual({
          compact: { arrayMax: Number.MAX_SAFE_INTEGER, stringMax: Number.MAX_SAFE_INTEGER },
        });
      }
    } finally {
      log.mockRestore();
    }
  });

  test("'readonly' 서피스 = Read/Grep/WebSearch/Plan/MarkStepDone/NotesSearch/NotesRead (cfg/pty/nest 무관·완전 고정)", () => {
    expect(toolSurface('readonly', financeOff).specs.map((s) => s.name)).toEqual(READONLY);
  });

  test("'chat' 서피스(finance off) = readonly + Edit/Write/Bash/delegate + L2 core (PTY 가용·불가 각각 정확히)", () => {
    // #39087 ELN-ELS-NATIVE-TOOL — freeze the ElsControl gate off (see the 환경 의존 통제 header note).
    const els = spyOn(elsControlTool, 'elsControlSocketPath').mockReturnValue('');
    try {
      for (const available of [false, true]) {
        const pty = spyOn(ptyRegistry, 'ptyAvailable').mockReturnValue(available);
        try {
          const names = staticNames('chat');
          expect(names).toEqual([...CHAT_CORE, ...(available ? CHAT_PTY_EXTRA : []), 'app_create']);
        } finally {
          pty.mockRestore();
        }
      }
    } finally {
      els.mockRestore();
    }
  });

  test("'chat' (member turn) carries exactly the three app_build tools, once each", () => {
    const names = toolSurface('chat', financeOff).specs.map((s) => s.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names.filter((name) => APP_BUILD_FAMILY.includes(name)).sort()).toEqual([...APP_BUILD_FAMILY].sort());
    expect([...DAEMON_MEMBER_ROUTE_TOOL_ALLOWLIST].sort()).toEqual([...APP_BUILD_FAMILY, 'app_create'].sort());
    // Every route tool the surface adds is on the allowlist; app_deploy comes from shared-app-tools, not the route.
    expect(CHAT_PLUGIN_ROUTES).toEqual(['app_create']);
    // Same spec fields the TUI REPL adds, so the shared route pin can find app_build by plugin id.
    const appBuild = toolSurface('chat', financeOff).specs.find((s) => s.name === 'app_build');
    expect(appBuild?.pluginId).toBe('elanous-app-build');
    expect(appBuild?.route?.requiresConfirm).toBe(true);
  });

  test("member turns (chat and webterm) receive no denied route tool; the TUI route list is unchanged", () => {
    for (const kind of ['chat', 'webterm'] as const) {
      const names = toolSurface(kind, financeOff).specs.map((s) => s.name);
      for (const denied of MEMBER_DENIED_NAMES) expect(names).not.toContain(denied);
      for (const prefix of MEMBER_DENIED_PREFIXES) {
        expect(names.filter((name) => name.startsWith(prefix))).toEqual([]);
      }
    }
    // The TUI keeps its whole merged route catalog (the allowlist is daemon-only).
    const tuiRouteNames = routeOnlyHostToolSpecs(TUI_ROUTE_TOOLS, new Set()).map((spec) => spec.name);
    expect(tuiRouteNames).toEqual(expect.arrayContaining([...MEMBER_DENIED_NAMES, 'app_build', 'app_build_plan', 'app_create']));
  });

  test("'chat' finance 게이트 — off 는 finance_ 없음 / on 은 finance_quote 노출(Phase 0 게이팅)", () => {
    // Same ElsControl gate freeze as the exact-array test above — both arrays stay host-deterministic.
    const els = spyOn(elsControlTool, 'elsControlSocketPath').mockReturnValue('');
    try {
      const off = toolSurface('chat', financeOff).specs.map((s) => s.name);
      const on = toolSurface('chat', financeOn).specs.map((s) => s.name);
      expect(off.some((n) => n.startsWith('finance_'))).toBe(false);
      expect(on).toContain('finance_quote');
      // shared-app-tools contract: core, then the complete finance pack, then skill discovery/execution.
      expect(on).toEqual([
        ...CHAT_CORE.slice(0, -5 - CREATIVE_CLI.length),
        ...buildFinanceTools().specs.map((spec) => spec.name),
        'elanous_skills_list', 'skill_exec', 'app_build_plan', 'app_build', 'app_deploy', ...CREATIVE_CLI,
        ...off.slice(CHAT_CORE.length),
      ]);
    } finally {
      els.mockRestore();
    }
  });

  test("'webterm' ⊇ 'chat' + 자율tool/웹터미널 (+ pty 가용 시 PtyShell·헤드리스)", () => {
    const chat = staticNames('chat');
    const wt = staticNames('webterm');
    expect(wt.slice(0, chat.length)).toEqual(chat);
    for (const n of WEBTERM_ALWAYS_EXTRA) expect(wt).toContain(n);
    const extra = wt.filter((n) => !chat.includes(n));
    const expectedExtra = ptyAvailable()
      ? [...WEBTERM_ALWAYS_EXTRA, ...WEBTERM_PTY_EXTRA]
      : WEBTERM_ALWAYS_EXTRA;
    expect(extra).toEqual(expectedExtra);
  });
});
