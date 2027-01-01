// CHAIN-CUT-META-API — the NEXUS meta-api option bag, split out of meta-api.ts so handlers and the auth gate
// can name it without importing the router. Type-only imports: nothing here runs.
import type { Later } from '../../members/later.js';
import type { VerifiedAppOwner } from '../apps/app-host.js';
import type { AgentStatusStore } from '../../agent-status/store.js';
import type { HudStore } from '../state/hud-store.js';
import type { VoiceRestHandler } from '../../voice/voice-rest-handler.js';
import type { PwaTtsBridge } from '../../voice/voice-pwa-tts-bridge.js';
import type { DaemonApiHistory } from '../../boot/daemon-runtime-contract.js';
import type { DaemonToolSurface } from '../../boot/daemon-tools/types.js';
import type { IntakeStore } from '../../intake-plane/store.js';
import type { HitlPendingCallbacks } from './hitl-runtime.js';
import type { NexusEventBus } from './event-bus.js';

export interface MetaApiOpts {
  /** Account facts supplied by the authenticated server; never taken from request parameters. */
  featureViewer?: (req: Request) => { member?: boolean; company?: boolean; memberId?: string };
  featureViewerRefresh?: () => Promise<{ member: boolean; company: boolean; memberUntil?: number; functions?: readonly { id: string; state: string }[] }>;
  /** When supplied, voice transcribe/cost routes dispatch to it.
   *  Built via `createVoiceRestHandler({ getSttProvider })` — the
   *  same handler shape daemon-public-server uses. */
  voiceRest?: VoiceRestHandler;
  /** When `false`, all routes are open. Otherwise the bearer token is
   *  compared constant-time against the `Authorization: Bearer …`
   *  header. */
  bearerToken?: string;
  /** Server-side human identity verification, independent of the shared bearer credential.
   *  Never derive this result from request body, claimed source, or bearer possession alone.
   *  Without a verifier, prompt tool mutations remain unavailable. */
  resolveVerifiedOwner?: (req: Request, appSlug?: string) => Later<({ id: string } & Partial<VerifiedAppOwner> & { appSlug?: string }) | undefined>;
  /** WEBCHAT-OWNER-APPSLUG-WIRING: the verified member's own app slot, read from the server member store by the member
   *  id a verifier already produced — never from the request, a cookie string or a model argument. */
  memberAppSlot?: (memberId: string) => Later<string | undefined>;
  /** Bound Nexus publisher; only dispatched after resolveVerifiedOwner succeeds. */
  appDeployPublishHook?: import('../../agent/app-deploy-plugin.js').AppDeployPublishHook;
  /** Request-bound generated app publisher; absent outside the approved test universe. */
  dynamicAppDeployHook?: (req: Request) => import('../../agent/app-deploy-plugin.js').DynamicAppDeployHook;
  resolveDynamicAppOwner?: (req: Request) => Promise<{ memberId: string; userSlug: string } | null>;
  /** Convenience for Tailscale-only / dogfood-loopback mode. */
  noAuth?: boolean;
  // ── PR k · runtime DI for the lifted endpoints ─────────────────
  // When the matching field is undefined the route returns 503
  // `meta-api-runtime-not-wired` (preserving the PR e/f/h stub
  // contract). When wired, the handler dispatches into the runtime.
  /** Daemon session history — backs `/v1/sessions[/...]` and the
   *  `/v1/prompt` turn pipeline. */
  history?: DaemonApiHistory;
  /** Intake plane store — backs `/v1/intake[/...]`. */
  intakeStore?: IntakeStore;
  /** Active LLM tool surface — used by `/v1/prompt` to dispatch tools
   *  + by `/v1/tools` to enumerate the active spec list. */
  toolSurface?: DaemonToolSurface;
  /** Tool dispatch cwd (Read · Grep). Defaults to process.cwd() inside
   *  the prompt runtime when omitted. */
  toolCwd?: string;
  /** System preamble injected at the head of every `/v1/prompt` turn. */
  systemPrompt?: string;
  /** HITL Pushcut callback resolver — backs
   *  `POST /v1/hitl/callback/:requestId`. */
  hitlPending?: HitlPendingCallbacks;
  /** NEXUS event bus for PWA HITL channels on prompt turns. */
  eventBus?: NexusEventBus;
  /** Phase 5b (PWA voice 일원화 server-side TTS · 2026-05-07) — when
   *  the same sessionId has an active voice WS attached (via
   *  pwaAdapter.onSessionOpen), `handlePromptStreamPost` pushes each
   *  text-delta into the bridge. The bridge's sentence-boundary
   *  emitter then flows TTS PCM back through the WS downstream chan
   *  to the browser's voice-playback. Optional — when undefined the
   *  chat REST handler runs unchanged (Phase 5 Web Speech API client
   *  fallback stays the only audio path). */
  pwaTtsBridge?: PwaTtsBridge;
  /** IPC followup (2026-05-13) — `POST /v1/agent-status` sink. The
   *  daemon's canonical AgentStatusStore (created in runNexus, exposed
   *  via RunNexusHandle.agentStatusStore). Wired by the boot
   *  orchestrator so any external process (dashboard PTY parsers,
   *  future MCP server inbound, sidecar tools) can push transitions
   *  with a single HTTP POST. The handler dedupes via the store's
   *  own state check and fans out through the existing
   *  `wireAgentStatusEvents` bridge — no new transport required. */
  agentStatusStore?: AgentStatusStore;
  /** PLAN-chat-hud-multi-surface-port-2026-05-13 §4 M2 — `POST
   *  /v1/hud-segment` sink. The daemon-native HudStore (created in
   *  runNexus, attached via NexusState.hudStore). Wired by the boot
   *  orchestrator so the dashboard mirror (M3) + future writers
   *  (sidecar tools · MCP rate gauge · K8s pod monitor) push segment
   *  set/clear with a single HTTP POST. Dedupe via the store's own
   *  payload-equality check; SSE fanout via `wireHudSegmentEvents`. */
  hudStore?: HudStore;
  /** iOS session-list track (2026-05-14) — when supplied, `DELETE
   *  /v1/sessions/:id` fires the ACP per-session `aborted` flag
   *  before deleting the history record. Returns `true` if the ACP
   *  server recognised the sessionId (and flagged it for cancel on
   *  its next checkpoint), `false` otherwise. Wired in NEXUS boot
   *  via the ACP server's `onAbortHandle` callback so meta-api
   *  doesn't need a direct reference to the ACP sessions Map.
   *  Without this wire the DELETE still removes history but any
   *  in-flight LLM/tool turn keeps running until natural end_turn
   *  (zombie LM Studio queue · HANDOFF §2.4 격차). */
  abortSession?: (sessionId: string) => boolean;
  /** The end of the answer that runs in this conversation now, or undefined when none runs. */
  answerEnds?: (sessionId: string) => Promise<void> | undefined;
  /** HANDLE-BARE-HOST-WEBCCHAT-PROXY ⓐ (#39024 must ⓐ) — bare 오리진 회원 채팅
   *  갈래의 emt_ 검증기. 릴레이 신뢰채널로 표시된 채팅 쌍 요청에서 살아있는
   *  회원 접근 토큰을 대조해 그 memberId 를 돌려준다(없거나 무효면 null).
   *  NEXUS HTTP 서버가 membersApi memberForScope(relay.connect) 솔기로 주입하며,
   *  주입되지 않으면 갈래는 폐쇄된다(실패는 기존 401 갈래로 흘러간다). */
  relayHostChannelMember?: (req: Request) => { memberId: string } | null;
}
