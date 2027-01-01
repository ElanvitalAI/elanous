import { dispatchBotControl } from './bot-control.js';
import { dispatchBotMemory } from './bot-memory.js';
import { dispatchSecretaryFirstRun } from './secretary-first-run.js';
import { handleFinanceStudio } from './finance-studio.js';
import { relayHostChannelRequest } from './meta-auth.js';
import { relayStoreDeadline } from '../../relay/relay-store-deadline.js';
import { RELAY_HANDLE_CLAIM_PATH } from '../../members/relay-handle-claim-path.js';
import { handleCapsuleDetail, type CapsuleDetailSource } from './desktop-capsule-detail.js';
import { DESKTOP_OWN_NEXUS_PATH, handleDesktopOwnNexus } from './desktop-own-nexus.js';
import { verifyDesktopSecretHeader } from '../../boot/desktop-secret.js';
import { ACTIONS_PATH, COPIED_THINGS_PATH, DESKTOP_CAPSULE_DETAIL_PATH, EVENT_IN_PATH, EVENT_RULES_PATH, GLANCE_PATH, PLACES_LOOKUP_PATH, QUICK_FILES_PATH, QUICK_FIND_PATH, QUICK_LINKS_PATH, QUICK_OPEN_PATH, QUICK_TEXTS_PATH, SAVED_PATH, STRIP_REGISTER_PATH, WRITING_STYLE_PATH } from './rest-route-paths.js';
import { handleWritingStyle } from './writing-style.js';
import { getElanousConfigDir } from '../../elanous-config-dir.js';
import { registerRequestDevice, requestDevice } from './request-device.js';
import { isEnterpriseBucketPath } from '../members/enterprise-bucket.js';
import { isEnterpriseAppSharePath } from '../members/enterprise-app-share.js';
import { SPACE_HOME_PATH } from '../members/space-home-contract.js';
import { isOrgMarketPath } from '../members/org-market-api.js';
import { handleStripRegistration } from './strip.js';
// NEXUS · HTTP API server (Phase N-1 PR δ — read-only)
//
// Bun.serve mounting:
//   GET /v1/health                — liveness probe (loopback-only ok)
//   GET /v1/nexus                 — full state snapshot (version, phase,
//                                   startedAt, template, tabs[])
//   GET /v1/nexus/tabs            — tab list (kind filter via ?kind=)
//   GET /v1/nexus/tabs/:id        — single tab + recent events
//   GET /v1/events?topics=p1,p2   — SSE stream filtered by topic prefix
//
// Mutation endpoints (POST/PATCH/DELETE) land in N-3 with the
// SwitchRegistry + Edit-in-PWA work. PR δ is read-mostly so PWA / external
// monitors can already inspect.
//
// Port policy (N1-2 decision): auto-pick from 31415 upward. Actual port
// is recorded in runtime.json + printed in boot banner.

import { DESKTOP_PANE_PROMOTION_PATH } from "../../desktop-overview/pane-promotion.js";
import { CREATIVE_WIDGET_ROUTE } from "../../creative/widget-contract.js";
import { handleCreativeWidget } from "./creative-widget-route.js";
import { forwardCompanySpaceJoin } from "../members/company-space-join.js";
import { readTuiMemberSession, tuiMemberSessionPath } from "../../tui/member-session-contract.js";
import { bareCapabilitiesMetaTag } from "../../relay/bare-surface.js";
import { setInProcessOutbound } from "../../domains/outbound-alert.js";
import {
  hasDeclaredPluginHttpGet,
  loadDeclaredPluginHttpGet,
} from "../../plugins/core/declared-handler.js";
import { BUILTIN_DIR } from "../../plugins/core/host.js";
import { getUserConfig, resolveNexusRelayConfig } from "../../user-config.js";
import type { TelegramEvent } from "../../workflow-runtime/triggers/telegram-source.js";
import {
  isPortBusy,
  type NexusPortProbe,
  type NexusPortProbeVerdict,
  probeLoopbackHealth,
  readProbeVerdict,
} from "./http-port-probe.js";
import { parseTelegramDispatchEvent } from "./telegram-dispatch-event.js";
import { isIP } from "node:net";
import { isAbsolute, join, resolve } from "node:path";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { listProjects } from "../../project/project-store.js";
import { handleProjectsGet, handleProjectsPost, handleProjectFoldersGet } from "./projects-route.js";
import { markBrowserAppShell, protectBrowserShellResponse, refuseForeignAppFrame } from "../apps/app-web-drive.js";
import { handleAppCatalog, isAppCatalogPath } from "../apps/app-catalog.js";
import { isInstantAppsPath } from "../../instant-apps/routes.js";
export { handleProjectsGet, handleProjectsPost, handleProjectFoldersGet } from "./projects-route.js";
import { handleOutputsGet, type OutputsDeps } from "./outputs-route.js";
import type { OrgMarketApi } from "../members/org-market-api.js";
import {
  createGridDataSource,
  type GridDataSource,
  type GridDeps,
} from "./grid.js";
import {
  createDraftMetricsSource,
  type DraftMetricsSource,
} from "./draft-metrics.js";
import { handleOwnerQuestion } from "./browser-owner-question.js";
import { OWNER_QUESTION_PATH } from "../../browser-shared/owner-question.js";
import { telegramDecisionService } from "../../decisions/telegram-decision-cards.js";
import {
  DECISIONS_PATH,
  handleDecisions,
  type DecisionsRouteDeps,
} from "./decisions-route.js";
import {
  handleAgentVoice,
  isAgentVoicePath,
  type AgentVoiceRouteDeps,
} from "./agent-voice-api.js";
import {
  OPS_BOARD_PATH,
  handleOpsBoard,
  type OpsBoardDeps,
} from "./ops-board-route.js";
import {
  GRAPH_RUNS_PATH,
  handleGraphRunsRoute,
  isGraphRunsRoutePath,
  type GraphRunsRouteDeps,
} from "./graph-runs-route.js";
import {
  CARD_FOLLOWUP_PATH,
  createCardFollowupJobs,
  type CardFollowupJobs,
} from "./card-followup-route.js";
import {
  SKILL_EXEC_PATH,
  createSkillExecJobs,
  type SkillExecJobs,
} from "./skill-exec-route.js";
import { compareTokenConstTime } from "../../acp/transport/auth.js";
import type { TrustedTlsEdge } from "./tls-edge.js";
import { ensureAuthToken } from "../../auth/acp-token.js";
import { listChecklist, type Checklist } from "../../release-loop/checklist.js";
import { pushEvent, type NexusState } from "../state/state.js";
import { loggedInIphone, spotAccess, type PeerWhois } from "./spot-access.js";
import { DEFAULT_NEXUS_HTTP_PORT } from "../default-port.js";
import { resolveCurrentInstance } from "../../instance/current.js";
import { effectiveInstanceRoot } from "../../instance/resolve.js";
import { createAppLifecycleStore } from '../apps/app-db.js';
import { createAppSimulationStore } from '../apps/app-simulation-db.js';
import {
  machineForToken,
  machineForExpiringToken,
} from "../../control-plane/member-tokens.js";
import {
  handleHqLlmProxy,
  HQ_LLM_PROXY_PATH,
  type HqLlmProxyDeps,
} from "./hq-llm-proxy.js";
import { recordLlmProxyCall } from "../../resource-ledger/resource-ledger.js";
import { createRemoteElsCapabilities, type RemoteElsCapabilities } from "./remote-els-capabilities.js";
import { codexOAuthAvailable, getProviderForConfigAsync } from "../../llm.js";
import { getSecretAsync } from "../config/secrets/index.js";
import {
  handleResourceLedgerHostReadinessPost,
  handleResourceLedgerPoolDeclarationPost,
  handleResourceLedgerPoolsApi,
} from "./resource-ledger.js";
import { handleHostsHeartbeatPost } from "./hosts-heartbeat.js";
import {
  handleMissionLineRequest,
  MissionLineHttpError,
} from "../../agent-mission/mission-line.js";
import {
  resolveVerifiedMemberOwner as resolveVerifiedAppMemberOwner,
  resolveVerifiedOwner,
  type NexusAppHost,
} from "../apps/app-host.js";
import type { AppLifecycleSnapshot } from "../apps/app-lifecycle-ledger.js";
import type { AppSimulationSnapshot } from "../apps/app-simulation.js";
import {
  AppVersionConflict,
  openAppVersionStore,
  type AppVersionStore,
  type AppVersionCheckpointInput,
} from "../apps/app-versions.js";
import {
  consoleAddress,
  publicAppAddress,
  simulationPreviewAddress,
} from "../apps/console-address.js";
import {
  connectRelayHost,
  loadOrCreateRelayHostIdentity,
  type RelayHostConnection,
} from "../../relay/host-connector.js";
import { resolveMemberServiceToken } from "../../relay/member-service-token.js"; // (출처: #39104) env·0600 파일 회전
import type { AutoPublicAppRegistration } from "../../relay/public-app-auto-registration.js";
import {
  createRelayMemberTokenProvider,
  readRelayMemberKeyFile,
} from "../../relay/member-token-provider.js";
import { resolvePublicAppUserId } from "../../relay/relay-server.js";
import { isBareStaticAssetRequest } from "../../relay/bare-static-path.js";
import { elanousConfigDir } from "../config/paths.js";
import { checkWebChatTicket, WEBCHAT_TICKET_START, type WebChatTicketKeys } from "../../members/webchat-ticket.js";
import { takeWebChatTicketOnce } from "../../members/webchat-ticket-used.js";

export {
  type NexusPortProbe,
  type NexusPortProbeVerdict,
  nexusPortProbeUrl,
} from "./http-port-probe.js";
export { parseTelegramDispatchEvent };
export { DEFAULT_NEXUS_HTTP_PORT } from "../default-port.js";
import type { TabRegistry } from "../state/tab-registry.js";
import type { FeedbackEnvelope } from "../../feedback/envelope.js";
import type { Supervisor } from "../supervisor/index.js";
import {
  isVerifiedTailnetRequest,
  loadTailnetAccessPolicy,
  mainListenerRequiresTailnetIdentity,
  startTailnetAccess,
} from "./tailnet-auth.js";
import { openVisitorDoor } from "./visitor-door.js";
import { endStreamWithPhoneKey, handlePhoneClaim, PHONE_CLAIM_PATH } from "./phone-claim.js";
import { PHONE_OPEN_PATH, phoneOpenPage } from "./phone-open-page.js";
import { handlePhoneDiary, PHONE_DIARY_PATH } from "./phone-diary.js";
import { handlePhoneWork, PHONE_WORK_PATH, PHONE_WORK_STOP_PATH } from "./phone-work.js";
import { phonePageAsked } from "./phone-page-times.js";
import { debug } from "../../debug/log.js";
import { NexusEventBus } from "./event-bus.js";
import {
  tryHandleAdminMcpReload,
  type McpReloadOutcome,
} from "./admin-mcp-reload.js";
import { tryHandleMcpServers } from "./mcp-servers.js";
import {
  createDevProxyRuntimeRef,
  tryHandleAdminDevProxy,
  type DevProxyRuntimeRef,
} from "./admin-dev-proxy.js";
import {
  guardAdminNexusHostRequest,
  isAdminNexusHostRequest,
} from "./admin-host-guard.js";
import { handleDevProxyHttpRequest, pathMatchesDevProxy } from "./dev-proxy.js";
import { OPENAI_RELAY_PATH, tryHandleOpenAiRelay } from "./openai-relay.js";
import { handleHealth, type HealthSetupContext } from "./health.js";
import {
  handleTabsList,
  handleTabDetail,
  handleNexusSnapshot,
} from "./tabs.js";
import {
  handleSseEvents,
  isPluginEventDeviceId,
  requestsPluginEvents,
} from "./events.js";
import { handleGraphRunEvents } from "./graph-run-events.js";
import {
  handleInsideEvents,
  INSIDE_EVENTS_PATH,
  startInsideEventRelay,
} from "./inside-events.js";
import { dispatchIntentPredictionRoute } from "./intent-prediction.js";
import { handleNotificationAction } from "./notification-action.js";
import { handleUserIntentEmit, handleUserIntentBatch } from "./user-intents.js";
import { handleDebugLogsBatch } from "./debug-logs.js";
import {
  handleLogFederationBatch,
  handleLogFederationRevoke,
} from "../../mss/logging/log-federation.js";
import {
  handleOutboundTokens,
  type OutboundTokenRouteOpts,
} from "./outbound-tokens.js";
// Cascade-zyu W9 / W9b / W9c endpoint dispatch — added by W9d-FU (2026-05-12).
// Each handler does its own method check internally; the dispatch block
// only verifies the pathname pattern + opts.<field> presence (returns
// 503 when the NEXUS boot didn't wire the DI'd dependencies).
import {
  handleApprovalShowroom,
  parseApprovalShowroomPath,
  type ApprovalShowroomRouteOpts,
} from "./approval-showroom.js";
import {
  handleWorkflowDesign,
  parseWorkflowDesignPath,
  type WorkflowDesignRouteOpts,
} from "./workflow-design.js";
import {
  handleDevices,
  handleTemplateCapabilityPreview,
  isDevicesPath,
  isTemplateCapabilityPreviewPath,
  type DevicesRouteOpts,
} from "./devices.js";
import { handleUxSimDevices, isUxSimDevicesPath } from "./ux-sim-devices.js";
import {
  handleConversationStats,
  isConversationStatsPath,
} from "./agent-cli-conversation-stats.js";
import {
  handleNextFluentPreview,
  handleNextFluentDispatch,
  isNextFluentPreviewPath,
  isNextFluentDispatchPath,
  type NextFluentRouteOpts,
} from "./next-fluent.js";
import {
  handleMorningShowroom,
  isMorningShowroomPath,
  type MorningShowroomRouteOpts,
} from "./morning-showroom.js";
import {
  handleIdleNudge,
  isIdleNudgePath,
  type IdleNudgeRouteOpts,
} from "./idle-nudge.js";
import {
  handleNotesFromImage,
  type NotesFromImageOpts,
} from "./notes-from-image.js";
import {
  handleNotesFromImages,
  type NotesFromImagesOpts,
} from "./notes-from-images.js";
import { handleNotesSave, type NotesSaveOpts } from "./notes-save.js";
import { handleMeetingNotes, type MeetingNotesOpts } from "./meeting-notes.js";
import {
  handleImageGenerate,
  handleImageEdit,
  type ImageGenerateOpts,
} from "./image-generate.js";
import {
  handleNotesMetricsSnapshot,
  handleNotesMetricsEvent,
  type NotesMetricsRouteOpts,
} from "./metrics-notes.js";
import {
  handleSessionsActive,
  type SessionsActiveOpts,
} from "./sessions-active.js";
import {
  handleSessionsDecision,
  parseSessionDecisionPath,
  type SessionsDecisionOpts,
} from "./sessions-decision.js";
import {
  handleReflection,
  parseReflectionPath,
  type ReflectionRouteOpts,
} from "./reflection.js";
import { handleSignalBoard } from "./signal-board-api.js";
import { handleUsageGet } from "./usage-api.js";
import {
  handleDashboard,
  handleDashboardRefreshLive,
  parseDashboardPath,
  type DashboardRouteOpts,
} from "./dashboard.js";
import { handleAutopilotGet, parseAutopilotPath } from "./autopilot-api.js";
import {
  handleVaultGet,
  handleVaultFilePut,
  handleTemplateExpand,
  parseVaultPath,
} from "./vault-api.js";
import { handleBuildsGet, parseBuildsPath } from "./builds-api.js";
import {
  handleHarnessAskPost,
  handleHarnessAskStatusGet,
  handleHarnessRunEventsGet,
  handleHarnessRunScreenGet,
  handleHarnessRunsGet,
  handleHarnessStopPost,
} from "./harness-api.js";
import { handleHarnessRunTraversalGet } from "./harness-traversal.js";
import {
  createLoopEdgesDataSource,
  type LoopEdgesDataSource,
} from "./loop-edges.js";
import { handleLoopResourcesGet } from "./loop-resources.js";
import {
  handleFabricPlans,
  type FabricPlansRouteOpts,
} from "./fabric-plans.js";
import { dispatchPersonaRoute } from "./personas.js";
import { handleMe, operatorSignal } from "./operator.js";
import { createPlaybookRoute, PlaybookRunner } from "../../kit/test-playbooks/index.js";
import { runtimeRoot } from "../../instance/cli-bin.js";

let headquartersPlaybookRunner: PlaybookRunner | undefined;
import { requestDebugAudience } from "./debug-audience.js";
import { handleGraphRunRoute } from "../../graph-runner/graph-run-api.js";
import { handleGraphRunFeed, isGraphRunFeedRoute } from "./graph-run-feed.js";
import { BRAIN_CHOICES_PATH, handleBrainChoices } from "./brain-choices-api.js";
import { handleGraphsV2, isGraphsV2Route } from "./graphs-v2-api.js";
import { OWNER_SAVE_CHECKS } from "../../graph-v2/author/owner-save-check.js";
import { isDesktopWeaveRoute } from "../../boot/desktop-weave-routes.js";
import { isOwnDesktopWindow } from "./desktop-window-proof.js";
import { handleAtelierCanvasRun, isAtelierCanvasRunRoute } from "./atelier-canvas-run-api.js";
import { handleWeavePlay, isWeavePlayRoute } from "./weave-play-api.js";
import { handlePluginGraphApiRun } from "../../graph-runner/plugin-graph-entry.js";
import { isSelfVerifiedGraphWebhookRequest } from "./graph-route-allowlist.js";
import { handleOpsApi } from "./ops-api.js";
import { handleProjectAutopsy } from "./project-autopsy.js";
import { handleRoleJudge } from "./role-judge.js";
import { handleAudioStt } from "./audio-stt.js";
import { handleScraps, type ScrapsRouteOptions } from "./scraps.js";
import {
  handleMemberFileShareRequest,
  type MemberFileShareRouteOptions,
} from "./member-file-share-routes.js";
import { issueTelegramMemberCode } from "../../telegram-member-scrap.js";
import {
  createAbsorbShareSummaryRequestApi,
  publishAbsorbShareSummaryResults,
  resolveVerifiedShareSummaryOwner,
  shareSummaryNexusEvent,
} from "./share-summary-requests.js";
import { handleLlmModels } from "./llm-models.js";
import { handleLlmHostsConfig } from "./llm-hosts-config.js";
import { handleLlmRotationGet, handleLlmRotationNext } from "./llm-rotation.js";
import { handleLlmPolicyGet, handleLlmPolicyPut } from "./llm-policy-panel.js";
import type { PluginReadinessRouteOptions } from "./plugin-readiness-route.js";
import { handleSetupClaim } from "./setup-claim.js";
import {
  handleCredentialRegistrationClaim,
  handleCredentialRegistrationLinkCreate,
  handleCredentialRegistrationLinkRevoke,
  handleCredentialRegistrationSubmit,
  handleCredentialSlotsGet,
} from "./setup-credentials.js";
import {
  handleOpenRouterImportCandidates,
  handleOpenRouterImportConfirm,
  handleOpenRouterOAuthCallback,
  handleOpenRouterOAuthStart,
  handleOpenRouterOAuthPasteBack,
} from "./openrouter-oauth.js";
import {
  handleSetupCodexLoginGet,
  handleSetupCodexLoginPost,
} from "./setup-codex-login.js";
import {
  handleLlmProvidersList,
  handleLlmProviderSet,
} from "./setup-llm-provider.js";
import {
  handleObsidianSkillsGet,
  handleObsidianSet,
  handleSkillsSet,
} from "./setup-obsidian-skills.js";
import { handleChildLlmGet, handleChildLlmSet } from "./setup-child-llm.js";
import {
  handleAnswerPriorityGet,
  handleAnswerPrioritySet,
} from "./setup-answer-priority.js";
import {
  handleChannelBotsGet,
  handleChannelBotSet,
} from "./setup-channel-bot.js";
import { handleLlmRoutePredict } from "./llm-route-predict.js";
import type { MissionRouter } from "../../llm/mission-router.js";
import { handleContextFetchUrl } from "./context-url.js";
import {
  contextNow,
  type ContextNowDeps,
} from "../../context-bus/context-now.js";
import type { ContextNowAudience } from "../../context-bus/context-now-surfaces.js";
import { renderVoiceNow } from "../../context-bus/context-now-surfaces.js";
import type { IntentPredictionService } from "../../intent-prediction/index.js";
import type { NotificationActionLoopback } from "../../web-push/notification-action-loopback.js";
import { handlePlatforms } from "./platforms.js";
import { handleRegistryCatalog } from "./registry-catalog.js";
import {
  handleRegistryResolved,
  handleRegistryProviderDisable,
  handleRegistryEvents,
} from "./registry-resolved.js";
import {
  handleDiscoveryGet,
  handleDiscoveryRun,
} from "./registry-discovery.js";
import { handleWorktrees, handleWorktreeDispose } from "./worktrees.js";
import { handleBotCommands } from "./bot-commands.js";
import {
  handleDesignCheck,
  handleDesignDirectionPost,
} from "./design-check.js";
import { handleDesignPreviews } from "./design-previews-route.js";
import { handleDesignBoards, type DesignBoardsRouteDeps } from "./design-boards.js";
import { cameOverPrivateNetwork, designLinkDoor } from "./design-link.js";
import { appLinkDoor } from "./app-link.js";
import { handleDesignSystemCreate } from "./design-system-create-route.js";
import {
  handleHitlAuditRecent,
  handleHitlTestPushcut,
} from "./hitl-pushcut-settings.js";
import { handleWorkflowRoute } from "./workflow-router.js";
import { handleSkillRoute } from "./skill-router.js";
import { dispatchMutation } from "./tabs-mutations.js";
import {
  handleTemplatesList,
  handleTemplateGet,
  handleTemplateSave,
} from "./templates.js";
import { handleMcpHttpPost } from "./mcp-http.js";
import {
  handleMcpResourceGet,
  MCP_RESOURCE_ROUTE_PATH,
} from "./mcp-resource-route.js";
// ⛔ 라우트 상수를 «디스패처»가 안 쓰고 문자열로 베끼고 있었다(16차 실측) — 잎에서 읽는다.
import {
  APPROVALS_MERGES_PATH,
  DESIGN_DIRECTION_PATH,
  DESIGN_PREVIEW_PATH_PREFIX,
  DESIGN_PREVIEWS_PATH,
  DESIGN_BOARDS_PATH,
  DESIGN_LINKS_PATH,
  DESIGN_DOCS_PATH,
  DRAW_ASK_PATH,
  DESIGN_BOARD_PATH_PREFIX,
  DESIGN_SYSTEM_PATH,
  IPA_PATH_PREFIX,
  MANIFEST_PATH,
  SESSIONS_MISSING_PATH,
  SPACE_GOALS_PATH,
  COMPANY_SPACE_JOIN_PATH,
  MEMBER_ORG_CODE_PATH,
} from "./rest-route-paths.js";
import { handleSpaceGoals } from "./space-goals.js";
import type { GoalTabStore } from "../../market/goal-tab-store.js";
import { handleMergeApprovals } from "./merge-approvals.js";
import {
  GRAPH_APPROVALS_PATH,
  handleGraphApprovals,
} from "./graph-approvals.js";
import { handleExecRequests } from "./exec-requests.js";
import {
  handleSeatRequests,
  SEAT_REQUESTS_PATH,
  type SeatRequestsDeps,
} from "./seat-requests.js";
import {
  handleConsultRequests,
  CONSULT_REQUESTS_PATH,
  type ConsultRequestsDeps,
} from "./consult-requests.js";
import { ExecRequestRunner } from "../../exec-requests/runner.js";
import {
  handleRunningList,
  handleRunningStop,
  type RunningComputersOpts,
  type RunningWorkSource,
} from "./running-work.js";
import { createHouseDevices, HOUSE_DEVICES_PATH, type HouseDevices } from "../../device-door/house-devices.js";
import { createLivePcsDoor, WIN_PCS_PATH } from '../../rtcu/multi-os/pcs-door.js';
import {
  FIELD_SERVER_MAX_BODY_BYTES,
  FIELD_UPLOADS_PATH,
  FIELD_REEL_PATH,
  FIELD_REEL_FILE_PATH,
  handleFieldUploads,
  handleAppUploads,
  isAppUploadsPath,
} from "./field-uploads.js";
import { createAppUpload } from "../apps/app-upload.js";
import { resolveStorageConfig } from "../../storage/object-store.js";
import { handleLiveDetail, LIVE_DETAIL_PATH } from "./live-detail.js";
import { stopLiveEyes } from "./live-eyes.js";
import { closeVersionPreviewManager, versionPreviewAvailability, versionPreviewManager } from "../apps/app-version-preview.js";
import { handleLiveShipped, LIVE_SHIPPED_PATH } from "./live-shipped.js";
import {
  handleMcpWidgetCall,
  MCP_WIDGET_CALL_ROUTE_PATH,
  persistWidgetTurnToSessionStore,
} from "./mcp-widget-call-route.js";
import type { McpClientsHandle } from "../boot/register-mcp-clients.js";
import {
  mcpUnauthorizedResponse,
  oauthRegistrationRejected,
} from "./mcp-oauth-hint.js";
import { handleTabLogs } from "./logs.js";
import {
  handleConfigGet,
  handleSwitchesList,
  handleSwitchGet,
  handleSwitchPut,
  handleSecretPost,
  handleSecretDelete,
  handleSecretsList,
  type ConfigCtx,
} from "./config.js";
import {
  handleBindingsList,
  handleBindingGet,
  handleBindingPost,
  handleBindingPatch,
  handleBindingDelete,
  parseBindingPath,
} from "./registry.js";
import {
  handleEditInPwaPost,
  handleEditInPwaConsume,
  type EditInPwaCtx,
} from "./edit-in-pwa.js";
import {
  handleErrorDismiss,
  handleErrorGet,
  handleErrorsForTab,
  handleErrorsList,
  parseErrorsPath,
} from "./errors.js";
import { handleChatBackendDetection } from "./chat-backend-detection.js";
import { handleChatFastPathConfig } from "./chat-fast-path-config.js";
import { handleChatCopy } from "./chat-copy-settings.js";
import { handleSettingsHealth } from "../config/settings-repair.js";
import {
  connectInfoTokenAllowed,
  handleConnectInfoGet,
  handleConnectTokenMint,
  type ConnectInfoCtx,
} from "./connect-info.js";
import {
  handleBareStaticAsset,
  handleStaticAppRequest,
  pathMatchesStaticPrefix,
} from "./static-app.js";
import { neverKept, sendStatic } from "./static-keep.js";
import {
  createWsBridge,
  type WsBridgeOpts,
  type WsHandlers,
  type BunServerLike,
  WS_ACP_PATH,
} from "../../boot/ws-bridge.js";
import {
  handleAttachmentGet,
  handleMediaGet,
  handleAuthTraceGet,
  handleAttachmentUpload,
  handleControlSignalsEmit,
  handleControlSignalsList,
  handleHitlCallback,
  handleLastScreenshotGet,
  handleListPushSubscriptions,
  handleRecordingGet,
  handleIntakeIdRoute,
  handleIntakeListGet,
  handleIntakePost,
} from "./meta-api.js";
import { handleIntakePipelinePreviewPost } from "./intake-pipeline-preview.js";
import { handleIntakePipelineCommitPost } from "./intake-pipeline-commit.js";
import { handleIntakeRoutePost } from "./intake-route.js";
import { corsPreflight, jsonResponse } from "./json-response.js";
import { projectRemoteElsHosts } from "../worker-registry/els-projection.js";
import { DESKTOP_ELAN_CARDS_PATH, ELS_POPUP_TERMINAL_PATH, MISSION_WORKBENCH_PATH } from "./rest-route-paths.js";
import { fingerGap } from "./finger-of-request.js";
import { ELS_AGENTS_ANSWER_PATH, ELS_AGENTS_PATH, ELS_AGENTS_STOP_PATH, elsAgentsRoute } from "./els-agents-route.js";
import type { SubagentUxProjection } from "../worker-registry/subagent-ux.js";
import type { WorkerRegistrySnapshot } from "../worker-registry/types.js";
import { isPublicRoute } from "./public-routes.js";
import { handleNotices } from "../../notices/notices-api.js";
import { noticeDoor } from "../../notices/notice-door.js";
import { handleSchedulesActionPost } from "./schedules-action.js";
import {
  handleSchedulesList,
  handleScheduleDetail,
  handleScheduleRuns,
} from "./schedules-read.js";
import { handleIntakeRunsList } from "./intake-runs.js";
import {
  handleSessionsStoreContinuity,
  handleSessionsStoreList,
  handleSessionsStoreMissing,
  handleSessionsStoreGet,
  handleSessionsStoreFork,
  handleSessionsStorePlace,
  handleSessionsStoreDelete,
  handleSessionsStorePatch,
  handleSessionsStoreAppend,
} from "./sessions-store.js";
import {
  handleLogsQuery,
  handleLogsStream,
  handleLogsLevelGet,
  handleLogsLevelPost,
  handleLogsFacets,
  handleLogsHistogram,
  handleLogsInstances,
} from "./log-fabric.js";
import { handleTrace, handleTraceEvidence } from "./trace.js";
import { handleDispatchRunsList } from "./dispatch-runs.js";
import {
  handleWorkflowLifecycleGet,
  handleWorkflowLifecyclePut,
} from "./workflow-lifecycle.js";
import {
  handleWorkflowPinsList,
  handleWorkflowPinGet,
  handleWorkflowPinPut,
  handleWorkflowPinDelete,
} from "./workflow-pins.js";
import {
  handleAgentStatusGet,
  handleAgentStatusPost,
  handleHudSegmentPost,
  handleChatEventsGet,
  registerRelayHostChannelRequest, // HANDLE-BARE-HOST-WEBCCHAT-PROXY ⓐ (#39024 must ⓐ) — 릴레이 신뢰채널 표시
  relayHostChatRouteAllowed, // HANDLE-BARE-HOST-WEBCCHAT-PROXY ⓐ (#39024 must ⓐ) — 채팅 쌍 2경로 게이트
  relayHostSessionReadRouteAllowed, // WEBCHAT-SESSION-HISTORY-PERSIST — 회원 대화 목록·내용 읽기 2경로
  relayHostSessionWriteRouteAllowed,
  relayHostWebChatMember, // WEBCHAT-SESSION-HISTORY-PERSIST — 신뢰채널 회원 memberId
  handlePromptPost,
  handlePromptStreamPost,
  handleSessionDelete,
  handleSessionGet,
  handleSessionRegister,
  handleSessionsList,
  handleSimulationsList,
  handleIphoneDoor,
  handleSubscribePush,
  handleTestPush,
  handleToolsList,
  handleRuntimeToolsList,
  handleRuntimeToolCall,
  parseRuntimeToolCallPath,
  handleUnsubscribePush,
  handleVapidPublicKey,
  handleVoiceCost,
  handleVoiceTranscribe,
  checkAuth,
  ownerCredentialAuth,
  bearerCredential,
  setupBearerScopeDenied,
  registerAuthPeerAddress,
  type MetaApiOpts,
} from "./meta-api.js";
// Surface-unification v2.2 V2.2-6 v2 (2026-05-11) — scheduler list /
// detail endpoint pair retired together with the dashboard scheduler
// view. Tasks-only handlers remain in `tasks-scheduler.ts` (rename to
// `tasks.ts` deferred to a follow-up).
import { handleTasksList, handleTaskDetail } from "./tasks-scheduler.js";
import {
  handleTaskCardsGet,
  handleTaskCardsWishPost,
  handleTaskCardsClosePost,
} from "./task-cards-api.js";
import {
  boardCardNexusEvent,
  handleBoardRoute,
  resolveVerifiedMemberOwner,
  type BoardApiDeps,
} from "./board-api.js";
import { handleTaskCreatePost, handleTaskApprovePost } from "./tasks-create.js";
import { matchIngestAuthorization } from "./ingest-token.js";
import {
  handleWorkflowApprovalApprove,
  handleWorkflowApprovalReject,
  handleWorkflowApprovalsPending,
  handleWorkflowDelete,
  handleWorkflowGet,
  handleWorkflowHistoryList,
  handleWorkflowHistoryVersionGet,
  handleWorkflowPut,
  handleWorkflowRunGet,
  handleWorkflowRunsList,
  handleWorkflowRunStart,
  handleWorkflowValidate,
  handleWorkflowGenerate,
  handleWorkflowSynth,
} from "./workflows.js";
import { handleNexusTriggers, handleTriggersSnapshot } from "./triggers.js";
import { handleWorkflowTemplatesList } from "./workflow-templates.js";
import {
  graphAccessForRequest,
  handleGraphAccess,
  handleGraphAccessPut,
  handleGraphVersionsGet,
  handleGraphsGet,
  handleGraphsMutation,
} from "./graphs-api.js";
import {
  handleGraphKindsGet,
  handleGraphsValidatePost,
} from "./graph-kinds.js";
import {
  handleGraphWizardPost,
  handleGraphWizardPacksGet,
} from "./graph-wizard-api.js";
import { OUTPUT_CARD_ACTION_PATH, handleOutputCardActionPost, type OutputCardActionDeps } from "./output-card-handler.js";
import { GRAPH_AUTHOR_DRAFT_ROUTE, handleGraphAuthorChatPost, handleGraphAuthorDraftGet, handleGraphAuthorPost } from "./graph-author-handler.js";
import { syncInstalledPluginNodes } from "../../graph-kinds/installed-plugin-nodes.js";
import { elanousStateRoot } from "../../autopilot/state-paths.js";
import {
  handlePluginsIndexGet,
  handlePluginsGet,
  handleStudiosGet,
  handlePluginsMarketRefresh,
  handlePluginsInstall,
  handlePluginsBringBack,
  handlePluginsKeptGet,
  handlePluginsRemove,
  handlePluginWizardList,
  handlePluginWizardSave,
} from "./plugins-market.js";
import {
  handlePluginsCredentialsGet,
  handlePluginsCredentialsPut,
} from "./plugins-credentials-api.js";
import {
  createConfiguredMembersApi,
  type MembersApi,
} from "../members/members-api.js";
import { publishedPagesSet } from "../../members/published-pages.js";
import { startMemberLeaving } from "../members/member-leaving-clock.js";
import { notReadySentence } from "../../members/not-ready.js";
import { memberDatabaseIsSet, openMemberServerStore } from "../members/open-member-store.js";
import type { MemberServerStore } from "../members/member-store.js";
import { defaultMembersSqlitePath } from "../members/org-admin-store.js";
import { createNexusRoomsApi, type NexusRoomsApi } from "../../rooms/rooms-nexus.js";
import { resolveChannelBotToken } from "../../channel-bot-token.js";
import { resolveTelegramChannels } from "../../domains/telegram-channels.js";
import { openDeploymentApprovalStore } from "../members/deployment-approval-store.js";
import {
  openDeploymentGrantStore,
  type DeploymentGrantBinding,
} from "../members/deployment-grant-store.js";
import { OFFICIAL_MEMBER_ORIGIN } from "../apps/app-build-local-bridge.js";
import { nexusRootDir } from "../paths.js";
import type { GraphCapabilityRegistry } from "../../graph-runner/capabilities.js";
import type { MemberEventStore } from "./member-event-store.js";
import { handleWorkflowsList } from "./workflows.js";
import { handleWorkflowsEvents } from "./workflow-events.js";
import {
  handleTerminalScrollback,
  handleTerminalControl,
  handleTerminalRename,
  handleTerminalsPrune,
  handleTerminalTerminate,
  handleTerminalFrame,
  handleTerminalPng,
  handleTerminalLineage,
  handleTerminalRunGoal,
  handleTerminalRunParticipants,
  handleTerminalsList,
  handleTerminalsView,
  parseTerminalLineagePath,
  parseTerminalRunGoalPath,
  parseTerminalRunParticipantsPath,
  parseTerminalControlPath,
  parseTerminalRenamePath,
  parseTerminalsPrunePath,
  parseTerminalTerminatePath,
  parseScrollbackPath,
  parseTerminalStreamPath,
  handleTerminalStream,
  parseFramePath,
  parsePngPath,
} from "./terminals.js";
import {
  handleAgentCliCancel,
  handleAgentCliCloseSession,
  handleAgentCliCreateSession,
  handleAgentCliPromptStream,
  parseAgentCliSessionPath,
} from "./agent-cli.js";
import {
  handleSessionTurnControl,
  SESSION_TURN_CONTROL_PATH,
} from "../../session/session-turn-control.js";
import {
  authenticatePodCredential,
  handlePodGrokCredential,
  handlePodGithubCredential,
  POD_CREDENTIAL_GROK_PATH,
  POD_CREDENTIAL_GITHUB_PATH,
} from "./pod-credential-api.js";
import { handleOutboundReport } from "./outbound-report.js";
import { handleErrorReportIngest } from "./error-reports.js";
import { routeOutboundInProcess } from "./outbound-report.js";
import { handleSelfEvent } from "./self-event.js";
/** 매매 «실행»은 애드온이다(대표 09-20 결정 ③ · 별도 상용 저장소 · release/trading-export.yaml) — 공개 코어엔 없다.
 *  있으면 그 경로를 켜고, 없으면 501. 경로를 변수로 둬 공개본 타입 검사가 «모듈 없음»으로 막히지 않게 한다. */
const TRADE_PROPOSAL_MODULE: string = "./trade-proposal.js";
/** PITCH-ROOM — 투자자 피치 방(덱·티저)은 비공개다(release/public-export.yaml 이 pitch-api 를 뺀다). 공개본엔 모듈이 없어 404. */
const PITCH_MODULE: string = "./pitch-api.js";
const CROSS_OS_LIVE_MODULE: string = "../../rtcu/cross-os-live.js";
import {
  handleShowroomLayoutDelete,
  handleShowroomLayoutGet,
  handleShowroomLayoutPut,
  handleShowroomLayoutsEvents,
  handleShowroomLayoutsList,
  parseShowroomLayoutPath,
} from "./showroom-layouts.js";
import { createAppHostScopedResolver } from "./app-host-scoped-resolver.js";
import { HOST_CHANGE_ROUTE } from "../../resource-ledger/world-ledger-events.js";

/** Process-wide DRAFT-METRIC cache (one background collection per TTL, shared by every page load). */
let sharedDraftMetrics: DraftMetricsSource | undefined;
const NO_CAPABILITY_REGISTRY = {};
const defaultMembersApiResolvers = new WeakMap<
  object,
  (appHost?: object) => MembersApi | null
>();
/** Per-appHost late-bound channel to the authenticated relay host connection. */
const membersApiPublicHandlePins = new WeakMap<
  object,
  (handle: string, memberId: string) => void
>();
/**
 * HANDLE-BARE-HOST-WEBCCHAT-PROXY: handles this appHost pinned to the relay; feeds
 * the member home webchat serving gate (MembersApiOptions.webChatServing).
 */
const membersApiWebChatHandlePins = new WeakMap<object, Set<string>>();
/**
 * HANDLE-BARE-HOST-WEBCCHAT-PROXY ⓒ (OP #103381) — 회원 홈 webChatServing
 * 게이트. appHost candidate 가 있는 해상은 그 candidate 의 핀 원장을 읽고
 * (기존 동작), candidate 없는 해상은 이 members API 를 만든 appHost 의 핀
 * 원장을 읽는다(릴레이 배선이 createRelayWebChatLedger(opts.appHost) 로
 * 그 키를 채운다). 핀 성공 핸들이면 true → 홈 webChatUrl 링크 노출,
 * 핀 실패 · 미기록 · 끊김 원장이면 false → 숨김.
 */
/** OP #105017 ⓐ② — relay «핀 읽기» 응답 캐시 수명(≤30s). */
const WEBCHAT_PIN_QUERY_CACHE_MS = 30_000;
/** OP #105017 ⓐ — 회원 홈 게이트는 로컬 원장 대신 relay 질의 불리언만 따른다(자격은 연결의 회원 서버 host 인증). */
const membersApiWebChatPinQueries = new WeakMap<
  object,
  (handle: string, memberId: string) => Promise<boolean>
>();
interface WebChatPinQueryEntry {
  value: boolean;
  at: number;
}
const membersApiWebChatPinQueryCache = new WeakMap<object, Map<string, WebChatPinQueryEntry>>();
/** OP #105017 ⓐ① — relay 가 핀을 확인(accepted)한 순간 질의 캐시를 예열한다. */
// DESKTOP-SPLIT-AGENT-PICK — the picker's «signed in?» per launcher. Provider detection runs `claude auth status` (≤5 s),
// so one answer serves the pickers for the policy's sign_in.cache_seconds and a detection in flight is shared; a failure
// answers «not known».
let desktopLauncherSignInCache: { at: number; value: Promise<Readonly<Record<string, boolean | null>>> } | null = null;
function desktopLauncherSignIn(cacheMs: number): Promise<Readonly<Record<string, boolean | null>>> {
  const now = Date.now();
  if (desktopLauncherSignInCache && now - desktopLauncherSignInCache.at < cacheMs) return desktopLauncherSignInCache.value;
  const value = (async () => {
    const [{ detectProviders }, { launcherSignIn }, { getCapturedEnv }] = await Promise.all([
      import("../../llm/provider-detect.js"),
      import("../../maturity/desktop-terminal-launchers.js"),
      import("../../shell-env-bootstrap.js"),
    ]);
    return launcherSignIn(await detectProviders({ env: { ...process.env, ...(getCapturedEnv() as NodeJS.ProcessEnv) } }));
  })().catch(() => ({}));
  desktopLauncherSignInCache = { at: now, value };
  return value;
}

function seedWebChatPinQueryCache(appHost: object, handle: string, memberId: string): void {
  const cache =
    membersApiWebChatPinQueryCache.get(appHost) ??
    new Map<string, WebChatPinQueryEntry>();
  membersApiWebChatPinQueryCache.set(appHost, cache);
  cache.set(`${memberId}\n${handle}`, { value: true, at: Date.now() });
}

export function membersApiWebChatServingGate(
  candidate: object | undefined,
  fallbackHost: object | undefined,
): (input: { appSlug: string; handle: string; memberId: string }) => boolean {
  return ({ handle, memberId }) => {
    const ledgerHost = candidate ?? fallbackHost;
    if (ledgerHost === undefined) return false;
    const query = membersApiWebChatPinQueries.get(ledgerHost);
    if (!query) return false; // 미배선·끊김 — fail-closed(OP #105017 ②)
    const cache =
      membersApiWebChatPinQueryCache.get(ledgerHost) ??
      new Map<string, WebChatPinQueryEntry>();
    membersApiWebChatPinQueryCache.set(ledgerHost, cache);
    const key = `${memberId}\n${handle}`;
    const entry = cache.get(key);
    if (
      entry === undefined ||
      Date.now() - entry.at >= WEBCHAT_PIN_QUERY_CACHE_MS
    ) {
      // OP #105017 ①② — 회답은 불리언만 쓰고 실패는 false 로 기록한다.
      void query(handle, memberId).then(
        (value) => {
          cache.set(key, { value: value === true, at: Date.now() });
        },
        () => {
          cache.set(key, { value: false, at: Date.now() });
        },
      );
      // 만료·미상·대기 중엔 false — fail-closed · 캐시 수명 ≤30s.
      return false;
    }
    return entry.value;
  };
}
/**
 * HANDLE-BARE-HOST-WEBCCHAT-PROXY ⓐ (#39024 must ⓐ) — 핀 성공 원장의 소유자
 * 지도. 채팅 쌍 emt_ 회원 토큰 승인은 이 소유자 memberId 와 토큰 memberId 가
 * 일치할 때만 뚫린다(원장 recordPin 확장이 여기를 채운다).
 */
const membersApiWebChatHandleOwners = new WeakMap<object, Map<string, string>>();
const membersApiWebChatPinVersions = new WeakMap<object, { next: number; members: Map<string, number>; pins: Map<string, number> }>();

/**
 * HANDLE-BARE-HOST-WEBCCHAT-PROXY ⓑ (#39003) — pin-success ledger seam shared by
 * the relay wiring and its tests. `webChatServing` reads this exact WeakMap, so
 * a bare origin is linked on the member home only after the relay confirms the
 * pin.
 */
export function createRelayWebChatLedger(appHost: object): {
  /** Handles whose relay pin succeeded — the webChatServing gate reads this set. */
  handles: Set<string>;
  /** HANDLE-BARE-HOST-WEBCCHAT-PROXY ⓐ (#39024 must ⓐ) — 핀 성공 핸들의 소유자
   * memberId 지도. 채팅 쌍 emt_ 회원 토큰 승인이 토큰 memberId 와 이 값을
   * 대조한다(핀이 성공할 때만 채워진다). */
  pinOwners: Map<string, string>;
  /** Records a pin attempt: the handle and its owner are recorded only when
   * the pin resolves. */
  recordPin: (handle: string, memberId: string, pin: Promise<unknown>) => void;
  /** A newly committed claim withdraws this member’s previous local route immediately. */
  recordClaimedPin: (handle: string, memberId: string, pin: Promise<unknown>) => void;
  /** Clears every recorded handle — the relay connection dropped. */
  onConnectionClosed: () => void;
  /** OP #105017 ⓐ① — 연결 수립 시 «핀 읽기» 채널을 묶는다(끊기면 지워진다). */
  setPinQueryChannel: (query: (handle: string, memberId: string) => Promise<boolean>) => void;
} {
  const handles =
    membersApiWebChatHandlePins.get(appHost) ?? new Set<string>();
  membersApiWebChatHandlePins.set(appHost, handles);
  const pinOwners =
    membersApiWebChatHandleOwners.get(appHost) ?? new Map<string, string>();
  membersApiWebChatHandleOwners.set(appHost, pinOwners);
  const versions = membersApiWebChatPinVersions.get(appHost) ?? { next: 0, members: new Map<string, number>(), pins: new Map<string, number>() };
  membersApiWebChatPinVersions.set(appHost, versions);
  const recordPin = (handle: string, memberId: string, pin: Promise<unknown>) => {
    const version = ++versions.next;
    versions.pins.set(handle, version);
    // A replacement pin is not trusted until the relay confirms it. Withdraw the
    // previous route while the new handshake is pending instead of serving a
    // stale owner through the repin window.
    const previousOwner = pinOwners.get(handle);
    handles.delete(handle);
    pinOwners.delete(handle);
    if (previousOwner !== undefined)
      membersApiWebChatPinQueryCache.get(appHost)?.delete(`${previousOwner}\n${handle}`);
    const memberVersion = versions.members.get(memberId);
    const current = () => versions.pins.get(handle) === version && versions.members.get(memberId) === memberVersion;
    void pin.then(() => {
      if (!current()) return;
      pinOwners.set(handle, memberId);
      handles.add(handle);
      seedWebChatPinQueryCache(appHost, handle, memberId);
    }, (error) => {
      if (!current()) return;
      pinOwners.delete(handle);
      handles.delete(handle);
      debug.log("nexus.relay-host", "handle-pin-failed", { errorType: error instanceof Error ? error.name : typeof error });
    });
  };
  return {
    handles,
    pinOwners,
    recordPin,
    recordClaimedPin: (handle, memberId, pin) => {
      versions.members.set(memberId, ++versions.next);
      for (const [oldHandle, owner] of pinOwners) {
        if (owner !== memberId || oldHandle === handle) continue;
        handles.delete(oldHandle);
        pinOwners.delete(oldHandle);
        membersApiWebChatPinQueryCache.get(appHost)?.delete(`${memberId}\n${oldHandle}`);
      }
      recordPin(handle, memberId, pin);
    },
    onConnectionClosed: () => {
      handles.clear();
      pinOwners.clear();
      versions.members.clear();
      versions.pins.clear();
      // OP #105017 ⓐ② — 끊김: «핀 읽기» 채널·캐시도 비운다(즉시 숨김).
      membersApiWebChatPinQueries.delete(appHost);
      membersApiWebChatPinQueryCache.delete(appHost);
    },
    setPinQueryChannel: (query) => {
      membersApiWebChatPinQueries.set(appHost, query);
    },
  };
}

/**
 * WEBCHAT-PIN-LEDGER-RECONNECT (OP #104299/#104391) — onClose 는 서빙 원장을
 * 비우지만 재연결 배선은 핀 콜백만 다시 건다. 그대로 두면 어떤 내구 claim 도
 * 다시 기록되지 않아 webChatServing 이 false 로 남는다(MEMBER-HOME-WEBCHAT-LINK-WRONG).
 * 연결 수립·재연결 매번 회원 스토어의 내구 (handle, memberId) claim 전부를 원장에
 * 다시 핀해 원장을 재구성한다. recordPin 은 핀 프라미스가 resolve 될 때만 기록하므로
 * 거부된 재핀은 그 핸들을 원장 밖에 둔다(fail-closed — 게이트는 false 를 내는 채).
 * 스토어 손잡이는 시험과 공유하는 심(seam)이다.
 */
export async function restoreWebChatHandlePins(
  ledger: ReturnType<typeof createRelayWebChatLedger>,
  pin: (handle: string, memberId: string) => Promise<unknown>,
  store: Pick<MemberServerStore, "handleClaims" | "close"> = openMemberServerStore(),
  /**
   * WEBCHAT-PIN-RESTORE (POOL-4 #109017) — 핸들 Nexus(minim5) 로컬 스토어는 재시작 뒤
   * 비어 있다(내구 claim 은 GCP 회원 스토어 · relay 정적 claim). relay 가 «이 연결의
   * 소유 회원 몫» 으로 인증해 답하는 정적 claim 도 재생 원천에 합친다. 남의 핸들은
   * relay 가 싣지 않고, 싣더라도 핀 쓰기가 소유자 대조로 거부되어 원장 밖에 남는다.
   */
  relayClaims?: () => Promise<readonly { handle: string; memberId: string }[]>,
): Promise<void> {
  const seen = new Set<string>();
  const replay = (claim: { handle: string; memberId: string }) => {
    const key = `${claim.memberId}\n${claim.handle}`;
    if (seen.has(key)) return;
    seen.add(key);
    ledger.recordPin(claim.handle, claim.memberId, pin(claim.handle, claim.memberId));
  };
  try {
    for (const claim of (await store.handleClaims())) replay(claim);
  } finally {
    store.close();
  }
  if (relayClaims)
    void relayClaims().then(
      (claims) => {
        // 정적 dispatch route 가 있는 핸들은 relay pinHandle 이 «collides with the
        // operator dispatch table» 로 쓰기를 영구 거부한다(#39121) — relay 가 이미
        // 소유자 대조로 확인해 내려준 claim 이므로 쓰기 없이 원장에만 기록한다(읽기 전용 재생).
        let recorded = 0;
        for (const claim of claims) {
          const key = `${claim.memberId}\n${claim.handle}`;
          if (seen.has(key)) continue;
          seen.add(key);
          ledger.recordPin(claim.handle, claim.memberId, Promise.resolve());
          recorded++;
        }
        // 기계 판독 사유 코드 — 값(핸들·회원 id) 없이 코드·개수만.
        debug.log("nexus.relay-host", "pin-replay", {
          source: "relay",
          outcome: claims.length === 0 ? "claims-empty" : "claims-ok",
          count: recorded,
        });
      },
      () => {
        // 질의 실패 → 재생 원천 없음(fail-closed)
        debug.log("nexus.relay-host", "pin-replay", { source: "relay", outcome: "claims-rejected", count: 0 });
      },
    );
}

/**
 * WEBCHAT-SESSION-HANDOFF — per-appHost one-time handoff token ledger. FU
 * (#39056) 원장 메모리 최소화: 레코드는 소유자 결속 최소 필드만 담는다
 * (원본 세션 토큰 미보관 — 교환은 파생 wcs_ 세션만 심는다).
 *
 * OP #107132 (ⓑ HMAC 서명 토큰): 발급(회원 API · GCP)과 교환(핸들 Nexus ·
 * minim5)은 서로 다른 프로세스라 프로세스 로컬 원장으로는 상대 발급분을
 * 대조할 수 없었다(→ 503 webchat-unavailable). 토큰은 이제 HMAC-SHA256 로
 * 자기서명한다 — 같은 비밀을 읽는 두 프로세스끼리만 유효하고, 원장은
 * 같은 프로세스 안의 1회성(폐기·연결 끊김·재사용)만 담당한다.
 */
const membersApiWebChatHandoffs = new WeakMap<
  object,
  Map<
    string,
    {
      readonly memberId: string;
      readonly handle: string;
      /** OP #107132 ⓑ — 재사용 방지 1회성 nonce(서명 페이로드에 포함). */
      readonly nonce: string;
      readonly expiresAt: number;
    }
  >
>();
/**
 * HANDLE-BARE-HOST-WEBCCHAT-PROXY ⓒ1 (#39056) — per-appHost 파생 웹채팅 세션
 * (wcs_) 원장. 교환 성공 시 원본 세션 토큰 대신 쿠키에 심는 60초 토큰의 원장.
 */
const derivedByHost = new WeakMap<
  object,
  Map<
    string,
    {
      readonly memberId: string;
      readonly handle: string;
      readonly expiresAt: number;
      /** JUD #104249 ⓑ — use extends expiresAt, never past this. */
      readonly absoluteExpiresAt: number;
    }
  >
>();
/**
 * JUD #104249 ⓑ — 파생 웹채팅 세션은 채팅 세션 기준으로 산다: 쓸 때마다 유휴 창만큼
 * 연장(60초 고정이면 넘김 1분 뒤 채팅이 전부 401 = 데모 중 끊김), 절대 상한을 넘지
 * 않는다. 원본 회원 세션 폐기 → 파생 폐기 체인은 그대로다.
 */
// 출처: JUD #104249 ⓑ — «몇 시간» 유휴 창(채팅 한 자리) · 하루 업무 상한.
const WEBCHAT_DERIVED_SESSION_IDLE_MS = 2 * 60 * 60_000;
// 출처: JUD #104249 ⓑ — 절대 상한 12시간(넘김 한 번이 하루를 넘기지 않는다).
const WEBCHAT_DERIVED_SESSION_MAX_MS = 12 * 60 * 60_000;
/**
 * FU (#39056) — 원장 상한: 발급 시마다 만료 레코드를 정리하고, 정리 후에도
 * 이 값을 넘으면 가장 오래된 발급부터 치환한다(미교환 토큰 무한 누적 방지).
 */
const WEBCHAT_HANDOFF_LEDGER_MAX = 512;
/**
 * OP #107132 ⓑ — 토큰 서명 비밀(이름 상수 · env). 발급(회원 API · GCP)과
 * 교환(핸들 Nexus · minim5)이 같은 값을 읽는다. 값의 생성·회전은 RES 몫이고
 * 코드는 이름만 안다. 인라인 값(`ELANOUS_WEBCHAT_HANDOFF_HMAC_KEY`)과 파일
 * 경로(`ELANOUS_WEBCHAT_HANDOFF_HMAC_KEY_FILE` — 파일 내용을 trim 해서
 * 읽는다)을 둘 다 지원하고, 매 호출 직독해 회전을 즉시 반영한다(발급·교환은
 * 드문 경로라 캐시 없이 직독해도 성능 무관).
 * 비밀이 없으면 발급은 undefined(→ 503), 교환은 unknown 실패(→ 401) — fail-closed.
 */
const WEBCHAT_HANDOFF_HMAC_KEY_ENV = "ELANOUS_WEBCHAT_HANDOFF_HMAC_KEY";
const WEBCHAT_HANDOFF_HMAC_KEY_FILE_ENV =
  "ELANOUS_WEBCHAT_HANDOFF_HMAC_KEY_FILE";
function readWebChatHandoffHmacKey(): string | undefined {
  const inline = process.env[WEBCHAT_HANDOFF_HMAC_KEY_ENV];
  if (inline && inline.length > 0)
    return webChatHandoffHmacKeyOrMissing(inline);
  const file = process.env[WEBCHAT_HANDOFF_HMAC_KEY_FILE_ENV];
  if (file && file.length > 0) {
    try {
      const key = readFileSync(file, "utf8").trim();
      if (key.length > 0) return webChatHandoffHmacKeyOrMissing(key);
    } catch {
      // 읽기 실패면 비밀 없음 취급(fail-closed).
    }
  }
  return undefined;
}
/**
 * 출처: OP #107132(ⓑ 승인 — 제안 #107122 «짧은 값(<32B)은 fail-closed») — 짧은
 * 비밀은 서명 비밀로 쓰지 않는다: 32바이트 미만이면 없는 값 취급해 발급 503 ·
 * 교환 401 로 닫는다(fail-closed).
 */
function webChatHandoffHmacKeyOrMissing(key: string): string | undefined {
  return Buffer.byteLength(key, "utf8") < 32 ? undefined : key;
}
/**
 * OP #107132 ⓑ — 토큰 포맷: `wch_<base64url(JSON payload)>.<base64url(HMAC)>`.
 * payload = {handle, memberId, nonce, iat, exp}. `wch_` 접두는 기존 정상 경로
 * 형식 유지(#39133 착지 시험도 `wch_` 를 본다).
 */
const WEBCHAT_HANDOFF_TOKEN_PREFIX = "wch_";
const WEBCHAT_HANDOFF_TTL_MS = 60_000; // 출처: OP #107132 — payload exp ≤ 60초 상한
type WebChatHandoffTokenPayload = {
  handle: string;
  memberId: string;
  nonce: string;
  iat: number;
  exp: number;
};
function signWebChatHandoffToken(
  payload: WebChatHandoffTokenPayload,
  key: string,
): string {
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  const signature = createHmac("sha256", key).update(body).digest("base64url");
  return `${WEBCHAT_HANDOFF_TOKEN_PREFIX}${body}.${signature}`;
}
function verifyWebChatHandoffTokenSignature(
  token: string,
  key: string,
): WebChatHandoffTokenPayload | undefined {
  if (!token.startsWith(WEBCHAT_HANDOFF_TOKEN_PREFIX)) return undefined;
  const dot = token.indexOf(".", WEBCHAT_HANDOFF_TOKEN_PREFIX.length);
  if (dot <= WEBCHAT_HANDOFF_TOKEN_PREFIX.length) return undefined;
  const body = token.slice(WEBCHAT_HANDOFF_TOKEN_PREFIX.length, dot);
  const signature = token.slice(dot + 1);
  if (body.length === 0 || signature.length === 0) return undefined;
  const expected = createHmac("sha256", key).update(body).digest("base64url");
  const given = Buffer.from(signature, "utf8");
  const wanted = Buffer.from(expected, "utf8");
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted))
    return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const { handle, memberId, nonce, iat, exp } = parsed as Record<
    string,
    unknown
  >;
  if (
    typeof handle !== "string" ||
    typeof memberId !== "string" ||
    typeof nonce !== "string" ||
    typeof iat !== "number" ||
    typeof exp !== "number"
  )
    return undefined;
  return { handle, memberId, nonce, iat, exp };
}
/**
 * OP #107132 ⓑ — 교환 1회성 원장(이 프로세스에서 이미 교환된 nonce). 재사용
 * 기억은 토큰 exp 까지면 충분하다(그 뒤는 서명 검증이 만료로 거부). 원장은
 * 같은 프로세스 발급분만 담고, 다른 프로세스(발급 ≠ 교환, 데모 체인)는
 * HMAC 서명 검증이 담당한다. 폐기(revokeDerivedForMember)·릴레이 연결
 * 끊김(onConnectionClosed)도 미교환 토큰을 여기 남겨 무효화한다.
 */
const spentWebChatHandoffNonces = new WeakMap<
  object,
  Map<string, { expiresAt: number }>
>();
const revokedWebChatHandoffNonces = new WeakMap<
  object,
  Map<string, { expiresAt: number }>
>();
function handoffNonceMap(
  byHost: WeakMap<object, Map<string, { expiresAt: number }>>,
  appHost: object,
): Map<string, { expiresAt: number }> {
  const map = byHost.get(appHost) ?? new Map();
  byHost.set(appHost, map);
  return map;
}
/** FU (#39056) — 발급 시점 원장 정리·상한(핸드오프 원장 · 파생 세션 원장 공용). */
function sweepWebChatLedgerEntries<V extends { readonly expiresAt: number }>(
  map: Map<string, V>,
  now: number,
): void {
  for (const [token, record] of map)
    if (record.expiresAt <= now) map.delete(token);
  while (map.size >= WEBCHAT_HANDOFF_LEDGER_MAX) {
    const oldest = map.keys().next();
    if (oldest.done) break;
    map.delete(oldest.value);
  }
}
/** HANDLE-BARE-HOST-WEBCCHAT-PROXY ⓒ1 (#39056) — 교환 검증 실패 사유(401 error 코드). */
export type WebChatHandoffConsumeFailure =
  | "webchat-handoff-unknown"
  // 출처: OP #107132 ⓑ — 위조 서명(서명 검증 실패) 401 사유.
  | "webchat-handoff-invalid-signature"
  | "webchat-handoff-handle-mismatch"
  | "webchat-handoff-pin-mismatch"
  | "webchat-handoff-expired"
  // Only for the kind signed with the member server's private key. Never «unknown» here: that word tells the relay of an old computer.
  | "webchat-handoff-malformed"
  | "webchat-handoff-unknown-key"
  | "webchat-handoff-not-yet"
  | "webchat-handoff-spent"
  | "webchat-handoff-not-kept";
/** HANDLE-BARE-HOST-WEBCCHAT-PROXY ⓒ1 (#39056) — consume 결과: 성공(원본 레코드) 또는 실패 사유. */
export type WebChatHandoffConsumeResult =
  | {
      ok: true;
      record: { memberId: string; handle: string };
    }
  | { ok: false; reason: WebChatHandoffConsumeFailure };

/** The ticket of login.elanous.ai: signed by the member server, for this handle and the member this computer belongs to, taken once. */
function takeSignedWebChatTicket(
  token: string,
  handle: string,
  owner: string | undefined,
  now: number,
  signed: { readonly usedDir?: string; readonly keys?: WebChatTicketKeys },
): WebChatHandoffConsumeResult {
  const checked = checkWebChatTicket(token, now, signed.keys);
  if (!checked.ok) return { ok: false, reason: checked.reason === "signature" ? "webchat-handoff-invalid-signature" : `webchat-handoff-${checked.reason}` };
  const { ticket } = checked;
  if (ticket.handle !== handle) return { ok: false, reason: "webchat-handoff-handle-mismatch" };
  if (owner === undefined || ticket.memberId !== owner) return { ok: false, reason: "webchat-handoff-pin-mismatch" };
  const took = takeWebChatTicketOnce(signed.usedDir ?? join(elanousConfigDir(), "webchat-tickets-used"), ticket, now);
  return took === "taken" ? { ok: true, record: { memberId: ticket.memberId, handle } } : { ok: false, reason: `webchat-handoff-${took}` };
}

/**
 * WEBCHAT-SESSION-HANDOFF — 일회용 핸드오프 토큰 원장. 발급은 members-api 의
 * 진입 라우트(api 원점), 교환은 bare `<handle>.elanous.app` 원점이 하고 두
 * 원점은 appHost 키로 같은 원장을 공유한다.
 */
export function createWebChatHandoffLedger(
  appHost: object,
  // HANDLE-BARE-HOST-WEBCCHAT-PROXY ⓒ1 (#39056) — 만료 시험 가속용 주입 clock.
  clock: () => number = Date.now,
  signed: { readonly usedDir?: string; readonly keys?: WebChatTicketKeys } = {},
) {
  const handoffs =
    membersApiWebChatHandoffs.get(appHost) ??
    new Map<
      string,
      { memberId: string; handle: string; nonce: string; expiresAt: number }
    >();
  membersApiWebChatHandoffs.set(appHost, handoffs);
  // OP #107132 ⓑ — 교환 쪽의 1회성·폐기 원장(appHost 키로 프로세스별).
  const spentNonces = handoffNonceMap(spentWebChatHandoffNonces, appHost);
  const revokedNonces = handoffNonceMap(revokedWebChatHandoffNonces, appHost);
  // HANDLE-BARE-HOST-WEBCCHAT-PROXY ⓒ1 (#39056) — 파생 웹채팅 세션(wcs_) 원장.
  const derivedSessions = derivedByHost.get(appHost) ?? new Map();
  derivedByHost.set(appHost, derivedSessions);
  return {
    /**
     * 발급(OP #107132 ⓑ): (memberId, handle)에 결속된 HMAC 서명 토큰, 60초
     * TTL(출처: OP #107132 — exp ≤ 60초 상한). 비밀이 없으면 undefined(→ 진입
     * 라우트 503 · fail-closed). 핀 소유 대조는 교환 쪽에서만 한다(핀이 발급
     * 순간보다 교환 순간에 살아 있어야 의미 있다). 발급 시마다 만료 레코드를
     * 정리하고 상한을 적용한다(FU).
     */
    issue: (
      memberId: string,
      handle: string,
      now: number = clock(),
    ): string | undefined => {
      const key = readWebChatHandoffHmacKey();
      if (!key) return undefined;
      sweepWebChatLedgerEntries(handoffs, now);
      sweepWebChatLedgerEntries(spentNonces, now);
      sweepWebChatLedgerEntries(revokedNonces, now);
      const nonce = crypto.randomUUID();
      const token = signWebChatHandoffToken(
        { handle, memberId, nonce, iat: now, exp: now + WEBCHAT_HANDOFF_TTL_MS },
        key,
      );
      handoffs.set(token, {
        memberId,
        handle,
        nonce,
        expiresAt: now + WEBCHAT_HANDOFF_TTL_MS,
      });
      return token;
    },
    /**
     * 교환(OP #107132 ⓑ · HANDLE-BARE-HOST-WEBCCHAT-PROXY ⓒ1 #39056 순서
     * 보존): 서명 → 만료 → handle 일치 → 교환 프로세스 로컬 핀 원장 대조 →
     * nonce 1회 기록(spent/revoked 재사용 거부, 토큰 exp 까지 기억). 비밀이
     * 없으면 unknown 실패(→ 401 · fail-closed). 거부 사유를 401 로 돌려준다.
     */
    consume: (
      token: string,
      handle: string,
      pinOwner: string | undefined,
      now: number = clock(),
    ): WebChatHandoffConsumeResult => {
      if (token.startsWith(WEBCHAT_TICKET_START)) return takeSignedWebChatTicket(token, handle, pinOwner, now, signed);
      const key = readWebChatHandoffHmacKey();
      if (!key) return { ok: false, reason: "webchat-handoff-unknown" };
      const payload = verifyWebChatHandoffTokenSignature(token, key);
      if (!payload)
        return { ok: false, reason: "webchat-handoff-invalid-signature" };
      if (payload.exp <= now)
        return { ok: false, reason: "webchat-handoff-expired" };
      if (payload.handle !== handle)
        return { ok: false, reason: "webchat-handoff-handle-mismatch" };
      if (pinOwner === undefined || payload.memberId !== pinOwner)
        return { ok: false, reason: "webchat-handoff-pin-mismatch" };
      const spent = spentNonces;
      const revoked = revokedNonces;
      sweepWebChatLedgerEntries(spent, now);
      sweepWebChatLedgerEntries(revoked, now);
      if (spent.has(payload.nonce) || revoked.has(payload.nonce))
        return { ok: false, reason: "webchat-handoff-unknown" };
      spent.set(payload.nonce, { expiresAt: payload.exp });
      handoffs.delete(token);
      return { ok: true, record: { memberId: payload.memberId, handle: payload.handle } };
    },
    /**
     * HANDLE-BARE-HOST-WEBCCHAT-PROXY ⓒ1 (#39056) — 교환 성공 후 파생 wcs_
     * 세션 토큰 발급. 원본 세션 토큰은 파생 레코드에도 쿠키에도 절대 심히지
     * 않는다.
     */
    issueDerivedSession: (
      memberId: string,
      handle: string,
      now: number = clock(),
    ) => {
      sweepWebChatLedgerEntries(derivedSessions, now);
      const token = `wcs_${crypto.randomUUID()}`;
      derivedSessions.set(token, {
        memberId,
        handle,
        expiresAt: now + WEBCHAT_DERIVED_SESSION_IDLE_MS,
        absoluteExpiresAt: now + WEBCHAT_DERIVED_SESSION_MAX_MS,
      });
      return token;
    },
    /**
     * HANDLE-BARE-HOST-WEBCCHAT-PROXY ⓒ1 (#39056) — 비파괴 파생 세션 조회(만료
     * · 타 핸들이면 undefined).
     */
    derivedSession: (
      token: string,
      handle: string,
      now: number = clock(),
    ) => {
      const record = derivedSessions.get(token);
      if (!record || record.handle !== handle || record.expiresAt <= now)
        return undefined;
      // JUD #104249 ⓑ — a live session used now slides its idle window (capped).
      const extended = {
        ...record,
        expiresAt: Math.min(now + WEBCHAT_DERIVED_SESSION_IDLE_MS, record.absoluteExpiresAt),
      };
      derivedSessions.set(token, extended);
      return extended;
    },
    /**
     * HANDLE-BARE-HOST-WEBCCHAT-PROXY ⓒ1 (#39056) — 회원의 파생 웹채팅 세션
     * 전부 폐기(원본 세션 폐기 → 파생 세션 폐기 체인).
     */
    revokeDerivedForMember: (memberId: string) => {
      for (const [token, record] of derivedSessions)
        if (record.memberId === memberId) derivedSessions.delete(token);
      // JUD terra ⓒ — an un-exchanged handoff token of that member dies with it too.
      // OP #107132 ⓑ — 삭제분은 revoked nonce 맵으로 이동해 무효화를 유지한다.
      for (const [token, record] of handoffs)
        if (record.memberId === memberId) {
          handoffs.delete(token);
          revokedNonces.set(record.nonce, { expiresAt: record.expiresAt });
        }
    },
    /** FU (#39056) — 원장 관측 시임: 만료 정리·상한 시험이 크기를 단언한다. */
    stats: () => ({
      handoffs: handoffs.size,
      derivedSessions: derivedSessions.size,
    }),
    /**
     * 릴레이 연결이 끊기면 핀이 사라지므로 미교환 토큰도 무효화한다. OP #107132
     * ⓑ — 삭제분은 revoked nonce 맵으로 이동해 무효화를 유지한다(토큰 exp 까지).
     */
    onConnectionClosed: () => {
      for (const [, record] of handoffs)
        revokedNonces.set(record.nonce, { expiresAt: record.expiresAt });
      handoffs.clear();
      derivedSessions.clear();
    },
  };
}

export type WebChatHandoffLedger = ReturnType<typeof createWebChatHandoffLedger>;

/**
 * HANDLE-BARE-HOST-WEBCCHAT-PROXY ⓐ (#39003) — public app domain mirror of
 * app-host's private PUBLIC_APP_DOMAIN copy.
 */
const BARE_WEBCHAT_PUBLIC_APP_DOMAIN = "elanous.app";
/** Webchat PWA entry — the only /app subtree a bare origin may serve. */
const BARE_WEBCHAT_ENTRY_PREFIX = "/app/chat";
/**
 * HANDLE-BARE-HOST-WEBCCHAT-PROXY ⓒ1 (#39056) — 파생 웹채팅 세션 쿠키. Path
 * 한정 쿠키는 RFC 상 __Host- 를 쓸 수 없다(__Host- 는 Path=/ 전용) → __Secure-.
 */
const WEBCHAT_SESSION_COOKIE_NAME = "__Secure-elanous_webchat_session";
/** HANDLE-BARE-HOST-WEBCCHAT-PROXY ⓒ1 (#39056) — 파생 세션 쿠키가 사는 경로(착지 + 채팅 쌍 2경로). */
const WEBCHAT_SESSION_COOKIE_PATHS = [
  BARE_WEBCHAT_ENTRY_PREFIX,
  "/v1/prompt/stream",
  "/v1/chat/events",
  // WEBCHAT-SESSION-HISTORY-PERSIST — 회원 대화 목록·내용 읽기(GET 2경로 · 회원 스코프).
  "/v1/sessions/store",
] as const;

/**
 * WEBCHAT-SESSION-HANDOFF JUD #104249 ⓒ (CSRF) — a SameSite=Lax cookie still rides a
 * cross-origin POST from a sibling *.elanous.app host (another member's handle, any public
 * app's JS), and a text/plain «simple» request skips the CORS preflight. So a chat-pair
 * request carrying the wcs_ cookie — whatever its Authorization header says (JUD FU: a
 * non-emt_ «Bearer junk» is no member credential at the relay and opens nothing in decideAuth,
 * so it must not switch this check off while the cookie still authenticates) — must come from this
 * handle's own origin: POST needs Origin — or, without it, Referer — exactly
 * https://<handle>.elanous.app (else 403) and a JSON body (else 415, which forces a
 * preflight); GET /v1/chat/events is refused (403) when it names another Origin.
 * Returns the refusal, or undefined when the request may go on to auth.
 */
export function webChatCookieRequestRefusal(request: Request, handle: string): Response | undefined {
  if (!(request.headers.get("cookie") ?? "").includes(`${WEBCHAT_SESSION_COOKIE_NAME}=`)) return undefined;
  const host = `${handle}.${BARE_WEBCHAT_PUBLIC_APP_DOMAIN}`;
  // The relay rewrites a same-origin Origin (https://<host>) to http://<internal host>, which
  // for the bare chat routes IS <host> (relay-server «requestOrigin» rewrite); a foreign Origin
  // passes through untouched. So exactly these two values mean «this handle's own page».
  const ownOrigin = (value: string | null | undefined): boolean =>
    value === `https://${host}` || value === `http://${host}`;
  const origin = request.headers.get("origin");
  let referrerOrigin: string | undefined;
  try {
    const referer = request.headers.get("referer");
    referrerOrigin = referer ? new URL(referer).origin : undefined;
  } catch {
    referrerOrigin = undefined;
  }
  if (request.method === "POST" || request.method === "PATCH" || request.method === "DELETE") {
    if (!ownOrigin(origin ?? referrerOrigin))
      return jsonResponse({ error: "webchat-origin-mismatch" }, 403);
    if (request.method !== "DELETE") {
      const type = (request.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
      if (type !== "application/json")
        return jsonResponse({ error: "webchat-json-required" }, 415);
    }
    return undefined;
  }
  if (origin !== null && !ownOrigin(origin))
    return jsonResponse({ error: "webchat-origin-mismatch" }, 403);
  return undefined;
}

/**
 * WEBCHAT-SESSION-HANDOFF (JUD must ⓑ) — the member a request's derived wcs_ web-chat
 * session cookie stands for on `handle`, or undefined. The ledger checks the handle, the
 * expiry and revocation; a missing, malformed, foreign-handle, expired or revoked cookie
 * resolves to nothing, so decideAuth's web-chat branch stays shut (→ 401).
 */
export function webChatSessionMember(
  request: Request,
  handle: string,
  ledger: WebChatHandoffLedger | undefined,
): string | undefined {
  if (!ledger) return undefined;
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0 || part.slice(0, eq).trim() !== WEBCHAT_SESSION_COOKIE_NAME) continue;
    let token: string;
    try {
      token = decodeURIComponent(part.slice(eq + 1).trim());
    } catch {
      continue;
    }
    if (!token.startsWith("wcs_")) continue;
    const member = ledger.derivedSession(token, handle)?.memberId;
    if (member) return member;
  }
  return undefined;
}

/**
 * HANDLE-BARE-HOST-WEBCCHAT-PROXY ⓒ1 (#39056) 백스톱 — allowlist 밖 경로의 응답에
 * 파생 웹채팅 세션 쿠키(3-Path) 삭제와 레거시 __Host-elanous_member_session
 * (Path=/) 중화 Set-Cookie 를 덧붙인다. 쿠키는 착지 + 채팅 쌍 2경로에서만
 * 살아 있어야 한다.
 */
function withWebChatCookieSweep(response: Response, clearDerived = true): Response {
  const headers = new Headers(response.headers);
  for (const cookiePath of clearDerived ? WEBCHAT_SESSION_COOKIE_PATHS : []) {
    headers.append(
      "set-cookie",
      // JUD terra — a __Secure-/__Host- cookie is only cleared by a Secure Set-Cookie.
      `${WEBCHAT_SESSION_COOKIE_NAME}=; Path=${cookiePath}; Max-Age=0; Secure`,
    );
  }
  headers.append(
    "set-cookie",
    "__Host-elanous_member_session=; Path=/; Max-Age=0; Secure",
  );
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export function bareWebChatOriginHandle(hostname: string): string | undefined {
  if (!hostname.endsWith(`.${BARE_WEBCHAT_PUBLIC_APP_DOMAIN}`)) return undefined;
  const label = hostname.slice(
    0,
    hostname.length - (BARE_WEBCHAT_PUBLIC_APP_DOMAIN.length + 1),
  );
  // App public origins are `<app>--<user>` labels; a bare member origin is one
  // plain label. Anything else defers to appHost.handle.
  if (!label || label.includes(".") || label.includes("--")) return undefined;
  return label;
}

/**
 * HANDLE-BARE-HOST-WEBCCHAT-PROXY ⓐ (#39003 JUD must ⓐ) — explicit allowlist
 * for the relay host connector on a pinned member's bare
 * `<handle>.elanous.app` origin. A pinned bare origin serves the webchat PWA
 * only: `/` and `/app/chat` redirect to the chat entry and `/app/chat/*` goes
 * through the real static-app dispatch. Every other path — the entire `/v1/*`
 * surface included — is a literal 404, so the public relay can never reach the
 * member Nexus API from a bare origin (JUD must ⓒ warning). Returns undefined
 * for non-bare origins (app `--` hosts, loopback) so those keep flowing to
 * `appHost.handle`.
 */
/**
 * MK #109711 — 서버가 PWA 에 «여긴 bare 웹채팅 원점(WS /v1/acp 터널 없음)» 을
 * 확정 전달한다: HTML 문서의 <head> 에 meta 한 줄을 심는다. PWA 는 이 태그가
 * 있을 때만 ACP WebSocket 대신 SSE 경로를 쓴다. 비-HTML(자산)은 그대로.
 */
export const BARE_WEBCHAT_META_TAG =
  '<meta name="elanous-bare-webchat" content="1">';
export async function markBareWebChatDocument(
  response: Response,
): Promise<Response> {
  const type = response.headers.get("content-type") ?? "";
  if (!response.ok || !type.toLowerCase().includes("text/html"))
    return response;
  const html = await response.text();
  const marked = html.replace(
    /<head(\s[^>]*)?>/i,
    (m) => `${m}${BARE_WEBCHAT_META_TAG}${bareCapabilitiesMetaTag()}`,
  );
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  headers.delete("etag");
  return new Response(marked, { status: response.status, headers });
}

export function routeBareWebChatHostRequest(
  request: Request,
  opts: {
    pinnedHandles: ReadonlySet<string>;
    /** HANDLE-BARE-HOST-WEBCCHAT-PROXY ⓐ (#39024 must ⓐ) — 핸들→핀 소유자
     * memberId 원장. 채팅 쌍 emt_ 승인이 토큰 memberId 와 이 값을 대조한다. */
    pinOwners?: ReadonlyMap<string, string>;
    staticDir?: string;
    // 출처: #39024 — allowlist 밖 경로(회원 채팅 API: /api/* 등)는 relay
    // routeRequest(checkAuth 포함)로 전달되고, 없으면 예전 그대로 404.
    forwardApi?: (request: Request) => Promise<Response>;
    /** WEBCHAT-SESSION-HANDOFF — 발급된 일회용 토큰의 교환 원장. */
    webChatHandoff?: WebChatHandoffLedger;
    relayTrafficState?: () => { state: "ok" | "near" | "slow"; endsAt: string } | undefined;
  },
): Response | Promise<Response> | undefined {
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return undefined;
  }
  const handle = bareWebChatOriginHandle(url.hostname);
  if (handle === undefined) return undefined;
  // JUD must ⓑ: an unpinned handle exposes nothing — the pre-fix 404 stands.
  if (!opts.pinnedHandles.has(handle))
    return jsonResponse({ error: "handle-not-pinned" }, 404);
  const pathname = url.pathname;
  if (pathname === "/app/chat/relay-status" && request.method === "GET") {
    const refused = webChatCookieRequestRefusal(request, handle);
    if (refused) return refused;
    const memberId = webChatSessionMember(request, handle, opts.webChatHandoff);
    if (!memberId || memberId !== opts.pinOwners?.get(handle)) return jsonResponse({ error: "webchat-session-invalid" }, 401);
    return Response.json(opts.relayTrafficState?.() ?? { state: "ok" }, { headers: { "cache-control": "no-store" } });
  }
  // Bare relay requests bypass routeRequest and its browser shell guard.
  if (pathname === "/" || pathname === BARE_WEBCHAT_ENTRY_PREFIX ||
      pathname.startsWith(`${BARE_WEBCHAT_ENTRY_PREFIX}/`)) {
    const refusedFrame = refuseForeignAppFrame(request);
    if (refusedFrame) return refusedFrame;
  }
  // Explicit allowlist — no fallthrough to other /app paths, /v1, or
  // /_app-storage. Anything unmatched is 404.
  // HANDLE-BARE-HOST-WEBCCHAT-PROXY ⓒ1 (#39056): 루트("/")는 비-웹채팅 경로다 —
  // 착지로 보내되 파생 웹채팅 세션 쿠키와 레거시 원본 쿠키를 지운다(백스톱).
  if (pathname === "/")
    return protectBrowserShellResponse(request, withWebChatCookieSweep(
      new Response(null, {
        status: 303,
        headers: { Location: `${BARE_WEBCHAT_ENTRY_PREFIX}/` },
      }),
    ));
  if (pathname === BARE_WEBCHAT_ENTRY_PREFIX)
    return protectBrowserShellResponse(request, new Response(null, {
      status: 303,
      headers: { Location: `${BARE_WEBCHAT_ENTRY_PREFIX}/` },
    }));
  // WEBCHAT-SESSION-HANDOFF: 회원 세션 쿠키는 api 원점에만 있으므로, 진입
  // 라우트가 발급한 일회용 토큰(60초 TTL · 회원 결속)을 여기서 교환한다.
  // HANDLE-BARE-HOST-WEBCCHAT-PROXY ⓒ1 (#39056): 교환 검증을 통과해야만 성공
  // 이고, 실패 사유를 401 로 돌려준다. 성공해도 원본 세션 토큰은 절대 심지
  // 않는다 — 파생 wcs_ 토큰을 착지 + 채팅 쌍 2경로에만 살게 한다.
  if (
    pathname === `${BARE_WEBCHAT_ENTRY_PREFIX}/handoff` &&
    request.method === "GET"
  ) {
    const token = url.searchParams.get("handoff-token") ?? "";
    const handoffLedger = opts.webChatHandoff;
    const consumed = handoffLedger?.consume(
      token,
      handle,
      opts.pinOwners?.get(handle),
    );
    if (!handoffLedger || !consumed?.ok)
      return jsonResponse(
        {
          error:
            consumed && !consumed.ok
              ? consumed.reason
              : "webchat-handoff-unknown",
        },
        401,
      );
    const derivedToken = handoffLedger.issueDerivedSession(
      consumed.record.memberId,
      handle,
    );
    const headers = new Headers({
      Location: `${BARE_WEBCHAT_ENTRY_PREFIX}/`,
    });
    for (const cookiePath of WEBCHAT_SESSION_COOKIE_PATHS) {
      headers.append(
        "set-cookie",
        // Path 한정 쿠키라 __Host- 접두는 RFC 상 불가(__Host- 는 Path=/
        // 전용) → __Secure- + Secure 로 호스트 전용을 유지한다. 값은 파생
        // wcs_ 토큰 — 원본 세션 토큰은 절대 여기에 없다.
        `${WEBCHAT_SESSION_COOKIE_NAME}=${encodeURIComponent(derivedToken)}; Path=${cookiePath}; Secure; HttpOnly; SameSite=Lax`,
      );
    }
    return protectBrowserShellResponse(request, new Response(null, { status: 303, headers }));
  }
  // MK #109530: 해시 정적 산출물 — wcs_ 쿠키 게이트 없이 staticDir 아래 파일만 서빙.
  // 같은 판정(GET/HEAD · 탈출 거부)을 릴레이와 공유한다. 핀 확인은 위에서 끝났다.
  if (isBareStaticAssetRequest(request.method, pathname)) {
    if (!opts.staticDir)
      return jsonResponse({ error: "static-not-wired" }, 404);
    return sendStatic(request, handleBareStaticAsset(url, { staticDir: opts.staticDir }, request.method));
  }
  if (pathname.startsWith(`${BARE_WEBCHAT_ENTRY_PREFIX}/`)) {
    // 출처: OP #108575 — 착지 문서 갈래(/app/chat/ · 그 하위 자산)도 채팅 쌍
    // 2경로와 같은 wcs_ 파생 세션 장치를 지난다. 쿠키가 실려 있으면
    // fail-closed: CSRF Origin 거부는 채팅 쌍과 동일(403), 서명·만료·남의
    // handle 결속·폐기 어느 하나라도 어긋나면 401(리터럴 시험으로 증명).
    // 쿠키가 아예 없는 요청은 이 장치의 대상이 아니다 — 릴레이 회원 게이트가
    // 앱 0 + memberRequired 조합의 무쿠키 문서 GET 을 401 로 이미 막고
    // (OP #108575 ①), 공개 앱의 무명 문서 읽기는 기존 동작을 유지한다(③
    // 다른 경로 확장 0).
    if (
      (request.headers.get("cookie") ?? "").includes(
        `${WEBCHAT_SESSION_COOKIE_NAME}=`,
      )
    ) {
      const refused = webChatCookieRequestRefusal(request, handle);
      if (refused) return refused;
      const webChatMember = webChatSessionMember(
        request,
        handle,
        opts.webChatHandoff,
      );
      if (!webChatMember)
        return jsonResponse({ error: "webchat-session-invalid" }, 401);
    }
    if (!opts.staticDir)
      return jsonResponse({ error: "static-not-wired" }, 404);
    return markBareWebChatDocument(handleStaticAppRequest(url, { staticDir: opts.staticDir }))
      .then(markBrowserAppShell)
      .then((response) => sendStatic(request, response))
      .then((response) => protectBrowserShellResponse(request, response));
  }
  // HANDLE-BARE-HOST-WEBCCHAT-PROXY ⓐ (#39024 must ⓐ) — 릴레이 신뢰채널 배선:
  // 회원 채팅 쌍 2경로만, 그 핸들의 핀 소유자가 원장에 기록되어 있을 때만
  // 신뢰채널 표시를 남긴다(meta-api decideAuth 의 emt_ 갈래가 이 표시와
  // 소유자 일치를 함께 검사한다). 표시는 이 배선 안에서만 새겨지므로 공개
  // 인터넷 요청은 결코 표시될 수 없고, 미표시 요청은 기존 401 로 폐쇄된다.
  // HANDLE-BARE-HOST-WEBCCHAT-PROXY ⓒ1 (#39056) 백스톱: 채팅 쌍 2경로만 통과시킨다.
  // 그 외 경로(404 폴스루 포함)의 응답에는 파생 웹채팅 세션 쿠키 3-Path 삭제와
  // 레거시 __Host-elanous_member_session(Path=/) 중화를 덧붙여 쿠키가 allowlist
  // 밖 경로로 새는 일을 원천 봉쇄한다.
  // WEBCHAT-SESSION-HISTORY-PERSIST — 회원 대화 목록·내용 읽기 2경로도 같은 표시·CSRF
  // 검사를 지난다. checkAuth 는 넓히지 않는다 — sessions-store 가 회원 스코프로만 연다.
  const chatRouteAllowed =
    relayHostChatRouteAllowed(request) ||
    relayHostSessionReadRouteAllowed(request) ||
    relayHostSessionWriteRouteAllowed(request);
  if (chatRouteAllowed) {
    const refused = webChatCookieRequestRefusal(request, handle);
    if (refused) return refused;
  }
  const pinOwner = chatRouteAllowed
    ? opts.pinOwners?.get(handle)
    : undefined;
  if (pinOwner)
    registerRelayHostChannelRequest(
      request,
      pinOwner,
      webChatSessionMember(request, handle, opts.webChatHandoff),
    );
  if (chatRouteAllowed) {
    if (opts.forwardApi) return opts.forwardApi(request);
    return jsonResponse({ error: "not-found" }, 404);
  }
  // The PWA fetches background resources before its first turn. A same-origin
  // read outside the cookie paths must not expire the session on those paths.
  // Retain the sweep for navigations, untrusted callers and unexpected cookies.
  const site = request.headers.get("sec-fetch-site");
  const destination = request.headers.get("sec-fetch-dest");
  // Some transports omit Fetch Metadata. Only the exact chat page is a fallback.
  const fromChat = !site && !destination &&
    request.headers.get("referer") === `https://${url.hostname}/app/chat/`;
  const backgroundRead =
    (request.method === "GET" || request.method === "HEAD") &&
    ((site === "same-origin" && !!destination && !["document", "iframe", "frame"].includes(destination)) || fromChat) &&
    !(request.headers.get("cookie") ?? "").includes(`${WEBCHAT_SESSION_COOKIE_NAME}=`);
  const sweep = (response: Response) => withWebChatCookieSweep(response, !backgroundRead);
  return opts.forwardApi
    ? opts.forwardApi(request).then(sweep)
    : sweep(jsonResponse({ error: "not-found" }, 404));
}

/** ROOMS-LEDGER-P0 — one Rooms API per daemon (lazy · 내부 문서 `ELANOUS-ROOMS` §4). */
let nexusRoomsSingleton: NexusRoomsApi | undefined;
/** For the Automation clock (nexus/index.ts): the Rooms of the running server, so that a due Automation of a room runs there. */
let roomsOfServer: (() => NexusRoomsApi) | undefined;
export const runningRooms = (): NexusRoomsApi | undefined => roomsOfServer?.();
function nexusRoomsApi(opts: { metaApi?: Parameters<typeof checkAuth>[1] }): NexusRoomsApi {
  if (nexusRoomsSingleton) return nexusRoomsSingleton;
  // Members server only (same switch as defaultMembersApi): signed-in members and their enterprise spaces.
  const memberStore = process.env.GOOGLE_OAUTH_REDIRECT_URI?.trim() ? openMemberServerStore() : undefined;
  nexusRoomsSingleton = createNexusRoomsApi({
    isOwner: (request) => (opts.metaApi ? checkAuth(request, opts.metaApi) : false),
    ...(memberStore
      ? {
          memberForSession: async (token: string) => {
            const member = await memberStore.memberForSession(token, new Date().toISOString());
            return member && await memberStore.activeForAuth(member.id) ? { id: member.id, name: member.name } : null;
          },
          memberActive: async (memberId: string) => await memberStore.activeForAuth(memberId),
          orgsForMember: async (memberId: string) => await memberStore.orgsForMember(memberId),
        }
      : {}),
  });
  return nexusRoomsSingleton;
}

function defaultMembersApi(
  appHost?: object,
  capabilityProviders?: GraphCapabilityRegistry,
): MembersApi | null {
  const key = capabilityProviders ?? NO_CAPABILITY_REGISTRY;
  let resolver = defaultMembersApiResolvers.get(key);
  if (!resolver) {
    resolver = createAppHostScopedResolver((candidate?: object) => {
      try {
        const nexusAppHost = candidate as NexusAppHost | undefined;
        if (!process.env.GOOGLE_OAUTH_REDIRECT_URI?.trim()) return null;
        const memberStore = openMemberServerStore();
        startMemberLeaving(memberStore);
        const deploymentAuthority = nexusAppHost
          ? (() => {
              const path = join(
                nexusRootDir(),
                "members",
                "deployment-authority.sqlite",
              );
              const approvalStore = openDeploymentApprovalStore(path);
              const grantStore = openDeploymentGrantStore(path);
              const resolveOwner = async (appSlug: string, token: string) => {
                if (!token.startsWith("aps_")) return null;
                const owner = await resolveVerifiedOwner(
                  nexusAppHost,
                  appSlug,
                  token,
                  memberStore,
                );
                const slot =
                  owner && await memberStore.appSlotForMember(owner.memberId);
                return owner &&
                  await memberStore.activeForAuth(owner.memberId) &&
                  slot?.appSlug === appSlug &&
                  owner.entitlements["relay.connect"] === true
                  ? { memberId: owner.memberId }
                  : null;
              };
              const activeBinding = async (binding: DeploymentGrantBinding) => {
                const slot = await memberStore.appSlotForMember(binding.memberId);
                const plan = await memberStore.memberPlanForMember(binding.memberId);
                return (
                  await memberStore.activeForAuth(binding.memberId) &&
                  slot?.appSlug === binding.appSlug &&
                  nexusAppHost.slugs.includes(binding.appSlug) &&
                  plan?.entitlements["relay.connect"] === true &&
                  await memberStore.isActiveMemberKeyId(
                    binding.memberId,
                    binding.relayKeyId,
                  )
                );
              };
              const resolveBrowserOwner = async (
                request: Request,
                appSlug: string,
              ) => {
                const cookie = request.headers.get("cookie") ?? "";
                const token = cookie
                  .split(";")
                  .map((part) => part.trim())
                  .find((part) =>
                    part.startsWith("__Host-elanous_member_session="),
                  )
                  ?.slice("__Host-elanous_member_session=".length);
                if (!token) return null;
                const member = await memberStore.memberForSession(
                  decodeURIComponent(token),
                );
                const slot = member && await memberStore.appSlotForMember(member.id);
                return member &&
                  await memberStore.activeForAuth(member.id) &&
                  slot?.appSlug === appSlug &&
                  nexusAppHost.slugs.includes(appSlug)
                  ? { memberId: member.id }
                  : null;
              };
              return {
                deploymentGrants: {
                  store: grantStore,
                  resolveOwner,
                  activeBinding,
                },
                deploymentApprovals: {
                  store: approvalStore,
                  officialOrigin: OFFICIAL_MEMBER_ORIGIN,
                  resolveOwner,
                  resolveBrowserOwner,
                  activeBinding,
                },
              };
            })()
          : undefined;
        return createConfiguredMembersApi({
          store: memberStore,
          // ENT-DAEMON-ENTERPRISE-DBPATH: the daemon's own member store lives at
          // defaultMembersSqlitePath(); pass it so the org bucket and market routes
          // (and /v1/space/home storage) are live. Injected test stores stay off.
          // Its tables sit beside the companies of that file; with the member database the companies live elsewhere, so those routes say they are not ready yet.
          companyFeaturesPaused: memberDatabaseIsSet(),
          enterpriseDbPath: memberDatabaseIsSet() ? undefined : defaultMembersSqlitePath(),
          ...(deploymentAuthority ?? {}),
          pinPublicHandle: candidate
            ? (handle, memberId) =>
                membersApiPublicHandlePins.get(candidate)?.(handle, memberId)
            : undefined,
          // HANDLE-BARE-HOST-WEBCCHAT-PROXY: a pinned handle means this host serves
          // that bare webchat origin, so the member home may link the chat address —
          // even with no appHost candidate, the pin ledger of the appHost this API
          // was built for keeps the gate live (OP #103381).
          webChatServing: membersApiWebChatServingGate(candidate, appHost),
          // WEBCHAT-SESSION-HANDOFF: 진입 라우트가 부르는 발급 시임 — 회원
          // 세션을 받아 일회용 토큰(60초)을 발급하고 bare 원점 교환 URL 을
          // 돌려준다. 미배선이면 진입 라우트가 503 로 닫는다.
          webChatHandoff: candidate
            ? {
                // WEBCHAT-SESSION-HANDOFF: 진입 라우트가 부르는 발급 시임 — 회원
                // 세션을 받아 일회용 토큰(60초)을 발급하고 bare 원점 교환 URL 을
                // 돌려준다. 미배선이면 진입 라우트가 503 로 닫는다.
                issue: ({ handle, memberId }) => {
                  // FU ⓑ (#39056) → OP #107132 ⓑ: 핀 소유 대조는 교환 쪽으로
                  // 옮겼다(교환 순간의 살아 있는 핀만 의미 있다). 발급은 서명
                  // 비밀 유무만으로 닫는다(없으면 503 · fail-closed).
                  const token = createWebChatHandoffLedger(
                    candidate,
                    Date.now,
                  ).issue(memberId, handle);
                  if (token === undefined) return undefined;
                  return `https://${handle}.${BARE_WEBCHAT_PUBLIC_APP_DOMAIN}${BARE_WEBCHAT_ENTRY_PREFIX}/handoff?handoff-token=${encodeURIComponent(token)}`;
                },
                // HANDLE-BARE-HOST-WEBCCHAT-PROXY ⓒ1 (#39056): 회원 세션 폐기 →
                // 파생 웹채팅 세션 폐기(원본 폐기 → 파생 폐기 체인).
                revokeDerivedForMember: (memberId) =>
                  createWebChatHandoffLedger(candidate).revokeDerivedForMember(
                    memberId,
                  ),
              }
            : undefined,
          ...(nexusAppHost
            ? {
                issueOwnerSession: (appId, memberId) => nexusAppHost.issueOwnerSession(appId, memberId),
                issueEmailOwnerSession: (appId, memberId) => nexusAppHost.issueOwnerSession(appId, memberId, 'email'),
                // MEMBER-CONNECT-NO-MOUNT: an unbuilt slot app is not mounted; connect then uses the member issuer.
                appMounted: (appSlug) => nexusAppHost.slugs.includes(appSlug),
                resolveVerifiedOwner: async (appSlug, credential, members) =>
                  await resolveVerifiedOwner(
                    nexusAppHost,
                    appSlug,
                    credential,
                    members,
                  ),
                resolveVerifiedMemberOwner: async (credential, members) =>
                  await resolveVerifiedAppMemberOwner(
                    nexusAppHost,
                    credential,
                    members,
                  ),
                publicAppUrl: (slot) => {
                  try {
                    const userSlug = resolvePublicAppUserId();
                    if (!userSlug || !nexusAppHost.slugs.includes(slot.appSlug))
                      return null;
                    return `${publicAppAddress({ appSlug: slot.appSlug, userSlug })}/`;
                  } catch {
                    return null;
                  }
                },
              }
            : {}),
          ...(capabilityProviders ? { capabilityProviders } : {}),
        });
      } catch (error) {
        // Said once, or a wrong setting looks like a server that has no members.
        debug.log('members.api', 'not-opened', { reason: error instanceof Error ? error.message : 'unknown' }, { level: 'error' });
        return null;
      }
    });
    defaultMembersApiResolvers.set(key, resolver);
  }
  return resolver(appHost);
}

export const NEXUS_HTTP_PORT_RANGE = 16; // try 31415..31430
/** Short timeout for the pre-bind localhost occupancy probe. */
export const NEXUS_PORT_PROBE_TIMEOUT_MS = 400;

export function probeNexusHttpPort(
  port: number,
  timeoutMs: number = NEXUS_PORT_PROBE_TIMEOUT_MS,
): NexusPortProbeVerdict {
  const timeout =
    Number.isFinite(timeoutMs) && timeoutMs > 0
      ? timeoutMs
      : NEXUS_PORT_PROBE_TIMEOUT_MS;
  return probeLoopbackHealth(port, timeout);
}

/** Subset of WsBridgeOpts that the caller supplies — hostname/port are
 *  filled in by the http-server itself once the bind succeeds. */
export type NexusWsBridgeInit = Omit<WsBridgeOpts, "hostname" | "port">;

export interface NexusHttpServerOpts {
  /** Outside market data seam for the read-only finance studio. */
  financeStudioProvider?: import('../../domains/finance-studio.js').FinanceProvider;
  financeStudioClock?: () => Date;
  /** Optional board screen ports and repository seam; absent ports are reported as unmeasured. */
  designBoards?: Partial<DesignBoardsRouteDeps>;
  peerWhois?: PeerWhois;
  hqQueryHandler?: (req: Request) => Promise<Response>;
  /** Nexus-owned worker registry snapshot; never supplied by a TUI request. */
  workerRegistrySnapshot?: () => WorkerRegistrySnapshot;
  fleetTelemetry?: () => import("../../domains/fleet-view.js").FleetTelemetry;
  capsuleDetailSource?: CapsuleDetailSource;
  /** SUBAGENT-WORKING-UX: canonical Worker Registry projection shared across header, els, TUI, and desktop/PWA. */
  subagentUx?: () => SubagentUxProjection | undefined;
  /** Test seam for HQ's read-only release ledger; production reads this Nexus instance's checklist. */
  checklistReader?: (version: string) => Checklist;
  /** Grant metadata supplied by the host; without it credential health remains unmeasured. */
  credentialHealthObserver?: import("../config/secrets/cred-health.js").CredentialHealthObserver;
  /** ABSORB-INGEST owner-scoped scraps API; production wiring supplies the NM-1 session resolver and existing extractors. */
  scraps?: Omit<ScrapsRouteOptions, "resolveOwner">;
  /** MEMBER-FILE-SHARE-LINK-WIRE: member-owned file share link issuance/revocation/reissue and generation-bound downloads. */
  memberFileShare?: Omit<MemberFileShareRouteOptions, "resolveOwner">;
  /** Optional fabric-plan ledger and decomposition seam; production uses the instance root and existing fabric decomposer. */
  fabricPlans?: FabricPlansRouteOpts;
  /** GRAPH-WIZARD 시험 주입(LLM·템플릿 뿌리). 운영은 비워 둔다. */
  graphWizard?: import("../../graph-wizard/generate.js").GraphWizardDeps;
  /** send-out action's outside-world seam; production defaults to HTTPS plus the vault. */
  actionOwnCall?: (approved: import('../../actions/own-calls.js').DirectOwnCall, current: import('../../actions/own-calls.js').DirectOwnCall) => Promise<import('../../actions/own-calls.js').OwnCallResult>;
  /** COEVO-CHAT-CARD-THREE-DOORS — recipe-ledger root for chat card doors (default: the instance rtcu folder). */
  outputCardRoot?: string;
  /** COREFIX-49345 — optional replay/recapture runner wired for POST /v1/rtcu/output-card/action. */
  outputCardActionDeps?: OutputCardActionDeps;
  /** Roots the remote folder picker may browse (default: the daemon user's home). Tests inject a temp root. */
  projectFolderRoots?: string[];
  /** Optional installer state root for isolated API consumers and tests. */
  pluginStateRoot?: string;
  /** Agent-mission line state root; the scoped POST remains independent of mission CRUD APIs. */
  missionLineRoot?: string;
  outputs?: OutputsDeps;
  /** Read-only grid measurement seam; omitted in production for live HQ and Pod pool reads. */
  grid?: GridDeps;
  /** Resource observation seam; production reads the same ORCH traffic decision. */
  loopResources?: Parameters<typeof handleLoopResourcesGet>[0];
  /** DRAFT-METRIC cached source seam; omitted in production for the process-wide TTL cache. */
  draftMetrics?: DraftMetricsSource;
  decisions?: Pick<DecisionsRouteDeps, "ledger">;
  /** LOOP-AGENT-VOICE-API: single Nexus voice/proposal route deps (isolated seam for tests & sims). */
  agentVoice?: Omit<AgentVoiceRouteDeps, "authorize">;
  opsBoard?: Pick<OpsBoardDeps, "openStore">;
  /** `GET /api/task-agent/board` 의 원장 경로 — 생략하면 인스턴스의 task-agent-actions.json. */
  taskAgentStatePath?: string;
  cardFollowup?: CardFollowupJobs;
  /** GRAPH-RUN-DETACHED stage 1a: start a graph run owned by this process, outside any turn (bearer only). */
  graphRuns?: Pick<GraphRunsRouteDeps, "host" | "root">;
  skillExec?: SkillExecJobs;
  execRequests?: ExecRequestRunner;
  runningSources?: readonly RunningWorkSource[];
  runningComputers?: RunningComputersOpts;
  /** DEVICE-CLIENT — the small devices at home; a test names its own network. Absent: this computer's own. */
  houseDevices?: HouseDevices;
  spaceGoals?: GoalTabStore;
  seatRequests?: SeatRequestsDeps;
  consultRequests?: ConsultRequestsDeps;
  state: NexusState;
  registry: TabRegistry;
  eventBus: NexusEventBus;
  /** Test seam for the read-only usage collector; production uses the cached handler. */
  usageHandler?: () => Promise<Response>;
  /** Open the door that Tailscale sharing leads to: a visitor there always needs the key (visitor-door.ts). */
  visitorDoor?: boolean;
  /** Isolated route tests only: permit loopback HTTP with a loopback Host. Never set in production. */
  allowInsecureResourceLedgerLoopbackForTests?: boolean;
  /** Test seam for the context-now ledgers; production reads the live ledgers. */
  contextNowDeps?: ContextNowDeps;
  /** Supervisor handle — required for the write API (PR ι). When omitted
   *  (skipSupervisor mode), mutation routes return 503. */
  supervisor?: Supervisor;
  /** Hot-applicable switch handler — invoked when PUT /v1/config/switches/:id
   *  changes a switch with `hotApplicable=true`. Default is a no-op so
   *  the toggle persists in UserConfig but no in-process effect is
   *  attempted (e.g., debug.enabled flip happens via supervisor or
   *  another module that inspects UserConfig directly). */
  hotApplyHandler?: (switchId: string, value: unknown) => void;
  /** Edit-in-PWA mint/consume context (PR β'). When omitted the routes
   *  return 503 — server still boots so existing /v1/config callers
   *  keep working. */
  editInPwa?: EditInPwaCtx;
  /** NEXUS N-1.5 PR c · ACP/voice WS bridge. When provided, NEXUS mounts
   *  `/v1/acp` and `/v1/voice/ws` on its own port (decision #18 v6 hard
   *  landing — daemon-public WS is freeze-deprecated). When omitted,
   *  both paths return 404 — boot wiring without ACP runtime stays
   *  HTTP-only. */
  wsBridge?: NexusWsBridgeInit;
  /** NEXUS N-1.5 PR d · voice / push / attachments meta-API. When
   *  omitted, every meta-API path returns 503 (handlers wired but no
   *  caller). PR i / PR j boot rewire flips this on. */
  metaApi?: MetaApiOpts;
  /** Headquarters-only YAML test playbook door. */
  testPlaybooks?: { runner?: PlaybookRunner; /** Is this a PC of the headquarters (default: does it belong to a federation)? */ federation?: boolean };
  /** Isolated simulation home for the desktop secret verifier. */
  desktopSecretHome?: string;
  /** Public member signup API is self-authenticated by OAuth state and member session. */
  membersApi?: MembersApi;
  /** Isolated Design board dependencies for route-level simulation. */
  designBoardsDeps?: Partial<import("./design-boards.js").DesignBoardsRouteDeps>;
  /** ENT-MARKET-SERVE: per-org signed marketplace index API (self-authenticated by member session + org membership). */
  orgMarketApi?: OrgMarketApi;
  /** Explicit TLS terminator proof for loopback HTTP forwarded by a trusted local edge. */
  trustedTlsEdge?: TrustedTlsEdge;
  /** Server-side fake upstream and ledger sink for route-level proxy simulations. */
  llmProxySimulation?: Pick<HqLlmProxyDeps, "run" | "record">;
  /** Main capability registry shared by member routes and graph-runner consumers. */
  capabilityProviders?: GraphCapabilityRegistry;
  /** Nexus state-directory event journal shared by `store.events@1` and member board routes. */
  boardEventStore?: MemberEventStore;
  /** Test-world LLM response seam; production uses the configured operating provider. */
  shareSummaryGenerator?: import("./share-summary-requests.js").ShareSummaryRequestOptions["generateSummary"];
  /** Plugin-owned handler for an explicitly approved member card. */
  boardApprovalDispatch?: BoardApiDeps["dispatchApproved"];
  /** Resolves the asynchronously booted configured MCP clients on each resource request. */
  getMcpClients?: () => McpClientsHandle | undefined;
  /** 대표 2026-09-10 — `POST /v1/nexus/admin/mcp-reload` 의 실행부.
   *  프로덕션 부팅만 넘긴다. 없으면 그 라우트는 503 으로 fail-closed 하고,
   *  「기능이 없다」가 아니라 「이 데몬이 그 배선 없이 떴다」를 말한다. */
  reloadMcpClients?: () => Promise<McpReloadOutcome>;
  /** OWN-TOOL-SERVERS — the person's own tool servers, changed from the settings page and the chat. */
  ownToolServers?: import("../../mcp/own-tool-servers.js").OwnToolServers;
  /** Trusted server-side widget-to-MCP-server binding; request bodies never select this server. */
  getMcpWidgetServerId?: (req: Request) => string | undefined;
  /** iPhone Showroom Phase 1 P1-4 (2026-05-14) — mission router DI
   *  seam. Production boot passes `globalMissionRouter()`; tests pass
   *  a fake. When omitted `POST /v1/llm/route/predict` returns 503. */
  missionRouter?: MissionRouter;
  /** Override starting port for tests. Defaults to 31415. */
  startPort?: number;
  /** Override range (max attempts). Defaults to 16. */
  portRange?: number;
  /** Hostname to bind. Defaults to '127.0.0.1' (loopback). */
  hostname?: string;
  /** 넥서스 기동 때 한 번 정한 셋업 상태. `/v1/health` 가 요청마다 다시 읽지 않고 이 값을 싣는다. */
  setup?: HealthSetupContext;
  /** Optional occupancy probe asked before each bind. Default is a short
   *  localhost GET of `/v1/health`. Occupied ports are skipped; probe
   *  failures and timeouts fail open as available. */
  portProbe?: NexusPortProbe;
  /** T5.A — directory served at /app/* (PWA static export). When omitted,
   *  /app/* returns 404 — boot wiring without the PWA build keeps working. */
  staticDir?: string;
  /** NEXUS-APP-HOST-S1 — app static exports are routed only on their dedicated
   *  `<slug>.app.localhost` hostname. Known app hosts never fall through to PWA/API routes. */
  appHost?: NexusAppHost;
  /** Durable lifecycle projection used by app tiles; missing rows remain null rather than inventing state. */
  /** App-version persistence override for isolated simulation worlds. Production opens the instance store per request. */
  appVersionStore?: () => AppVersionStore;
  /** Isolated Nexus state root for app-version snapshots (defaults to the live Nexus root). */
  appVersionPreviewRoot?: string;
  appLifecycleSnapshot?: (appSlug: string) => AppLifecycleSnapshot | null;
  /** All lifecycle records, including apps no longer mounted by the host. */
  appLifecycleSnapshots?: () => readonly AppLifecycleSnapshot[];
  /** Scheduled job service for hosted apps. */
  appJobScheduler?: import('../../app-card/acts/jobs.js').AppCardJobsService;
  /** The machine actually hosting these mounted apps, when the server can identify it. */
  appRuntimeLocation?: () => string | undefined;
  /** Simulation-only UI projection, isolated from the live lifecycle ledger. */
  appSimulationSnapshot?: (appSlug: string) => AppSimulationSnapshot;
  /** Ordered app-scoped route handlers. Backends register here so host dispatch stays centralized. */
  appRoutes?: readonly ((
    request: Request,
  ) => Response | undefined | Promise<Response | undefined>)[];
  /** Stable, non-identifying install-derived owner label used by the proposed simulation preview host. */
  appPreviewUserSlug?: string;
  /** Scheduled job runner and status reader for app-declared cron jobs. */
  appScheduledJobs?: import("../apps/app-scheduled-jobs.js").AppScheduledJobsService;
  /** DESKTOP-APPS-FIND-RUN — instance root of the desktop «Apps» catalogue (app-catalog/); default = the effective instance root. */
  appCatalogRoot?: string;
  /** Override page-place resolution for an isolated app host. */
  appPagePlace?: (slug: string) => import('../../app-places/place.js').PagePlace;
  /** DESKTOP-APPS-FIND-RUN PR2 — how a redeem reaches the sharer's relay (sims hand it the relay; default = fetch · this install). */
  appCatalogDeps?: import("../apps/app-catalog.js").AppCatalogRouteDeps;
  /** P-2D.2 — runtime mutable ref for the dev-proxy upstream.
   *  Replaced the static `devProxy: {upstream}` option so admin
   *  HTTP calls (`POST /v1/nexus/admin/pwa-dev-proxy`) can flip the
   *  state live without a nexus restart. When omitted, http-server
   *  creates its own ref starting at `null` (production behaviour
   *  unchanged — static export wins). When provided (tests, advanced
   *  callers), the host can read `.get()` to inspect or
   *  pre-populate the upstream. */
  devProxyRef?: DevProxyRuntimeRef;
  /** T4.A — server label / version surfaced via /v1/nexus/connect-info.
   *  Optional; falls back to a synthesized label. */
  connectInfo?: {
    nexusVersion: string;
    serverLabel?: string;
    /** Test seam — override the acp-token file path. */
    acpTokenPath?: string;
    /** Test seam — bypass file read entirely. */
    acpTokenOverride?: string | null;
  };
  /** Phase 0.5 (2026-05-08) intent-prediction service. When omitted,
   *  /v1/intent-prediction/* returns 404 — the rest of the server
   *  keeps booting. PR 6 wires this through runNexus when
   *  `skipIntentPrediction` is false. */
  intentPrediction?: IntentPredictionService;
  /** R-OCR.1 (2026-05-09) — POST /v1/notes/from-image dependencies.
   *  When omitted the endpoint returns 503 (registry-not-wired); when
   *  the registry is wired but `polish` is omitted, polishMode='enrich'
   *  silently degrades to 'minimal'. runNexus wires `registry` from
   *  `bootDefaultOcrProviders()`; the LLM polish callable is wired
   *  later (R-OCR.1.4) when the polish prompt + provider are picked. */
  notesFromImage?: NotesFromImageOpts;
  /** R-OCR follow-up (2026-05-09) — batch sibling. Same shape as
   *  `notesFromImage` (registry · polish · metrics) plus a per-batch
   *  cap. When omitted the endpoint returns 503. */
  notesFromImages?: NotesFromImagesOpts;
  /** R-OCR.3 (2026-05-09) — POST /v1/notes/save dependencies.
   *  When omitted the endpoint returns 503 (vault-not-wired).
   *  runNexus wires `vault` from `discoverObsidianVault()` so the
   *  PWA review-modal Confirm action persists into Obsidian (or the
   *  simulated `.elanous/research` fallback when no Obsidian is
   *  installed). Bundled with notesFromImage as the R-OCR.2/3
   *  dogfood unit. */
  notesSave?: NotesSaveOpts;
  /** MEETING-NOTES-TO-TASKS — POST/GET /v1/notes/meeting and action-item approval/rejection. */
  meetingNotes?: MeetingNotesOpts;
  /** PR Y2 (PLAN §5 popup synergy follow-up · 2026-05-17) — POST
   *  /v1/image/generate dependencies (vault + OpenAI key). When omitted
   *  the endpoint returns 503. Wired at runNexus boot — vault shared
   *  with notesSave, OPENAI_API_KEY env reader. */
  imageGenerate?: ImageGenerateOpts;
  /** R-OCR.4 (2026-05-09) — shared metric collector for the camera
   *  → notes pipeline. Same collector is also wired into
   *  `notesFromImage.metrics` and `notesSave.metrics` at runNexus
   *  boot so all three endpoints feed the same snapshot. When
   *  omitted, the GET endpoint serves an empty snapshot (graceful
   *  degradation for the PWA card) and the POST event endpoint
   *  returns 503. */
  notesMetrics?: NotesMetricsRouteOpts;
  /** W7 Z11.a-1 — device token register endpoint backing the
   *  OutboundRouter (`POST/DELETE/GET /v1/devices/tokens`). When omitted
   *  the endpoint returns 503; runNexus wires a singleton
   *  InMemoryDeviceTokenStore at boot. */
  outboundTokens?: OutboundTokenRouteOpts;
  /** W9 Z4 (#2428) — `GET /v1/runs/:runId/approval-showroom` deps.
   *  When omitted the endpoint returns 503; runNexus wires the lane
   *  callable + run resolver when the workflow-runtime daemon is
   *  available. */
  approvalShowroom?: ApprovalShowroomRouteOpts;
  /** W9 Z6 (#2429) — `POST /v1/workflows/:name/design` deps. When
   *  omitted the endpoint returns 503. */
  workflowDesign?: WorkflowDesignRouteOpts;
  /** W9c Z13-d (#2445) — `GET /v1/devices` + `POST /v1/templates/
   *  capability-preview` deps. Wires the device fleet source
   *  (`~/.elanous/devices.json` reader); when omitted both endpoints
   *  return 503. */
  devices?: DevicesRouteOpts;
  /** W9c Z13-a (#2447) — `POST /v1/next-fluent/preview` deps. Wires
   *  the lane callable + next-action source. When omitted returns 503. */
  nextFluent?: NextFluentRouteOpts;
  /** W9c Z13-c (#2448) — `POST /v1/morning-digest/showroom` deps.
   *  Wires the morning-showroom adapter (lane callable + persona
   *  binding). When omitted returns 503. */
  morningShowroom?: MorningShowroomRouteOpts;
  /** W9c Z13-c (#2448) — `POST /v1/idle-nudge/preview` deps. Wires
   *  the auto-relay listener (lane callable + history store + policy).
   *  When omitted returns 503. */
  idleNudge?: IdleNudgeRouteOpts;
  /** R5.0 (2026-05-09) — `/v1/sessions/active` snapshot for the PWA
   *  card deck. When omitted the endpoint returns 503; runNexus
   *  wires `history` from the same source `/v1/sessions` consumes. */
  sessionsActive?: SessionsActiveOpts;
  /** R5.4 (2026-05-09) — POST /v1/sessions/:id/decision opts.
   *  When omitted the endpoint still accepts requests but the
   *  event bus fan-out skips. Tests pass undefined; runNexus wires
   *  `eventBus` from the global bus so SSE subscribers can react. */
  sessionsDecision?: SessionsDecisionOpts;
  /** R6.2 (2026-05-09) — daily reflection (`/v1/reflection/today`
   *  and `/v1/reflection/:date`). When omitted the endpoints still
   *  serve a zero-counter snapshot so the PWA renders gracefully. */
  reflection?: ReflectionRouteOpts;
  /** R4 (2026-07-07) — finance dashboard read API
   *  (`/v1/dashboard/{summary|timeline|heatmap|digs}`). 캐시/SQLite
   *  read-only 라 opts 는 auth seam 만 — 생략 시에도 fail-soft 섹션. */
  dashboard?: DashboardRouteOpts;
  /** R3 v2 (2026-05-09) — fire-and-forget ACP loopback for the
   *  `/v1/notification-action` endpoint. When omitted the endpoint
   *  collapses to R3 v1 (records intent feedback only · agent does
   *  not run until the user opens the PWA). runNexus wires this from
   *  the same `runTurn` the ACP server uses; tests pass undefined. */
  notificationActionLoopback?: NotificationActionLoopback;
  /** Scheduler-retirement R2 (2026-05-11) — workflow-runtime daemon
   *  webhook bridge. When provided, NEXUS forwards any inbound
   *  `/v1/workflows/webhooks/<path>` request through the daemon's
   *  webhook router. When omitted the route returns 503 — daemon
   *  hosting is optional (CLI run-once flow doesn't need it). */
  workflowDaemon?: {
    dispatchWebhook: (req: {
      method: string;
      path: string;
      headers: Record<string, string | undefined>;
      body: string;
    }) => Promise<{
      status: number;
      body: string;
      headers?: Record<string, string>;
    } | null>;
    isSelfVerifiedGraphWebhookRoute?: (method: string, path: string) => boolean;
    /** Surface-unification v2 — chat trigger dispatch. POST under
     *  `/v1/workflows/chat<path>` reaches the daemon's chat router,
     *  which matches by `chatTrigger.path` and runs the workflow.
     *  v2.1 — `stream` field set when the trigger opts into streaming;
     *  the caller serves text/event-stream instead of application/json. */
    dispatchChat?: (req: {
      path: string;
      authorization?: string;
      body: { message?: string; sessionId?: string };
    }) => Promise<{
      status: number;
      body: Record<string, unknown>;
      stream?: AsyncIterable<{ event: string; data: string }>;
    } | null>;
    /** 넥서스 밖 텔레그램 폴러(`elanous telegram run`)가 받은 업데이트를 워크플로 트리거로 넘긴다
     *  — `POST /v1/workflows/telegram-dispatch` (bearer 필수). 폴러가 core 밖으로 나가도 트리거가 산다. */
    dispatchTelegram?: (event: TelegramEvent) => Promise<
      Array<{
        workflowName: string;
        nodeId: string;
        ok: boolean;
        error?: string;
      }>
    >;
    /** V2.2-2 (2026-05-12) — hosted chat config lookup. The PWA
     *  hosted chat page calls `GET /v1/workflows/<name>/chat-config`
     *  on load to discover the chat trigger's POST path + streaming
     *  flag + auth posture. Tokens stay server-side; the PWA reads
     *  the bearer from its `?token=` URL param. */
    chatConfig?: (workflowName: string) => {
      workflowName: string;
      nodeId: string;
      path: string;
      streaming: boolean;
      sessionMode: "stateless" | "per-session";
      hostedUi: { enabled: boolean; requiresBearer: boolean };
    } | null;
  };
  /** PLUGIN-READINESS-STATUS: optional root/signals override for GET /v1/plugins/readiness[/:name]. */
  pluginReadiness?: PluginReadinessRouteOptions;
}

export interface NexusHttpServer {
  port: number;
  hostname: string;
  url: string;
  registerPublicApp?(
    input: Omit<AutoPublicAppRegistration, "serverId">,
  ): Promise<void>;
  unregisterPublicApp?(
    input: Pick<
      AutoPublicAppRegistration,
      "user" | "app" | "deploymentId" | "grantId"
    >,
  ): Promise<void>;
  pinPublicHandle?(user: string, memberId: string): Promise<void>;
  stop(): void;
}

/** Boot the HTTP API + (optionally) ACP/voice WS bridge. Returns the
 *  resolved port + a stop() thunk. Throws when the entire port range
 *  is exhausted. */
export function startNexusHttpServer(
  opts: NexusHttpServerOpts,
): NexusHttpServer {
  // Resolve each member-owned app label from its private canonical slot binding.
  // Unbound legacy apps retain the configured host label; retired labels fail at appHost.
  opts.appHost?.setPublicUserSlugResolver?.(async (appSlug) =>
    await (
      opts.membersApi ??
      defaultMembersApi(opts.appHost, opts.capabilityProviders)
    )?.publicUserSlugForApp?.(appSlug),
  );
  const startPort = opts.startPort ?? DEFAULT_NEXUS_HTTP_PORT;
  const range = opts.portRange ?? NEXUS_HTTP_PORT_RANGE;
  const hostname = opts.hostname ?? "127.0.0.1";
  const portProbe = opts.portProbe ?? probeNexusHttpPort;
  const relayConfig = resolveNexusRelayConfig(getUserConfig());
  // Reject explicit malformed member mode before binding a listener, even if
  // the app host is currently absent and would otherwise disable the relay.
  if (
    relayConfig.enabled &&
    Boolean(relayConfig.memberNexusUrl) !== Boolean(relayConfig.memberKeyFile)
  )
    throw new Error(
      "relay member Nexus URL and key file must be valid and configured together",
    );
  if (relayConfig.enabled && relayConfig.memberNexusUrl)
    createRelayMemberTokenProvider({
      nexusUrl: relayConfig.memberNexusUrl,
      readMemberKey: () => "",
    });
  const relayConfigured =
    relayConfig.enabled && !!opts.appHost && !!relayConfig.url;
  const memberKeyPath =
    relayConfigured && relayConfig.memberKeyFile
      ? isAbsolute(relayConfig.memberKeyFile)
        ? relayConfig.memberKeyFile
        : resolve(elanousConfigDir(), relayConfig.memberKeyFile)
      : undefined;
  const getMemberToken =
    relayConfigured && relayConfig.memberNexusUrl && memberKeyPath
      ? createRelayMemberTokenProvider({
          nexusUrl: relayConfig.memberNexusUrl,
          readMemberKey: () => readRelayMemberKeyFile(memberKeyPath),
        })
      : undefined;
  // (출처: #39104) 회원 서버 역할 서비스 토큰(ems_) — env(ELANOUS_RELAY_MEMBER_
  // SERVICE_TOKEN) 또는 0600 파일(ELANOUS_RELAY_MEMBER_SERVICE_TOKEN_FILE)로
  // 회전. «아무 회원의 핸들 핀 불리언 읽기» 질의 자격만 주고 쓰기 경로는
  // 그대로(emt_ 소유자 대조)다. 없으면 서비스 자격을 아예 실지 않는다.
  // (출처: #39104) JUD must ⓑ(#105797) — «없으면 실지 않는다»를 조건부 배선으로
  // 구현한다: 회전 경로(env 또는 0600 파일)가 설정돼 있을 때만 콜백을 만든다.
  // 경로가 없는 회원 기기는 콜백이 undefined 로 배선돼 relay 호스트 연결이 그대로
  // 성립하고(핸들 웹채팅·공개 앱 서빙 유지), «핀 읽기» 질의만 자격 없음
  // fail-closed(false)로 귀결된다. 이전의 «미해결 시 throw»는 relayConfigured
  // 면 늘 배선되므로 토큰 없는 모든 회원 기기의 연결을 죽였다.
  const memberServiceTokenSourceConfigured = (): boolean => {
    const tokenEnv = process.env.ELANOUS_RELAY_MEMBER_SERVICE_TOKEN;
    const tokenFileEnv =
      process.env.ELANOUS_RELAY_MEMBER_SERVICE_TOKEN_FILE;
    return (
      (tokenEnv !== undefined && tokenEnv.trim() !== "") ||
      (tokenFileEnv !== undefined && tokenFileEnv.trim() !== "")
    );
  };
  const getMemberServiceToken =
    relayConfigured && memberServiceTokenSourceConfigured()
      ? () => {
          // (출처: #39104) 회전 경로가 설정돼 있는데 해석이 비는 건 깨진 배포다 —
          // 조용히 빈 자격을 흘리지 않고 명시적으로 실패한다(fail-closed).
          const token = resolveMemberServiceToken();
          if (token === undefined)
            throw new Error("relay member service token unresolved");
          return token;
        }
      : undefined;
  // P-2D.2 — every request reads from this ref. Admin endpoint
  // mutates it. When the caller didn't pass one we own the lifecycle.
  const devProxyRef: DevProxyRuntimeRef =
    opts.devProxyRef ?? createDevProxyRuntimeRef();
  const gridDataSource = createGridDataSource({ deps: opts.grid });
  const loopEdgesDataSource = createLoopEdgesDataSource();

  let server: ReturnType<typeof Bun.serve> | null = null;
  let resolvedPort = -1;
  // HANDLE-BARE-HOST-WEBCCHAT-PROXY-FU (#39009 deadPath ①): the relay
  // forwardApi below needs the bound port's ws bridge, but the bridge const
  // is scoped inside the port loop — hoist the winning binding here.
  let boundBridge: ReturnType<typeof createWsBridge> | null = null;
  const remoteElsCapabilities = createRemoteElsCapabilities();

  const probeProductionPorts = resolveCurrentInstance().kind === "prod";
  for (let i = 0; i < range; i += 1) {
    const port = startPort + i;
    let occupied = false;
    try {
      occupied = probeProductionPorts && readProbeVerdict(portProbe(port)) === "occupied";
    } catch {
      occupied = false;
    }
    if (occupied) {
      debug.log("nexus.http", "port-occupied-skip", {
        port,
        reason: "already answering",
      });
      continue;
    }
    try {
      // PR c — bind WS bridge first so peerId / trace lines record the
      // actual port we landed on (vs. startPort which may be busy).
      // P-2B.2 — wsBridge reads `devProxyUpstream` from the same ref so
      // HMR upgrades follow the live admin state, not a frozen-at-boot
      // snapshot. wsBridge polls `devProxyUpstreamFn` on each upgrade.
      const wsBridgeInit = opts.wsBridge
        ? {
            ...opts.wsBridge,
            devProxyUpstreamFn: () => devProxyRef.get()?.upstream,
          }
        : null;
      const bridge = wsBridgeInit
        ? createWsBridge({
            ...wsBridgeInit,
            hostname,
            port,
            acpAudienceForUpgrade: (req) => acpAudiences.get(req) ?? 'unknown',
          })
        : null;
      // #39009 deadPath ①: expose the winning binding's bridge to the relay
      // forwardApi defined after the port loop.
      boundBridge = bridge;
      const websocketHandler: WsHandlers | undefined = bridge?.websocket;
      // Bun's typed `Bun.serve` overloads disagree on the shape of
      // `websocket` (the WebSocket-enabled overload expects a richer
      // handler with `data`/`message`/`ping`/etc. typed against the
      // `data` generic). The runtime contract is the one in WsHandlers
      // — keep the type-erased `unknown` cast scoped to the call site.
      //
      // 2026-05-09 — `idleTimeout: 255` (Bun's max · seconds). Default
      // is 10s, which kills any request that takes longer to receive
      // a response — including Upstage Document AI OCR (15-60s for
      // typical photos), `/v1/notes/from-image` polish (LLM Vision
      // round-trip), `/v1/audio/stt` (Whisper transcription), large
      // `/v1/attachments` uploads, and long-running ACP turn replies.
      // Discovered when R-OCR.1 dogfood saw `Bun.serve: request timed
      // out after 10 seconds` in the test daemon log right after
      // every camera capture failed silently. Loopback / Tailnet
      // serve posture means no public exposure to slowloris-style
      // misuse — the trade-off favors finishing real work over a
      // strict idle-timeout default.
      const fetchOpts = {
        port,
        hostname,
        idleTimeout: 255,
        // Bun 기본 128 MB 로는 현장 업로드(파일 200 MB · 요청 500 MB · JSON base64)가 못 들어온다.
        maxRequestBodySize: FIELD_SERVER_MAX_BODY_BYTES,
        fetch: async (req: Request, srv: unknown) =>
          (await routeRequest(
            req,
            opts,
            srv as BunServerLike,
            bridge,
            devProxyRef,
            { hostname, port: server?.port ?? port },
            gridDataSource,
            loopEdgesDataSource,
            remoteElsCapabilities,
          )) ?? new Response(null, { status: 101 }),
        ...(websocketHandler ? { websocket: websocketHandler } : {}),
      } as unknown as Parameters<typeof Bun.serve>[0];
      server = Bun.serve(fetchOpts);
      // OB8 — this process now answers /v1/outbound itself; its own sendOutbound calls must not curl it.
      setInProcessOutbound(routeOutboundInProcess);
      // 데몬이 «실제로» 떴을 때만 재시작 복구(맡긴 일) — 주입된 러너(시험)는 건드리지 않는다.
      if (!opts.execRequests) {
        try {
          execRequestRunner().reconcileInterrupted();
        } catch {
          /* 복구 실패가 서버 기동을 막지 않는다 */
        }
        void import("./event-rules.js").then(({ wakeEventRules }) => wakeEventRules(eventRulesPlace(opts))).catch((error: unknown) => debug.log("event-rules", "wake-failed", { error: String(error) }, { level: "warn" }));
        void import("./actions.js").then(({ wakeActions }) => { const { root, pressed } = eventRulesPlace(opts); wakeActions({ root, work: pressed }); }).catch((error: unknown) => debug.log("actions", "wake-failed", { error: String(error) }, { level: "warn" }));
      }
      resolvedPort = server.port ?? port;
      break;
    } catch (err) {
      // Bun.serve throws synchronously on EADDRINUSE — try next port.
      if (isPortBusy(err)) continue;
      throw err;
    }
  }

  if (!server || resolvedPort < 0) {
    throw new Error(
      `nexus http: no free port in range ${startPort}..${startPort + range - 1}`,
    );
  }

  const tailnetPolicyPath = process.env.ELANOUS_NEXUS_TAILNET_POLICY;
  let tailnetServer: ReturnType<typeof startTailnetAccess> | undefined;
  if (tailnetPolicyPath) {
    try {
      const policy = loadTailnetAccessPolicy(tailnetPolicyPath);
      const bindInfo = { hostname, port: resolvedPort };
      // NEXUS-TAILNET-LOOPBACK-GATE — a `listen.passThrough` gate is the Tailnet front door: verified
      // protected routes and every other route share the main handler, WebSocket bridge included.
      const frontDoorFetch = (req: Request, srv: unknown) => routeRequest(
        req, opts, srv as BunServerLike, boundBridge, devProxyRef, bindInfo,
        gridDataSource, loopEdgesDataSource, remoteElsCapabilities);
      tailnetServer = startTailnetAccess(policy, (req, srv) => policy.listen?.passThrough && srv
        ? frontDoorFetch(req, srv)
        : routeRequest(req, opts, {} as BunServerLike, null, devProxyRef), {
        fetch: frontDoorFetch,
        websocket: boundBridge?.websocket,
        idleTimeout: 255,
        maxRequestBodySize: FIELD_SERVER_MAX_BODY_BYTES,
      });
      debug.log("nexus.tailnet-auth", "listening", {
        grants: policy.routes.length,
        socket: Boolean(policy.socket),
        ...(tailnetServer.port !== undefined ? { loopbackPort: tailnetServer.port } : {}),
      });
    } catch (error) {
      debug.log("nexus.tailnet-auth", "listener-failed", { error: String(error) });
      console.error("[nexus] Tailnet authorization listener failed:", error);
    }
  }

  // A headquarters has its own gate (the Tailnet policy: identity, device list, one-time ticket). It keeps that road, and
  // because this door is not there, `share enable` refuses to lead its address away from the gate.
  const visitorDoor = opts.visitorDoor && !tailnetPolicyPath && opts.metaApi && !opts.metaApi.noAuth
    ? openVisitorDoor(resolvedPort, (req, srv) => routeRequest(req, opts, srv, boundBridge, devProxyRef, { hostname, port: resolvedPort },
        gridDataSource, loopEdgesDataSource, remoteElsCapabilities),
      { idleTimeout: 255, maxRequestBodySize: FIELD_SERVER_MAX_BODY_BYTES, ...(boundBridge ? { websocket: boundBridge.websocket } : {}) })
    : undefined;

  let stopRoomsTelegram: (() => void) | undefined;
  roomsOfServer = () => nexusRoomsApi(opts);
  const roomsTelegramToken = process.env.ELANOUS_ROOMS_TELEGRAM_BOT_TOKEN?.trim();
  if (roomsTelegramToken && opts.metaApi) {
    try {
      const config = getUserConfig();
      const otherTokens = [
        resolveChannelBotToken("telegram", config)?.token,
        ...resolveTelegramChannels(config.telegram).map((channel) => channel.botToken),
        process.env.ELANOUS_TELEGRAM_HITL_BOT_TOKEN,
      ];
      const botId = roomsTelegramToken.split(":")[0];
      if (!/^\d+:[^\s:]+$/.test(roomsTelegramToken) || otherTokens.some((token) => token?.split(":")[0] === botId)) {
        debug.log("rooms.telegram", "poller-refused", { reason: "invalid-or-shared-bot-token" });
      } else {
        // The server is up before the poller; a stop that comes first ends the poller as soon as it is there.
        let stopped = false, stopPoller: (() => void) | undefined;
        stopRoomsTelegram = () => { stopped = true; stopPoller?.(); };
        void Promise.resolve(nexusRoomsApi(opts).startTelegram(roomsTelegramToken))
          .then((stop) => { if (stopped) stop(); else stopPoller = stop; })
          .catch(() => debug.log("rooms.telegram", "poller-refused", { reason: "invalid-binding-policy-or-poll-lock" }));
      }
    } catch {
      debug.log("rooms.telegram", "poller-refused", { reason: "invalid-binding-policy-or-poll-lock" });
    }
  }
  const stopBoardEventSubscription = opts.boardEventStore?.subscribe?.(
    (event) => {
      const nexusEvent =
        boardCardNexusEvent(event) ?? shareSummaryNexusEvent(event);
      if (nexusEvent) pushEvent(opts.state, nexusEvent);
    },
  );

  const url = `http://${hostname}:${resolvedPort}`;
  const stopInsideRelay = startInsideEventRelay();
  // DEVICE-CLIENT — closed unless the person opened it; then nothing at all is made here.
  houseDevices(opts).start();
  let serverStopped = false;
  let relayConnection: RelayHostConnection | undefined;
  let relayTrafficState: { state: "ok" | "near" | "slow"; endsAt: string } | undefined;
  let relayAttemptController: AbortController | undefined;
  let relayRetryTimer: ReturnType<typeof setTimeout> | undefined;
  let relayRetryDelayMs = 1_000;
  let relayConnecting = false;
  if (relayConfig.enabled) {
    if (!opts.appHost || !relayConfig.url) {
      debug.log("nexus.relay-host", "disabled", {
        reason: !opts.appHost ? "app-host-not-wired" : "relay-url-missing",
      });
    } else {
      const identityPath = relayConfig.identityFile
        ? isAbsolute(relayConfig.identityFile)
          ? relayConfig.identityFile
          : resolve(elanousConfigDir(), relayConfig.identityFile)
        : undefined;
      const scheduleRelayRetry = () => {
        if (serverStopped || relayRetryTimer) return;
        const delay = relayRetryDelayMs;
        relayRetryDelayMs = Math.min(relayRetryDelayMs * 2, 30_000);
        relayRetryTimer = setTimeout(() => {
          relayRetryTimer = undefined;
          void startRelayConnection();
        }, delay);
        relayRetryTimer.unref?.();
      };
      const startRelayConnection = async () => {
        if (serverStopped || relayConnecting) return;
        relayConnecting = true;
        const controller = new AbortController();
        relayAttemptController = controller;
        try {
          // HANDLE-BARE-HOST-WEBCCHAT-PROXY ⓑ (#39003): the pin-success ledger is
          // get-or-created before the relay dials, so the close hook can clear it
          // and the bare-origin routing below reads live pin state.
          const ledger = createRelayWebChatLedger(opts.appHost!);
          // WEBCHAT-SESSION-HANDOFF: 핀 원장과 수명을 같이하는 핸드오프 원장.
          const handoffLedger = createWebChatHandoffLedger(opts.appHost!);
          const identity = await loadOrCreateRelayHostIdentity(identityPath);
          let managedHandle: string | undefined;
          const connection = await connectRelayHost({
            relayUrl: relayConfig.url!,
            daemonKeys: identity.daemonKeys,
            hostSigningKey: identity.hostSigningKey,
            onTrafficState: (state) => { relayTrafficState = state; },
            ...(getMemberToken ? { getMemberToken } : {}),
            ...(relayConfig.memberNexusUrl && memberKeyPath ? { managedEnrollment: {
              nexusUrl: relayConfig.memberNexusUrl,
              readMemberKey: () => readRelayMemberKeyFile(memberKeyPath),
              onEnrolled: (lease) => {
                if (managedHandle && managedHandle !== lease.user) {
                  ledger.handles.delete(managedHandle); ledger.pinOwners.delete(managedHandle);
                }
                managedHandle = lease.user;
                ledger.recordPin(lease.user, lease.ownerMemberId, Promise.resolve());
              },
            } } : {}),
            // (출처: #39104) 서비스 자격 — 핀 읽기만. JUD must ⓑ(#105797): 배선은
            // 조건부다 — 토큰 회전 경로가 없으면 getMemberServiceToken 가
            // undefined 라 이 필드가 아예 빠진다. 연결은 그대로 성립하고 핀 읽기
            // 질의만 자격 없음 fail-closed(false)로 귀결된다.
            ...(getMemberServiceToken
              ? { getMemberServiceToken }
              : {}),
            // HANDLE-BARE-HOST-WEBCCHAT-PROXY ⓐ (#39003): a pinned bare
            // `<handle>.elanous.app` origin routes through an explicit webchat
            // allowlist (PWA static only — never the /v1 surface); every other
            // origin flows to appHost.handle exactly as before.
            handleRequest: async (request) =>
              (await routeBareWebChatHostRequest(request, {
                pinnedHandles: ledger.handles,
                // HANDLE-BARE-HOST-WEBCCHAT-PROXY ⓐ (#39024 must ⓐ): 채팅 쌍
                // emt_ 회원 토큰 승인이 대조하는 핸들→소유자 지도.
                pinOwners: ledger.pinOwners,
                // WEBCHAT-SESSION-HANDOFF — 일회용 토큰 교환 원장.
                webChatHandoff: handoffLedger,
                relayTrafficState: () => relayTrafficState,
                ...(opts.staticDir ? { staticDir: opts.staticDir } : {}),
               // #39009 deadPath ①: appHost.handle 404s every `--`-less
                // bare host, so the allowlisted chat pair never reached a
                // real handler. Forward to routeRequest — checkAuth
                // included — exactly like the loopback fetch handler does.
                forwardApi: async (apiRequest: Request) => {
                  // HANDLE-BARE-HOST-WEBCCHAT-PROXY ⓐ (#39024 must ⓐ) — 채팅 API
                  // 쌍만 릴레이 신뢰채널 표시를 남긴다. 이 지점은 릴레이 배선 안쪽에서만
                  // 도달 가능하므로 공개 인터넷 요청은 결코 표시될 수 없다. 표시값은
                  // 그 핸들의 핀 소유자 memberId(원장 pinOwners 확장)다.
                  const forwardedUrl = new URL(apiRequest.url);
                  const chatPair =
                    (apiRequest.method === "POST" &&
                      forwardedUrl.pathname === "/v1/prompt/stream") ||
                    (apiRequest.method === "GET" &&
                      forwardedUrl.pathname === "/v1/chat/events") ||
                    // WEBCHAT-SESSION-HISTORY-PERSIST — 회원 대화 목록·내용 읽기 2경로.
                    relayHostSessionReadRouteAllowed(apiRequest);
                  const pinOwner = chatPair
                    ? ledger.pinOwners.get(
                        bareWebChatOriginHandle(forwardedUrl.hostname) ?? "",
                      )
                    : undefined;
                  if (pinOwner !== undefined) {
                    registerRelayHostChannelRequest(
                      apiRequest,
                      pinOwner,
                      // WEBCHAT-SESSION-HANDOFF (JUD must ⓑ) — same derived-session
                      // lookup as routeBareWebChatHostRequest (this re-mark must not drop it).
                      webChatSessionMember(
                        apiRequest,
                        bareWebChatOriginHandle(forwardedUrl.hostname) ?? "",
                        handoffLedger,
                      ),
                    );
                  }
                  return (
                    (await routeRequest(
                      apiRequest,
                      opts,
                      server as unknown as BunServerLike,
                      boundBridge,
                      devProxyRef,
                      { hostname, port: resolvedPort },
                      gridDataSource,
                      loopEdgesDataSource,
                      remoteElsCapabilities,
                    )) ??
                    (await opts.appHost!.handle(apiRequest)) ??
                    // 출처: #39009 — bare 원점은 앱 호스트가 아니므로 appHost.handle
                    // 가 undefined 를 내는 일은 없어야 하지만, 라우팅이 마지막까지
                    // 응답을 못 정하면 회원 채팅 원점은 404 로 끝낸다.
                    new Response("Not Found", { status: 404 })
                  );
                },
              })) ?? opts.appHost!.handle(request, request.headers.get('x-elanous-visitor-hash') ?? 'unknown'),
            onError: (error) =>
              debug.log("nexus.relay-host", "request-error", {
                serverId: identity.serverId,
                errorType: error.name,
              }),
            // DEVICE-CLIENT — glasses: closed at once unless the person allowed the road from outside.
            onDeviceLine: (line) => houseDevices(opts).outsideLine(line),
            onClose: () => {
              houseDevices(opts).relay(undefined);
              // HANDLE-BARE-HOST-WEBCCHAT-PROXY ⓑ (#39003): a dropped relay
              // connection unpins every handle — dead origins must not stay
              // linked on the member home.
              ledger.onConnectionClosed();
              // WEBCHAT-SESSION-HANDOFF: 핀이 사라진 원점에 세션을 넘기면
              // 안 되므로 미교환 토큰도 함께 무효화한다.
              handoffLedger.onConnectionClosed();
              scheduleRelayRetry();
            },
            signal: controller.signal,
          });
          if (serverStopped) connection.close();
          else {
            relayConnection = connection;
            houseDevices(opts).relay(connection);
            relayRetryDelayMs = 1_000;
            debug.log("nexus.relay-host", "connected", {
              serverId: connection.serverId,
            });
          }
          if (connection.pinPublicHandle) {
            const pin = connection.pinPublicHandle.bind(connection);
            // HANDLE-BARE-HOST-WEBCCHAT-PROXY ⓑ (#39003): the serving ledger
            // records a handle only after the relay confirms the pin — a failed
            // pin removes the record so the member home never links a dead chat
            // origin (MEMBER-HOME-WEBCHAT-LINK-WRONG).
            membersApiPublicHandlePins.set(
              opts.appHost!,
              (handle, memberId) =>
                ledger.recordClaimedPin(handle, memberId, pin(handle, memberId)),
            );
            // WEBCHAT-PIN-LEDGER-RECONNECT (OP #104299/#104391) — 위 배선은 새
            // 핀만 기록한다. 끊김(onClose)이 이미 원장을 비웠으므로 연결이
            // (재)수립될 때마다 스토어의 내구 claim 전부를 재핀해 원장을 재구성한다.
            // 거부된 재핀은 원장에 남지 않는다(fail-closed).
            // OP #105017 ⓐ① — 연결 수립마다 «핀 읽기» 채널을 묶는다(자격은
            // 연결의 host 인증 · 판정은 relay 불리언 응답만).
            ledger.setPinQueryChannel(connection.publicHandlePinQuery.bind(connection));
            void restoreWebChatHandlePins(
              ledger,
              pin,
              undefined,
              connection.publicHandleClaimsQuery.bind(connection),
            );
          }
        } catch (error) {
          debug.log("nexus.relay-host", "connection-failed", {
            errorType: error instanceof Error ? error.name : typeof error,
            errorCode:
              error && typeof error === "object" && "code" in error
                ? String((error as { code: unknown }).code)
                : undefined,
          });
          scheduleRelayRetry();
        } finally {
          if (relayAttemptController === controller)
            relayAttemptController = undefined;
          relayConnecting = false;
        }
      };
      void startRelayConnection();
    }
  }
  return {
    port: resolvedPort,
    hostname,
    url,
    registerPublicApp(input) {
      if (!relayConnection || relayConnection.readyState !== WebSocket.OPEN) {
        return Promise.reject(
          new Error("relay app registration host is offline"),
        );
      }
      return relayConnection.registerPublicApp(input);
    },
    unregisterPublicApp(input) {
      if (!relayConnection || relayConnection.readyState !== WebSocket.OPEN) {
        return Promise.reject(
          new Error("relay app registration host is offline"),
        );
      }
      return relayConnection.unregisterPublicApp(input);
    },
    pinPublicHandle(user, memberId) {
      if (!relayConnection || relayConnection.readyState !== WebSocket.OPEN) {
        return Promise.reject(new Error("relay handle pin host is offline"));
      }
      return relayConnection.pinPublicHandle(user, memberId);
    },
    stop() {
      serverStopped = true;
      stopLiveEyes();
      if (relayRetryTimer) clearTimeout(relayRetryTimer);
      relayRetryTimer = undefined;
      relayAttemptController?.abort();
      relayAttemptController = undefined;
      relayConnection?.close();
      relayConnection = undefined;
      tailnetServer?.stop(true);
      visitorDoor?.stop();
      houseDevices(opts).stop();
      stopInsideRelay();
      stopBoardEventSubscription?.();
      stopRoomsTelegram?.();
      try {
        server!.stop(true);
      } catch {
        /* idempotent */
      }
      loopEdgesDataSource.close();
      closeVersionPreviewManager(opts.appVersionPreviewRoot);
      opts.appHost?.close();
      setInProcessOutbound(null);
    },
  };
}

/** One per server: made when it starts, so that a door the person opened before opens again. */
const houseDevicesOf = new WeakMap<NexusHttpServerOpts, HouseDevices>();
function houseDevices(opts: NexusHttpServerOpts): HouseDevices {
  let kept = opts.houseDevices ?? houseDevicesOf.get(opts);
  if (!kept) {
    kept = createHouseDevices({ dir: elanousConfigDir(), runner: () => opts.execRequests ?? execRequestRunner(), federation: () => {
      const { inFederation } = require("../../kit/elan-organ/blocked-route.js") as typeof import("../../kit/elan-organ/blocked-route.js");
      const { orgFilePath } = require("../../org/org-map.js") as typeof import("../../org/org-map.js");
      return inFederation(orgFilePath());
    } });
    houseDevicesOf.set(opts, kept);
  }
  return kept;
}

/** The work of a rule. What no installed graph fits is done in a conversation, by the same door and with the same rights as an Automation at a set time: it
 *  reads and searches, and says in its answer what waits for the person. */
const eventRulesPlace = (opts: NexusHttpServerOpts) => {
  const runner = () => opts.execRequests ?? execRequestRunner(), connect = opts.wsBridge?.acpOnConnection;
  const byTalking = connect && (async (text: string, id: string, data?: string) => {
    const [{ runScheduledTurn }, { chatClockPolicy }] = await Promise.all([import("../../acp/scheduled-turn.js"), import("../../domains/chat-clock.js")]);
    const turn = await runScheduledTurn(connect, { jobId: `chat-rule-${id}`, sessionId: null, text, data, quiet: true, maxMs: chatClockPolicy().max_run_min * 60_000 });
    if (turn.stopReason !== "end_turn") throw new Error(`the conversation ended with ${turn.stopReason}`);
    return turn;
  });
  return { home: nexusRootDir(), root: effectiveInstanceRoot(), work: (sentence: string, data?: string): string => runner().submit(sentence, undefined, undefined, byTalking, data).id,
    pressed: (sentence: string, data?: string): string => runner().submit(sentence, undefined, "action", byTalking, data).id, going: () => runner().store.list().filter((one) => one.status === "planning" || one.status === "running").length, workOf: (id: string) => runner().get(id), forgetWork: (id: string) => runner().forget(id) };
};

let execRequestRunnerInstance: ExecRequestRunner | undefined;
/** 게으른 한 벌 — import 만으로는 만들지 않는다(재시작 복구가 import 에 묶이지 않게). */
function execRequestRunner(): ExecRequestRunner {
  execRequestRunnerInstance ??= new ExecRequestRunner();
  return execRequestRunnerInstance;
}

let cardFollowupJobs: CardFollowupJobs | undefined;
/** Verify an operator credential without same-origin or no-auth shortcuts. */
function hasOperatorBearer(req: Request, opts: NexusHttpServerOpts): boolean {
  if (!opts.metaApi) return false;
  const kind = bearerCredential(req, opts.metaApi);
  return kind === "bearer-match" || kind === "temp-token";
}
function defaultCardFollowupJobs(): CardFollowupJobs {
  return (cardFollowupJobs ??= createCardFollowupJobs());
}

const TASK_AGENT_BOARD_PATH = "/api/task-agent/board";

let skillExecJobs: SkillExecJobs | undefined;
function defaultSkillExecJobs(): SkillExecJobs {
  return (skillExecJobs ??= createSkillExecJobs());
}

function secureMemberTransport(
  req: Request,
  opts: NexusHttpServerOpts,
  server: BunServerLike,
): boolean {
  if (new URL(req.url).protocol === "https:") return true;
  const edge = opts.trustedTlsEdge;
  if (!edge || new URL(req.url).protocol !== "http:") return false;
  const peer = (
    server as BunServerLike & {
      requestIP?: (request: Request) => { address: string } | null;
    }
  ).requestIP?.(req)?.address;
  if (peer !== "127.0.0.1" && peer !== "::1" && peer !== "::ffff:127.0.0.1")
    return false;
  const offered = req.headers.get("x-elanous-tls-edge-secret");
  return (
    req.headers.get("x-forwarded-proto") === "https" &&
    req.headers.get("x-forwarded-host") === new URL(edge.origin).host &&
    !!offered &&
    compareTokenConstTime(offered, edge.secret)
  );
}

function isResourceLedgerTransportSecure(
  req: Request,
  opts: NexusHttpServerOpts,
  server: BunServerLike,
): boolean {
  if (secureMemberTransport(req, opts, server)) return true;
  if (new URL(req.url).protocol !== "http:") return false;
  const peer = (
    server as BunServerLike & {
      requestIP?: (request: Request) => { address: string } | null;
    }
  ).requestIP?.(req)?.address;
  if (!peer) return false;
  const url = new URL(req.url);
  const host = req.headers.get("host") ?? url.host;
  const loopbackPeer =
    peer === "127.0.0.1" ||
    peer === "::1" ||
    peer === "::ffff:127.0.0.1" ||
    /^127\./.test(peer);
  const loopbackHost = (value: string): boolean =>
    /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d+)?$/i.test(value);
  if (
    opts.allowInsecureResourceLedgerLoopbackForTests &&
    loopbackPeer &&
    loopbackHost(url.host) &&
    loopbackHost(host)
  )
    return true;
  const tailPeer =
    /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(peer) ||
    /^fd7a:115c:a1e0:/i.test(peer);
  const tailHost =
    /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}(?::\d+)?$/.test(
      host,
    ) ||
    /^\[fd7a:115c:a1e0:[0-9a-f:]+\](?::\d+)?$/i.test(host) ||
    /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.ts\.net(?::\d+)?$/i.test(host);
  return tailPeer && tailHost;
}

/** The authenticated edge's external origin, or the direct request origin. */
function remoteElsRequestOrigin(req: Request, opts: NexusHttpServerOpts, server: BunServerLike): string {
  if (opts.trustedTlsEdge && secureMemberTransport(req, opts, server) && new URL(req.url).protocol === "http:")
    return opts.trustedTlsEdge.origin;
  return new URL(req.url).origin;
}

/**
 * HANDLE-BARE-HOST-WEBCCHAT-PROXY ⓐ (#39024 must ⓐ) — decideAuth 의 릴레이
 * 신뢰채널 emt_ 갈래가 회원 토큰을 검증할 손잡이를 메타-API 옵트에 묶는다.
 * membersApi 의 memberForScope(relay.connect) 를 그대로 쓰고, 호출자가 이미
 * 검증기를 주입했거나 membersApi 가 없으면 묶지 않는다(그러면 갈래는 폐쇄).
 * routeRequest opts 객체마다 한 번만 묶인다(WeakSet 중복 방지).
 */
const relayHostChannelMemberWired = new WeakSet<object>();
/** What the member store said about this request, for the two checks that cannot wait. No answer = refused. */
const relayHostMembers = new WeakMap<Request, { memberId: string }>();
const acpAudiences = new WeakMap<Request, Awaited<ReturnType<typeof requestDebugAudience>>>();
/** Every other request goes on at once. */
function wireRelayHostChannelMember(req: Request, opts: NexusHttpServerOpts): Promise<void> | undefined {
  const memberForScope = opts.membersApi?.memberForScope?.bind(opts.membersApi);
  if (!opts.metaApi || !memberForScope) return;
  if (!relayHostChannelMemberWired.has(opts.metaApi)) {
    if (opts.metaApi.relayHostChannelMember) return;
    relayHostChannelMemberWired.add(opts.metaApi);
    opts.metaApi.relayHostChannelMember = (asked: Request) => relayHostMembers.get(asked) ?? null;
  }
  if (!relayHostChannelRequest(req) || !req.headers.get('authorization')?.startsWith('Bearer emt_')) return;
  return Promise.resolve(memberForScope(req, 'relay.connect'))
    .then((member) => { if (member) relayHostMembers.set(req, { memberId: member.memberId }); });
}

/** Another door of this same router, as the person who asked: their credential, from where they asked, on the phone they asked with. */
async function insideAs(req: Request, opts: NexusHttpServerOpts, server: BunServerLike, devProxyRef: DevProxyRuntimeRef, bind: { hostname: string; port: number }) {
  const [{ markShared }, { markAnswerFor }] = await Promise.all([import("../../acp/nobody-to-ask.js"), import("../../notices/share-answer.js")]);
  const from = (server as BunServerLike & { requestIP?: (request: Request) => { address: string } | null }).requestIP?.(req) ?? null;
  const caller = { requestIP: () => from } as unknown as BunServerLike; // an inner step comes from where the person asked from
  return async (path: string, body?: unknown, how?: { readonly rings: boolean }): Promise<Response> => {
    const headers = new Headers(req.headers);
    headers.delete("content-length");
    const bytes = body instanceof Blob;
    if (body !== undefined) headers.set("content-type", bytes ? "application/octet-stream" : "application/json");
    const asked = new Request(new URL(path, req.url), body === undefined ? { headers } : { method: "POST", headers, body: bytes ? body : JSON.stringify(body) });
    const device = requestDevice(req); // a phone's key is good on that phone alone: the inner step is still that phone
    if (device) registerRequestDevice(asked, device);
    if (device && how?.rings) markAnswerFor(asked, device);
    markShared(asked);
    return await routeRequest(asked, opts, caller, null, devProxyRef, bind) ?? new Response(null, { status: 404 });
  };
}

export async function routeRequest(
  req: Request,
  opts: NexusHttpServerOpts,
  server: BunServerLike,
  bridge: ReturnType<typeof createWsBridge> | null,
  devProxyRef: DevProxyRuntimeRef,
  bind: { hostname: string; port: number } = {
    hostname: opts.hostname ?? "127.0.0.1",
    port: opts.startPort ?? DEFAULT_NEXUS_HTTP_PORT,
  },
  gridDataSource?: GridDataSource,
  loopEdgesDataSource?: LoopEdgesDataSource,
  remoteElsCapabilities?: RemoteElsCapabilities,
): Promise<Response | undefined> {
  const inboundPath = new URL(req.url).pathname;
  const peer = (server as BunServerLike & {
    requestIP?: (request: Request) => { address: string } | null;
  }).requestIP?.(req)?.address;
  const accessResult = spotAccess(req, peer, opts.peerWhois);
  const access = accessResult instanceof Promise ? await accessResult : accessResult;
  if (access === "deny" || (access !== "query" &&
      mainListenerRequiresTailnetIdentity(inboundPath) && !isVerifiedTailnetRequest(req))) {
    return jsonResponse({ error: "forbidden" }, 403);
  }
  // DESIGN-WEB-LINK — a link opens the drawing boards of one folder, before and apart from every other sign-in.
  const byLink = await designLinkDoor(req, { trusted: access !== "query" && access !== "remember" && cameOverPrivateNetwork(req, peer),
    boards: (asked, pathname, folder) => handleDesignBoards(asked, pathname, { ...opts.designBoards, embeds: false, resolveRepository: () => ({ repoRoot: folder, repoSource: "project" }) }),
    docs: async (asked, folder) => (await import("./design-docs.js")).handleDesignDocs(asked, { resolveRepository: () => ({ repoRoot: folder, repoSource: "project" }), projectFolder: () => null }) });
  if (byLink) return byLink;
  // INSTANT-APP-LINK — the same kind of link for one app made in the chat.
  const appByLink = await appLinkDoor(req, { trusted: access !== "query" && access !== "remember" && cameOverPrivateNetwork(req, peer),
    apps: async (asked) => (await import("../../instant-apps/live.js")).liveInstantApps(asked, opts.appCatalogRoot ?? effectiveInstanceRoot()) });
  if (appByLink) return appByLink;
  // EVENT-RULES — one event of one rule, before every door that writes a path into a log: this path may carry the value of an address.
  if (inboundPath === EVENT_IN_PATH || inboundPath.startsWith(`${EVENT_IN_PATH}/`)) return (await import("./event-rules.js")).eventRulesApi(eventRulesPlace(opts)).eventIn(req, access !== "query" && access !== "remember" && cameOverPrivateNetwork(req, peer));
  registerAuthPeerAddress(req, peer);
  // HANDLE-BARE-HOST-WEBCCHAT-PROXY ⓐ (#39024 must ⓐ) — 위
  // wireRelayHostChannelMember 로 decideAuth 의 emt_ 신뢰채널 갈래에 회원 토큰
  // 검증기를 주입한다(라우팅 첫 checkAuth 전).
  const relayMember = wireRelayHostChannelMember(req, opts);
  if (relayMember) await relayMember;
  // ADMIN-ELANOUS-AI-HQ-NEXUS (0.4.12 P0) — pin admin.elanous.ai as default-deny
  // operator-only HQ Nexus before appHost or any unauthenticated /app or /v1 route.
  const adminNexusHost = isAdminNexusHostRequest(req);
  if (adminNexusHost) {
    const adminDecision = guardAdminNexusHostRequest(req, opts.metaApi);
    if (adminDecision) return adminDecision;
  }
  // Keep direct tagged requests out of app-host, proxy and upgrade dispatch.
  if (access === "query") return serveHqQuery(req, opts);
  if (access === "remember") return serveElanRemote(req, true);
  if (inboundPath === DESKTOP_OWN_NEXUS_PATH) return handleDesktopOwnNexus(req, peer, opts.metaApi?.bearerToken, bind.port,
    opts.desktopSecretHome ? request => verifyDesktopSecretHeader(request, opts.desktopSecretHome) : undefined);
  // NEXUS-APP-HOST-S1 — app host is a separate hostname/origin from the PWA.
  // Handle it before owner API routing; an app-host request must never reach /v1.
  // 출처: #39009 — 릴레이에서 넘어온 bare `<handle>.elanous.app` 원점은 앱 호스트가
  // 아니라 회원 채팅 API 전용 원점이다. appHost.handle 은 bare 원점에서 항상
  // notFound 를 내므로 여기 그대로 흘리면 허용 목록 API 쌍이 /v1 라우팅에
  // 절대 도달하지 못한다 — bare 원점은 앱 호스트 처리를 건너뛴다.
  const bareOriginHandle = bareWebChatOriginHandle(new URL(req.url).hostname);
  const appResponse =
    bareOriginHandle !== undefined || adminNexusHost
      ? undefined
      : opts.appHost?.handle(req, peer);
  const resolvedAppResponse =
    appResponse instanceof Promise ? await appResponse : appResponse;
  if (resolvedAppResponse) return resolvedAppResponse;
  const refusedFrame = refuseForeignAppFrame(req);
  if (refusedFrame) return refusedFrame;
  const response = await routeShellRequest(req, opts, server, bridge, devProxyRef, bind,
    gridDataSource, loopEdgesDataSource, remoteElsCapabilities);
  return response && endStreamWithPhoneKey(req, protectBrowserShellResponse(req, response));
}

async function serveHqQuery(req: Request, opts: NexusHttpServerOpts) {
  const { handleHqQuery } = await import("../../kit/hq-query-gate/serve.js");
  return (opts.hqQueryHandler ?? handleHqQuery)(req);
}

async function serveElanRemote(req: Request, rememberOnly: boolean) {
  const { liveElanRemote } = await import("./elan-remote.js");
  const { prodInstanceRoot } = await import("../../instance/resolve.js");
  const root = effectiveInstanceRoot();
  return liveElanRemote(req, root, root === prodInstanceRoot() ? "prod" : "test", rememberOnly);
}

async function routeShellRequest(
  req: Request,
  opts: NexusHttpServerOpts,
  server: BunServerLike,
  bridge: ReturnType<typeof createWsBridge> | null,
  devProxyRef: DevProxyRuntimeRef,
  bind: { hostname: string; port: number },
  gridDataSource?: GridDataSource,
  loopEdgesDataSource?: LoopEdgesDataSource,
  remoteElsCapabilities?: RemoteElsCapabilities,
): Promise<Response | undefined> {
  const requestPath = new URL(req.url).pathname;
  const appCommentsMatch =
    /^\/v1\/apps\/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\/comments$/.exec(
      requestPath,
    );
  if (appCommentsMatch) {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-not-wired" }, 503);
    if (!checkAuth(req, opts.metaApi) || !ownerCredentialAuth(req))
      return jsonResponse({ error: "unauthorized" }, 401);
    const appId = appCommentsMatch[1]!;
    const manifest = opts.appHost?.getManifest(appId);
    const currentVersion =
      opts.appLifecycleSnapshots?.().find((snap) => snap.appId === appId)?.currentVersion ??
      manifest?.version ??
      null;
    const { handleAppComments } = await import("../../app-card/acts/comments.js");
    return handleAppComments(req, {
      root: opts.appCatalogRoot ?? effectiveInstanceRoot(),
      appSlug: appId,
      currentVersion,
      author: "owner",
    });
  }
  // The saved simulation image is the only historical preview available for a checkpoint.
  const appVersionPreviewMatch = /^\/v1\/apps\/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\/version-preview$/.exec(requestPath);
  if (appVersionPreviewMatch) {
    if (!opts.metaApi) return jsonResponse({ error: "meta-api-not-wired" }, 503);
    if (!checkAuth(req, opts.metaApi)) return jsonResponse({ error: "unauthorized" }, 401);
    if (req.method !== "GET") return jsonResponse({ error: "method-not-allowed" }, 405);
    const appId = appVersionPreviewMatch[1]!;
    if (!opts.appHost?.getManifest(appId)) return jsonResponse({ error: "app-not-found" }, 404);
    const params = new URL(req.url).searchParams;
    const version = params.get("version");
    const environment = params.get("environment");
    if (!version || version.length > 256 || (environment !== "live" && environment !== "simulation"))
      return jsonResponse({ error: "invalid-version" }, 400);
    let store: AppVersionStore | undefined;
    try {
      store = (opts.appVersionStore ?? openAppVersionStore)();
      const image = store.preview?.(appId, version, environment);
      if (!image) return jsonResponse({ error: "preview-unavailable" }, 404);
      const response = jsonResponse({ image });
      response.headers.set("cache-control", "no-store");
      return response;
    } catch {
      return jsonResponse({ error: "preview-unavailable" }, 503);
    } finally { store?.close(); }
  }
  const versionPreviewMatch = /^\/v1\/apps\/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\/versions\/([^/]+)\/preview$/.exec(requestPath);
  if (versionPreviewMatch) {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi) || !ownerCredentialAuth(req)) return jsonResponse({ error: "unauthorized" }, 401);
    if (req.method !== "POST") return jsonResponse({ error: "method-not-allowed" }, 405);
    const appId = versionPreviewMatch[1]!;
    if (!opts.appHost?.getManifest(appId)) return jsonResponse({ error: "app-not-found" }, 404);
    let versionId: string;
    try { versionId = decodeURIComponent(versionPreviewMatch[2]!); } catch { return jsonResponse({ error: "invalid-version" }, 400); }
    const environment = new URL(req.url).searchParams.get("environment");
    if (environment !== "live" && environment !== "simulation") return jsonResponse({ error: "invalid-environment" }, 400);
    let store: AppVersionStore | undefined;
    let version: ReturnType<AppVersionStore['get']>;
    try {
      store = (opts.appVersionStore ?? openAppVersionStore)();
      version = store.get(appId, versionId, environment);
    } catch { return jsonResponse({ error: "app-versions-unavailable" }, 503); }
    finally { store?.close(); }
    if (!version) return jsonResponse({ error: "version-unavailable" }, 404);
    try {
      const manager = versionPreviewManager(opts.appVersionPreviewRoot);
      const response = jsonResponse(await manager.open(appId, version.fingerprint), 201);
      response.headers.set("cache-control", "no-store");
      return response;
    } catch { return jsonResponse({ error: "preview-unavailable" }, 404); }
  }
  const appVersionsMatch =
    /^\/v1\/apps\/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\/versions(?:\/(checkpoints))?$/.exec(
      requestPath,
    );
  if (appVersionsMatch) {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-not-wired" }, 503);
    if (!checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    const appId = appVersionsMatch[1]!;
    if (!opts.appHost?.getManifest(appId))
      return jsonResponse({ error: "app-not-found" }, 404);
    const saving = appVersionsMatch[2] === "checkpoints";
    if (req.method !== (saving ? "POST" : "GET"))
      return jsonResponse({ error: "method-not-allowed" }, 405);
    const environment = new URL(req.url).searchParams.get("environment");
    if (
      environment !== null &&
      environment !== "simulation" &&
      environment !== "live"
    )
      return jsonResponse({ error: "invalid-environment" }, 400);
    let input: AppVersionCheckpointInput | undefined;
    if (saving) {
      try {
        const reader = req.body?.getReader();
        if (!reader) throw new Error("invalid checkpoint");
        let text = "";
        let bytes = 0;
        const decoder = new TextDecoder();
        for (;;) {
          const part = await reader.read();
          if (part.done) break;
          bytes += part.value.byteLength;
          if (bytes > 4096) {
            await reader.cancel();
            return jsonResponse({ error: "checkpoint-too-large" }, 413);
          }
          text += decoder.decode(part.value, { stream: true });
        }
        const body: unknown = JSON.parse(text + decoder.decode());
        if (
          !body ||
          typeof body !== "object" ||
          Array.isArray(body) ||
          Object.keys(body).some(
            (key) =>
              !["eventId", "trigger", "summary", "thumbnailObjectKey", "noteInput"].includes(
                key,
              ),
          )
        )
          throw new Error("invalid checkpoint");
        input = body as AppVersionCheckpointInput;
      } catch {
        return jsonResponse({ error: "invalid-checkpoint" }, 400);
      }
    }
    let store: AppVersionStore | undefined;
    try {
      store = (opts.appVersionStore ?? openAppVersionStore)();
      const result = saving
        ? { checkpoint: store.checkpoint(appId, input!) }
        : { versions: store.list(appId, environment ?? undefined).map(version => ({ ...version,
          previewAvailability: versionPreviewAvailability(appId, version.fingerprint, opts.appVersionPreviewRoot),
        })) };
      const response = jsonResponse(result, saving ? 201 : 200);
      response.headers.set("cache-control", "no-store");
      return response;
    } catch (error) {
      if (error instanceof AppVersionConflict)
        return jsonResponse({ error: "checkpoint-evidence-conflict" }, 409);
      if (
        saving &&
        error instanceof Error &&
        (error.message === "invalid checkpoint" || error.message === "invalid version note" || error.message === "invalid version file changes")
      )
        return jsonResponse({ error: "invalid-checkpoint" }, 400);
      debug.log("nexus.app-versions", "store-unavailable", { appId });
      return jsonResponse({ error: "app-versions-unavailable" }, 503);
    } finally {
      store?.close();
    }
  }

  // DESKTOP-APPS-FIND-RUN — the desktop «Apps» screen: search three sources · run (consent once) · docs §5h.
  if (isAppCatalogPath(requestPath)) {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    return handleAppCatalog(req, opts.appCatalogRoot ?? effectiveInstanceRoot(), opts.appCatalogDeps);
  }
  // MY-APPS — only an owner credential may reach the app-card door.
  if (requestPath === "/v1/my-apps" || requestPath.startsWith("/v1/my-apps/")) {
    // APPS-BUILD-ON-PUSH — one road passes without the owner's credential: «a commit was made», sent by the hook of an
    // app's own folder. It carries that folder's key, which the door itself compares; nothing else passes here.
    const commitHook = req.method === "POST" && /^\/v1\/my-apps\/[^/]+\/commit$/u.test(requestPath) && req.headers.has("x-elanous-commit-key");
    if (!commitHook && (!opts.metaApi || !checkAuth(req, opts.metaApi) || !ownerCredentialAuth(req)))
      return jsonResponse({ error: "unauthorized" }, 401);
    return (await import("../../app-card/routes.js")).handleMyApps(req,
      opts.appHost && opts.appLifecycleSnapshots ? {
        root: opts.appCatalogRoot ?? effectiveInstanceRoot(), host: opts.appHost,
        commitOrigin: `http://${bind.hostname === '::1' ? '[::1]' : '127.0.0.1'}:${bind.port}`,
        lifecycles: opts.appLifecycleSnapshots, versions: opts.appVersionStore ?? openAppVersionStore,
        lifecycleStore: () => createAppLifecycleStore(),
        simulations: () => createAppSimulationStore(),
        userSlug: opts.appPreviewUserSlug, pagePlace: opts.appPagePlace,
        ...(opts.appScheduledJobs ? { scheduledJobs: opts.appScheduledJobs } : {}),
        ...(opts.appJobScheduler ? { jobs: opts.appJobScheduler } : {}),
      } : undefined);
  }
  // INSTANT-APPS — small apps a chat made: kept here, their AI and voice answered here (the keys never reach the page).
  if (isInstantAppsPath(requestPath)) {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    const cleanHeaders = new Headers(req.headers);
    cleanHeaders.delete("x-elanous-link-role");
    const cleanReq = req.headers.has("x-elanous-link-role")
      ? new Request(req.url, { method: req.method, headers: cleanHeaders, ...(req.method !== "GET" && req.method !== "HEAD" ? { body: await req.arrayBuffer() } : {}) })
      : req;
    return (await import("../../instant-apps/live.js")).liveInstantApps(cleanReq, opts.appCatalogRoot ?? effectiveInstanceRoot());
  }
  if (requestPath === "/v1/apps") {
    if (req.method !== "GET")
      return jsonResponse({ error: "method-not-allowed" }, 405);
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-not-wired" }, 503);
    if (!checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    if (!opts.appHost)
      return jsonResponse({ error: "app-host-not-wired" }, 503);
    const requestOrigin = new URL(req.url).origin;
    const requestHost = new URL(req.url).hostname;
    const consoleTarget =
      requestHost === "console.elanous.ai" ||
      requestHost.endsWith(".elanous.ai")
        ? { kind: "hosted" as const }
        : { kind: "local" as const, nexusOrigin: requestOrigin };
    let lifecycleBySlug: Map<string, AppLifecycleSnapshot | null>;
    try {
      lifecycleBySlug = new Map(
        opts.appHost.slugs.map((slug) => [
          slug,
          opts.appLifecycleSnapshot?.(slug) ?? null,
        ]),
      );
    } catch {
      return jsonResponse({ error: "app-lifecycle-unavailable" }, 503);
    }
    const simulationBySlug = new Map<string, AppSimulationSnapshot>(
      opts.appHost.slugs.map((slug) => {
        try {
          return [
            slug,
            opts.appSimulationSnapshot?.(slug) ?? {
              status: "not-created",
              events: [],
              receipts: [],
            },
          ];
        } catch {
          return [slug, { status: "unavailable", events: [], receipts: [] }];
        }
      }),
    );
    let runtimeLocation: string | undefined;
    try { runtimeLocation = opts.appRuntimeLocation?.()?.trim() || undefined; }
    catch { /* An unavailable location is not a successful location. */ }
    const apps = opts.appHost.slugs.flatMap((slug) => {
      const manifest = opts.appHost!.getManifest(slug);
      if (!manifest) return [];
      let simulationHref: string | undefined;
      let liveHref: string | undefined;
      try {
        if (lifecycleBySlug.get(slug)?.status === 'live') {
          if (opts.appPreviewUserSlug) liveHref = publicAppAddress({ appSlug: slug, userSlug: opts.appPreviewUserSlug });
          else if (requestHost === 'localhost' || requestHost === '127.0.0.1') {
            const port = new URL(req.url).port;
            liveHref = `http://${slug}.app.localhost${port ? `:${port}` : ''}`;
          }
        }
      } catch { /* Do not invent an address for an invalid public app name. */ }
      try {
        if (opts.appPreviewUserSlug) {
          simulationHref = simulationPreviewAddress({
            appSlug: slug,
            userSlug: opts.appPreviewUserSlug,
          });
        }
      } catch {
        /* An app slug may be valid locally but too long for the public relay host. */
      }
      return [
        {
          slug,
          ...(runtimeLocation ? { runtimeLocation } : {}),
          name: manifest.title,
          description:
            typeof manifest.description === "string"
              ? manifest.description
              : "",
          lifecycle: lifecycleBySlug.get(slug) ?? null,
          backup: opts.appHost!.databaseBackupStatus?.(slug) ?? null,
          // Simulation records live in a separate store and never change operational lifecycle state.
          simulation: {
            ...simulationBySlug.get(slug)!,
            receipt: simulationBySlug.get(slug)!.receipts[0]?.id,
            ...(simulationHref ? { href: simulationHref } : {}),
          },
          production: lifecycleBySlug.get(slug)?.status === 'live'
            ? { status: 'live', ...(liveHref ? { href: liveHref } : {}) }
            : { status: "not-created", href: consoleAddress(consoleTarget) },
        },
      ];
    });
    return jsonResponse({ apps });
  }
  if (requestPath.startsWith("/v1/apps/") && requestPath.endsWith("/numbers")) {
    if (req.method !== "GET") return jsonResponse({ error: "method-not-allowed" }, 405);
    if (!opts.metaApi || !checkAuth(req, opts.metaApi)) return jsonResponse({ error: "unauthorized" }, 401);
    if (!opts.appHost) return jsonResponse({ error: "app-host-not-wired" }, 503);
    const slug = decodeURIComponent(requestPath.slice("/v1/apps/".length, -"/numbers".length));
    if (!opts.appHost.getManifest(slug)) return jsonResponse({ error: "app-not-found" }, 404);
    const metrics = (opts.appHost as { requestMetrics?: (appSlug: string) => unknown }).requestMetrics?.(slug);
    if (!metrics) return jsonResponse({ error: "app-metrics-unavailable" }, 503);
    return jsonResponse(metrics);
  }
  // Signed app-storage uploads use their own path so the bearer-authenticated
  // app API never shares credentials with the object PUT, but both endpoints
  // are consumers of the same appRoutes registry.
  if (
    requestPath.startsWith("/v1/apps/") ||
    requestPath.startsWith("/_app-storage/")
  ) {
    for (const appRoute of opts.appRoutes ?? []) {
      const response = await appRoute(req);
      if (response) return response;
    }
  }
  // The agent-mission line is still used by mission-out and hand hooks. Its
  // scoped token and SSE event remain live even though mission CRUD routes retire.
  if (new URL(req.url).pathname.startsWith("/v1/missions/")) {
    const root = opts.missionLineRoot ?? effectiveInstanceRoot();
    const response = await handleMissionLineRequest(
      req,
      root,
      async (input, authority) => {
        const { createMissionOutStore, MissionReplyStateError } =
          await import("../../agent-mission/mission-out.js");
        const reply = await createMissionOutStore(root)
          .reply(input.missionId, input.text, input.type === "final", {
            lineId: input.lineId,
            ...(input.runId ? { runId: input.runId } : {}),
            ...(input.ptyId ? { ptyId: input.ptyId } : {}),
            ...(input.replyTo ? { replyTo: input.replyTo } : {}),
            attemptId: input.attemptId,
            agent: input.agent,
            lineType: input.type,
            source: input.source,
            ...(input.kind ? { kind: input.kind } : {}),
            ...(input.defaults ? { defaults: input.defaults } : {}),
            ...(input.deadline ? { deadline: input.deadline } : {}),
            ...(input.scope ? { scope: input.scope } : {}),
            ...(input.stop !== undefined ? { stop: input.stop } : {}),
            ...(input.priority ? { priority: input.priority } : {}),
            ...(input.state ? { state: input.state } : {}),
            who: authority.who,
            what: authority.what,
            ...(input.type === "ask" ||
            input.type === "answer" ||
            input.type === "correct"
              ? { kind: input.type }
              : {}),
          })
          .catch((error: unknown) => {
            if (error instanceof MissionReplyStateError)
              throw new MissionLineHttpError(error.status);
            throw error;
          });
        return {
          ...input,
          sequence: reply.sequence,
          createdAt: reply.createdAt,
          done: reply.done,
          ...(reply.deadline ? { deadline: reply.deadline } : {}),
          ...(reply.replyTo ? { replyTo: reply.replyTo } : {}),
          ...(reply.graphEvents ? { graphEvents: reply.graphEvents } : {}),
        };
      },
      (event) => {
        pushEvent(opts.state, {
          kind: "mission.line",
          detail: event as unknown as Record<string, unknown>,
        });
      },
    );
    if (response) return response;
  }
  if (opts.metaApi && setupBearerScopeDenied(req, opts.metaApi)) {
    return jsonResponse({ error: "forbidden" }, 403);
  }

  // PR c — try WS upgrade before HTTP routing. On undefined return the
  // bridge has accepted the upgrade (Bun completes the handshake) and
  // no Response is sent here. On a Response, the path matched a WS
  // endpoint but couldn't upgrade (e.g., adapter unavailable → 404).
  if (bridge) {
    if (new URL(req.url).pathname === WS_ACP_PATH) acpAudiences.set(req, await requestDebugAudience(req, opts.metaApi).catch(() => 'unknown' as const));
    const wsRes = bridge.tryUpgrade(req, server);
    if (wsRes !== undefined) return wsRes;
    // wsRes === undefined here covers both 'upgraded successfully'
    // (path matched, Bun owns the response) and 'path didn't match'
    // (continue HTTP routing). The path-match-but-upgraded case is
    // distinguished by Bun consuming the request — when upgrade()
    // returns true, the fetch handler's return is ignored. We pass
    // through to HTTP routing for the 'path didn't match' case.
    const url = new URL(req.url);
    if (url.pathname === "/v1/acp" || url.pathname === "/v1/voice/ws") {
      // Path matched + bridge accepted → return undefined so Bun keeps
      // the upgraded socket. (Bun.serve's fetch handler is allowed to
      // return undefined when the socket has already been upgraded.)
      return undefined;
    }
  }
  const url = new URL(req.url);
  const { pathname } = url;
  const method = req.method;

  // TEST-PLAYBOOKS-RUN — the headquarters' own page only, behind the same proof as that page (decisions-route.ts: the owner's credential
  // on a PC of the headquarters). Anyone else receives a not-found response so the hidden door is not disclosed.
  if (pathname === "/v1/playbooks" || pathname.startsWith("/v1/playbooks/")) {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi) || !ownerCredentialAuth(req)) return new Response(null, { status: 404 });
    // A customer is the owner of their own PC too: the tests belong to a PC of the headquarters, as on its page (decisions-route.ts).
    const { inFederation } = require("../../kit/elan-organ/blocked-route.js") as typeof import("../../kit/elan-organ/blocked-route.js");
    const { orgFilePath } = require("../../org/org-map.js") as typeof import("../../org/org-map.js");
    if (!(opts.testPlaybooks?.federation ?? inFederation(orgFilePath()))) return new Response(null, { status: 404 });
    const runner = opts.testPlaybooks?.runner ?? (headquartersPlaybookRunner ??= new PlaybookRunner({ root: runtimeRoot(), stateRoot: effectiveInstanceRoot() }));
    return (await createPlaybookRoute({ runner, authorize: () => true }))(req);
  }

  if (pathname === "/v1/guest-day") return (await import("../../device-door/guest-day-http.js")).handleGuestDay(req, { root: effectiveInstanceRoot(), authorize: () => !!opts.metaApi && checkAuth(req, opts.metaApi) && ownerCredentialAuth(req), offered: async () => { const response = await houseDevices(opts).handle(new Request(new URL(HOUSE_DEVICES_PATH, req.url))); const state = await response.json() as { state?: string }; return response.ok && state.state !== 'not-offered'; } });

  // DEVICE-CLIENT — the switch, the six digits and the list of the devices at home: the owner's own credential only.
  if (pathname === `${HOUSE_DEVICES_PATH}/notice-action` && req.method === "POST") {
    // The push action carries a one-use, short-lived capability; it is the same owner approval as Settings,
    // without putting the owner's bearer credential or any device secret on a locked phone.
    return houseDevices(opts).handle(req);
  }
  if (pathname === HOUSE_DEVICES_PATH || pathname.startsWith(`${HOUSE_DEVICES_PATH}/`)) {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi) || !ownerCredentialAuth(req)) return jsonResponse({ error: "unauthorized" }, 401);
    return houseDevices(opts).handle(req);
  }

  if (pathname === WIN_PCS_PATH || pathname.startsWith(`${WIN_PCS_PATH}/`)) {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi) || !ownerCredentialAuth(req)) return jsonResponse({ error: 'unauthorized' }, 401);
    const { ownsGuestFromLedger } = require(CROSS_OS_LIVE_MODULE);
    const door = createLivePcsDoor({ ownsGuest: ownsGuestFromLedger() });
    if (pathname === WIN_PCS_PATH && req.method === 'GET') return jsonResponse(door.read());
    const match = new RegExp(`^${WIN_PCS_PATH}/([^/]+)/(wake|sleep)$`).exec(pathname);
    if (match && req.method === 'POST') {
      const result = door.act(decodeURIComponent(match[1]!), match[2] as 'wake' | 'sleep');
      return jsonResponse(result, result.ok ? 200 : 409);
    }
    return jsonResponse({ error: 'method-not-allowed' }, 405);
  }

  // Operator proxy credentials are distinct from the owner bearer. The ops handler
  // performs its own operatorSignal gate before reading any run or checklist data.
  if (pathname === "/v1/ops" || pathname.startsWith("/v1/ops/")) {
    return handleOpsApi(req, opts.metaApi);
  }
  // PITCH-ROOM — same operatorSignal gate, inside the (private-only) pitch module.
  if (pathname.startsWith("/v1/pitch/")) {
    let pitch: {
      handlePitchApi(req: Request, metaApi: typeof opts.metaApi): Response;
    };
    try {
      pitch = (await import(PITCH_MODULE)) as typeof pitch;
    } catch {
      return jsonResponse({ error: "not-found" }, 404);
    }
    return pitch.handlePitchApi(req, opts.metaApi);
  }
  const pluginGraphRun = /^\/v1\/graph-plugins\/([^/]+)\/run$/.exec(pathname);
  if (pluginGraphRun) {
    if (method !== "POST")
      return jsonResponse({ error: "method-not-allowed" }, 405);
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-not-wired" }, 503);
    const signal = operatorSignal(req, opts.metaApi);
    const credential = bearerCredential(req, opts.metaApi);
    if (
      !signal.operator ||
      (signal.operatorSource !== "op-proxy" &&
        credential !== "bearer-match" &&
        credential !== "temp-token")
    )
      return jsonResponse({ error: "forbidden" }, 403);
    return handlePluginGraphApiRun(req, pluginGraphRun[1]!);
  }
  // CANVAS-RUN-OVERLAY feed — 위브 런 오버레이가 읽는 런 원장 투영(읽기 전용). 런 출력엔 노드가 찍은 무엇이든 실릴 수 있어
  // «실행» 문과 같은 운영자 게이트를 탄다(운영자 프록시 · owner bearer · 임시 토큰).
  if (isGraphRunFeedRoute(pathname)) {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-not-wired" }, 503);
    const signal = operatorSignal(req, opts.metaApi);
    const credential = bearerCredential(req, opts.metaApi);
    if (
      !signal.operator ||
      (signal.operatorSource !== "op-proxy" &&
        credential !== "bearer-match" &&
        credential !== "temp-token")
    ) {
      debug.log("nexus.run-feed", "refused", { path: pathname, source: signal.operatorSource });
      return jsonResponse({ error: "forbidden" }, 403);
    }
    return handleGraphRunFeed(method, pathname, {}, new URL(req.url).search)!;
  }
  // CGE-RUN — 편집기 «실행»은 운영자 전용이다: 사용자 그래프가 셸 노드를 부를 수 있으므로 같은 출처 무토큰 통과는 받지 않는다
  // (운영자 프록시 헤더 · owner bearer 일치 · owner 가 발급한 짧은 임시 토큰만 — 명시 토큰은 언제나 필요).
  if (/^\/v1\/graphs\/[^/]+\/(?:run|runs\/[^/]+)$/.test(pathname)) {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-not-wired" }, 503);
    const signal = operatorSignal(req, opts.metaApi);
    const credential = bearerCredential(req, opts.metaApi);
    if (
      !signal.operator ||
      (signal.operatorSource !== "op-proxy" &&
        credential !== "bearer-match" &&
        credential !== "temp-token")
    ) {
      // The graph id is caller-controlled and may contain credentials. Do not log it.
      debug.log("graphs.run", "refused", { source: signal.operatorSource });
      return jsonResponse({ error: "forbidden" }, 403);
    }
    const routed = handleGraphRunRoute(method, pathname);
    if (routed) return routed;
    return jsonResponse({ error: "method-not-allowed" }, 405);
  }
  // CANVAS-EDIT-DIFF ⊕ CANVAS-IMPORT-DROP — the v2 canvas door (read · apply · history · rollback · import). Applying stores
  // a version for the canvas; runs, triggers and schedules read graph files, never that store. Same operator gate as «run» all the same.
  // WEAVE-OWNER-WINDOW — without operator mode, this PC's own window may read and save (nothing else), with its words checked.
  if (isGraphsV2Route(pathname)) {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-not-wired" }, 503);
    const signal = operatorSignal(req, opts.metaApi);
    const credential = bearerCredential(req, opts.metaApi);
    if (
      !signal.operator ||
      (signal.operatorSource !== "op-proxy" &&
        credential !== "bearer-match" &&
        credential !== "temp-token")
    ) {
      if (isDesktopWeaveRoute(method, pathname) && isOwnDesktopWindow(req, opts.metaApi, opts.desktopSecretHome))
        return handleGraphsV2(method, pathname, req, { checks: OWNER_SAVE_CHECKS, ownWindow: true });
      debug.log("graphs.v2", "refused", { path: pathname, source: signal.operatorSource });
      return jsonResponse({ error: "forbidden" }, 403);
    }
    return handleGraphsV2(method, pathname, req);
  }
  // WEAVE-PLAY-CORE — ▶ Play a weave in the sim universe (play · assumption sets · past Plays). Same operator gate as the v2
  // canvas door; checked before the generic /v1/graphs/<id>/… mutation and read blocks below.
  if (isWeavePlayRoute(pathname) || isAtelierCanvasRunRoute(pathname)) {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-not-wired" }, 503);
    const signal = operatorSignal(req, opts.metaApi);
    const credential = bearerCredential(req, opts.metaApi);
    if (
      !signal.operator ||
      (signal.operatorSource !== "op-proxy" &&
        credential !== "bearer-match" &&
        credential !== "temp-token")
    ) {
      debug.log(isAtelierCanvasRunRoute(pathname) ? "atelier.canvas.run" : "weave.play", "refused", { path: pathname, source: signal.operatorSource });
      return jsonResponse({ error: "forbidden" }, 403);
    }
    if (isAtelierCanvasRunRoute(pathname)) return handleAtelierCanvasRun(method, pathname, req, opts.capabilityProviders);
    return handleWeavePlay(method, pathname, req);
  }

  // The authenticated operator proxy and a verified browser session authorize a human's explicit read grant.
  // The TUI receives only this short grant; neither the owner bearer nor the browser cookie goes to a child PTY.
  if (pathname === "/v1/els/remote-hosts/consent") {
    if (method !== "GET") return jsonResponse({ error: "method-not-allowed" }, 405);
    if (!opts.metaApi || operatorSignal(req, opts.metaApi).operatorSource !== "op-proxy")
      return jsonResponse({ error: "forbidden" }, 403);
    if (!isResourceLedgerTransportSecure(req, opts, server))
      return jsonResponse({ error: "secure-transport-required" }, 403);
    let binding: { memberId: string; sessionDigest: string } | null | undefined;
    try { binding = await (opts.membersApi ?? defaultMembersApi(opts.appHost, opts.capabilityProviders))?.sessionBinding?.(req); }
    catch { return jsonResponse({ error: "forbidden" }, 403); }
    if (!binding || new URL(req.url).search) return jsonResponse({ error: "forbidden" }, 403);
    const nonce = randomBytes(16).toString("base64");
    const page = `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>원격 ELS 읽기 동의</title><main><h1>원격 ELS 호스트 목록 읽기</h1><p>이 브라우저에서 동의하면 60초 동안 이 Nexus의 호스트 메타 정보만 읽는 자격을 발급합니다.</p><button id="agree" type="button">동의하고 읽기 자격 발급</button><button id="revoke" type="button" disabled>읽기 자격 철회</button><button id="retry" type="button" disabled>이전 자격 철회 재시도</button><p id="status" role="status"></p><output id="grant"></output></main><script nonce="${nonce}">
const agree=document.getElementById('agree');
const revoke=document.getElementById('revoke');
const retry=document.getElementById('retry');
const status=document.getElementById('status');
const output=document.getElementById('grant');
let issuedId=null;
let expiresAt=0;
let issuing=false;
let retrying=false;
const revokingIds=new Set();
const failedRevocations=new Map();
const refreshRetry=()=>{
  for(const [id,expiry] of failedRevocations)if(Date.now()>=expiry)failedRevocations.delete(id);
  retry.disabled=retrying||failedRevocations.size===0;
};
agree.addEventListener('click',async()=>{
  if(issuing)return;
  if(issuedId&&!revokingIds.has(issuedId)&&Date.now()<expiresAt){
    status.textContent='기존 읽기 자격 사용 중';
    return;
  }
  issuing=true;
  agree.disabled=true;
  status.textContent='발급 중';
  try {
    const response=await fetch('/v1/els/remote-hosts/capabilities',{method:'POST',credentials:'include',headers:{'content-type':'application/json'},body:JSON.stringify({consent:true})});
    if(!response.ok)throw new Error('refused');
    const grant=await response.json();
    const nextExpiry=Date.parse(grant.expiresAt);
    if(!/^[a-f0-9]{16}$/.test(grant.id)||typeof grant.token!=='string'||!Number.isFinite(nextExpiry)||nextExpiry<=Date.now())throw new Error('invalid grant');
    issuedId=grant.id;
    expiresAt=nextExpiry;
    output.textContent=grant.token;
    revoke.disabled=false;
    status.textContent='60초 동안 유효한 읽기 자격';
  } catch { status.textContent='발급 거부됨'; }
  finally { issuing=false; agree.disabled=false; }
});
revoke.addEventListener('click',async()=>{
  const revokingId=issuedId;
  if(!revokingId||revokingIds.has(revokingId))return;
  const revokingExpiry=expiresAt;
  revokingIds.add(revokingId);
  revoke.disabled=true;
  status.textContent='철회 중';
  try {
    const response=await fetch('/v1/els/remote-hosts/capabilities/'+revokingId,{method:'DELETE',credentials:'include'});
    if(!response.ok)throw new Error('refused');
    if(issuedId===revokingId){
      issuedId=null;
      expiresAt=0;
      output.textContent='';
      status.textContent='읽기 자격 철회됨';
    }
  } catch {
    if(issuedId===revokingId)status.textContent='철회 실패';
    else {
      failedRevocations.set(revokingId,revokingExpiry);
      status.textContent='이전 자격 철회 실패';
      refreshRetry();
    }
  }
  finally {
    revokingIds.delete(revokingId);
    revoke.disabled=!issuedId||revokingIds.has(issuedId);
  }
});
retry.addEventListener('click',async()=>{
  if(retrying)return;
  refreshRetry();
  const id=failedRevocations.keys().next().value;
  if(!id)return;
  retrying=true;
  retry.disabled=true;
  try {
    const response=await fetch('/v1/els/remote-hosts/capabilities/'+id,{method:'DELETE',credentials:'include'});
    if(!response.ok)throw new Error('refused');
    failedRevocations.delete(id);
    status.textContent='이전 자격 철회됨';
  } catch { status.textContent='이전 자격 철회 재시도 실패'; }
  finally { retrying=false; refreshRetry(); }
});
</script></html>`;
    return new Response(page, { status: 200, headers: {
      "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer",
      "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    } });
  }
  const revokeRemoteEls = /^\/v1\/els\/remote-hosts\/capabilities\/([a-f0-9]{16})$/.exec(pathname);
  if (revokeRemoteEls) {
    if (method !== "DELETE") return jsonResponse({ error: "method-not-allowed" }, 405);
    if (!opts.metaApi || operatorSignal(req, opts.metaApi).operatorSource !== "op-proxy")
      return jsonResponse({ error: "forbidden" }, 403);
    if (!isResourceLedgerTransportSecure(req, opts, server))
      return jsonResponse({ error: "secure-transport-required" }, 403);
    const origin = remoteElsRequestOrigin(req, opts, server);
    if (req.headers.get("origin") !== origin || new URL(req.url).search)
      return jsonResponse({ error: "forbidden" }, 403);
    let binding: { memberId: string; sessionDigest: string } | null | undefined;
    try { binding = await (opts.membersApi ?? defaultMembersApi(opts.appHost, opts.capabilityProviders))?.sessionBinding?.(req); }
    catch { return jsonResponse({ error: "forbidden" }, 403); }
    return binding && remoteElsCapabilities?.revoke(revokeRemoteEls[1]!, origin, binding)
      ? jsonResponse({ ok: true }) : jsonResponse({ error: "not-found" }, 404);
  }
  if (pathname === "/v1/els/remote-hosts/capabilities") {
    if (method !== "POST") return jsonResponse({ error: "method-not-allowed" }, 405);
    if (!opts.metaApi || operatorSignal(req, opts.metaApi).operatorSource !== "op-proxy")
      return jsonResponse({ error: "forbidden" }, 403);
    if (!isResourceLedgerTransportSecure(req, opts, server))
      return jsonResponse({ error: "secure-transport-required" }, 403);
    const origin = remoteElsRequestOrigin(req, opts, server);
    if (req.headers.get("origin") !== origin || new URL(req.url).search ||
        req.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json")
      return jsonResponse({ error: "consent-required" }, 403);
    let binding: { memberId: string; sessionDigest: string } | null | undefined;
    try {
      const members = opts.membersApi ?? defaultMembersApi(opts.appHost, opts.capabilityProviders);
      binding = await members?.sessionBinding?.(req);
      if (!members?.activeSessionDigest || !binding) return jsonResponse({ error: "consent-required" }, 403);
    } catch { return jsonResponse({ error: "consent-required" }, 403); }
    if (!binding || !remoteElsCapabilities) return jsonResponse({ error: "consent-required" }, 403);
    let consent: unknown;
    try {
      const reader = req.body?.getReader();
      if (!reader) return jsonResponse({ error: "consent-required" }, 403);
      const chunks: Uint8Array[] = [];
      let bytes = 0;
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        bytes += part.value.byteLength;
        if (bytes > 128) { await reader.cancel(); return jsonResponse({ error: "consent-too-large" }, 413); }
        chunks.push(part.value);
      }
      consent = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch { return jsonResponse({ error: "consent-required" }, 403); }
    if (!consent || typeof consent !== "object" || Array.isArray(consent) ||
        Object.keys(consent).length !== 1 || (consent as { consent?: unknown }).consent !== true)
      return jsonResponse({ error: "consent-required" }, 403);
    try {
      const issued = remoteElsCapabilities.issue(origin, binding);
      return new Response(JSON.stringify(issued), { status: 201, headers: {
        "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
      } });
    } catch { return jsonResponse({ error: "grant-unavailable" }, 503); }
  }

  if (pathname === "/v1/els/remote-hosts") {
    // The normal /v1 gate accepts same-origin and temporary credentials. This projection
    // requires this Nexus origin's owner bearer or the exact short GET grant.
    const offered = req.headers.get("authorization");
    const presented = offered?.startsWith("Bearer ") ? offered.slice(7).trim() : "";
    const owner = !!opts.metaApi && bearerCredential(req, opts.metaApi) === "bearer-match";
    const scopedBinding = remoteElsCapabilities?.bindingFor(
      presented, remoteElsRequestOrigin(req, opts, server), method, pathname);
    let scoped = false;
    if (scopedBinding) {
      try {
        scoped = !!await (opts.membersApi ?? defaultMembersApi(opts.appHost, opts.capabilityProviders))
          ?.activeSessionDigest?.(scopedBinding.memberId, scopedBinding.sessionDigest);
      } catch { scoped = false; }
    }
    if (!owner && !scoped)
      return jsonResponse({ error: "unauthorized" }, 401);
    if (!isResourceLedgerTransportSecure(req, opts, server))
      return jsonResponse({ error: "secure-transport-required" }, 403);
    if (method !== "GET") return jsonResponse({ error: "method-not-allowed" }, 405);
    if (!owner && new URL(req.url).search) return jsonResponse({ error: "query-not-allowed" }, 400);
    if (!opts.workerRegistrySnapshot) return jsonResponse({ error: "worker-registry-unavailable" }, 503);
    try {
      const body = projectRemoteElsHosts(opts.workerRegistrySnapshot(), Date.now());
      if (scopedBinding) {
        try {
          if (!remoteElsCapabilities?.bindingFor(presented, remoteElsRequestOrigin(req, opts, server), method, pathname)
            || !await (opts.membersApi ?? defaultMembersApi(opts.appHost, opts.capabilityProviders))
            ?.activeSessionDigest?.(scopedBinding.memberId, scopedBinding.sessionDigest))
            return jsonResponse({ error: "unauthorized" }, 401);
        } catch { return jsonResponse({ error: "unauthorized" }, 401); }
      }
      return new Response(JSON.stringify(body), { status: 200, headers: {
        "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
      } });
    } catch {
      return jsonResponse({ error: "worker-registry-unavailable" }, 503);
    }
  }

  // Warm-pool pool declarations are authoritative in the Nexus resource ledger.
  // Machine credentials can read only declarations that include their host; owner bearer can publish declarations.
  if (pathname === "/v1/resource-ledger/pools") {
    if (method === "GET") {
      if (!isResourceLedgerTransportSecure(req, opts, server)) {
        debug.log(
          "resource-ledger.auth",
          "request-refused",
          { reason: "secure-transport-required" },
          { level: "warn" },
        );
        return jsonResponse({ error: "secure-transport-required" }, 403);
      }
      const offered = req.headers.get("authorization");
      const presented = offered?.startsWith("Bearer ")
        ? offered.slice(7).trim()
        : "";
      const machine = presented
        ? machineForExpiringToken(presented, effectiveInstanceRoot())
        : undefined;
      if (!machine) {
        debug.log(
          "resource-ledger.auth",
          "request-refused",
          { reason: "unauthorized" },
          { level: "warn" },
        );
        return jsonResponse({ error: "unauthorized" }, 401);
      }
      return handleResourceLedgerPoolsApi(machine);
    }
    if (method === "POST") {
      if (!opts.metaApi || !checkAuth(req, opts.metaApi))
        return jsonResponse({ error: "unauthorized" }, 401);
      return handleResourceLedgerPoolDeclarationPost(req);
    }
    return jsonResponse({ error: "method-not-allowed" }, 405);
  }

  // Host heartbeats are accepted only over the protected machine transport and are bound to their expiring machine token.
  if (pathname === "/v1/resource-ledger/host-readiness") {
    if (method !== "POST" && method !== "GET")
      return jsonResponse({ error: "method-not-allowed" }, 405);
    if (!isResourceLedgerTransportSecure(req, opts, server))
      return jsonResponse({ error: "secure-transport-required" }, 403);
    const offered = req.headers.get("authorization");
    const presented = offered?.startsWith("Bearer ")
      ? offered.slice(7).trim()
      : "";
    const machine = presented
      ? machineForExpiringToken(presented, effectiveInstanceRoot())
      : undefined;
    if (!machine) return jsonResponse({ error: "unauthorized" }, 401);
    return handleResourceLedgerHostReadinessPost(req, machine);
  }

  // HOST-CHANGE-RECORD: a machine change recorded from another machine lands in the HQ ledger (machine token · same as the heartbeat).
  if (pathname === HOST_CHANGE_ROUTE) {
    if (method !== "POST")
      return jsonResponse({ error: "method-not-allowed" }, 405);
    if (!isResourceLedgerTransportSecure(req, opts, server))
      return jsonResponse({ error: "secure-transport-required" }, 403);
    const offered = req.headers.get("authorization");
    const presented = offered?.startsWith("Bearer ")
      ? offered.slice(7).trim()
      : "";
    const machine = presented
      ? machineForExpiringToken(presented, effectiveInstanceRoot())
      : undefined;
    if (!machine) return jsonResponse({ error: "unauthorized" }, 401);
    const { handleHostChangePost } = await import("../world/hosts-api.js");
    return handleHostChangePost(req, machine);
  }

  // Installed-sha host heartbeats land in the central hosts list; identity comes from the expiring machine token.
  if (pathname === "/v1/hosts/heartbeat") {
    if (method !== "POST")
      return jsonResponse({ error: "method-not-allowed" }, 405);
    if (!isResourceLedgerTransportSecure(req, opts, server))
      return jsonResponse({ error: "secure-transport-required" }, 403);
    const offered = req.headers.get("authorization");
    const presented = offered?.startsWith("Bearer ")
      ? offered.slice(7).trim()
      : "";
    const machine = presented
      ? machineForExpiringToken(presented, effectiveInstanceRoot())
      : undefined;
    if (!machine) return jsonResponse({ error: "unauthorized" }, 401);
    return handleHostsHeartbeatPost(req, machine);
  }

  if (pathname === HQ_LLM_PROXY_PATH) {
    const bearer = /^Bearer\s+(\S+)$/i.exec(
      req.headers.get("authorization") ?? "",
    )?.[1];
    // A short-lived member bearer still carries paid capability and request content.
    // Never accept it over remote plaintext, even inside the tailnet.
    if (bearer?.startsWith("emt_") && !secureMemberTransport(req, opts, server))
      return jsonResponse({ error: "secure-transport-required" }, 403);
    const membersApi =
      opts.membersApi ??
      defaultMembersApi(opts.appHost, opts.capabilityProviders);
    const peer = (
      server as BunServerLike & {
        requestIP?: (request: Request) => { address: string } | null;
      }
    ).requestIP?.(req)?.address;
    const memberToken = await membersApi?.memberForScope?.(req, "llm.proxy", peer);
    const host = req.headers.get("host") ?? new URL(req.url).host;
    const tailPeer =
      !!peer &&
      (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(peer) ||
        /^fd7a:115c:a1e0:/i.test(peer));
    const tailHost =
      /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}(?::\d+)?$/.test(
        host,
      ) ||
      /^\[fd7a:115c:a1e0:[0-9a-f:]+\](?::\d+)?$/i.test(host) ||
      /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.ts\.net(?::\d+)?$/i.test(host);
    return handleHqLlmProxy(req, {
      tailnet: () => tailPeer && tailHost,
      authorize: (request) =>
        !!memberToken ||
        (!!opts.metaApi &&
          opts.metaApi.noAuth !== true &&
          checkAuth(request, opts.metaApi) &&
          bearerCredential(request, opts.metaApi) === "bearer-match"),
      machine: (request) => {
        if (memberToken) return peer;
        const token = request.headers.get("x-elanous-machine-token");
        return token
          ? machineForExpiringToken(token, effectiveInstanceRoot())
          : undefined;
      },
      record: opts.llmProxySimulation?.record ?? recordLlmProxyCall,
      run:
        opts.llmProxySimulation?.run ??
        (async (messages, llmOpts) => {
          const configured = getUserConfig();
          const billing = codexOAuthAvailable()
            ? ("subscription" as const)
            : ("api" as const);
          const model = llmOpts.model ?? "gpt-6.1-terra";
          if (!/^(?:gpt-|codex-)[A-Za-z0-9._-]+$/.test(model))
            throw new Error("unsupported proxy model");
          const provider = await getProviderForConfigAsync(
            {
              ...configured,
              llm: {
                ...configured.llm,
                provider: "openai-codex",
                model,
                apiKey: undefined,
                baseUrl: undefined,
              },
            },
            model,
            async (id) =>
              id === "OPENAI_API_KEY"
                ? ((await getSecretAsync("cred:openai.api_key")) ??
                  (await getSecretAsync(id)))
                : getSecretAsync(id),
          );
          let usage: import("../../prompt-cache/types.js").LLMUsage = {};
          async function* events() {
            for await (const event of provider.streamChat!(messages, {
              ...llmOpts,
              signal: llmOpts.signal,
              onUsage: (value) => {
                Object.assign(usage, value);
              },
            })) {
              if (event.type === "usage") Object.assign(usage, event.usage);
              yield event;
            }
          }
          return { events: events(), usage, billing };
        }),
    });
  }

  if (pathname === "/v1/internal/relay-usage") {
    if (method !== "POST" || !secureMemberTransport(req, opts, server))
      return jsonResponse({ error: "not-found" }, 404);
    const membersApi = opts.membersApi ?? defaultMembersApi(opts.appHost);
    return membersApi?.handleRelayUsage?.(req) ?? jsonResponse({ error: "not-found" }, 404);
  }

  if (pathname === "/v1/tokens/introspect") {
    if (method !== "POST")
      return jsonResponse({ error: "method-not-allowed" }, 405);
    if (!secureMemberTransport(req, opts, server))
      return jsonResponse({ error: "secure-transport-required" }, 403);
    const audience = new URL(req.url).searchParams.get("audience");
    if (!audience || !/^[a-f0-9]{64}$/.test(audience))
      return jsonResponse({ error: "invalid-request" }, 400);
    const membersApi = opts.membersApi ?? defaultMembersApi(opts.appHost);
    let member: Awaited<ReturnType<NonNullable<MembersApi["memberForScope"]>>> | undefined;
    try { member = await relayStoreDeadline(() => membersApi?.memberForScope?.(req, "relay.connect", audience)); }
    catch { return jsonResponse({ error: "member-store-unavailable" }, 503); }
    let monthLimit: "free" | "unlimited" = "free";
    if (member) {
      try { if (await relayStoreDeadline(() => membersApi?.relayMonthLimit?.(member!.memberId)) === "unlimited") monthLimit = "unlimited"; }
      catch { /* A missing or unavailable plan never grants an exemption. */ }
    }
    return member
      ? new Response(JSON.stringify({ memberId: member.memberId,
          monthLimit }), {
          status: 200,
          headers: {
            "content-type": "application/json",
            "cache-control": "no-store",
          },
        })
      : jsonResponse({ error: "unauthorized" }, 401);
  }
  if (pathname === "/v1/tokens") {
    // The member key is long-lived. A loopback peer can also be a remote TLS edge,
    // so peer address alone cannot prove the client-to-edge leg was encrypted.
    if (!secureMemberTransport(req, opts, server))
      return jsonResponse({ error: "secure-transport-required" }, 403);
    const membersApi =
      opts.membersApi ??
      defaultMembersApi(opts.appHost, opts.capabilityProviders);
    return membersApi?.handleToken
      ? await membersApi.handleToken(req)
      : jsonResponse({ error: "members-not-configured" }, 503);
  }

  // Default-deny for every `/v1/` path that is not on PUBLIC_ROUTES.
  // Reuses checkAuth (same-origin exemption + constant-time bearer).
  // setupMode is not implemented on this server (P24b) — pass false.
  // Per-route checkAuth calls below stay in place.
  // OPTIONS is a CORS preflight and cannot carry Authorization; existing
  // handlers answer it themselves, so the gate does not swallow it.
  // Without metaApi, only the owner bearer may reach these runtime-less
  // meta-API stubs. All other private paths remain default-denied.
  const runtimeLessMetaRoute =
    !opts.metaApi &&
    ((method !== "GET" &&
      method !== "OPTIONS" &&
      (pathname === "/v1/nexus/tabs" ||
        pathname.startsWith("/v1/nexus/tabs/"))) ||
      (method === "GET" &&
        ([
          "/v1/simulations",
          "/v1/tools",
          "/v1/intake",
          "/v1/sessions",
          "/v1/control-signals",
          "/v1/turns/last/screenshot",
        ].includes(pathname) ||
          pathname.startsWith("/v1/recordings/"))) ||
      (method === "POST" &&
        ([
          "/v1/intake",
          "/v1/sessions/external",
          "/v1/control-signals",
          "/v1/prompt",
        ].includes(pathname) ||
          pathname.startsWith("/v1/hitl/callback/"))));
  const graphWebhookSelfVerified = isSelfVerifiedGraphWebhookRequest(
    method,
    pathname,
    opts.workflowDaemon,
  );
  // These three board actions use a verified member, not a person supplied by the request.
  // Handle them before default-deny so an absent person and a different person are indistinguishable.
  if (method === "POST" && pathname.startsWith(DESIGN_BOARD_PATH_PREFIX)) {
    let action: unknown;
    try { action = (await req.clone().json() as { action?: unknown })?.action; } catch { /* normal board handler */ }
    if (action === "one-line-start" || action === "one-line-state" || action === "one-line-pick" || action === "design-order-start" || action === "design-order-list" || action === "design-order-retry") {
      let person: string | null = null;
      try {
        const members = opts.membersApi ?? defaultMembersApi(opts.appHost, opts.capabilityProviders);
        const passed = !!opts.metaApi && checkAuth(req, opts.metaApi);
        // A server with members needs the signed-in one: the owner's key alone names nobody there.
        // One person's own computer has no members, so its owner is the person.
        if (members) person = passed ? (await members.sessionBinding?.(req))?.memberId ?? null : null;
        else if (passed && ownerCredentialAuth(req)) person = "owner";
      } catch { /* fail closed */ }
      return handleDesignBoards(req, pathname, { ...opts.designBoardsDeps, person });
    }
  }
  // ROOMS-LEDGER-P0 — Rooms answer their own identity (owner bearer or member session) before the default gate.
  const roomsRoute = pathname === "/v1/rooms" || pathname.startsWith("/v1/rooms/");
  if (roomsRoute && method !== "OPTIONS") {
    const response = await nexusRoomsApi(opts).handle(req);
    if (response) return response;
  }
  const orgMarketRoute =
    !!opts.orgMarketApi &&
    (pathname === "/v1/members/me/markets" ||
      /^\/v1\/orgs\/[a-zA-Z0-9_-]{1,64}\/market\/(index\.json|marketplace\.json|index\.sig)$/.test(
        pathname,
      ));
  const enterpriseMemberRoute = pathname === SPACE_HOME_PATH || isOrgMarketPath(pathname) || isEnterpriseBucketPath(pathname) ||
    isEnterpriseAppSharePath(pathname);
  if (
    method !== "OPTIONS" &&
    pathname.startsWith("/v1/") &&
    !isPublicRoute(method, pathname, { setupMode: false }) &&
    !graphWebhookSelfVerified &&
    !orgMarketRoute &&
    !enterpriseMemberRoute &&
    !(
      pathname === "/v1/events" &&
      (() => {
        const topics = (url.searchParams.get("topics") ?? "")
          .split(",")
          .map((topic) => topic.trim())
          .filter(Boolean);
        return (
          topics.length > 0 &&
          topics.every(
            (topic) =>
              topic === "board.card" ||
              topic === "briefing.ready" ||
              topic === "scrap.summary.result",
          )
        );
      })()
    )
  ) {
    const fallbackToken = runtimeLessMetaRoute
      ? ensureAuthToken().token
      : undefined;
    const offered = req.headers.get("authorization");
    const fallbackAuthorized =
      fallbackToken !== undefined &&
      offered?.startsWith("Bearer ") === true &&
      compareTokenConstTime(
        offered.slice("Bearer ".length).trim(),
        fallbackToken,
      );
    const graphPeerAuthorized =
      (method === "GET" || method === "PUT") &&
      graphAccessForRequest(
        pathname,
        method,
        offered?.startsWith("Bearer ") ? offered.slice(7).trim() : null,
      );
    const pluginOperator =
      method === "GET" &&
      !!opts.metaApi &&
      operatorSignal(req, opts.metaApi).operatorSource === "op-proxy" &&
      hasDeclaredPluginHttpGet(BUILTIN_DIR, pathname);
    // WEBCHAT-SESSION-HISTORY-PERSIST — 신뢰채널 회원의 대화 목록·내용 읽기는 기본 거부를
    // 지나 sessions-store 로 간다. 거기서 회원 스코프(자기 소유 세션만)로 답한다.
    const webChatSessionRead =
      !!opts.metaApi &&
      (relayHostSessionReadRouteAllowed(req) || relayHostSessionWriteRouteAllowed(req)) &&
      relayHostWebChatMember(req, opts.metaApi) !== undefined;
    if (
      !(opts.metaApi ? checkAuth(req, opts.metaApi) : fallbackAuthorized) &&
      !graphPeerAuthorized &&
      !pluginOperator &&
      !webChatSessionRead
    ) {
      const name =
        method === "POST" &&
        (pathname === "/v1/tasks" || pathname === "/v1/reports/ingest") &&
        opts.metaApi
          ? matchIngestAuthorization(req)?.name
          : undefined;
      if (name === undefined) {
        debug.log("nexus.auth", "default-deny", { method, pathname });
        // MCP 클라이언트(Claude Code)에게는 «할 일»을 말한다 — 안 그러면 OAuth 로 가서 /register 405 를 만난다.
        if (pathname === "/v1/mcp")
          return mcpUnauthorizedResponse(new URL(req.url).origin);
        return jsonResponse({ error: "unauthorized" }, 401);
      }
      debug.log("nexus.auth", "ingest-token", { name, pathname });
    }
  }
  // SAVED-THINGS — 갈무리 on this computer, for its owner alone. A signed-in member's own list comes with the member server (내부 문서 `SAVED-THINGS`).
  if (pathname === SAVED_PATH || pathname.startsWith(`${SAVED_PATH}/`)) {
    if (method === "OPTIONS") return corsPreflight("GET, POST, OPTIONS");
    if (!opts.metaApi || !checkAuth(req, opts.metaApi) || !ownerCredentialAuth(req)) return jsonResponse({ error: "not-here-yet" }, 403);
    const { savedApi } = await import("./saved.js");
    return (await savedApi(nexusRootDir())).handle(req);
  }
  if (pathname === QUICK_FILES_PATH) {
    if (method === "OPTIONS") return corsPreflight("GET, OPTIONS");
    if (!opts.metaApi || !checkAuth(req, opts.metaApi) || !ownerCredentialAuth(req)) return jsonResponse({ error: "not-owner" }, 403);
    return (await import("./quick-files.js")).handleQuickFiles(req);
  }
  // QUICK-LINKS — the computer owner's desktop links.
  if (pathname === QUICK_LINKS_PATH || pathname === `${QUICK_LINKS_PATH}/fill`) {
    if (method === "OPTIONS") return corsPreflight("GET, POST, DELETE, OPTIONS");
    if (!opts.metaApi || !checkAuth(req, opts.metaApi) || !ownerCredentialAuth(req)) return jsonResponse({ error: "not-owner" }, 403);
    return (await import("./quick-links.js")).handleQuickLinks(req, getElanousConfigDir());
  }
  // BOX-FINDS-MY-FILES-AND-PROGRAMS — owner-only local program/file search and open/phone-offer.
  if (pathname === QUICK_FIND_PATH) {
    if (method === "OPTIONS") return corsPreflight("GET, OPTIONS");
    if (!opts.metaApi || !checkAuth(req, opts.metaApi) || !ownerCredentialAuth(req)) return jsonResponse({ error: "not-owner" }, 403);
    return (await import("./quick-find.js")).handleQuickFind(req);
  }
  if (pathname === QUICK_OPEN_PATH) {
    if (method === "OPTIONS") return corsPreflight("POST, OPTIONS");
    if (!opts.metaApi || !checkAuth(req, opts.metaApi) || !ownerCredentialAuth(req)) return jsonResponse({ error: "not-owner" }, 403);
    return (await import("./quick-find.js")).handleQuickOpen(req);
  }
  // MAP-PLACE-BOOK-BY-DISTRICT — owner-only local shop lookup by district.
  if (pathname === PLACES_LOOKUP_PATH) {
    if (method === "OPTIONS") return corsPreflight("POST, OPTIONS");
    if (!opts.metaApi || !checkAuth(req, opts.metaApi) || !ownerCredentialAuth(req)) return jsonResponse({ error: "not-owner" }, 403);
    return (await import("./places.js")).handlePlacesLookup(req, getElanousConfigDir());
  }
  if (pathname === `${ACTIONS_PATH}/chosen`) {
    if (method === "OPTIONS") return corsPreflight("POST, OPTIONS");
    if (!opts.metaApi || !checkAuth(req, opts.metaApi) || !ownerCredentialAuth(req)) return jsonResponse({ error: "unauthorized" }, 401);
    if (method !== "POST") return jsonResponse({ error: "method-not-allowed" }, 405);
    const body = await req.json().catch(() => null) as { actions?: unknown } | null;
    try {
      const { saveChosenActions } = await import("../../actions/chosen.js");
      return saveChosenActions(nexusRootDir(), body?.actions) ? jsonResponse({ ok: true }) : jsonResponse({ error: "invalid-selection" }, 400);
    } catch { return jsonResponse({ error: "selection-unavailable" }, 503); }
  }
  // PHONE-ACTIONS-ONE-LIST — what a button of the owner may do. Each step goes through this router again as who pressed.
  if (pathname === ACTIONS_PATH || pathname === `${ACTIONS_PATH}/run`) {
    if (method === "OPTIONS") return corsPreflight("GET, POST, OPTIONS");
    if (!opts.metaApi || !checkAuth(req, opts.metaApi) || !ownerCredentialAuth(req)) return jsonResponse({ error: "unauthorized" }, 401);
    const { root, pressed, going } = eventRulesPlace(opts), inside = await insideAs(req, opts, server, devProxyRef, bind);
    return (await import("./actions.js")).handleActions(req, { root, work: pressed, ownCall: opts.actionOwnCall }, { inside, runs: going });
  }
  if (pathname === "/v1/quick/said") {
    if (method === "OPTIONS") return corsPreflight("GET, POST, DELETE, OPTIONS");
    if (!opts.metaApi || !checkAuth(req, opts.metaApi) || !ownerCredentialAuth(req)) return jsonResponse({ error: "not-owner" }, 403);
    return (await import("./quick-said.js")).handleQuickSaid(req, nexusRootDir());
  }
  // QUICK-TEXTS — one owner-only store for every chat surface.
  if (pathname === QUICK_TEXTS_PATH || pathname.startsWith(`${QUICK_TEXTS_PATH}/`)) {
    if (method === "OPTIONS") return corsPreflight("GET, POST, DELETE, OPTIONS");
    if (!opts.metaApi || !checkAuth(req, opts.metaApi) || !ownerCredentialAuth(req)) return jsonResponse({ error: "not-owner" }, 403);
    return (await import("./quick-texts.js")).handleQuickTexts(req, nexusRootDir(), getElanousConfigDir());
  }
  if (pathname === COPIED_THINGS_PATH) {
    if (method === "OPTIONS") return corsPreflight("GET, POST, DELETE, OPTIONS");
    if (!opts.metaApi || !checkAuth(req, opts.metaApi) || !ownerCredentialAuth(req)) return jsonResponse({ error: "not-owner" }, 403);
    const { copiedThingsServiceFor, handleQuickCopied } = await import("./quick-copied.js");
    return handleQuickCopied(req, nexusRootDir(), copiedThingsServiceFor(nexusRootDir()));
  }
  if (pathname === GLANCE_PATH) {
    if (method === "OPTIONS") return corsPreflight("GET, OPTIONS");
    if (!opts.metaApi || !checkAuth(req, opts.metaApi) || !["bearer-match", "temp-token"].includes(bearerCredential(req, opts.metaApi) ?? ""))
      return jsonResponse({ error: "unauthorized" }, 401);
    return (await import("./glance.js")).handleGlance(req, nexusRootDir());
  }
  // EVENT-RULES — the owner's automation rules on this computer.
  if (pathname === `${EVENT_RULES_PATH}/propose`) {
    if (method === "OPTIONS") return corsPreflight("POST, OPTIONS");
    if (!opts.metaApi || !checkAuth(req, opts.metaApi) || !ownerCredentialAuth(req)) return jsonResponse({ error: "not-owner" }, 403);
    return (await import("./event-rules.js")).eventRulesApi(eventRulesPlace(opts)).propose(req);
  }
  if (pathname === EVENT_RULES_PATH) {
    if (method === "OPTIONS") return corsPreflight("GET, POST, OPTIONS");
    if (!opts.metaApi || !checkAuth(req, opts.metaApi) || !ownerCredentialAuth(req)) return jsonResponse({ error: "not-owner" }, 403);
    return (await import("./event-rules.js")).eventRulesApi(eventRulesPlace(opts)).owner(req);
  }
  // LIVE-EYES-TALK — a live talk about the window in front: for the owner of this computer alone.
  if (pathname === "/v1/live-eyes") {
    if (method === "OPTIONS") return corsPreflight("GET, POST, OPTIONS");
    if (!opts.metaApi || !checkAuth(req, opts.metaApi) || !ownerCredentialAuth(req)) return jsonResponse({ error: "not-owner" }, 403);
    return (await import("./live-eyes.js")).handleLiveEyes(req);
  }
  if (pathname === "/v1/desktop/capsules/stop") {
    if (method === "OPTIONS") return corsPreflight("POST, OPTIONS");
    if (!opts.metaApi || opts.metaApi.noAuth || bearerCredential(req, opts.metaApi) !== "bearer-match")
      return jsonResponse({ error: "not-owner" }, 403);
    const { handleDesktopCapsuleStop } = await import("./desktop-capsule-stop.js");
    const response = await handleDesktopCapsuleStop(req, effectiveInstanceRoot(), opts.workerRegistrySnapshot);
    response.headers.set("access-control-allow-origin", "*");
    return response;
  }
  if (pathname === MISSION_WORKBENCH_PATH) {
    if (method === "OPTIONS") return corsPreflight("GET, POST, OPTIONS");
    if (!opts.metaApi || opts.metaApi.noAuth || bearerCredential(req, opts.metaApi) !== "bearer-match")
      return jsonResponse({ error: "Mission workbench requires owner access." }, 403);
    const { handleMissionWorkbench } = await import("./mission-workbench-route.js");
    const response = await handleMissionWorkbench(req, effectiveInstanceRoot(), opts.workerRegistrySnapshot);
    response.headers.set("access-control-allow-origin", "*");
    return response;
  }
  if (pathname === ELS_POPUP_TERMINAL_PATH) {
    if (!opts.metaApi || opts.metaApi.noAuth || bearerCredential(req, opts.metaApi) !== "bearer-match")
      return jsonResponse({ error: "Terminal owner access is required." }, 403);
    const { handleElsPopupTerminal } = await import("./els-popup-terminal-route.js");
    return handleElsPopupTerminal(req, effectiveInstanceRoot());
  }
  if (pathname === "/v1/desktop/elan-sim") {
    if (method === "OPTIONS") return corsPreflight("GET, POST, OPTIONS");
    const { handleDesktopElanSim } = await import("./desktop-elan-sim.js");
    const response = await handleDesktopElanSim(req, request => !!opts.metaApi && checkAuth(request, opts.metaApi));
    response.headers.set("access-control-allow-origin", "*");
    return response;
  }
  // SHARE-INTO-CHAT-AND-ROOM — the share sheet of the phone app: the places, and putting a thing there. Only for the owner of this
  // computer; each step goes through this same router again with the caller's own credential.
  if (pathname === "/v1/share") {
    if (method === "OPTIONS") return corsPreflight("GET, POST, OPTIONS");
    if (!opts.metaApi || !checkAuth(req, opts.metaApi) || !ownerCredentialAuth(req)) return jsonResponse({ error: "unauthorized" }, 401);
    const [{ handleShare }, { resolveAttachmentPath }, { operationalChat }, { answerRings }] = await Promise.all([
      import("../../share/share-door.js"), import("../../boot/attachment-store.js"), import("../../share/operational-chat.js"), import("../../notices/share-answer.js")]);
    return handleShare(req, { filePath: resolveAttachmentPath, operational: operationalChat, rings: () => answerRings(requestDevice(req)), inside: await insideAs(req, opts, server, devProxyRef, bind) });
  }
  if (pathname === DESKTOP_ELAN_CARDS_PATH) {
    const { handleDesktopElanCards } = await import("./desktop-elan-cards.js");
    const { effectiveInstanceRoot } = await import("../../instance/resolve.js");
    const { fileURLToPath } = await import("node:url");
    return handleDesktopElanCards(req, {
      authorize: (request) => !!opts.metaApi && checkAuth(request, opts.metaApi),
      ownerProof: (request) => ownerCredentialAuth(request),
      stateRoot: effectiveInstanceRoot(),
      agentsDir: fileURLToPath(new URL("../../../graphs/loop-agents", import.meta.url)),
    });
  }
  // DESKTOP-AGENTS-ROUTE — the desktop Agents list (slice 1 model over the federated els ls) and its stop door.
  // GET passed the /v1 default gate above; stop also needs the operator (the els door allows a seatless caller).
  if (pathname === DESKTOP_CAPSULE_DETAIL_PATH) {
    return handleCapsuleDetail(req, !!opts.metaApi && checkAuth(req, opts.metaApi) && ownerCredentialAuth(req), opts.capsuleDetailSource);
  }
  if (pathname === ELS_AGENTS_PATH) {
    if (method !== "GET") return jsonResponse({ error: "method-not-allowed" }, 405);
    const answer = await elsAgentsRoute(opts.subagentUx).list();
    return jsonResponse(answer.body, answer.status);
  }
  if (pathname === ELS_AGENTS_STOP_PATH) {
    if (method !== "POST") return jsonResponse({ error: "method-not-allowed" }, 405);
    if (!opts.metaApi) return jsonResponse({ error: "meta-api-not-wired" }, 503);
    const signal = operatorSignal(req, opts.metaApi);
    const credential = bearerCredential(req, opts.metaApi);
    if (!signal.operator || (signal.operatorSource !== "op-proxy" && credential !== "bearer-match" && credential !== "temp-token"))
      return jsonResponse({ error: "forbidden" }, 403);
    if (req.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json")
      return jsonResponse({ error: "json-required" }, 415);
    let stopBody: unknown;
    try {
      stopBody = JSON.parse(await req.text()); // body size: the server-wide maxRequestBodySize (FIELD_SERVER_MAX_BODY_BYTES)
    } catch { return jsonResponse({ error: "invalid-json" }, 400); }
    const answer = await elsAgentsRoute().stop(stopBody);
    return jsonResponse(answer.body, answer.status);
  }
  // DESKTOP-AGENTS-ANSWER — one answer to a pane's approval card (APPROVAL-ONE-CARD-MANY-SURFACES). The same operator gate as
  // stop: the card store records the operator source as the human attestation (`desktop:<source>`).
  if (pathname === ELS_AGENTS_ANSWER_PATH) {
    if (method !== "POST") return jsonResponse({ error: "method-not-allowed" }, 405);
    if (!opts.metaApi) return jsonResponse({ error: "meta-api-not-wired" }, 503);
    const signal = operatorSignal(req, opts.metaApi);
    const credential = bearerCredential(req, opts.metaApi);
    if (!signal.operator || (signal.operatorSource !== "op-proxy" && credential !== "bearer-match" && credential !== "temp-token"))
      return jsonResponse({ error: "forbidden" }, 403);
    if (req.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json")
      return jsonResponse({ error: "json-required" }, 415);
    let answerBody: unknown;
    try {
      answerBody = JSON.parse(await req.text()); // body size: the server-wide maxRequestBodySize (FIELD_SERVER_MAX_BODY_BYTES)
    } catch { return jsonResponse({ error: "invalid-json" }, 400); }
    const answer = await elsAgentsRoute().answer(answerBody, signal.operatorSource === "op-proxy" ? "op-proxy" : credential ?? "operator", (q) => fingerGap(req, answerBody, q).gap);
    return jsonResponse(answer.body, answer.status);
  }
  if (pathname === COMPANY_SPACE_JOIN_PATH) {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi) || !ownerCredentialAuth(req)) {
      return jsonResponse({ error: "unauthorized" }, 401);
    }
    return forwardCompanySpaceJoin(req, readTuiMemberSession(
      tuiMemberSessionPath(elanousConfigDir(), process.env.ELANOUS_MEMBER_SESSION_FILE),
    ));
  }
  if ((pathname === MEMBER_ORG_CODE_PATH || pathname === RELAY_HANDLE_CLAIM_PATH) && req.headers.has("authorization") &&
      !secureMemberTransport(req, opts, server)) {
    return jsonResponse({ error: "secure-transport-required" }, 403);
  }
  if (orgMarketRoute && opts.orgMarketApi) {
    const memberPolicy = opts.membersApi ?? defaultMembersApi(opts.appHost, opts.capabilityProviders);
    if (await memberPolicy?.authMethodForRequest?.(req) === 'email')
      return jsonResponse({ error: 'google-signin-required-for-company' }, 403);
    const response = await opts.orgMarketApi.handle(req);
    if (response) return response;
  }
  if (
    enterpriseMemberRoute ||
    pathname.startsWith("/v1/members") ||
    pathname.startsWith("/v1/member/keys") ||
    pathname.startsWith("/v1/member/tokens") ||
    (pathname.startsWith("/v1/sites/") && publishedPagesSet())
  ) {
    const membersApi =
      opts.membersApi ??
      defaultMembersApi(opts.appHost, opts.capabilityProviders);
    if (!membersApi)
      return jsonResponse({ error: "members-not-configured" }, 503);
    const socketAddress = (
      server as BunServerLike & {
        requestIP?: (request: Request) => { address: string } | null;
      }
    ).requestIP?.(req)?.address;
    let networkKey = socketAddress ?? "unknown";
    // This entry is served behind the local Caddy reverse proxy. Trust one
    // forwarded address only when the immediate socket is that loopback proxy;
    // never let a direct caller select another caller's rate bucket.
    if (
      (pathname.startsWith("/v1/members/connect/") || pathname === "/v1/members/email-code/request" || pathname === "/v1/members/desktop/start") &&
      (socketAddress === "127.0.0.1" || socketAddress === "::1")
    ) {
      const forwarded = req.headers.get("x-forwarded-for");
      const real = req.headers.get("x-real-ip");
      const candidate = forwarded ?? real;
      networkKey =
        candidate &&
        !candidate.includes(",") &&
        candidate.trim() === candidate &&
        isIP(candidate) !== 0 &&
        (!forwarded || !real || real === forwarded)
          ? candidate
          : "unknown";
    }
    // The trusted local TLS edge forwards an HTTP request to Bun. Only its
    // authenticated proof may restore the public HTTPS URL for approval pages.
    const approvalId =
      "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
    const approvalPath =
      (method === "POST" &&
        pathname === "/v1/members/deployment-approvals/intents") ||
      (method === "POST" &&
        new RegExp(
          `^/v1/members/deployment-approvals/intents/${approvalId}/poll$`,
        ).test(pathname)) ||
      (method === "GET" &&
        new RegExp(`^/v1/members/deployment-approvals/${approvalId}$`).test(
          pathname,
        )) ||
      (method === "POST" &&
        new RegExp(
          `^/v1/members/deployment-approvals/${approvalId}/approve$`,
        ).test(pathname));
    const officialApprovalRequest =
      approvalPath &&
      opts.trustedTlsEdge?.origin === OFFICIAL_MEMBER_ORIGIN &&
      new URL(req.url).protocol === "http:" &&
      secureMemberTransport(req, opts, server)
        ? new Request(
            new URL(url.pathname + url.search, OFFICIAL_MEMBER_ORIGIN),
            req,
          )
        : req;
    const response = await membersApi.handle(
      officialApprovalRequest,
      networkKey,
    );
    if (response) return response;
  }
  if (pathname === "/v1/telegram/member-enrollment") {
    if (method !== "POST")
      return jsonResponse({ error: "method not allowed" }, 405);
    if (!opts.scraps) return jsonResponse({ error: "scraps-not-wired" }, 503);
    const membersApi =
      opts.membersApi ??
      defaultMembersApi(opts.appHost, opts.capabilityProviders);
    if (!membersApi)
      return jsonResponse({ error: "members-not-configured" }, 503);
    const headers = new Headers();
    for (const name of ["cookie", "origin", "authorization"]) {
      const value = req.headers.get(name);
      if (value) headers.set(name, value);
    }
    const profileResponse = await membersApi.handle(
      new Request(new URL("/v1/members", req.url), { headers }),
      "unknown",
    );
    const profile = profileResponse?.ok
      ? ((await profileResponse.json()) as { member?: { id?: unknown } })
      : null;
    let memberId = profile?.member?.id;
    if (typeof memberId !== "string" || !memberId) {
      const ownerResponse = await membersApi.handle(
        new Request(new URL("/v1/members/owner", req.url), { headers }),
        "unknown",
      );
      const owner = ownerResponse?.ok
        ? ((await ownerResponse.json()) as { memberId?: unknown })
        : null;
      memberId = owner?.memberId;
    }
    if (typeof memberId !== "string" || !memberId)
      return jsonResponse({ error: "unauthorized" }, 401);
    // What Telegram saves asks the member file from before the member database, so a new connection would do nothing.
    if (memberDatabaseIsSet())
      return jsonResponse({ error: "telegram-paused", message: notReadySentence(req.headers.get("accept-language")) }, 503);
    return jsonResponse({
      code: issueTelegramMemberCode(opts.scraps.instanceRoot, memberId),
      expiresInSeconds: 600,
    });
  }
  if (
    pathname === "/v1/members/files/share-links" ||
    pathname === "/v1/members/files/share-links/reissue" ||
    pathname === "/v1/members/files/share-links/revoke" ||
    pathname.startsWith("/v1/share-links/")
  ) {
    if (!opts.memberFileShare) {
      return jsonResponse({ error: "member-file-share-not-wired" }, 503);
    }
    const membersApi =
      opts.membersApi ??
      defaultMembersApi(opts.appHost, opts.capabilityProviders);
    return handleMemberFileShareRequest(req, {
      ...opts.memberFileShare,
      resolveOwner: async (shareRequest) => {
        if (!membersApi) return null;
        const ownerUrl = new URL("/v1/members/owner", shareRequest.url);
        const headers = new Headers();
        for (const name of ["cookie", "origin", "authorization"]) {
          const value = shareRequest.headers.get(name);
          if (value) headers.set(name, value);
        }
        const ownerRequest = new Request(ownerUrl, { method: "GET", headers });
        const ownerResponse = await membersApi.handle(ownerRequest, "unknown");
        if (!ownerResponse?.ok) return null;
        let owner: unknown;
        try {
          owner = await ownerResponse.json();
        } catch {
          return null;
        }
        if (
          !owner ||
          typeof owner !== "object" ||
          typeof (owner as { memberId?: unknown }).memberId !== "string"
        ) {
          return null;
        }
        return { memberId: (owner as { memberId: string }).memberId };
      },
    });
  }
  if (
    pathname === "/v1/scraps" ||
    pathname === "/v1/scrap-folders" ||
    /^\/v1\/scrap-folders\/[a-f0-9-]{36}$/.test(pathname) ||
    /^\/v1\/scraps\/[a-f0-9]{16}\/(folder|class-date|export|retry)$/.test(
      pathname,
    )
  ) {
    if (!opts.scraps) return jsonResponse({ error: "scraps-not-wired" }, 503);
    const membersApi =
      opts.membersApi ??
      defaultMembersApi(opts.appHost, opts.capabilityProviders);
    if (!membersApi)
      return jsonResponse({ error: "members-not-configured" }, 503);
    return handleScraps(req, {
      ...opts.scraps,
      onSettled: opts.boardEventStore
        ? (memberId, scrapId) =>
            publishAbsorbShareSummaryResults({
              instanceRoot: opts.scraps!.instanceRoot,
              events: opts.boardEventStore!,
              memberId,
              scrapId,
              generateSummary: opts.shareSummaryGenerator,
            })
        : undefined,
      resolveOwner: async (scrapRequest) => {
        const ownerUrl = new URL("/v1/members/owner", scrapRequest.url);
        const headers = new Headers();
        for (const name of ["cookie", "origin", "authorization"]) {
          const value = scrapRequest.headers.get(name);
          if (value) headers.set(name, value);
        }
        const ownerRequest = new Request(ownerUrl, { method: "GET", headers });
        const ownerResponse = await membersApi.handle(ownerRequest, "unknown");
        if (!ownerResponse?.ok) return null;
        let owner: unknown;
        try {
          owner = await ownerResponse.json();
        } catch {
          return null;
        }
        if (
          !owner ||
          typeof owner !== "object" ||
          typeof (owner as { memberId?: unknown }).memberId !== "string"
        )
          return null;
        return { memberId: (owner as { memberId: string }).memberId };
      },
    });
  }
  if (
    pathname === "/v1/scraps/summary-requests" ||
    pathname.startsWith("/v1/scraps/summary-requests/")
  ) {
    if (!opts.scraps || !opts.boardEventStore)
      return jsonResponse({ error: "summary-requests-not-wired" }, 503);
    const membersApi =
      opts.membersApi ??
      defaultMembersApi(opts.appHost, opts.capabilityProviders);
    if (!membersApi)
      return jsonResponse({ error: "members-not-configured" }, 503);
    const api = createAbsorbShareSummaryRequestApi({
      instanceRoot: opts.scraps.instanceRoot,
      events: opts.boardEventStore,
      generateSummary: opts.shareSummaryGenerator,
      ownerForRequest: async (request) => {
        const owner = await resolveVerifiedShareSummaryOwner(
          request,
          membersApi,
        );
        return owner?.memberId ?? null;
      },
    });
    return (await api(req)) ?? jsonResponse({ error: "not-found" }, 404);
  }
  if (
    pathname === "/v1/notes/meeting" ||
    pathname.startsWith("/v1/notes/meeting/")
  ) {
    if (!opts.meetingNotes) {
      return jsonResponse({ error: "meeting-notes-not-wired" }, 503);
    }
    return handleMeetingNotes(req, {
      ...opts.meetingNotes,
      checkAuth: opts.meetingNotes.checkAuth ?? (opts.metaApi ? (r) => checkAuth(r, opts.metaApi!) : undefined),
      metaApi: opts.meetingNotes.metaApi ?? opts.metaApi,
    });
  }
  // OAuth 동적 클라이언트 등록(RFC 7591) — Elanous 는 OAuth 를 쓰지 않는다. 405 대신 «이렇게 등록하라»를 돌려준다.
  if (method === "POST" && pathname === "/register") {
    debug.log("nexus.auth", "oauth-register-rejected", { pathname });
    return oauthRegistrationRejected(new URL(req.url).origin);
  }

  // FU2 (2026-05-12) — root-level browser conveniences. The PWA serves
  // its assets under `/app/*`, but browsers still probe the origin root
  // for `/favicon.ico` and bookmark `/`. Without these two handlers the
  // network panel always carries a noisy 404 on every fresh load, and
  // typing the bare origin in the URL bar lands on a 'not-found' JSON.
  //
  //   GET /favicon.ico       → 204 No Content (silences the probe;
  //                            the PWA's own icon is wired via manifest
  //                            for the installed app surface)
  //   GET /                  → 302 → /app/  (one-hop to the SPA entry)
  if (method === "GET") {
    if (pathname === "/favicon.ico") {
      return new Response(null, { status: 204 });
    }
    if (pathname === "/" || pathname === "") {
      return new Response(null, {
        status: 302,
        headers: { location: "/app/" },
      });
    }
    // ★ 미션 e4f97b(external-markdown) — 게시된 정적 HTML 서빙. POST /v1/publish/markdown 의 게시→열람
    //   왕복 완성. 공개 서빙(게시물은 공개가 목적·dist OTA 처럼 tailscale 경계가 접근제어). 404/410 매핑.
    if (pathname.startsWith("/d/")) {
      const id = pathname.slice(3).split("/")[0] ?? "";
      const { handleMarkdownServe, getDefaultMarkdownPublishService } =
        await import("./markdown-publish.js");
      return handleMarkdownServe(id, getDefaultMarkdownPublishService());
    }
    // Stage B remote-install (2026-05-18) — ad-hoc IPA + manifest.plist
    // OTA distribution. iOS Safari can't attach a bearer header to the
    // itms-services:// manifest fetch, so these endpoints sit outside
    // the auth gate; the Tailscale tailnet boundary is the access
    // control surface. See src/nexus/api/dist.ts for the full why.
    if (pathname === MANIFEST_PATH) {
      const { handleDistManifest } = await import("./dist.js");
      return handleDistManifest(req);
    }
    if (
      pathname === `${IPA_PATH_PREFIX}install` ||
      pathname === IPA_PATH_PREFIX
    ) {
      const { handleDistInstallPage } = await import("./dist.js");
      return handleDistInstallPage(req);
    }
    if (pathname.startsWith(IPA_PATH_PREFIX) && pathname.endsWith(".ipa")) {
      const filename = decodeURIComponent(
        pathname.slice(IPA_PATH_PREFIX.length),
      );
      const { handleDistIpa } = await import("./dist.js");
      return handleDistIpa(req, filename);
    }
  }

  if (pathname === INSIDE_EVENTS_PATH) {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    return handleInsideEvents(req);
  }

  const appInvitationMatch =
    /^\/v1\/nexus\/apps\/([a-z0-9-]+)\/invitations$/.exec(pathname);
  if (appInvitationMatch) {
    if (method !== "POST")
      return jsonResponse({ error: "method-not-allowed" }, 405);
    if (!opts.metaApi || !checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    if (!opts.appHost)
      return jsonResponse({ error: "app-host-not-wired" }, 503);
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return jsonResponse({ error: "invalid-json" }, 400);
    }
    if (!body || typeof body !== "object" || Array.isArray(body))
      return jsonResponse({ error: "invalid-invitation" }, 400);
    const input = body as Record<string, unknown>;
    if (
      typeof input.invitedBy !== "string" ||
      !input.invitedBy.trim() ||
      (input.role !== undefined &&
        (typeof input.role !== "string" ||
          !/^[a-z][a-z0-9_-]{0,63}$/.test(input.role))) ||
      (input.ttlMs !== undefined &&
        (typeof input.ttlMs !== "number" || !Number.isSafeInteger(input.ttlMs)))
    ) {
      return jsonResponse({ error: "invalid-invitation" }, 400);
    }
    try {
      const invitation = opts.appHost.issueInvitation(
        appInvitationMatch[1]!,
        input.invitedBy,
        input.ttlMs as number | undefined,
        input.role as string | undefined,
      );
      return jsonResponse({ invitation }, 201);
    } catch {
      return jsonResponse({ error: "invalid-invitation" }, 400);
    }
  }

  if (pathname === LIVE_SHIPPED_PATH) {
    return handleLiveShipped(req, {
      authorize: (request) =>
        !!opts.metaApi && checkAuth(request, opts.metaApi),
    });
  }
  if (pathname === LIVE_DETAIL_PATH) {
    return handleLiveDetail(req, {
      authorize: (request) =>
        !!opts.metaApi && checkAuth(request, opts.metaApi),
    });
  }

  if (pathname === SEAT_REQUESTS_PATH) {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    return handleSeatRequests(req, opts.seatRequests);
  }

  if (pathname === CONSULT_REQUESTS_PATH) {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    return handleConsultRequests(req, opts.consultRequests);
  }

  if (pathname === "/v1/running/stop") {
    if (!hasOperatorBearer(req, opts)) return jsonResponse({ error: "unauthorized" }, 401);
    if (method !== "POST") return jsonResponse({ error: "method-not-allowed" }, 405);
    return handleRunningStop(req, opts, execRequestRunner);
  }

  if (pathname === "/v1/running") {
    // This list is owner-only: same-origin and member credentials are not enough.
    if (!hasOperatorBearer(req, opts)) return jsonResponse({ error: "unauthorized" }, 401);
    if (method !== "GET") return jsonResponse({ error: "method-not-allowed" }, 405);
    return handleRunningList(req, opts, execRequestRunner);
  }

  if (
    pathname === "/v1/exec-requests" ||
    pathname.startsWith("/v1/exec-requests/")
  ) {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    if (/^\/v1\/exec-requests\/[^/]+\/files\//.test(pathname)) {
      const credential = bearerCredential(req, opts.metaApi);
      if (credential !== "bearer-match" && credential !== "temp-token")
        return jsonResponse({ error: "unauthorized" }, 401);
    }
    return handleExecRequests(req, opts.execRequests ?? execRequestRunner(), undefined, undefined, () => loggedInIphone((server as BunServerLike & {
      requestIP?: (request: Request) => { address: string } | null;
    }).requestIP?.(req)?.address, opts.peerWhois));
  }

  if (
    pathname === SPACE_GOALS_PATH ||
    pathname.startsWith(`${SPACE_GOALS_PATH}/`)
  ) {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    return handleSpaceGoals(req, opts.spaceGoals);
  }

  if (
    pathname === GRAPH_APPROVALS_PATH ||
    pathname.startsWith(`${GRAPH_APPROVALS_PATH}/`)
  ) {
    return handleGraphApprovals(req, {
      authorize: (request) =>
        !!opts.metaApi && checkAuth(request, opts.metaApi),
      authReason: (request) =>
        opts.metaApi ? bearerCredential(request, opts.metaApi) : undefined,
    });
  }
  if (isAppUploadsPath(pathname)) {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi)) {
      return handleAppUploads(req, { authorize: () => false });
    }
    const appUpload = createAppUpload({
      config: resolveStorageConfig(
        getUserConfig() as Parameters<typeof resolveStorageConfig>[0],
      ),
    });
    return handleAppUploads(req, {
      authorize: (request) =>
        !!opts.metaApi && checkAuth(request, opts.metaApi),
      appUpload,
    });
  }
  // 현장 업로드(owner 전용) — GET 목록 · POST 저장. 저장 규칙 정본 = src/field/field-media.ts.
  if (
    (pathname === FIELD_UPLOADS_PATH &&
      (method === "GET" || method === "POST")) ||
    ((pathname === FIELD_REEL_PATH || pathname === FIELD_REEL_FILE_PATH) &&
      method === "GET")
  ) {
    return handleFieldUploads(req, {
      authorize: (request) =>
        !!opts.metaApi && checkAuth(request, opts.metaApi),
      configuredEvent: () => {
        try {
          return getUserConfig().telegram?.fieldDefaultEvent;
        } catch {
          return undefined;
        }
      },
    });
  }
  if (
    pathname === APPROVALS_MERGES_PATH ||
    pathname.startsWith(`${APPROVALS_MERGES_PATH}/`)
  ) {
    return handleMergeApprovals(req, {
      authorize: (request) =>
        !!opts.metaApi && checkAuth(request, opts.metaApi),
    });
  }

  if (pathname === MCP_RESOURCE_ROUTE_PATH && method === "GET") {
    if (!opts.metaApi)
      return jsonResponse({ error: "mcp-resource-route-not-wired" }, 503);
    return handleMcpResourceGet(req, {
      authorize: (request) => checkAuth(request, opts.metaApi!),
      getClients: () => opts.getMcpClients?.(),
    });
  }

  // A phone brings the code of its QR. A headquarters answers that at its Tailnet gate and nowhere else.
  if (pathname === PHONE_CLAIM_PATH && !process.env.ELANOUS_NEXUS_TAILNET_POLICY) return handlePhoneClaim(req);
  if (pathname === PHONE_OPEN_PATH && (method === "GET" || method === "HEAD")) return phoneOpenPage(req);
  if (pathname === PHONE_DIARY_PATH) {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi)) return jsonResponse({ error: "unauthorized" }, 401);
    return handlePhoneDiary(req);
  }
  if (pathname === PHONE_WORK_PATH || pathname === PHONE_WORK_STOP_PATH) {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi)) return jsonResponse({ error: "unauthorized" }, 401);
    return handlePhoneWork(req);
  }
  if (pathname === CREATIVE_WIDGET_ROUTE && method === "POST") {
    return handleCreativeWidget(req, (request) =>
      !!opts.metaApi && checkAuth(request, opts.metaApi) && ownerCredentialAuth(request));
  }

  if (pathname === MCP_WIDGET_CALL_ROUTE_PATH && method === "POST") {
    if (!opts.metaApi)
      return jsonResponse({ error: "mcp-widget-call-route-not-wired" }, 503);
    return handleMcpWidgetCall(req, {
      authorize: (request) => checkAuth(request, opts.metaApi!),
      // Production boot supplies getMcpClients. A lone ready configured server
      // is the only trusted binding this route can infer without accepting a
      // request-provided server id; multiple servers fail closed until a caller
      // supplies an explicit trusted widget binding.
      getTrustedServerId:
        opts.getMcpWidgetServerId ??
        (() => {
          const handle = opts.getMcpClients?.();
          if (!handle) return undefined;
          const readyServerIds = Object.entries(handle.perServer)
            .filter(([, server]) => server.status === "ready")
            .map(([serverId]) => serverId);
          return readyServerIds.length === 1 ? readyServerIds[0] : undefined;
        }),
      getFeedbackEmitter: (sessionId) => {
        const { getActiveAcpFeedbackBroadcaster } =
          require("../../acp/server.js") as typeof import("../../acp/server.js");
        return createFeedbackEmitter(
          opts.eventBus,
          sessionId,
          getActiveAcpFeedbackBroadcaster() ?? undefined,
        );
      },
      // ⛔⭐ 슬래시 명령으로 «시작한» 세션이 저장소에 안 생기던 자리(OBS-T521).
      //   클라이언트는 슬래시를 만나면 `/v1/prompt/stream` 을 건너뛰고 이 라우트로 곧장 온다 —
      //   그 경로엔 저장소로 가는 다리가 «없었다**. 📏 실기기 실측: `/video` 로 연 세션 둘 다
      //   `/v1/sessions/store/<id>` 404 ⊕ 목록에도 없음 ⇒ 앱을 다시 열면 대화가 사라졌다.
      persistTurn: persistWidgetTurnToSessionStore,
    });
  }

  // P-2D.2 — admin endpoint for hot-swapping the dev-proxy upstream.
  // GET / POST / DELETE all handled here (out of the GET-only block
  // because POST/DELETE need to dispatch ahead of the `if (method !==
  // 'GET')` mutation pass below). Loopback-only; same auth posture as
  // the rest of /v1/*.
  // MCP 전용 재장전 (대표 2026-09-10). GET-only 블록 «밖»이라 POST 가
  // 아래 mutation 관문보다 먼저 잡히며, 다른 privileged mutation처럼 bearer 인증을 요구한다.
  if (pathname === "/v1/nexus/admin/mcp-reload") {
    if (!hasOperatorBearer(req, opts))
      return jsonResponse({ error: "unauthorized" }, 401);
    const mcpReloadRes = await tryHandleAdminMcpReload(req, url, {
      ...(opts.reloadMcpClients ? { reload: opts.reloadMcpClients } : {}),
    });
    if (mcpReloadRes) return mcpReloadRes;
  }

  const mcpServersRes = await tryHandleMcpServers(req, pathname, opts.metaApi, opts.ownToolServers);
  if (mcpServersRes) return mcpServersRes;

  if (pathname === "/v1/nexus/admin/pwa-dev-proxy") {
    if (!hasOperatorBearer(req, opts))
      return jsonResponse({ error: "unauthorized" }, 401);
    return tryHandleAdminDevProxy(req, url, { ref: devProxyRef }).then(
      (res) => res ?? jsonResponse({ error: "not-found" }, 404),
    );
  }

  if (pathname === OPENAI_RELAY_PATH && method === "POST") {
    return tryHandleOpenAiRelay(req, url);
  }

  // Scheduler-retirement R2 (2026-05-11) — workflow-runtime daemon
  // webhook bridge. Catch-all `/v1/workflows/webhooks/<path>` for ALL
  // methods (the webhook trigger schema allows GET/POST/PUT/PATCH/
  // DELETE) so the route must dispatch before the GET-only block and
  // the `method !== 'GET'` mutation block both. Loopback bind +
  // workflow-level `auth` field enforces auth posture.
  // Surface-unification v2 (2026-05-11) — chat trigger dispatch.
  // V2.2-2 (2026-05-12) — hosted chat config lookup. GET-only.
  // `/v1/workflows/<name>/chat-config` returns the workflow's chat
  // trigger metadata so the PWA hosted page knows the POST path +
  // streaming + auth posture. Returns 404 when the workflow has no
  // chat trigger or hostedUi is off (the page renders an explanatory
  // message). No auth on this endpoint — it only leaks metadata that
  // a workflow author has opted into surfacing via `hostedUi.enabled`.
  {
    const match = /^\/v1\/workflows\/([^/]+)\/chat-config\/?$/.exec(pathname);
    if (match && method === "GET") {
      const name = decodeURIComponent(match[1]!);
      const daemon = opts.workflowDaemon;
      if (!daemon?.chatConfig)
        return jsonResponse({ error: "workflow-daemon-not-wired" }, 503);
      const cfg = daemon.chatConfig(name);
      if (!cfg)
        return jsonResponse({ error: "not_found", workflow: name }, 404);
      return jsonResponse(cfg, 200);
    }
  }
  // CHATS-DRAFT-FOLLOWS — the words not sent yet of one chat, for the person's next device. Before the GET of a whole chat, which begins alike.
  {
    const match = /^\/v1\/sessions\/store\/([^/]+)\/continuity$/.exec(pathname);
    if (match && (method === "GET" || method === "PUT")) {
      if (!opts.metaApi)
        return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
      return handleSessionsStoreContinuity(req, decodeURIComponent(match[1]!), opts.metaApi);
    }
  }
  // M4-6 (2026-05-12) — workflow publish/draft lifecycle. Sibling
  // route to chat-config. GET reads current status (defaults 'active'),
  // PUT writes 'draft' | 'active'. Both methods handled before the
  // method!=='GET' mutation block so the PUT path doesn't fall
  // through to the 405 catch-all.
  {
    const match = /^\/v1\/workflows\/([^/]+)\/lifecycle\/?$/.exec(pathname);
    if (match && (method === "GET" || method === "PUT")) {
      const name = decodeURIComponent(match[1]!);
      if (!opts.metaApi)
        return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
      if (method === "GET") {
        return handleWorkflowLifecycleGet(req, name, opts.metaApi);
      }
      return handleWorkflowLifecyclePut(req, name, opts.metaApi);
    }
  }
  // M4-4 (2026-05-12) — workflow pin data (fake node output for
  // debugging). Two route shapes: with + without nodeId. Handled
  // before method!=='GET' so PUT/DELETE don't fall through.
  {
    const listMatch = /^\/v1\/workflows\/([^/]+)\/pins\/?$/.exec(pathname);
    if (listMatch && (method === "GET" || method === "DELETE")) {
      const name = decodeURIComponent(listMatch[1]!);
      if (!opts.metaApi)
        return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
      if (method === "GET")
        return handleWorkflowPinsList(req, name, opts.metaApi);
      return handleWorkflowPinDelete(req, name, undefined, opts.metaApi);
    }
    const itemMatch = /^\/v1\/workflows\/([^/]+)\/pins\/([^/]+)\/?$/.exec(
      pathname,
    );
    if (
      itemMatch &&
      (method === "GET" || method === "PUT" || method === "DELETE")
    ) {
      const name = decodeURIComponent(itemMatch[1]!);
      const nodeId = decodeURIComponent(itemMatch[2]!);
      if (!opts.metaApi)
        return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
      if (method === "GET")
        return handleWorkflowPinGet(req, name, nodeId, opts.metaApi);
      if (method === "PUT")
        return handleWorkflowPinPut(req, name, nodeId, opts.metaApi);
      return handleWorkflowPinDelete(req, name, nodeId, opts.metaApi);
    }
  }
  // `POST /v1/workflows/chat<path>` → daemon's chat router (matches by
  // chatTrigger.path). Caught BEFORE the webhook catch-all because the
  // chat router has its own auth + body contract. POST-only.
  if (pathname.startsWith("/v1/workflows/chat/") && method === "POST") {
    const chatPath = pathname.slice("/v1/workflows/chat".length); // leading '/'
    const daemon = opts.workflowDaemon;
    if (!daemon?.dispatchChat) {
      return jsonResponse({ error: "workflow-daemon-not-wired" }, 503);
    }
    return req
      .json()
      .then(async (body: unknown) => {
        const authorization = req.headers.get("authorization") ?? undefined;
        const res = await daemon.dispatchChat!({
          path: chatPath,
          ...(authorization ? { authorization } : {}),
          body:
            body && typeof body === "object"
              ? (body as { message?: string; sessionId?: string })
              : {},
        });
        if (!res)
          return jsonResponse({ error: "workflow-daemon-not-started" }, 503);
        // Surface-unification v2.1 (2026-05-11) — SSE response when the
        // chat router returned a stream. Encode each frame as `event:
        // <name>\ndata: <body>\n\n` per the SSE wire spec.
        if (res.stream) {
          const encoder = new TextEncoder();
          // V2.2-1 (2026-05-12) — token frames carry raw chunks that may
          // contain `\n`. SSE wire requires each line to start with a
          // field name (`data:` etc.), so split multi-line data into one
          // `data:` line per source line — the receiving EventSource joins
          // them back with `\n` per the spec.
          const encodeFrame = (event: string, data: string): string => {
            const dataLines = data
              .split("\n")
              .map((line) => `data: ${line}`)
              .join("\n");
            return `event: ${event}\n${dataLines}\n\n`;
          };
          const body = new ReadableStream<Uint8Array>({
            async start(controller) {
              try {
                for await (const frame of res.stream!) {
                  controller.enqueue(
                    encoder.encode(encodeFrame(frame.event, frame.data)),
                  );
                }
              } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                controller.enqueue(
                  encoder.encode(
                    encodeFrame("error", JSON.stringify({ error: msg })),
                  ),
                );
              } finally {
                controller.close();
              }
            },
          });
          return new Response(body, {
            status: res.status,
            headers: {
              "content-type": "text/event-stream",
              "cache-control": "no-cache",
              connection: "keep-alive",
            },
          });
        }
        return jsonResponse(res.body, res.status);
      })
      .catch(() =>
        jsonResponse(
          { error: "bad_request", reason: "JSON body required" },
          400,
        ),
      );
  }

  if (pathname === "/v1/workflows/telegram-dispatch" && method === "POST") {
    // 봇 프로세스가 부른다 — 웹훅과 달리 bearer 로 막는다(텔레그램 업데이트를 위조해 트리거를 쏘지 못하게).
    if (!opts.metaApi || !checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    const daemon = opts.workflowDaemon;
    if (!daemon?.dispatchTelegram)
      return jsonResponse({ error: "workflow-daemon-not-wired" }, 503);
    return req
      .json()
      .then(async (body: unknown) => {
        const event = parseTelegramDispatchEvent(body);
        if (!event)
          return jsonResponse(
            {
              error: "bad_request",
              reason: "event {kind, chat, user, body} required",
            },
            400,
          );
        const results = await daemon.dispatchTelegram!(event);
        return jsonResponse({ results });
      })
      .catch(() =>
        jsonResponse(
          { error: "bad_request", reason: "JSON body required" },
          400,
        ),
      );
  }

  if (pathname.startsWith("/v1/workflows/webhooks/")) {
    const wfPath = pathname.slice("/v1/workflows/webhooks".length); // includes leading '/'
    const daemon = opts.workflowDaemon;
    if (!daemon) {
      return jsonResponse({ error: "workflow-daemon-not-wired" }, 503);
    }
    return req.text().then(async (body) => {
      const headersIn: Record<string, string | undefined> = {};
      req.headers.forEach((v, k) => {
        headersIn[k.toLowerCase()] = v;
      });
      const res = await daemon.dispatchWebhook({
        method,
        path: wfPath,
        headers: headersIn,
        body,
      });
      if (!res) {
        return jsonResponse({ error: "workflow-daemon-not-started" }, 503);
      }
      return new Response(res.body, {
        status: res.status,
        headers: res.headers ?? { "content-type": "text/plain" },
      });
    });
  }

  // W9c Z13-d (#2445) — Device fleet is GET-only, so it must dispatch
  // before the mutation-only block below.
  if (isDevicesPath(pathname)) {
    if (!opts.devices) return jsonResponse({ error: "devices-not-wired" }, 503);
    return handleDevices(req, opts.devices);
  }

  // Mock/test devices are a catalog reference, separate from the live fleet at /v1/devices.
  if (isUxSimDevicesPath(pathname)) {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-not-wired" }, 503);
    if (!checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    return handleUxSimDevices(req);
  }

  // Same owner auth as the neighbouring GETs (short-lived owner tokens · same-origin PWA); #23932 compared the admin
  // bearer only, so a PWA on a short-lived token got 401 and the loop map stayed empty.
  if (pathname === "/v1/loops/resources" && method === "GET") {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
    if (!checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    return handleLoopResourcesGet(opts.loopResources);
  }
  if (pathname === "/v1/loops/edges" && method === "GET") {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
    if (!checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    return (loopEdgesDataSource ?? createLoopEdgesDataSource()).read(req);
  }

  if (pathname === "/v1/harness/runs" && method === "GET") {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
    if (!checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    return handleHarnessRunsGet(req, opts.metaApi);
  }

  if (pathname === "/v1/harness/ask-status" && method === "GET") {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
    if (!checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    return handleHarnessAskStatusGet(req, opts.metaApi);
  }

  if (pathname === "/v1/harness/run-screen" && method === "GET") {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
    if (!checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    return handleHarnessRunScreenGet(req, opts.metaApi);
  }

  if (pathname === "/v1/harness/run-events" && method === "GET") {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
    if (!checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    return handleHarnessRunEventsGet(req, opts.metaApi);
  }

  // HARNESS-RUN-LIVE-GRAPH — one run's ordered node steps ⊕ journey band (PWA /live-run).
  if (pathname === "/v1/harness/run-traversal" && method === "GET") {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
    if (!checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    return handleHarnessRunTraversalGet(req);
  }

  // DESIGN-LINK-BUTTON — the phone links of a board: the owner of this computer only, never a member.
  if (pathname === DESIGN_LINKS_PATH) {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi) || !ownerCredentialAuth(req))
      return jsonResponse({ error: "unauthorized" }, 401);
    return (await import("./design-link-desk.js")).handleDesignLinks(req, {
      place: async () => {
        const asked = new URL(req.url); asked.pathname = DESIGN_BOARDS_PATH;
        const seen = await (await handleDesignBoards(new Request(asked), DESIGN_BOARDS_PATH, opts.designBoards)).json() as { repoRoot?: string | null; boards?: readonly { id: string }[] };
        return { folder: seen.repoRoot ?? null, boards: (seen.boards ?? []).map((b) => b.id) };
      },
      base: async () => (await import("../../cli/design-cli.js")).tailnetBase(),
    });
  }
  // The documents of a project in Design: the owner of this computer only, never a member.
  if (pathname === DESIGN_DOCS_PATH) {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi) || !ownerCredentialAuth(req))
      return jsonResponse({ error: "unauthorized" }, 401);
    return (await import("./design-docs.js")).handleDesignDocs(req, opts.designBoards);
  }
  // A sentence draws into the drawing that is open in the chat: the owner's AI, never a member.
  if (pathname === DRAW_ASK_PATH) {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi) || !ownerCredentialAuth(req))
      return jsonResponse({ error: "unauthorized" }, 401);
    return (await import("../../design/docs/draw-ask.js")).handleDrawAsk(req);
  }
  // DESIGN-RAIL-HOME — design boards (home list · board/canvas load + save). Reads follow
  // design-check/design-previews; POST/PUT are owner-authenticated before the body is read.
  if (
    pathname === DESIGN_BOARDS_PATH ||
    pathname.startsWith(DESIGN_BOARD_PATH_PREFIX)
  ) {
    if (method === "POST" || method === "PUT") {
      if (!opts.metaApi || !checkAuth(req, opts.metaApi))
        return jsonResponse({ error: "unauthorized" }, 401);
    }
    if (method === "GET" || method === "POST" || method === "PUT")
      return handleDesignBoards(req, pathname, opts.designBoards);
  }
  // Design direction is a write: check owner auth before the handler reads the body.
  // Keep this POST ahead of the mutation fallback, and never make it a public route.
  if (method === "POST" && pathname === DESIGN_DIRECTION_PATH) {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    return handleDesignDirectionPost(req);
  }
  // Custom system create is a write that launches an extract. Auth before the body.
  // The default-deny gate above already refuses anonymous /v1 writes; this check
  // stays so a future gate change cannot reach the extractor without an owner.
  if (method === "POST" && pathname === DESIGN_SYSTEM_PATH) {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    // Same-origin exemption is enough for a direction pick. An extract writes a
    // library and launches Chrome, so it also requires the owner bearer.
    const owner = opts.metaApi.bearerToken;
    const offered = (req.headers.get("authorization") ?? "").startsWith(
      "Bearer ",
    )
      ? (req.headers.get("authorization") ?? "").slice("Bearer ".length).trim()
      : "";
    if (!owner || offered.length !== owner.length)
      return jsonResponse({ error: "unauthorized" }, 401);
    let bearerDiff = 0;
    for (let i = 0; i < offered.length; i += 1)
      bearerDiff |= offered.charCodeAt(i) ^ owner.charCodeAt(i);
    if (bearerDiff !== 0) return jsonResponse({ error: "unauthorized" }, 401);
    return handleDesignSystemCreate(req);
  }

  if (method === "POST" && pathname === "/v1/graphs/validate") {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    return handleGraphsValidatePost(req, opts.metaApi);
  }

  if (method === "POST" && pathname === "/v1/graphs/author") {
    if (!opts.metaApi) return jsonResponse({ error: "meta-api-not-wired" }, 503);
    if (!checkAuth(req, opts.metaApi)) return jsonResponse({ error: "unauthorized" }, 401);
    return handleGraphAuthorPost(req, opts.graphWizard);
  }
  if (method === "POST" && pathname === "/v1/graphs/author/chat") {
    if (!opts.metaApi) return jsonResponse({ error: "meta-api-not-wired" }, 503);
    if (!checkAuth(req, opts.metaApi)) return jsonResponse({ error: "unauthorized" }, 401);
    return handleGraphAuthorChatPost(req, opts.graphWizard);
  }
  // COEVO-CHAT-CARD-THREE-DOORS — the chat result card's three doors and correction (drafts only · same owner auth as author).
  if (method === "POST" && pathname === OUTPUT_CARD_ACTION_PATH) {
    if (!opts.metaApi) return jsonResponse({ error: "meta-api-not-wired" }, 503);
    if (!checkAuth(req, opts.metaApi)) return jsonResponse({ error: "unauthorized" }, 401);
    return handleOutputCardActionPost(req, opts.outputCardRoot, opts.outputCardActionDeps);
  }
  // CANVAS-CHAT-TO-CANVAS — the chat card's «open in Weave» reads the kept draft (read-only · same owner auth as author).
  if (method === "GET" && GRAPH_AUTHOR_DRAFT_ROUTE.test(pathname)) {
    if (!opts.metaApi) return jsonResponse({ error: "meta-api-not-wired" }, 503);
    if (!checkAuth(req, opts.metaApi)) return jsonResponse({ error: "unauthorized" }, 401);
    return handleGraphAuthorDraftGet(GRAPH_AUTHOR_DRAFT_ROUTE.exec(pathname)![1]!);
  }

  // GRAPH-WIZARD — 설치된 팩 목록과 말 → 그래프 YAML(저장 안 함). 같은 소유자 인증.
  if (method === "GET" && pathname === "/v1/graphs/wizard/packs") {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-not-wired" }, 503);
    if (!checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    return handleGraphWizardPacksGet(opts.graphWizard);
  }
  if (method === "POST" && pathname === "/v1/graphs/wizard") {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-not-wired" }, 503);
    if (!checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    return handleGraphWizardPost(req, opts.graphWizard, opts.eventBus);
  }

  if (
    pathname === "/v1/fabric/decompose" ||
    pathname.startsWith("/v1/fabric/plans/")
  ) {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    return handleFabricPlans(req, opts.fabricPlans);
  }

  if (pathname === "/v1/projects/folders" && method === "GET") {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    return handleProjectFoldersGet(req, opts.projectFolderRoots);
  }
  if (pathname === "/v1/projects" && (method === "GET" || method === "POST")) {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    return method === "GET"
      ? handleProjectsGet()
      : handleProjectsPost(req, opts.projectFolderRoots);
  }
  // DESKTOP-DIRECTOR-CHAT — a picture/PDF/HTML page a project-bound turn wrote, shown in the chat (project-file-route.ts).
  if (pathname === "/v1/project-files/raw") {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    const { handleProjectFileRaw } = await import("./project-file-route.js");
    return handleProjectFileRaw(req);
  }
  // CHAT-FILE-OPENS — a file handed over in a chat, or one the AI put beside it (chat-file-route.ts).
  if (pathname === "/v1/chat-files/raw") {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    const { handleChatFile } = await import("./chat-file-route.js");
    return handleChatFile(req);
  }
  // DESKTOP-PROJECT-CONTEXT — the Project screen's context files ⊕ «Read: <file>» evidence (project-context-route.ts).
  if (pathname.startsWith("/v1/projects/") && pathname.includes("/context")) {
    const { isProjectContextPath, handleProjectContext } = await import("./project-context-route.js");
    if (isProjectContextPath(pathname)) {
      if (!opts.metaApi || !checkAuth(req, opts.metaApi))
        return jsonResponse({ error: "unauthorized" }, 401);
      return handleProjectContext(req, pathname);
    }
  }
  // DESKTOP-PROJECT-KNOWLEDGE — Project panel: instructions + knowledge files (project-knowledge-route.ts).
  if (pathname.startsWith("/v1/projects/") && pathname.includes("/knowledge")) {
    const { isProjectKnowledgePath, handleProjectKnowledge } = await import("./project-knowledge-route.js");
    if (isProjectKnowledgePath(pathname)) {
      if (!opts.metaApi || !checkAuth(req, opts.metaApi))
        return jsonResponse({ error: "unauthorized" }, 401);
      return handleProjectKnowledge(req, pathname, {
        ...(opts.projectFolderRoots ? { folderRoots: opts.projectFolderRoots } : {}),
      });
    }
  }
  if (
    pathname.startsWith("/v1/projects/") &&
    pathname.endsWith("/autopsy") &&
    method === "GET"
  ) {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    return handleProjectAutopsy(
      req,
      pathname.slice(
        "/v1/projects/".length,
        pathname.length - "/autopsy".length,
      ),
    );
  }

  // Polling must remain outside the non-GET dispatch below.
  if (
    method === "GET" &&
    pathname.startsWith(`${SKILL_EXEC_PATH}/`) &&
    !pathname.slice(SKILL_EXEC_PATH.length + 1).includes("/")
  ) {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    return (opts.skillExec ?? defaultSkillExecJobs()).get(
      pathname.slice(SKILL_EXEC_PATH.length + 1),
    );
  }
  if (
    method === "GET" &&
    pathname.startsWith(`${CARD_FOLLOWUP_PATH}/`) &&
    !pathname.slice(CARD_FOLLOWUP_PATH.length + 1).includes("/")
  ) {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    return (opts.cardFollowup ?? defaultCardFollowupJobs()).get(
      pathname.slice(CARD_FOLLOWUP_PATH.length + 1),
    );
  }

  if (pathname === "/hq/q" || pathname === "/hq/q/stats") {
    return serveHqQuery(req, opts);
  }
  if (pathname === "/hq/mail/stream" || pathname === "/hq/mail/stream/stats") {
    const { liveHqMailStream } = await import("../../kit/remote-hand/hq-mail-stream.js");
    if (pathname === "/hq/mail/stream/stats") return jsonResponse(liveHqMailStream().stats(), 200);
    return liveHqMailStream().handle(req);
  }
  if (pathname === OPS_BOARD_PATH) {
    return handleOpsBoard(req, {
      authorize: (request) => opts.metaApi?.noAuth !== true && hasOperatorBearer(request, opts),
      ...opts.opsBoard,
    });
  }
  // TASKS-ON-TA-LEDGER — 읽기 전용 · 이 경로는 `/v1/` 밖이라 default-deny 관문이 못 덮는다 → 여기서 owner 인증을 직접 건다.
  if (pathname === TASK_AGENT_BOARD_PATH) {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
    if (!checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    if (method !== "GET")
      return jsonResponse({ error: "method-not-allowed", method }, 405);
    // 동적 import — 다른 무거운 라우트(skill-exec · card-followup)와 같은 꼴: task-agent 모듈 트리를 데몬 기동 경로에 싣지 않는다.
    const [{ taskAgentBoard }, { taskAgentStatePath }] = await Promise.all([
      import("../../task-agent/board.js"),
      import("../../task-agent/task-hand.js"),
    ]);
    try {
      // progress 관측은 동기 수 초라 요청이 명시할 때만(`?progress=1`) — 기본 응답은 progress=null(UX 수확 리뷰 should-fix).
      const withProgress =
        new URL(req.url, "http://local").searchParams.get("progress") === "1";
      const response = taskAgentBoard(
        opts.taskAgentStatePath ?? taskAgentStatePath(),
        { withProgress },
      );
      debug.log("task-agent", "board-served", {
        projects: response.board.length,
      });
      return jsonResponse(response);
    } catch (error) {
      debug.log("task-agent", "board-read-failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      return jsonResponse({ error: "task-agent-ledger-unreadable" }, 503);
    }
  }
  // DESKTOP-TERM-SPLIT — which terminal pane launchers (codex · claude · agy · eln · shell) the pane's shell can run.
  if (pathname === "/v1/desktop/terminal-launchers") {
    const { handleDesktopTerminalLaunchers, loadDesktopTerminalLaunchers } = await import("./desktop-terminal-launchers-route.js");
    const { installedOnPath } = await import("../../onboarding/subscription-sign-in.js");
    const { getCapturedEnv } = await import("../../shell-env-bootstrap.js");
    return handleDesktopTerminalLaunchers(req, {
      authorize: (request: Request) => !!opts.metaApi && checkAuth(request, opts.metaApi),
      policy: () => loadDesktopTerminalLaunchers(),
      which: (command: string) => (installedOnPath(command, getCapturedEnv() as NodeJS.ProcessEnv) ? command : null),
      signIn: () => desktopLauncherSignIn(loadDesktopTerminalLaunchers().signIn.cacheMs),
      sshHosts: async () => (await import("./ssh-hosts.js")).readSshHosts(),
    });
  }
  // DESKTOP-TERM-SPLIT — the desktop panes' shells: alive and last output (the sidebar's status dots).
  if (pathname === "/v1/desktop/terminal-status") {
    const { handleDesktopTerminalStatus } = await import("./desktop-terminal-status-route.js");
    const { listAllPreviewTerminals } = await import("../../web-terminal/preview-tap-registry.js");
    return handleDesktopTerminalStatus(req, {
      authorize: (request: Request) => !!opts.metaApi && checkAuth(request, opts.metaApi),
      list: () => listAllPreviewTerminals(),
    });
  }
  if (pathname === "/v1/acp/provider-catalog") {
    const { handleAcpProviderCatalog } = await import("./acp-provider-catalog.js");
    return handleAcpProviderCatalog(req, (request) =>
      !!opts.metaApi && checkAuth(request, opts.metaApi) && !setupBearerScopeDenied(request, opts.metaApi));
  }
  if (pathname === "/v1/app-build/decision") {
    if (method === "OPTIONS") return corsPreflight("POST, OPTIONS");
    const { handleAppBuildRules } = await import("./app-build-rules.js");
    return handleAppBuildRules(req, (request) => !!opts.metaApi && checkAuth(request, opts.metaApi));
  }
  // DESKTOP-COPILOT-VIEW — the copilot door for the desktop view (copilot-route.ts): start a goal run in-process on this
  // universe, follow its events.jsonl by seq, open an artifact's preview copy, cancel. Answers go through /v1/decisions.
  if (pathname === "/v1/copilot/runs" || pathname.startsWith("/v1/copilot/runs/") || pathname === "/v1/copilot/practice" || pathname === "/v1/copilot/draft") {
    if (method === "OPTIONS") return corsPreflight("GET, POST, OPTIONS");
    const { handleCopilot, liveCopilotStart, liveCopilotDraft } = await import("./copilot-route.js");
    const { getProject: copilotProject } = await import("../../project/project-store.js");
    const { loadCopilotPolicy } = await import("../../copilot/goal.js");
    const stateRoot = effectiveInstanceRoot();
    return handleCopilot(req, {
      authorize: (request) => !!opts.metaApi && checkAuth(request, opts.metaApi),
      stateRoot,
      modes: () => Object.keys(loadCopilotPolicy().modes),
      start: liveCopilotStart(stateRoot),
      // COPILOT-ABSORB — the entry line (first screen · chat) drafts the checks and runs in the chat's project folder.
      draft: liveCopilotDraft(stateRoot),
      projectFolder: (id: string) => copilotProject(id)?.primaryFolder ?? null,
    });
  }
  // CHAT-PAGE-OPENS-IN-BROWSER — a chat card's page in a browser tab (made-page-tab-route.ts): the owner hands it over, the page itself has no rights.
  if (pathname === "/v1/made-pages") {
    if (method === "OPTIONS") return corsPreflight("POST, OPTIONS");
    const { handleMadePages } = await import("./made-page-tab-route.js");
    return handleMadePages(req, (request) => !!opts.metaApi && checkAuth(request, opts.metaApi) && ownerCredentialAuth(request));
  }
  if (pathname.startsWith("/made/")) {
    const { madePageAt } = await import("./made-page-tab-route.js");
    const page = madePageAt(method, pathname);
    if (page) return page;
  }
  // WORK-PARTS — the made pages of this computer and what visitors sent to them (works-route.ts). Owner only.
  if (pathname === "/v1/works" || pathname.startsWith("/v1/works/")) {
    if (method === "OPTIONS") return corsPreflight("GET, POST, PUT, OPTIONS");
    const { handleWorks } = await import("./works-route.js");
    return handleWorks(req, {
      // names and phone numbers: the owner's own credential, not a member's, a setup key's or an open door's
      authorize: (request) => !!opts.metaApi && checkAuth(request, opts.metaApi) && ownerCredentialAuth(request),
      root: effectiveInstanceRoot(),
    });
  }
  // DESKTOP-UTILITIES-MENU · Notes — Markdown notes in the folder the person picked (Obsidian vault or any plain folder ·
  // no git). Owner only · paths stay inside the folder (desktop-notes-route.ts).
  if (pathname === "/v1/desktop/notes" || pathname.startsWith("/v1/desktop/notes/")) {
    const { handleDesktopNotes } = await import("./desktop-notes-route.js");
    return handleDesktopNotes(req, { authorize: (request) => !!opts.metaApi && checkAuth(request, opts.metaApi) });
  }
  // DESKTOP-OVERVIEW-GRID · DESKTOP-NEEDS-YOU-STRIP — the desktop's first screen (desktop-overview-route.ts): every desktop
  // terminal pane with its state (Elanous panes report it themselves; other CLIs are read off the screen) ⊕ the Elans;
  // answer a pane from the strip; open a new pane in a project folder with one chooser launcher.
  if (pathname === "/v1/desktop/overview" || pathname === "/v1/desktop/overview/input" || pathname === "/v1/desktop/overview/pane" || pathname === DESKTOP_PANE_PROMOTION_PATH) {
    const route = await import("./desktop-overview-route.js");
    const live = await import("../../desktop-overview/live-panes.js");
    const { desktopPaneEvents } = await import("../../desktop-overview/pane-events-host.js");
    const authorize = (request: Request) => !!opts.metaApi && checkAuth(request, opts.metaApi);
    if (pathname === "/v1/desktop/overview/input") {
      return route.handleDesktopOverviewInput(req, {
        authorize,
        paneEvents: (id: string) => desktopPaneEvents().get(id),
        writePane: live.writeDesktopPane,
      });
    }
    if (pathname === "/v1/desktop/overview/pane") {
      return route.handleDesktopOverviewPane(req, {
        authorize,
        policy: () => route.loadDesktopOverviewPolicy(),
        projectFolder: async (id: string) => {
          const project = listProjects().find((p) => p.id === id);
          return project?.primaryFolder ?? null;
        },
        defaultFolder: live.defaultPaneFolder,
        paneFolder: async (terminalId: string) => (await live.listDesktopPanes()).find((p) => p.terminalId === terminalId)?.cwd ?? null,
        spawnPane: live.spawnDesktopPane,
      });
    }
    if (!authorize(req)) return Response.json({ error: "unauthorized" }, { status: 401 });
    const { promoteDesktopPanes, listPromotedPaneOrgans } = await import("../../desktop-overview/pane-organ-store.js");
    const { workCanvasRuntime } = await import("../../work-canvas/index.js");
    const { effectiveInstanceRoot } = await import("../../instance/resolve.js");
    const organStore = () => workCanvasRuntime(effectiveInstanceRoot()).store;
    const panes = await live.listDesktopPanes();
    const { runningTurns } = await import("../../acp/running-turns.js");
    const { activeChatTurns } = await import("./chat-turn-lifecycle.js");
    return route.handleDesktopOverview(req, {
      answers: () => runningTurns() + activeChatTurns(),
      authorize,
      policy: () => route.loadDesktopOverviewPolicy(),
      listPanes: () => panes,
      readHandoffs: (ids) => desktopPaneEvents().readHandoffs(ids),
      paneEvents: (id: string) => desktopPaneEvents().get(id),
      promotePanes: (ids) => promoteDesktopPanes(organStore(), ids),
      listPromotedOrgans: () => listPromotedPaneOrgans(organStore()),
      listElans: () => {
        const { join: joinElanPath } = require("node:path") as typeof import("node:path");
        const { effectiveInstanceRoot } = require("../../instance/resolve.js") as typeof import("../../instance/resolve.js");
        const { createElanLedger } = require("../../loop-agent/v5/elan-ledger.js") as typeof import("../../loop-agent/v5/elan-ledger.js");
        return createElanLedger(joinElanPath(effectiveInstanceRoot(), "elans", "ledger"), () => new Date()).list();
      },
    });
  }
  // DESKTOP-HOME-FIRST-SCREEN — the desktop Home in one read (desktop-home-route.ts): open decisions (the same answer as
  // GET /v1/decisions?status=open) · working workers · active Elans · panels with no source yet say which cell brings it.
  if (pathname === "/v1/desktop/home") {
    const { handleDesktopHome } = await import("./desktop-home-route.js");
    const { liveNoticedDeps, refreshProposalsSoon } = await import("./desktop-noticed.js");
    const { effectiveInstanceRoot: noticedRoot } = await import("../../instance/resolve.js");
    const authorize = (request: Request) => !!opts.metaApi && checkAuth(request, opts.metaApi);
    // DESKTOP-NOTICED-CROSS-PROJECT — only an authorized read triggers the (throttled) session scan.
    const openProject = new URL(req.url).searchParams.get("project");
    if (openProject && authorize(req)) refreshProposalsSoon(noticedRoot(), openProject);
    const noticed = liveNoticedDeps(noticedRoot());
    return handleDesktopHome(req, {
      authorize,
      stateRoot: noticed.stateRoot,
      listCrossProjectProposals: noticed.listProposals,
      resolveProjectId: noticed.resolveProjectId,
      listOpenDecisions: async () => {
        const answer = await handleDecisions(
          new Request(new URL(`${DECISIONS_PATH}?status=open`, req.url)),
          // Already the owner (handleDesktopHome checked); the inner read carries no transport facts to re-check.
          { ...opts.decisions, authorize: () => true },
        );
        if (!answer.ok) throw new Error(`decisions ${answer.status}`);
        return ((await answer.json()) as { decisions?: [] }).decisions ?? [];
      },
      ...(opts.workerRegistrySnapshot ? { workerSnapshot: opts.workerRegistrySnapshot } : {}),
      listElans: () => {
        const { join: joinElanPath } = require("node:path") as typeof import("node:path");
        const { effectiveInstanceRoot } = require("../../instance/resolve.js") as typeof import("../../instance/resolve.js");
        const { createElanLedger } = require("../../loop-agent/v5/elan-ledger.js") as typeof import("../../loop-agent/v5/elan-ledger.js");
        return createElanLedger(joinElanPath(effectiveInstanceRoot(), "elans", "ledger"), () => new Date()).list();
      },
      // DESKTOP-ORGAN-WATCH-VIEW — organs at work (not dissolved), each with its board progress.
      listOrgans: () => {
        const { effectiveInstanceRoot } = require("../../instance/resolve.js") as typeof import("../../instance/resolve.js");
        const { workCanvasRuntime } = require("../../work-canvas/index.js") as typeof import("../../work-canvas/index.js");
        const { workBoard } = require("../../work-canvas/work-board.js") as typeof import("../../work-canvas/work-board.js");
        const runtime = workCanvasRuntime(effectiveInstanceRoot());
        return runtime.store.list().filter((row) => !row.dissolved).map((row) => {
          const board = workBoard(runtime.store.all(row.organ) ?? [], runtime.policy, new Date());
          return {
            organ: row.organ,
            title: board.title,
            captain: board.captain,
            done: board.progress.done,
            total: board.progress.total,
            needsYou: board.columns.some((column) => column.cards.some((card) => card.status === "needs-you")),
            lastAt: row.lastAt ?? row.updatedAt,
          };
        });
      },
    });
  }
  // DESKTOP-NOTICED-CROSS-PROJECT — the project the desktop has open (File → Open Folder as Project… announces it).
  // TERMINAL-TEAM — a terminal of the chat's team: bring it forward, or end them. The owner's own page only.
  if (pathname === "/v1/terminal-teams") {
    const { handleTerminalTeams } = await import("./terminal-teams-route.js");
    const { teamDoor } = await import("../../terminal-team/tool.js");
    const { desktopTeam } = await import("../../terminal-team/desktop.js");
    return handleTerminalTeams(req, { authorize: (request: Request) => !!opts.metaApi && checkAuth(request, opts.metaApi) && ownerCredentialAuth(request), ...teamDoor(desktopTeam) });
  }
  if (pathname === "/v1/desktop/active-project") {
    const { handleDesktopActiveProject } = await import("./desktop-active-project.js");
    const { effectiveInstanceRoot: activeRoot } = await import("../../instance/resolve.js");
    const { getProject } = await import("../../project/project-store.js");
    return handleDesktopActiveProject(req, {
      authorize: (request: Request) => !!opts.metaApi && checkAuth(request, opts.metaApi),
      stateRoot: activeRoot(),
      exists: (id: string) => getProject(id) !== null,
    });
  }
  // DESKTOP-NOTICED-CROSS-PROJECT — Use / Ignore on a Home suggestion (desktop-noticed.ts).
  if (pathname === "/v1/desktop/noticed") {
    const { handleDesktopNoticed, liveNoticedDeps } = await import("./desktop-noticed.js");
    const { effectiveInstanceRoot: noticedRoot } = await import("../../instance/resolve.js");
    return handleDesktopNoticed(req, {
      ...liveNoticedDeps(noticedRoot()),
      authorize: (request: Request) => !!opts.metaApi && checkAuth(request, opts.metaApi),
    });
  }
  // DESKTOP-WORK-CANVAS · ARTIFACTS-LEDGER — organ-event@1 store (append · long-poll read) · the Kanban board · the
  // artifacts shelf and its files (src/work-canvas/work-canvas-api.ts). Owner credential only.
  if (
    pathname === "/v1/organs" || pathname.startsWith("/v1/organs/") || pathname.startsWith("/v1/work/") ||
    pathname === "/v1/artifacts" || pathname.startsWith("/v1/artifacts/")
  ) {
    const { handleWorkCanvas } = await import("../../work-canvas/work-canvas-api.js");
    const { workCanvasRuntime } = await import("../../work-canvas/index.js");
    const { effectiveInstanceRoot } = await import("../../instance/resolve.js");
    const instanceRoot = effectiveInstanceRoot();
    const runtime = workCanvasRuntime(instanceRoot);
    // TERMINAL-TEAM — a team that ended with the service says so on the line of its chat.
    const lineOf = pathname === "/v1/organs" ? url.searchParams.get("chat") : null;
    if (lineOf && opts.metaApi && checkAuth(req, opts.metaApi)) await (await import("../../terminal-team/after-restart.js")).tellCutOff(lineOf);
    const answer = await handleWorkCanvas(req, {
      authorize: (request) => !!opts.metaApi && checkAuth(request, opts.metaApi),
      store: runtime.store,
      ledger: runtime.ledger,
      policy: runtime.policy,
      graphRunsDir: join(instanceRoot, "graph-runs"),
      syncAsks: runtime.syncAsks,
      snapshot: runtime.snapshot,
    });
    if (answer) return answer;
  }
  if (pathname === OWNER_QUESTION_PATH || pathname.startsWith(`${OWNER_QUESTION_PATH}/`)) {
    return handleOwnerQuestion(req, {
      authorize: (request) => !!opts.metaApi && checkAuth(request, opts.metaApi),
      hurry: () => { void telegramDecisionService()?.tick().catch(() => undefined); },
    });
  }
  if (method === "GET" && pathname === DECISIONS_PATH) {
    return handleDecisions(req, {
      authorize: (request) =>
        !!opts.metaApi && checkAuth(request, opts.metaApi),
      ownerProof: (request) => ownerCredentialAuth(request),
      ...opts.decisions,
    });
  }
  if (isAgentVoicePath(pathname)) {
    return handleAgentVoice(req, {
      authorize: (request) =>
        !!opts.metaApi && checkAuth(request, opts.metaApi),
      ...opts.agentVoice,
    });
  }

  // routeRequest is the live GET-only caller of the cached grid snapshot; keep it behind the owner auth gate.
  if (pathname === "/v1/grid") {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    if (method !== "GET")
      return jsonResponse({ error: "method-not-allowed", method }, 405);
    return jsonResponse(
      (gridDataSource ?? createGridDataSource({ deps: opts.grid })).read(),
    );
  }
  // DRAFT-METRIC: answers from memory; a stale/cold cache starts one background collection (never per request).
  if (pathname === "/v1/drafts/metrics") {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    if (method !== "GET")
      return jsonResponse({ error: "method-not-allowed", method }, 405);
    return jsonResponse(
      (
        opts.draftMetrics ?? (sharedDraftMetrics ??= createDraftMetricsSource())
      ).read(),
    );
  }
  if (method === "GET" && pathname === "/v1/outputs") {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    return handleOutputsGet(req, opts.outputs);
  }

  if (
    pathname === "/v1/config/chat-fast-path" &&
    (method === "GET" || method === "PUT")
  ) {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    return handleChatFastPathConfig(req);
  }

  if (pathname === "/v1/settings-health" && method === "GET") {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    return handleSettingsHealth();
  }

  if (pathname === "/v1/chat-copy" && (method === "GET" || method === "POST")) {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    return handleChatCopy(req);
  }
  if (pathname === SESSIONS_MISSING_PATH && (method === "GET" || method === "POST")) {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
    return handleSessionsStoreMissing(req, opts.metaApi);
  }

  if (pathname === WRITING_STYLE_PATH || pathname.startsWith(`${WRITING_STYLE_PATH}/`)) {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    return handleWritingStyle(req, pathname);
  }

  if (pathname === "/v1/usage") {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    if (method !== "GET")
      return jsonResponse({ error: "method-not-allowed" }, 405);
    return (opts.usageHandler ?? handleUsageGet)();
  }

  if (pathname === "/v1/elan/remote") {
    return serveElanRemote(req, false);
  }

  if (pathname === "/v1/release/checklist") {
    if (method !== "GET")
      return jsonResponse({ error: "method-not-allowed" }, 405);
    if (
      !opts.metaApi ||
      !checkAuth(req, opts.metaApi) ||
      !["bearer-match", "temp-token"].includes(
        bearerCredential(req, opts.metaApi) ?? "",
      )
    )
      return jsonResponse({ error: "unauthorized" }, 401);
    const version = url.searchParams.get("version") ?? "";
    if (!/^\d+\.\d+\.\d+(?:-(?:rc|alpha|beta)\.\d+)?$/.test(version))
      return jsonResponse({ error: "invalid-version" }, 400);
    try {
      const response = jsonResponse(
        (opts.checklistReader ?? listChecklist)(version),
      );
      response.headers.set("cache-control", "no-store");
      return response;
    } catch {
      return jsonResponse({ error: "checklist-unavailable" }, 503);
    }
  }

  // SK2 (PWA) list — GET must be routed before the non-GET block below; the original route sat inside it,
  // so the PWA banner's GET always fell through to «not-found» (found by the DEMO-RUNa rehearsal · 10-03).
  if (method === "GET" && pathname === "/v1/skills/problems") {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-not-wired" }, 503);
    const { handleSkillProblems } = await import("./skill-problems.js");
    return handleSkillProblems(req, opts.metaApi);
  }

  // CANVAS-NODE-BODY-BRAIN feed — the node inspector's body roles · brain routes · Auto pick (read-only · signed-in user).
  if (pathname === BRAIN_CHOICES_PATH) {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    return handleBrainChoices(req);
  }

  if (method === "GET" && pathname === "/v1/persona-presets") {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    return dispatchPersonaRoute(req, pathname) as Promise<Response>;
  }

  if (isGraphRunsRoutePath(method, pathname)) {
    return (await handleGraphRunsRoute(req, pathname, {
      ...opts.graphRuns,
      trusted: hasOperatorBearer(req, opts),
    }))!;
  }

  // PLUGIN-READINESS-STATUS: secret-free installed plugin readiness checklist (GET /v1/plugins/readiness[/:name]).
  if (
    method === "GET" &&
    (pathname === "/v1/plugins/readiness" ||
      pathname.startsWith("/v1/plugins/readiness/"))
  ) {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    const { handlePluginReadinessRequest } = await import(
      "./plugin-readiness-route.js"
    );
    const readinessRes = await handlePluginReadinessRequest(
      req,
      opts.pluginReadiness,
    );
    if (readinessRes) return readinessRes;
  }
  // Mutation routes (PR ι) — POST/PATCH/DELETE on /v1/nexus/tabs[/:id[/action]].
  // Templates POST handled here too (PR κ).
  // Config / secrets PUT/POST/DELETE here too (PR μ).
  if (method !== "GET") {
    if (pathname.startsWith('/v1/secretary/')) {
      if (!opts.metaApi || !checkAuth(req, opts.metaApi)) return jsonResponse({ error: 'unauthorized' }, 401);
      const result = await dispatchSecretaryFirstRun(req, pathname);
      if (result) return result;
    }
    if (pathname === "/v1/board" || pathname.startsWith("/v1/board/")) {
      const response = await handleBoardRoute(req, pathname, {
        store: opts.boardEventStore,
        dispatchApproved: opts.boardApprovalDispatch,
        resolveOwner: (request) =>
          resolveVerifiedMemberOwner(
            request,
            opts.membersApi ?? defaultMembersApi(opts.appHost),
            opts.appHost?.slugs,
          ),
        publish: (event) => {
          pushEvent(opts.state, event);
        },
      });
      if (response) return response;
    }
    if (method === "POST" && pathname === SKILL_EXEC_PATH) {
      if (!opts.metaApi || !checkAuth(req, opts.metaApi))
        return jsonResponse({ error: "unauthorized" }, 401);
      return (opts.skillExec ?? defaultSkillExecJobs()).post(req);
    }
    if (method === "POST" && pathname === CARD_FOLLOWUP_PATH) {
      if (!opts.metaApi || !checkAuth(req, opts.metaApi))
        return jsonResponse({ error: "unauthorized" }, 401);
      return (opts.cardFollowup ?? defaultCardFollowupJobs()).post(req);
    }
    if (
      method === "POST" &&
      /^\/v1\/decisions\/[^/]+\/decide$/.test(pathname)
    ) {
      return handleDecisions(req, {
        authorize: (request) =>
          !!opts.metaApi && checkAuth(request, opts.metaApi),
        ownerProof: (request) => ownerCredentialAuth(request),
        ...opts.decisions,
      });
    }
    if (method === "POST" && pathname === "/v1/plugins/wizard") {
      if (!opts.metaApi) return jsonResponse({ error: "unauthorized" }, 401);
      return handlePluginWizardSave(req, opts.metaApi, opts.pluginStateRoot);
    }
    if (method === "POST" && pathname === "/v1/plugins/install") {
      if (!opts.metaApi) return jsonResponse({ error: "unauthorized" }, 401);
      return handlePluginsInstall(req, opts.metaApi, opts.pluginStateRoot);
    }
    const marketRefresh = /^\/v1\/plugins\/markets\/([^/]+)\/refresh$/.exec(
      pathname,
    );
    if (method === "POST" && marketRefresh) {
      if (!opts.metaApi) return jsonResponse({ error: "unauthorized" }, 401);
      return handlePluginsMarketRefresh(req, marketRefresh[1]!, opts.metaApi, {
        root: opts.pluginStateRoot,
      });
    }
    const pluginCredentials = /^\/v1\/plugins\/([^/]+)\/credentials$/.exec(
      pathname,
    );
    if (method === "PUT" && pluginCredentials) {
      if (!opts.metaApi) return jsonResponse({ error: "unauthorized" }, 401);
      return handlePluginsCredentialsPut(
        req,
        pluginCredentials[1]!,
        opts.metaApi,
        opts.pluginStateRoot,
        opts.reloadMcpClients,
      );
    }
    const pluginBringBack = /^\/v1\/plugins\/([^/]+)\/bring-back$/.exec(pathname);
    if (method === "POST" && pluginBringBack) {
      if (!opts.metaApi) return jsonResponse({ error: "unauthorized" }, 401);
      return handlePluginsBringBack(req, pluginBringBack[1]!, opts.metaApi, opts.pluginStateRoot);
    }
    const pluginRemove = /^\/v1\/plugins\/([^/]+)$/.exec(pathname);
    if (method === "DELETE" && pluginRemove) {
      if (!opts.metaApi) return jsonResponse({ error: "unauthorized" }, 401);
      return handlePluginsRemove(
        req,
        pluginRemove[1]!,
        opts.metaApi,
        opts.pluginStateRoot,
      );
    }
    if (method === "PUT" && /^\/v1\/graphs\/[^/]+\/access$/.test(pathname)) {
      if (!opts.metaApi || bearerCredential(req, opts.metaApi) === undefined)
        return jsonResponse({ error: "unauthorized" }, 401);
      return handleGraphAccessPut(pathname, req);
    }
    if (
      (method === "PUT" || method === "POST") &&
      (pathname.startsWith("/v1/graphs/") || pathname === "/v1/graphs")
    ) {
      if (!opts.metaApi)
        return jsonResponse({ error: "meta-api-not-wired" }, 503);
      const peerMayEdit =
        method === "PUT" &&
        graphAccessForRequest(
          pathname,
          method,
          req.headers.get("authorization")?.startsWith("Bearer ")
            ? req.headers.get("authorization")!.slice(7).trim()
            : null,
        );
      const ownerAuthorized = checkAuth(req, opts.metaApi);
      if (!ownerAuthorized && !peerMayEdit)
        return jsonResponse({ error: "unauthorized" }, 401);
      // A peer save is recorded on the graph so every run path refuses it until the owner approves (W9c run guard).
      const mutated = await handleGraphsMutation(
        pathname,
        req,
        {},
        ownerAuthorized
          ? null
          : { peerToken: req.headers.get("authorization")!.slice(7).trim() },
      );
      if (mutated) return mutated;
    }
    const cardClose = /^\/v1\/task-cards\/([^/]+)\/close$/.exec(pathname);
    if (method === "POST" && cardClose) {
      if (!opts.metaApi || !checkAuth(req, opts.metaApi))
        return jsonResponse({ error: "unauthorized" }, 401);
      if (bearerCredential(req, opts.metaApi) !== "bearer-match")
        return jsonResponse({ error: "forbidden" }, 403);
      let id: string;
      try {
        id = decodeURIComponent(cardClose[1]!);
      } catch {
        return jsonResponse({ error: "not_found" }, 404);
      }
      return handleTaskCardsClosePost(req, id);
    }
    if (method === "POST" && pathname === "/v1/task-cards/wish") {
      if (!opts.metaApi || !checkAuth(req, opts.metaApi))
        return jsonResponse({ error: "unauthorized" }, 401);
      return handleTaskCardsWishPost(req);
    }
    if (method === "POST" && pathname === "/v1/tasks") {
      if (!opts.metaApi)
        return jsonResponse({ error: "meta-api-not-wired" }, 503);
      return handleTaskCreatePost(req, opts.metaApi);
    }
    // ER2 — error reports forwarded by the bot VM (ingest token · same as /v1/tasks).
    if (method === "POST" && pathname === "/v1/reports/ingest")
      return handleErrorReportIngest(req);
    if (
      method === "POST" &&
      pathname.startsWith("/v1/tasks/") &&
      pathname.endsWith("/approve")
    ) {
      if (!opts.metaApi)
        return jsonResponse({ error: "meta-api-not-wired" }, 503);
      let taskId: string;
      try {
        taskId = decodeURIComponent(
          pathname.slice("/v1/tasks/".length, -"/approve".length),
        );
      } catch {
        return jsonResponse(
          { error: "bad_request", reason: "invalid taskId" },
          400,
        );
      }
      if (
        !taskId ||
        taskId.includes("/") ||
        taskId.includes("\\") ||
        taskId.includes("..")
      ) {
        return jsonResponse(
          { error: "bad_request", reason: "invalid taskId" },
          400,
        );
      }
      return handleTaskApprovePost(req, taskId, opts.metaApi);
    }
    // Pod grok access 재발급. 넥서스 bearer 가 아니라 llm-credential 토큰을 본문 파싱 전에 검증한다.
    if (pathname === POD_CREDENTIAL_GROK_PATH && method === "POST") {
      const gate = await authenticatePodCredential(req);
      if (!gate.ok) return gate.response;
      return handlePodGrokCredential(req);
    }
    if (pathname === POD_CREDENTIAL_GITHUB_PATH && method === "POST") {
      const gate = await authenticatePodCredential(req, {}, "gh-credential");
      if (!gate.ok) return gate.response;
      return handlePodGithubCredential(req);
    }
    if (pathname === "/v1/harness/ask" && method === "POST") {
      if (!opts.metaApi)
        return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
      if (!checkAuth(req, opts.metaApi))
        return jsonResponse({ error: "unauthorized" }, 401);
      return handleHarnessAskPost(req, opts.metaApi, {
        createFeedbackEmitter: (acceptanceId) =>
          createFeedbackEmitter(opts.eventBus, acceptanceId, undefined),
      });
    }
    if (pathname === "/v1/harness/stop" && method === "POST") {
      if (!opts.metaApi)
        return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
      if (!checkAuth(req, opts.metaApi))
        return jsonResponse({ error: "unauthorized" }, 401);
      return handleHarnessStopPost(req, opts.metaApi);
    }
    {
      const controlId = parseTerminalControlPath(pathname);
      if (controlId !== null && method === "POST") {
        if (!opts.metaApi)
          return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
        return handleTerminalControl(req, opts.metaApi, controlId);
      }
    }
    {
      const renameId = parseTerminalRenamePath(pathname);
      if (renameId !== null && method === "POST") {
        if (!opts.metaApi)
          return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
        return handleTerminalRename(req, opts.metaApi, renameId);
      }
    }
    if (parseTerminalsPrunePath(pathname) && method === "POST") {
      if (!opts.metaApi)
        return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
      return handleTerminalsPrune(req, opts.metaApi);
    }
    {
      const terminateId = parseTerminalTerminatePath(pathname);
      if (terminateId !== null && method === "POST") {
        if (!opts.metaApi)
          return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
        return handleTerminalTerminate(req, opts.metaApi, terminateId);
      }
    }
    if (pathname === SESSION_TURN_CONTROL_PATH && method === "POST") {
      if (!opts.metaApi || !checkAuth(req, opts.metaApi))
        return jsonResponse({ error: "unauthorized" }, 401);
      return handleSessionTurnControl(req);
    }
    if (pathname === "/v1/nexus/templates" && method === "POST") {
      if (!opts.metaApi || !checkAuth(req, opts.metaApi))
        return jsonResponse({ error: "unauthorized" }, 401);
      return handleTemplateSave(req, opts.registry);
    }
    // ROADMAP-ipad-companion-autopilot-priority §D2.0 — autopilot SSE
    // entry. iOS / PWA POST a mission + budget envelope and consume the
    // envelope/update/result stream. Placed inside the `method !== 'GET'`
    // block per memory `feedback_post_route_must_be_in_method_block`.
    if (pathname === "/v1/autopilot/run" && method === "POST") {
      if (!opts.metaApi || !checkAuth(req, opts.metaApi))
        return jsonResponse({ error: "unauthorized" }, 401);
      const { handleAutopilotRun } = await import("./autopilot-handler.js");
      return handleAutopilotRun(req);
    }
    // ★ 미션 e4f97b(external-markdown publishing) 배선 마무리 — orphan 이던 MarkdownPublisher +
    //   createGlobalRequestLimiter 를 POST 라우트로 소비. limiter(rate/concurrency) 통과 후 게시.
    //   method!=='GET' 블록 내(feedback_post_route_must_be_in_method_block).
    if (pathname === "/v1/publish/markdown" && method === "POST") {
      // ★ 보안(SECURITY-external-publishing-tailscale-s3) — 게시는 mutation·인증 필수(무인증 시 DoS/악성콘텐츠).
      //   GET /d/:id(프리뷰)는 tailnet 경계라 open 유지하되, POST 게시는 bearer 게이트.
      if (!opts.metaApi || !checkAuth(req, opts.metaApi))
        return jsonResponse({ error: "unauthorized" }, 401);
      const { handleMarkdownPublish, getDefaultMarkdownPublishService } =
        await import("./markdown-publish.js");
      return req
        .text()
        .then((b) =>
          handleMarkdownPublish(b, getDefaultMarkdownPublishService()),
        );
    }
    // PLAN-autopilot-terminal-driving-2026-05-20 v2 Phase B (2026-05-20) —
    // mid-mission user instruction injection. Active-run registry lives
    // in autopilot-handler module-level Map. Path = /v1/autopilot/<runId>/inject.
    // Placed inside the `method !== 'GET'` block per memory
    // `feedback_post_route_must_be_in_method_block`.
    {
      const injectMatch = /^\/v1\/autopilot\/([^/]+)\/inject$/.exec(pathname);
      if (injectMatch && method === "POST") {
        const runId = injectMatch[1]!;
        const { handleAutopilotInject } =
          await import("./autopilot-handler.js");
        return handleAutopilotInject(req, runId);
      }
    }
    // Stage B debug bundle (2026-05-18) — POST symptom + iOS app log;
    // daemon stitches in its own ~/.elanous/log/debug-*.log tail, uploads
    // markdown bundle to S3 under `debug-bundle/`, returns public URL
    // + paste-ready prompt. Placed inside the `method !== 'GET'` block
    // per memory `feedback_post_route_must_be_in_method_block`.
    if (pathname === "/v1/debug-bundle" && method === "POST") {
      const { handleDebugBundlePost } = await import("./debug-bundle.js");
      return handleDebugBundlePost(req);
    }
    // B 트랙 closure piece (RFC #2474) — MCP Streamable HTTP transport.
    // External MCP clients (Claude Code · Cursor · Codex) register elanous
    // via `claude mcp add --transport http elanous http://localhost:31415/v1/mcp --header 'Authorization: Bearer <acp-token>'`
    // (토큰 없이 붙이면 401 → Claude Code 가 OAuth 를 시도한다 — mcp-oauth-hint.ts)
    // and reach the NEXUS daemon's ToolRuntime registry directly — no
    // child process spawn (cf. `elanous mcp serve` stdio · #2485), every
    // call flows through the PFC capture seam. Placed inside the
    // `method !== 'GET'` block per memory
    // `feedback_post_route_must_be_in_method_block`.
    if (pathname === "/v1/mcp" && method === "POST") {
      const peer = (
        server as BunServerLike & {
          requestIP?: (request: Request) => { address: string } | null;
        }
      ).requestIP?.(req);
      return handleMcpHttpPost(req, {
        ...(peer ? { peerAddress: peer.address } : {}),
        binding: bind,
      });
    }
    // B 트랙 Post-Closure (2026-05-13) — REST shim for the ToolRuntime
    // registry. Sibling to `/v1/mcp` JSON-RPC but invocable from
    // non-MCP callers (iOS Shortcuts · shell / Makefile · n8n /
    // Zapier · webhook receivers) without an envelope dance. Must
    // live inside the `method !== 'GET'` block per memory
    // `feedback_post_route_must_be_in_method_block`. Sibling GET
    // listing route lives further down in the GET block.
    {
      const restToolId = parseRuntimeToolCallPath(pathname);
      if (restToolId !== null && method === "POST") {
        if (!opts.metaApi)
          return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
        if (checkAuth(req, opts.metaApi)) server.timeout?.(req, 0); // a tool that asks a person answers after minutes; without this the line is cut after four
        return handleRuntimeToolCall(req, opts.metaApi, restToolId);
      }
    }
    // ⛔ 설정 쓰기 여섯(스위치·모델 티어·LLM provider·LLM 호스트·회전·미션 제어)은 인증 없이 핸들러에 닿았다
    //   (2026-09-26 🅢 비파괴 탐침: 무인증 PUT → 404/400 · 같은 조건 /v1/config/secrets → 401). PWA 는 same-origin 으로 통과.
    if (pathname.startsWith("/v1/config/switches/") && method === "PUT") {
      if (!opts.metaApi || !checkAuth(req, opts.metaApi))
        return jsonResponse({ error: "unauthorized" }, 401);
      const switchId = pathname.slice("/v1/config/switches/".length);
      return handleSwitchPut(req, makeConfigCtx(opts), switchId);
    }
    if (pathname === "/v1/config/secrets" && method === "POST") {
      if (!opts.metaApi || !checkAuth(req, opts.metaApi))
        return jsonResponse({ error: "unauthorized" }, 401);
      return handleSecretPost(req);
    }
    // M1-2b — friction-free model selection root-level sub-tree
    // (`modelTier` / `budget` / `smartDefaults`). PUT merges supplied
    // sub-trees into UserConfig (Path A). Validation lives in the
    // handler so invalid tier strings can't pollute the file.
    if (pathname === "/v1/config/model-tier" && method === "PUT") {
      if (!opts.metaApi || !checkAuth(req, opts.metaApi))
        return jsonResponse({ error: "unauthorized" }, 401);
      const { handleModelTierPut } = await import("./config-model-tier.js");
      return handleModelTierPut(req);
    }
    // M3-3 (Phase 3) — NL chat tier intent. Detect-only by default ·
    // applies a session-scoped override when `apply: true`. Session
    // overrides auto-revert on TTL (default 8h) or explicit clear.
    if (pathname === "/v1/chat/tier-intent" && method === "POST") {
      const { handleChatTierIntentPost } =
        await import("./chat-tier-intent.js");
      return handleChatTierIntentPost(req);
    }
    if (pathname === "/v1/nexus/edit-in-pwa" && method === "POST") {
      if (!opts.editInPwa)
        return jsonResponse({ error: "edit-in-pwa-disabled" }, 503);
      return handleEditInPwaPost(req, opts.editInPwa);
    }
    if (pathname === "/v1/nexus/edit-in-pwa/consume" && method === "POST") {
      if (!opts.editInPwa)
        return jsonResponse({ error: "edit-in-pwa-disabled" }, 503);
      return handleEditInPwaConsume(req, opts.editInPwa);
    }
    // R6 Task 5 · §6.1 (2026-05-09) — LLM-judge hybrid classifier.
    // POST + OPTIONS preflight (PWA dev mode is cross-origin).
    if (
      pathname === "/v1/showroom/role-judge" &&
      (method === "POST" || method === "OPTIONS")
    ) {
      return handleRoleJudge(req);
    }
    // R6 FU.2 · §6.3 audio bridge (2026-05-09) — multipart audio →
    // OpenAI Whisper transcript (TUI cloud reuse).
    // POST + OPTIONS preflight (PWA dev mode is cross-origin).
    if (
      pathname === "/v1/audio/stt" &&
      (method === "POST" || method === "OPTIONS")
    ) {
      return handleAudioStt(req);
    }
    // micro.3 (2026-05-09) — LLM model list proxy (LM Studio /v1/
    // models). OPTIONS handled here so the PWA dropdown can preflight
    // a cross-origin GET (the actual GET sits in the GET-only block).
    if (pathname === "/v1/llm/models" && method === "OPTIONS") {
      return handleLlmModels(req);
    }
    // FU.A3 (2026-05-09) — multi-host config hot-reload. OPTIONS +
    // PUT + DELETE in the mutation block; GET sits in the GET-only
    // block alongside /v1/llm/models.
    if (
      pathname === "/v1/llm/hosts" &&
      (method === "OPTIONS" || method === "PUT" || method === "DELETE")
    ) {
      if (method !== "OPTIONS") {
        if (!opts.metaApi || !checkAuth(req, opts.metaApi))
          return jsonResponse({ error: "unauthorized" }, 401);
      }
      return handleLlmHostsConfig(req);
    }
    // iOS Phase 1.5 (2026-05-13) — provider rotation advance. POST
    // here in the mutation block (memory `feedback_post_route_must_be_in_method_block`),
    // GET sibling in the GET block below.
    if (
      pathname === "/v1/llm/rotation/next" &&
      (method === "POST" || method === "OPTIONS")
    ) {
      if (method === "POST") {
        if (!opts.metaApi || !checkAuth(req, opts.metaApi))
          return jsonResponse({ error: "unauthorized" }, 401);
      }
      return handleLlmRotationNext(req);
    }
    if (pathname === "/v1/llm/rotation" && method === "OPTIONS") {
      return handleLlmRotationGet(req);
    }
    // NEXUS-LLM-POLICY-PANEL (0.3.33 · UX) — policy/llm.yaml 보기·고치기.
    // PUT here in the mutation block (feedback_post_route_must_be_in_method_block);
    // GET + OPTIONS sibling in the GET-only block below. Owner-only: checkAuth +
    // setup bearer scope (same gate as /v1/credentials/slots).
    if (
      pathname === "/v1/llm/policy" &&
      (method === "PUT" || method === "OPTIONS")
    ) {
      if (method === "PUT") {
        if (
          !opts.metaApi ||
          !checkAuth(req, opts.metaApi) ||
          setupBearerScopeDenied(req, opts.metaApi)
        )
          return jsonResponse({ error: "unauthorized" }, 401);
      }
      return handleLlmPolicyPut(req, {
        authorizeOwner: (request) =>
          !!opts.metaApi &&
          checkAuth(request, opts.metaApi) &&
          !setupBearerScopeDenied(request, opts.metaApi),
      });
    }
    // The one-use link is verified by the claim handler, not by the owner bearer.
    if (
      pathname === "/v1/setup/claim" &&
      (method === "POST" || method === "OPTIONS")
    ) {
      return method === "OPTIONS"
        ? corsPreflight("POST, OPTIONS")
        : handleSetupClaim(req);
    }
    if (pathname === "/v1/setup/credential-claim" && method === "POST") {
      return handleCredentialRegistrationClaim(req);
    }
    if (pathname === "/v1/setup/credential-register" && method === "POST") {
      return handleCredentialRegistrationSubmit(req);
    }
    if (
      pathname === "/v1/credentials/registration-links" &&
      method === "POST"
    ) {
      return handleCredentialRegistrationLinkCreate(req, {
        authorizeOwner: (request) =>
          !!opts.metaApi &&
          checkAuth(request, opts.metaApi) &&
          !setupBearerScopeDenied(request, opts.metaApi),
      });
    }
    if (
      pathname === "/v1/credentials/registration-links/revoke" &&
      method === "POST"
    ) {
      return handleCredentialRegistrationLinkRevoke(req, {
        authorizeOwner: (request) =>
          !!opts.metaApi &&
          checkAuth(request, opts.metaApi) &&
          !setupBearerScopeDenied(request, opts.metaApi),
      });
    }
    if (
      (pathname === "/v1/credentials/openrouter/oauth/start" ||
        pathname === "/v1/credentials/openrouter/oauth/complete") &&
      (method === "POST" || method === "OPTIONS")
    ) {
      if (method === "OPTIONS") return corsPreflight("POST, OPTIONS");
      if (
        !opts.metaApi ||
        !checkAuth(req, opts.metaApi) ||
        setupBearerScopeDenied(req, opts.metaApi)
      )
        return jsonResponse({ error: "unauthorized" }, 401);
      return pathname.endsWith("/complete")
        ? handleOpenRouterOAuthPasteBack(req)
        : handleOpenRouterOAuthStart(req);
    }
    if (
      pathname === "/v1/credentials/openrouter/import" &&
      (method === "POST" || method === "OPTIONS")
    ) {
      if (method === "OPTIONS") return corsPreflight("GET, POST, OPTIONS");
      if (
        !opts.metaApi ||
        !checkAuth(req, opts.metaApi) ||
        setupBearerScopeDenied(req, opts.metaApi)
      )
        return jsonResponse({ error: "unauthorized" }, 401);
      return handleOpenRouterImportConfirm(req);
    }
    // PWA `/setup` wizard Phase 1 (2026-05-19) — LLM provider 첫 셋업.
    // POST 는 mutation 블록 안에서 등록 (memory `feedback_post_route_must_be_in_method_block`).
    // GET sibling 은 아래 GET-only 블록에 등록.
    if (
      pathname === "/v1/setup/codex-login" &&
      (method === "POST" || method === "OPTIONS")
    ) {
      if (method === "OPTIONS") return corsPreflight("GET, POST, OPTIONS");
      if (!opts.metaApi || !checkAuth(req, opts.metaApi))
        return jsonResponse({ error: "unauthorized" }, 401);
      return handleSetupCodexLoginPost(req);
    }
    if (
      pathname === "/v1/setup/llm-provider" &&
      (method === "POST" || method === "OPTIONS")
    ) {
      if (method === "POST") {
        if (!opts.metaApi || !checkAuth(req, opts.metaApi))
          return jsonResponse({ error: "unauthorized" }, 401);
      }
      return handleLlmProviderSet(req);
    }
    if (pathname === "/v1/setup/llm-providers" && method === "OPTIONS") {
      return handleLlmProvidersList(req);
    }
    if (
      pathname === "/v1/setup/obsidian" &&
      (method === "POST" || method === "OPTIONS")
    ) {
      if (method === "OPTIONS") return corsPreflight("POST, OPTIONS");
      if (!opts.metaApi || !checkAuth(req, opts.metaApi))
        return jsonResponse({ error: "unauthorized" }, 401);
      return handleObsidianSet(req);
    }
    if (
      pathname === "/v1/setup/skills" &&
      (method === "POST" || method === "OPTIONS")
    ) {
      if (method === "OPTIONS") return corsPreflight("POST, OPTIONS");
      if (!opts.metaApi || !checkAuth(req, opts.metaApi))
        return jsonResponse({ error: "unauthorized" }, 401);
      return handleSkillsSet(req);
    }
    if (pathname === "/v1/setup/obsidian-skills" && method === "OPTIONS")
      return corsPreflight("GET, OPTIONS");
    if (
      pathname === "/v1/setup/channel-bot" &&
      (method === "POST" || method === "OPTIONS")
    ) {
      if (method === "OPTIONS") return corsPreflight("POST, OPTIONS");
      if (!opts.metaApi || !checkAuth(req, opts.metaApi))
        return jsonResponse({ error: "unauthorized" }, 401);
      return handleChannelBotSet(req);
    }
    if (pathname === "/v1/setup/channel-bots" && method === "OPTIONS")
      return corsPreflight("GET, OPTIONS");
    if (
      (pathname === "/v1/setup/child-llm" ||
        pathname === "/v1/setup/answer-priority") &&
      (method === "POST" || method === "OPTIONS")
    ) {
      if (method === "OPTIONS") return corsPreflight("GET, POST, OPTIONS");
      if (!opts.metaApi || !checkAuth(req, opts.metaApi))
        return jsonResponse({ error: "unauthorized" }, 401);
      return pathname === "/v1/setup/child-llm"
        ? handleChildLlmSet(req)
        : handleAnswerPrioritySet(req);
    }
    if (pathname === "/v1/bots/control") {
      if (!opts.metaApi || !checkAuth(req, opts.metaApi)) return jsonResponse({ error: "unauthorized" }, 401);
      const result = await dispatchBotControl(req, pathname);
      if (result) return result;
    }
    if (pathname.startsWith("/v1/bots/") && pathname.includes("/memory")) {
      if (!opts.metaApi || !checkAuth(req, opts.metaApi)) return jsonResponse({ error: "unauthorized" }, 401);
      const result = await dispatchBotMemory(req, pathname);
      if (result) return result;
    }
    // Persona creation and editing require owner auth before parsing a write body.
    if (
      (method === "POST" && pathname === "/v1/personas") ||
      ((method === "PATCH" || method === "DELETE") && pathname.startsWith("/v1/personas/"))
    ) {
      if (!opts.metaApi || !checkAuth(req, opts.metaApi))
        return jsonResponse({ error: "unauthorized" }, 401);
      const result = await dispatchPersonaRoute(req, pathname);
      if (result) return result;
    }
    // P1-4 (2026-05-14) — mission router prediction. POST lives in the
    // mutation block (memory `feedback_post_route_must_be_in_method_block`).
    // FU1 (2026-05-14) — match path-only here so GET/PUT/DELETE/PATCH
    // reach the handler and get a proper 405 (with Allow semantics)
    // instead of falling through to the catch-all 404. The handler
    // itself rejects non-POST/OPTIONS — same surface as `/v1/llm/rotation`
    // siblings.
    if (pathname === "/v1/llm/route/predict") {
      return handleLlmRoutePredict(req, { missionRouter: opts.missionRouter });
    }
    // T4.D — mint a copy-friendly bearer for paste-on-other-device.
    // connect-info.ts promises this route is already-authenticated only;
    // the gate lives here (same pattern as SESSION_TURN_CONTROL_PATH /
    // /v1/publish/markdown). handleConnectTokenMint itself does not check.
    if (pathname === "/v1/nexus/connect-info/mint-token" && method === "POST") {
      if (!opts.metaApi || !checkAuth(req, opts.metaApi))
        return jsonResponse({ error: "unauthorized" }, 401);
      const ci = opts.connectInfo;
      const ctx: ConnectInfoCtx = {
        hostname: bind.hostname,
        port: bind.port,
        nexusVersion: ci?.nexusVersion ?? opts.state.nexusVersion ?? "0.0.0",
        ...(ci?.serverLabel !== undefined
          ? { serverLabel: ci.serverLabel }
          : {}),
        ...(ci?.acpTokenPath !== undefined
          ? { acpTokenPath: ci.acpTokenPath }
          : {}),
        ...(ci?.acpTokenOverride !== undefined
          ? { acpTokenOverride: ci.acpTokenOverride }
          : {}),
      };
      return handleConnectTokenMint(ctx);
    }
    if (pathname.startsWith("/v1/nexus/errors") && method === "DELETE") {
      const parsed = parseErrorsPath(pathname);
      if (parsed?.tabId && parsed.ts)
        return handleErrorDismiss(parsed.tabId, parsed.ts);
      return jsonResponse({ error: "tab-id-and-ts-required" }, 400);
    }
    if (pathname.startsWith("/v1/config/secrets/") && method === "DELETE") {
      const id = pathname.slice("/v1/config/secrets/".length);
      return handleSecretDelete(id);
    }
    // RFC #2161 Phase 6 — POST trigger for an on-demand discovery run.
    if (pathname === "/v1/registry/discovery" && method === "POST") {
      if (!opts.metaApi || !checkAuth(req, opts.metaApi))
        return jsonResponse({ error: "unauthorized" }, 401);
      // ⭐ 요청의 abort 신호를 «실제로» 잇는다. 이게 없으면 취소 전파는 시험에서만
      //    도는 배관이고, 클라이언트가 끊어도 서버는 상한을 다 기다린다.
      return handleDiscoveryRun({ discovery: { signal: req.signal } });
    }
    // RFC #2161 Phase 5 — manual disable / enable per-provider.
    if (pathname.startsWith("/v1/registry/resolved/") && method === "PUT") {
      const tail = pathname.slice("/v1/registry/resolved/".length);
      const sep = tail.indexOf("/");
      if (sep > 0 && tail.slice(sep) === "/disable") {
        const providerId = decodeURIComponent(tail.slice(0, sep));
        return handleRegistryProviderDisable(req, providerId);
      }
    }
    // PR τ — /v1/registry/bindings/:channel/:key {POST|PATCH|DELETE}
    if (pathname.startsWith("/v1/registry/bindings")) {
      const parsed = parseBindingPath(pathname);
      if (parsed?.channel && parsed?.key) {
        if (method === "POST")
          return handleBindingPost(req, parsed.channel, parsed.key);
        if (method === "PATCH")
          return handleBindingPatch(req, parsed.channel, parsed.key);
        if (method === "DELETE")
          return handleBindingDelete(parsed.channel, parsed.key);
      }
    }
    // PR d · meta-API mutations (push subscribe / unsubscribe / test ·
    // voice transcribe · attachment upload). Returns 503 when the boot
    // orchestrator hasn't wired `metaApi` opts yet.
    if (opts.metaApi) {
      if (pathname === "/v1/push/subscribe" && method === "POST") {
        return handleSubscribePush(req, opts.metaApi);
      }
      if (pathname.startsWith("/v1/push/subscribe/") && method === "DELETE") {
        const id = pathname.slice("/v1/push/subscribe/".length);
        return handleUnsubscribePush(req, id, opts.metaApi);
      }
      if (pathname === "/v1/push/test" && method === "POST") {
        return handleTestPush(req, opts.metaApi);
      }
      if (pathname === STRIP_REGISTER_PATH && method === "POST") {
        return handleStripRegistration(req, opts.metaApi);
      }
      if (pathname.startsWith("/v1/notices/")) {
        return handleNotices(req, opts.metaApi);
      }
      if (pathname === "/v1/voice/transcribe" && method === "POST") {
        return handleVoiceTranscribe(req, opts.metaApi);
      }
      if (pathname === "/v1/attachments" && method === "POST") {
        return handleAttachmentUpload(req, opts.metaApi);
      }
      // IPC followup (2026-05-13) — universal agent.status push seam.
      if (pathname === "/v1/agent-status" && method === "POST") {
        return handleAgentStatusPost(req, opts.metaApi);
      }
      // PLAN-chat-hud-multi-surface-port-2026-05-13 §4 M2 — universal
      // hud.segment push seam (dashboard mirror · sidecar tools etc).
      if (pathname === "/v1/hud-segment" && method === "POST") {
        return handleHudSegmentPost(req, opts.metaApi);
      }
    } else if (
      pathname === "/v1/push/subscribe" ||
      pathname.startsWith("/v1/push/subscribe/") ||
      pathname === "/v1/push/test" ||
      pathname.startsWith("/v1/notices/") ||
      pathname === "/v1/voice/transcribe" ||
      pathname === "/v1/attachments" ||
      pathname === "/v1/agent-status" ||
      pathname === "/v1/hud-segment"
    ) {
      return jsonResponse({ error: "meta-api-not-wired" }, 503);
    }
    // R3 v1 fix (2026-05-09 dogfood) — POST /v1/notification-action.
    // The original PR placed this route after the `method !== 'GET'`
    // block ended, so POST requests fell through to the 405 catch-
    // all. The unit test calls `handleNotificationAction` directly
    // and bypassed the http-server routing — only end-to-end
    // dogfood (curl POST hitting the daemon) surfaced the regression.
    if (
      pathname === "/v1/notification-action" &&
      method === "POST" &&
      opts.intentPrediction
    ) {
      return handleNotificationAction(req, {
        service: opts.intentPrediction,
        ...(opts.notificationActionLoopback
          ? { loopback: opts.notificationActionLoopback }
          : {}),
      });
    }
    // R-OCR.1.2 (2026-05-09) — POST /v1/notes/from-image (camera →
    // OCR → markdown). Lives inside the method!=='GET' block per
    // feedback_post_route_must_be_in_method_block lesson (#2123 R3 +
    // #2047 intent-feedback both placed POST routes outside this
    // guard and silently 405'd until end-to-end curl surfaced it).
    // OPTIONS handled in the handler itself for PWA dev-mode cross-
    // origin preflight (matches /v1/showroom/role-judge sibling).
    if (
      pathname === "/v1/notes/from-image" &&
      (method === "POST" || method === "OPTIONS")
    ) {
      if (!opts.notesFromImage)
        return jsonResponse({ error: "notes-from-image-not-wired" }, 503);
      return handleNotesFromImage(req, opts.notesFromImage);
    }
    // R-OCR follow-up — POST /v1/notes/from-images (plural · batch).
    // Same multipart shape, repeated `image` + `filename` fields per
    // entry. Sibling registration to /v1/notes/from-image so audits
    // see the cluster + same `method !== 'GET'` guard placement.
    if (
      pathname === "/v1/notes/from-images" &&
      (method === "POST" || method === "OPTIONS")
    ) {
      if (!opts.notesFromImages)
        return jsonResponse({ error: "notes-from-images-not-wired" }, 503);
      return handleNotesFromImages(req, opts.notesFromImages);
    }
    // R-OCR.3.2 (2026-05-09) — POST /v1/notes/save (review modal
    // Confirm → vault write). Same `method !== 'GET'` placement as
    // /v1/notes/from-image · companion endpoint registered next to
    // it so audits see the cluster.
    if (
      pathname === "/v1/notes/save" &&
      (method === "POST" || method === "OPTIONS")
    ) {
      if (!opts.notesSave)
        return jsonResponse({ error: "notes-save-not-wired" }, 503);
      return handleNotesSave(req, opts.notesSave);
    }
    // PR Y2 (PLAN §5 popup synergy follow-up · 2026-05-17) — POST
    // /v1/image/generate (iPad CodeMirror editor '+AI Image' toolbar).
    // gpt-image-2 wrapper + vault attachments PNG write. Same cluster
    // as notes-save so audits see the vault-write endpoints together.
    if (
      pathname === "/v1/image/generate" &&
      (method === "POST" || method === "OPTIONS")
    ) {
      if (!opts.imageGenerate)
        return jsonResponse({ error: "image-generate-not-wired" }, 503);
      return handleImageGenerate(req, opts.imageGenerate);
    }
    // B3 / Y2 follow-up (2026-05-17) — POST /v1/image/edit (iPad
    // image regenerate button). OpenAI Images Edits endpoint. Reuses
    // the imageGenerate opts (vault + OPENAI_API_KEY + fetchFn) so no
    // separate wire surface needed.
    if (
      pathname === "/v1/image/edit" &&
      (method === "POST" || method === "OPTIONS")
    ) {
      if (!opts.imageGenerate)
        return jsonResponse({ error: "image-generate-not-wired" }, 503);
      return handleImageEdit(req, opts.imageGenerate);
    }
    // R-OCR.4.2 (2026-05-09) — POST /v1/metrics/notes-event for PWA
    // -side events (cancel/edit/discard). Same `method !== 'GET'`
    // placement as the rest of the camera-notes cluster. The GET
    // snapshot endpoint sits in the GET-only block further down.
    if (
      pathname === "/v1/metrics/notes-event" &&
      (method === "POST" || method === "OPTIONS")
    ) {
      return handleNotesMetricsEvent(req, opts.notesMetrics ?? {});
    }
    // R5.4 (2026-05-09) — POST /v1/sessions/:id/decision (PWA
    // card deck swipe). Sibling to /v1/sessions/active (GET).
    {
      const sessId = parseSessionDecisionPath(pathname);
      if (sessId !== null && (method === "POST" || method === "OPTIONS")) {
        return handleSessionsDecision(req, sessId, opts.sessionsDecision ?? {});
      }
    }
    // Cascade-zyu W1 U0 (2026-05-12) — POST /v1/user-intents/emit.
    // PWA / iOS / Watch / AirPods bridges forward UserIntentEventInput
    // here; in-process surfaces (TUI / Discord / Telegram) call
    // `userIntentLogger().emit(...)` directly. Lives inside the
    // method!=='GET' block per the lesson from R3 + intent-feedback
    // (POST routes outside this guard silently 405).
    if (
      pathname === "/v1/user-intents/emit" &&
      (method === "POST" || method === "OPTIONS")
    ) {
      return handleUserIntentEmit(req);
    }
    // PR D (2026-05-15 iOS cascade) — POST /v1/user-intents/batch.
    // iOS UserIntentForwarder 의 50 ms coalesce flush 대상. 단일 emit 의
    // batched variant · 같은 logger.emit() path → 같은 JSONL line.
    if (
      pathname === "/v1/user-intents/batch" &&
      (method === "POST" || method === "OPTIONS")
    ) {
      return handleUserIntentBatch(req);
    }
    // PR D-2 (2026-05-15 iOS cascade) — POST /v1/debug-logs/batch.
    // iOS DebugLogForwarder 의 50 ms coalesce flush 대상 · LogRecord JSONL
    // 을 `~/.elanous/debug-tap/<date>.jsonl` 에 append.
    if (
      pathname === "/v1/debug-logs/batch" &&
      (method === "POST" || method === "OPTIONS")
    ) {
      return handleDebugLogsBatch(req);
    }
    if (pathname === "/v1/log-federation/batch")
      return handleLogFederationBatch(req);
    if (pathname === "/v1/log-federation/revoke")
      return handleLogFederationRevoke(req);
    // W7 Z11.a-1 — outbound device token registry. GET allowed for the
    // counts debug surface; POST/DELETE for mutation. Wired only when
    // opts.outboundTokens carries a tokenStore (runNexus boot).
    if (pathname === "/v1/devices/tokens") {
      if (!opts.outboundTokens)
        return jsonResponse({ error: "outbound-tokens-not-wired" }, 503);
      return handleOutboundTokens(req, opts.outboundTokens);
    }
    // ── Cascade-zyu W9 / W9b / W9c endpoint dispatch (W9d-FU 2026-05-12) ──
    //
    // Each block: pathname-match → 503 when opts.<field> is undefined →
    // handler invocation. Handlers do their own method check internally
    // so the dispatch is method-agnostic here.

    // W9 Z4 (#2428) — Approval Showroom (GET).
    const approvalRunId = parseApprovalShowroomPath(pathname);
    if (approvalRunId !== null) {
      if (!opts.approvalShowroom)
        return jsonResponse({ error: "approval-showroom-not-wired" }, 503);
      return handleApprovalShowroom(req, approvalRunId, opts.approvalShowroom);
    }
    // W9 Z6 (#2429) — Workflow Design Studio (POST).
    const workflowDesignName = parseWorkflowDesignPath(pathname);
    if (workflowDesignName !== null) {
      if (!opts.workflowDesign)
        return jsonResponse({ error: "workflow-design-not-wired" }, 503);
      return handleWorkflowDesign(req, workflowDesignName, opts.workflowDesign);
    }
    // W9c Z13-d (#2445) — Template capability preview.
    // W8-A 후속 #5 (2026-05-14) — GET /v1/agent-cli/conversation-stats?chatId=
    // per-backend usage count for iOS picker hint. 사용자 prior pattern visibility.
    if (isConversationStatsPath(pathname)) {
      return handleConversationStats(req);
    }
    if (isTemplateCapabilityPreviewPath(pathname)) {
      if (!opts.devices)
        return jsonResponse({ error: "devices-not-wired" }, 503);
      return handleTemplateCapabilityPreview(req, opts.devices);
    }
    // W9c Z13-a (#2447) — Next-Scenario Fluent preview (POST).
    if (isNextFluentPreviewPath(pathname)) {
      if (!opts.nextFluent)
        return jsonResponse({ error: "next-fluent-not-wired" }, 503);
      return handleNextFluentPreview(req, opts.nextFluent);
    }
    // 2026-07-15 — Next-Fluent 칩 1-클릭 액션 실행(POST {refId, action}).
    if (isNextFluentDispatchPath(pathname)) {
      if (!opts.nextFluent)
        return jsonResponse({ error: "next-fluent-not-wired" }, 503);
      return handleNextFluentDispatch(req, opts.nextFluent);
    }
    // W9c Z13-c (#2448) — Morning Showroom + Idle Nudge (POST each).
    if (isMorningShowroomPath(pathname)) {
      if (!opts.morningShowroom)
        return jsonResponse({ error: "morning-showroom-not-wired" }, 503);
      return handleMorningShowroom(req, opts.morningShowroom);
    }
    if (isIdleNudgePath(pathname)) {
      if (!opts.idleNudge)
        return jsonResponse({ error: "idle-nudge-not-wired" }, 503);
      return handleIdleNudge(req, opts.idleNudge);
    }
    // SAME bug, older surface — the existing
    // `/v1/intent-prediction/:sessionId/feedback` POST route
    // (PR #2047 · landed 2026-05-08) was placed in the GET-only
    // region too. GET snapshot + GET sse worked because GETs skip
    // the method!=='GET' block entirely; the POST feedback path
    // never had an end-to-end test (the unit test calls the handler
    // directly · skipHttpServer=true on the runNexus integration
    // test). The 2026-05-09 dogfood that caught the R3 routing bug
    // surfaced this one immediately after — same pattern, same
    // root cause. Re-dispatch here for POST so the existing
    // dispatch's method-check returns 200 instead of the catch-all
    // 405.
    if (
      pathname.startsWith("/v1/intent-prediction/") &&
      opts.intentPrediction
    ) {
      const result = await dispatchIntentPredictionRoute(req, url, {
        service: opts.intentPrediction,
      });
      if (result) return result;
    }
    // PR e/k · intake / sessions / control-signals mutations. When
    // `metaApi` opts include the relevant runtime field (intakeStore /
    // history) the dispatcher fires; otherwise 503 not-wired so PWA
    // cutover (PR a) sees a stable error rather than 404.
    if (pathname === "/v1/intake" && method === "POST") {
      if (!opts.metaApi)
        return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
      return handleIntakePost(req, opts.metaApi);
    }
    // FU3 (2026-05-12) — Phase 1 pipeline wire smoke. Runs decompose →
    // enrich → categorize → goal_align → multi_spec end-to-end through
    // skeleton fallbacks so the PWA can call it without LLM/plugin
    // provisioning first. `register: true` writes Mission + Task rows
    // into an in-memory store and returns the ids (user's TOX
    // untouched). Real LLM/plugins land in a follow-up PR.
    if (pathname === "/v1/intake/pipeline-preview" && method === "POST") {
      if (!opts.metaApi)
        return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
      return handleIntakePipelinePreviewPost(req, opts.metaApi);
    }
    // FU-I7c (2026-05-12) — sibling of pipeline-preview that writes to
    // the user's real TaskStore (`~/.elanous/tasks/tasks.db`) + persists
    // workflow YAMLs to `~/.elanous/workflows/`. PWA register flow flips
    // to this path once the user has confirmed the preview cards.
    if (pathname === "/v1/intake/pipeline-commit" && method === "POST") {
      if (!opts.metaApi)
        return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
      return handleIntakePipelineCommitPost(req, opts.metaApi);
    }
    // I1 — 판정만. `/v1/intake/` 세션 id 캐치올보다 앞에 둔다(pipeline-preview 와 같은 자리).
    if (
      pathname === "/v1/intake/route" &&
      (method === "POST" || method === "OPTIONS")
    ) {
      if (method === "OPTIONS") return corsPreflight("POST, OPTIONS");
      if (!opts.metaApi || !checkAuth(req, opts.metaApi))
        return jsonResponse({ error: "unauthorized" }, 401);
      return handleIntakeRoutePost(req);
    }
    if (pathname.startsWith("/v1/intake/")) {
      if (!opts.metaApi)
        return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
      const suffix = pathname.slice("/v1/intake/".length);
      return handleIntakeIdRoute(req, suffix, opts.metaApi);
    }
    if (pathname === "/v1/sessions/external" && method === "POST") {
      if (!opts.metaApi)
        return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
      return handleSessionRegister(req, opts.metaApi);
    }
    // 통합 로그 패브릭 (LF1) — 레벨 런타임 변경 (즉시 적용 + config write-through).
    if (pathname === "/v1/logs/level" && method === "POST") {
      if (!opts.metaApi)
        return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
      return handleLogsLevelPost(req, opts.metaApi);
    }
    // 라이브 세션 관리 — POST /v1/sessions/store/:id/fork (히스토리 복사 새 세션).
    if (
      pathname.startsWith("/v1/sessions/store/") &&
      pathname.endsWith("/messages") &&
      method === "POST"
    ) {
      if (!opts.metaApi)
        return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
      const id = decodeURIComponent(
        pathname.slice("/v1/sessions/store/".length, -"/messages".length),
      );
      return handleSessionsStoreAppend(req, id, opts.metaApi);
    }
    if (
      pathname.startsWith("/v1/sessions/store/") &&
      pathname.endsWith("/fork") &&
      method === "POST"
    ) {
      if (!opts.metaApi)
        return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
      const id = decodeURIComponent(
        pathname.slice("/v1/sessions/store/".length, -"/fork".length),
      );
      return handleSessionsStoreFork(req, id, opts.metaApi);
    }
    if (
      pathname.startsWith("/v1/sessions/store/") &&
      !pathname.endsWith("/fork") &&
      method === "PATCH"
    ) {
      if (!opts.metaApi) return jsonResponse({ error: "unauthorized" }, 401);
      const id = decodeURIComponent(
        pathname.slice("/v1/sessions/store/".length),
      );
      return handleSessionsStorePatch(req, id, opts.metaApi);
    }
    // on-disk 세션 삭제(파괴적) — 라이브 세션 관리. /store/:id (fork/transcript 와 구분).
    if (
      pathname.startsWith("/v1/sessions/store/") &&
      !pathname.endsWith("/fork") &&
      method === "DELETE"
    ) {
      if (!opts.metaApi)
        return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
      const id = decodeURIComponent(
        pathname.slice("/v1/sessions/store/".length),
      );
      return handleSessionsStoreDelete(req, id, opts.metaApi);
    }
    if (pathname.startsWith("/v1/sessions/") && method === "DELETE") {
      if (!opts.metaApi)
        return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
      const id = decodeURIComponent(pathname.slice("/v1/sessions/".length));
      return handleSessionDelete(req, id, opts.metaApi);
    }
    if (pathname === "/v1/control-signals" && method === "POST") {
      if (!opts.metaApi)
        return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
      return handleControlSignalsEmit(req, opts.metaApi);
    }
    // PR f/k · `/v1/prompt` — daemon-http-server 의 마지막 활성 endpoint
    // 가 NEXUS 로 통합. metaApi.history 가 wired 되면 dispatcher 로
    // 진입; 미wired 면 503 not-wired.
    if (pathname === "/v1/prompt" && method === "POST") {
      if (!opts.metaApi)
        return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
      return handlePromptPost(req, opts.metaApi, async (text) => {
        const { root, pressed, going } = eventRulesPlace(opts);
        const inside = await insideAs(req, opts, server, devProxyRef, bind);
        return (await import('./actions.js')).runSaidAction(text, { root, work: pressed, ownCall: opts.actionOwnCall }, { inside, runs: going });
      });
    }
    // Phase B-1 (PWA chat streaming · 2026-05-06) — SSE variant of
    // /v1/prompt. Same auth + body shape; emits text-delta + turn-end
    // events instead of a single JSON body. PWA `chat-runtime`
    // streaming consumer is the only caller.
    if (pathname === "/v1/prompt/stream" && method === "POST") {
      if (!opts.metaApi)
        return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
      return handlePromptStreamPost(req, opts.metaApi, async (text) => {
        const { root, pressed, going } = eventRulesPlace(opts);
        const inside = await insideAs(req, opts, server, devProxyRef, bind);
        return (await import('./actions.js')).runSaidAction(text, { root, work: pressed, ownCall: opts.actionOwnCall }, { inside, runs: going });
      });
    }
    // PR h/k · hitl callback-server NEXUS-host. Pushcut Shortcut posts
    // here after the user taps Yes/No. metaApi.hitlPending wired →
    // resolveAnswer → 200; 미wired → 503. unknown requestId → 404.
    if (pathname.startsWith("/v1/hitl/callback/") && method === "POST") {
      if (!opts.metaApi)
        return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
      const requestId = decodeURIComponent(
        pathname.slice("/v1/hitl/callback/".length),
      );
      return handleHitlCallback(req, requestId, opts.metaApi);
    }
    // Round 3 PR1 (β-3 · 2026-05-08) — PWA Settings Pushcut card POST
    // stub-notification trigger. The matching GET (`/v1/hitl/audit/
    // recent`) lives in the GET-only block further down — placing it
    // here was a dead-code bug surfaced by FU.4 envelope audit
    // (2026-05-09) since `method !== 'GET'` outer guards it out.
    if (pathname === "/v1/hitl/test-pushcut" && method === "POST") {
      return handleHitlTestPushcut(req);
    }
    if (pathname === "/v1/finance/screen" && method === "POST") {
      if (!opts.metaApi) return jsonResponse({ error: "unauthorized" }, 401);
      return handleFinanceStudio(req, opts.metaApi, opts.financeStudioProvider, opts.financeStudioClock);
    }
    // P8c — daemon-integrated HITL 매매 제안. verify 게이트 → Pushcut(아이폰)
    // 2단계 승인(requestConfirmation이 pending 등록 → 콜백 resolve). executor
    // 미배선이라 승인해도 집행 없음.
    if (pathname === "/v1/trade/propose" && method === "POST") {
      if (!opts.metaApi)
        return jsonResponse({ error: "meta-api-not-wired" }, 503);
      let trading: {
        handleTradeProposal(
          req: Request,
          metaApi: NonNullable<typeof opts.metaApi>,
        ): Promise<Response>;
      };
      try {
        trading = (await import(TRADE_PROPOSAL_MODULE)) as typeof trading;
      } catch {
        return jsonResponse(
          {
            error: "trading-addon-not-installed",
            detail: "매매 실행은 애드온이다 — 공개 코어엔 없다",
          },
          501,
        );
      }
      return trading.handleTradeProposal(req, opts.metaApi);
    }
    // Archon-port T2.3 — workflow mutation surface. POST /validate +
    // POST /:name/run + PUT /:name + DELETE /:name. The matching GET
    // routes (list / detail / run-status) sit in the GET-only block
    // below.
    if (pathname === "/v1/workflows/validate" && method === "POST") {
      if (!opts.metaApi)
        return jsonResponse({ error: "meta-api-not-wired" }, 503);
      return handleWorkflowValidate(req, opts.metaApi);
    }
    // ROADMAP Tier 1 W1 (2026-05-11) — POST /v1/workflows/generate.
    // Natural-language → workflow YAML via LLM. Returns YAML + warnings.
    if (pathname === "/v1/workflows/generate" && method === "POST") {
      if (!opts.metaApi)
        return jsonResponse({ error: "meta-api-not-wired" }, 503);
      return handleWorkflowGenerate(req, opts.metaApi);
    }
    // Surface-unification §C1 (2026-05-11) — POST /v1/workflows/synth.
    // R3 native skill `workflow.synth_from_intent`. Trigger-aware LLM
    // synth → YAML + workflowName + triggerSummary. Returns 200 (ok)
    // or 422 (LLM produced invalid YAML even after self-repair).
    if (pathname === "/v1/workflows/synth" && method === "POST") {
      if (!opts.metaApi)
        return jsonResponse({ error: "meta-api-not-wired" }, 503);
      return handleWorkflowSynth(req, opts.metaApi);
    }
    // BACKLOG #7 production wiring — LLM-based workflow router.
    // Caller posts userMessage → discovers workflows → builds router
    // prompt → calls LLM → returns picked name (or null + error).
    if (pathname === "/v1/workflows/route" && method === "POST") {
      if (!opts.metaApi)
        return jsonResponse({ error: "meta-api-not-wired" }, 503);
      return handleWorkflowRoute(req, opts.metaApi);
    }
    // HANDOFF §4.2 follow-up — skill-side mirror of the workflow
    // router. Same regex → LLM cascade, applied to the skill index.
    // SK2 (PWA) — skills the index could not read: list ⊕ confirmed repair.
    if (
      pathname === "/v1/skills/problems" ||
      pathname === "/v1/skills/problems/repair"
    ) {
      if (!opts.metaApi)
        return jsonResponse({ error: "meta-api-not-wired" }, 503);
      const { handleSkillProblems } = await import("./skill-problems.js");
      return handleSkillProblems(req, opts.metaApi);
    }
    // SC1 (PWA · beta) — «공유용 캡처»: masked screen PNG in, metadata chunks stripped, stored under <configDir>/captures.
    if (pathname === "/v1/captures" || pathname.startsWith("/v1/captures/")) {
      if (!opts.metaApi)
        return jsonResponse({ error: "meta-api-not-wired" }, 503);
      const { handleShareCaptures } = await import("./share-captures.js");
      return handleShareCaptures(req, opts.metaApi);
    }
    // PLUGIN-READINESS-STATUS: runtime signal recording (POST /v1/plugins/readiness/:name/signals).
    if (
      method === "POST" &&
      pathname.startsWith("/v1/plugins/readiness/") &&
      pathname.endsWith("/signals")
    ) {
      if (!opts.metaApi || !checkAuth(req, opts.metaApi))
        return jsonResponse({ error: "unauthorized" }, 401);
      const { handlePluginReadinessRequest } = await import(
        "./plugin-readiness-route.js"
      );
      const readinessRes = await handlePluginReadinessRequest(
        req,
        opts.pluginReadiness,
      );
      if (readinessRes) return readinessRes;
    }
    if (pathname === "/v1/skills/route" && method === "POST") {
      if (!opts.metaApi)
        return jsonResponse({ error: "meta-api-not-wired" }, 503);
      return handleSkillRoute(req, opts.metaApi);
    }
    // HANDOFF §4.2 follow-up — GUI-driven worktree cleanup.
    // POST `/v1/worktrees/dispose` body `{path, force?}` runs
    // `git worktree remove` (or just clears an orphan session JSON
    // when the worktree dir already vanished).
    if (pathname === "/v1/worktrees/dispose" && method === "POST") {
      return handleWorktreeDispose(req);
    }
    if (pathname.startsWith("/v1/workflows/")) {
      if (!opts.metaApi)
        return jsonResponse({ error: "meta-api-not-wired" }, 503);
      const tail = pathname.slice("/v1/workflows/".length);
      const segments = tail.split("/");
      // §5.1 approval — POST /runs/<runId>/{approve,reject}. Match
      // these BEFORE the workflow-name branch so `runs` doesn't get
      // misread as a workflow name.
      if (
        segments[0] === "runs" &&
        segments.length === 3 &&
        method === "POST" &&
        (segments[2] === "approve" || segments[2] === "reject")
      ) {
        const runId = decodeURIComponent(segments[1] ?? "");
        if (!runId || runId.includes("/") || runId.includes("..")) {
          return jsonResponse(
            { error: "bad_request", reason: "invalid runId" },
            400,
          );
        }
        return segments[2] === "approve"
          ? handleWorkflowApprovalApprove(req, runId, opts.metaApi)
          : handleWorkflowApprovalReject(req, runId, opts.metaApi);
      }
      const wfName = decodeURIComponent(segments[0] ?? "");
      if (!wfName || wfName.includes("\\") || wfName.includes("..")) {
        return jsonResponse(
          { error: "bad_request", reason: "invalid workflow name" },
          400,
        );
      }
      if (segments.length === 1) {
        if (method === "PUT")
          return handleWorkflowPut(req, wfName, opts.metaApi);
        if (method === "DELETE")
          return handleWorkflowDelete(req, wfName, opts.metaApi);
      }
      if (segments.length === 2 && segments[1] === "run" && method === "POST") {
        return handleWorkflowRunStart(req, wfName, opts.metaApi);
      }
    }
    // CV-3 P5.x — agent CLI REST surface (real codex/claude/gemini
    // sub-process spawn via globalDualRoleManager).
    if (pathname === "/v1/agent-cli/sessions" && method === "POST") {
      if (!opts.metaApi)
        return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
      return handleAgentCliCreateSession(req, opts.metaApi);
    }
    if (pathname === "/v1/agent-cli/prompt" && method === "POST") {
      if (!opts.metaApi)
        return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
      return handleAgentCliPromptStream(req, opts.metaApi);
    }
    if (pathname === "/v1/agent-cli/cancel" && method === "POST") {
      if (!opts.metaApi)
        return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
      return handleAgentCliCancel(req, opts.metaApi);
    }
    // R4 v1.2 (2026-07-07) — 대시보드 refresh 버튼의 온디맨드 라이브 재수집.
    // POST 라 mutation 블록 안(memory `feedback_post_route_must_be_in_method_block`).
    if (pathname === "/v1/dashboard/refresh-live" && method === "POST") {
      return handleDashboardRefreshLive(req, opts.dashboard ?? {});
    }
    // P2 (2026-07-08) — /scheduler 쓰기 액션(adopt/release/enable/disable/delete/
    // update/create). CLI·schedule_manage 와 동일 dispatchScheduleManage 백엔드 재사용.
    // POST 라 mutation 블록 안(memory `feedback_post_route_must_be_in_method_block`).
    if (pathname === "/v1/schedules/action" && method === "POST") {
      return handleSchedulesActionPost(req);
    }
    if (pathname === "/v1/schedules/confirm" && method === "POST") {
      if (!opts.metaApi || !checkAuth(req, opts.metaApi)) return jsonResponse({ error: "unauthorized" }, 401);
      const { handleChatScheduleConfirm } = await import('./chat-schedule-confirm.js');
      return handleChatScheduleConfirm(req);
    }
    if (pathname === "/v1/schedules/propose" && method === "POST") {
      if (!opts.metaApi || !checkAuth(req, opts.metaApi)) return jsonResponse({ error: "unauthorized" }, 401);
      const { handleChatSchedulePropose } = await import('./chat-schedule-confirm.js');
      return handleChatSchedulePropose(req);
    }
    // 흡수 원장 입구(RFC-pwa-intake-front-door A3 absorb) — 넣기·추적 둘 다 인증(PWA 칸은 user-private).
    if (pathname === "/v1/intake-ledger/items" && method === "POST") {
      if (!opts.metaApi || !checkAuth(req, opts.metaApi))
        return jsonResponse({ error: "unauthorized" }, 401);
      const { handleIntakeLedgerPost } = await import("./intake-ledger-api.js");
      return handleIntakeLedgerPost(req);
    }
    if (
      pathname === "/v1/vault/file" &&
      (method === "PUT" || method === "OPTIONS")
    ) {
      if (method === "OPTIONS") return corsPreflight("PUT, OPTIONS");
      if (!opts.metaApi || !checkAuth(req, opts.metaApi))
        return jsonResponse({ error: "unauthorized" }, 401);
      return handleVaultFilePut(req);
    }
    {
      const vaultSeg = parseVaultPath(pathname);
      if (vaultSeg !== null && method === "OPTIONS")
        return corsPreflight("GET, OPTIONS");
    }
    // Obsidian Vault PWA 이식 OP0 (2026-07-09) — 템플릿 전개(POST). GET reads 는 아래.
    if (pathname === "/v1/vault/template-expand" && method === "POST") {
      if (!opts.metaApi || !checkAuth(req, opts.metaApi))
        return jsonResponse({ error: "unauthorized" }, 401);
      return handleTemplateExpand(req);
    }
    // B outbound — unified send: openclaw reports + Conatus alerts POST here
    // instead of hitting Telegram directly, so all outbound fans out through
    // elanous's report channel.
    if (pathname === "/v1/outbound" && method === "POST") {
      if (!opts.metaApi)
        return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
      return handleOutboundReport(req, opts.metaApi);
    }
    if (pathname === "/v1/self-event" && method === "POST") {
      if (!opts.metaApi)
        return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
      return handleSelfEvent(req, opts.metaApi);
    }
    {
      const agentCliSid = parseAgentCliSessionPath(pathname);
      if (agentCliSid !== null && method === "DELETE") {
        if (!opts.metaApi)
          return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
        return handleAgentCliCloseSession(req, opts.metaApi, agentCliSid);
      }
    }
    // CV-3 FP-B — Showroom layout daemon-side store (cross-device sync ·
    // ~/.elanous/showroom-layouts.json).
    {
      const layoutName = parseShowroomLayoutPath(pathname);
      if (layoutName !== null) {
        // micro.1 (2026-05-09) — CORS preflight for cross-origin PWA
        // dev. PUT/DELETE both ship JSON bodies + bearer auth, which
        // forces a browser preflight even when the response is
        // identical to the same-origin path.
        if (method === "OPTIONS") return corsPreflight();
        if (!opts.metaApi)
          return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
        if (method === "PUT")
          return handleShowroomLayoutPut(req, opts.metaApi, layoutName);
        if (method === "DELETE")
          return handleShowroomLayoutDelete(req, opts.metaApi, layoutName);
      }
    }
    const mutation = dispatchMutation(req, {
      state: opts.state,
      registry: opts.registry,
      authorize: opts.metaApi
        ? (request: Request) =>
            checkAuth(request, opts.metaApi!)
              ? undefined
              : jsonResponse({ error: "unauthorized" }, 401)
        : () => jsonResponse({ error: "meta-api-runtime-not-wired" }, 503),
      ...(opts.supervisor ? { supervisor: opts.supervisor } : {}),
    });
    if (mutation.matched) return mutation.response!;
    return jsonResponse({ error: "method-not-allowed", method }, 405);
  }

  // P-2B.1 — devProxy wins over staticDir + matches the wider /_next/*
  // and /__nextjs_* surface so HMR-adjacent requests reach the dev
  // upstream. When devProxy isn't wired we fall through to the static
  // handler (production).
  // P-2D.2 — read live ref every request so admin POST/DELETE flips
  // take effect on the next dispatch.
  const liveDevProxy = devProxyRef.get();
  if (liveDevProxy && pathMatchesDevProxy(pathname)) {
    return handleDevProxyHttpRequest(req, url, {
      upstream: liveDevProxy.upstream,
    });
  }

  // T5.A — /app/* static (PWA export). When staticDir is omitted, falls
  // through to the 404 below.
  if (pathMatchesStaticPrefix(pathname)) {
    if (opts.staticDir) {
      phonePageAsked(req, pathname);
      const answer = await markBrowserAppShell(handleStaticAppRequest(url, { staticDir: opts.staticDir }));
      // The HQ address opens only after a sign-in: nothing from it stays in a browser.
      return sendStatic(req, isAdminNexusHostRequest(req) ? neverKept(answer) : answer);
    }
    return jsonResponse({ error: "static-not-wired" }, 404);
  }
  // OPS1·OPS2 — whether this caller is an operator (draws the ops area). Answers everyone before any auth gate;
  // false unless this daemon's config has operator.enabled.
  if (pathname === "/v1/me" && req.method === "GET")
    return handleMe(req, opts.metaApi ?? ({} as MetaApiOpts));
  if (pathname === "/v1/feature-viewer" && req.method === "GET") {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi)) return jsonResponse({ error: "unauthorized" }, 401); // 출처: existing authenticated local meta API.
    return jsonResponse(await opts.metaApi.featureViewerRefresh?.() ?? { member: false, company: false });
  }
  if (pathname === "/v1/health") {
    return handleHealth(opts.state, opts.registry, {
      bindHost: bind.hostname,
      bindPort: bind.port,
      ...(opts.setup ? { setup: opts.setup } : {}),
    });
  }
  if (pathname === "/v1/nexus")
    return handleNexusSnapshot(opts.state, opts.registry);
  if (pathname === "/v1/nexus/tabs") return handleTabsList(opts.registry, url);
  if (pathname === "/v1/nexus/templates") return handleTemplatesList();
  // PR d · meta-API GET routes. VAPID public key is unauthed (PWA fetches
  // before pasting bearer); voice cost + attachment download are gated.
  if (pathname === "/v1/notices" || pathname === "/v1/notices/answers") return opts.metaApi ? handleNotices(req, opts.metaApi) : jsonResponse({ error: "meta-api-not-wired" }, 503);
  if (pathname === "/v1/push/vapid-public-key") {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-not-wired" }, 503);
    return handleVapidPublicKey();
  }
  if (pathname === "/v1/push/iphone") {
    if (!opts.metaApi) return jsonResponse({ error: "meta-api-not-wired" }, 503);
    return handleIphoneDoor(req, opts.metaApi);
  }
  // T5.D — GET /v1/push/subscriptions list (PWA Notifications 카드 사용).
  if (pathname === "/v1/push/subscriptions") {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-not-wired" }, 503);
    return handleListPushSubscriptions(req, opts.metaApi);
  }
  if (pathname === "/v1/voice/cost") {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-not-wired" }, 503);
    return handleVoiceCost(req, opts.metaApi);
  }
  if (pathname.startsWith("/v1/attachments/")) {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-not-wired" }, 503);
    const id = pathname.slice("/v1/attachments/".length);
    return handleAttachmentGet(req, id, opts.metaApi);
  }
  // ⭐ 로컬에 보관한 생성물(`OBS-T526`) — 복원이 상대 CDN 수명(30일)에 안 걸리게 한다.
  if (pathname.startsWith("/v1/media/")) {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-not-wired" }, 503);
    const id = decodeURIComponent(pathname.slice("/v1/media/".length));
    return handleMediaGet(req, id, opts.metaApi);
  }
  // PR e/k · read-only meta-API GET routes. When the matching runtime
  // field is present on `metaApi`, dispatchers fire. Routes without a
  // runtime backing yet (last-screenshot · recordings) keep returning
  // 503 — PR k delivers intake / sessions / control-signals / tools /
  // simulations runtime; the screenshot / recording runtime is a
  // post-T3 follow-up.
  if (pathname === "/v1/simulations") {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
    return handleSimulationsList(req, opts.metaApi);
  }
  if (pathname === "/v1/tools") {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
    return handleToolsList(req, opts.metaApi);
  }
  // B 트랙 Post-Closure (2026-05-13) — full ToolRuntime registry list
  // (sibling REST `POST /v1/tools/<id>/call` lives in the
  // method!=='GET' block above). The pre-existing `/v1/tools`
  // exposes the daemon-side bounded LLM surface (read by PWA
  // Settings); this route exposes EVERY registered runtime so
  // external curl callers can discover proxy MCP tools too.
  if (pathname === "/v1/tools/runtime") {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
    return handleRuntimeToolsList(req, opts.metaApi, url);
  }
  // CV-3 P4.2 — daemon-side terminal scrollback for Showroom auto-fetch
  // (replaces client paste · RFC v4 D14). Reads from pty-shell/registry
  // 直接 (process-wide singleton — no MetaApiOpts runtime needed beyond
  // auth gate).
  // ★ PTY 관측소(2026-07-23) — 헤드리스 셸 라이브 뷰(HTML·same-origin·인증 shell 불필요·데이터 fetch 는 gated).
  if (pathname === "/v1/terminals/view") {
    return handleTerminalsView();
  }
  if (pathname === "/v1/terminals") {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
    return handleTerminalsList(req, opts.metaApi);
  }
  if (parseTerminalLineagePath(pathname)) {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
    return handleTerminalLineage(req, opts.metaApi);
  }
  {
    const runId = parseTerminalRunGoalPath(pathname);
    if (runId !== null) {
      if (!opts.metaApi)
        return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
      return handleTerminalRunGoal(req, opts.metaApi, runId);
    }
  }
  {
    const runId = parseTerminalRunParticipantsPath(pathname);
    if (runId !== null) {
      if (!opts.metaApi)
        return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
      return handleTerminalRunParticipants(req, opts.metaApi, runId);
    }
  }
  {
    const streamId = parseTerminalStreamPath(pathname);
    if (streamId !== null) {
      if (!opts.metaApi)
        return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
      return handleTerminalStream(req, opts.metaApi, streamId);
    }
  }
  {
    const scrollbackId = parseScrollbackPath(pathname);
    if (scrollbackId !== null) {
      if (!opts.metaApi)
        return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
      return handleTerminalScrollback(req, opts.metaApi, scrollbackId, url);
    }
  }
  // ⭐P2 — 렌더 프레임 서빙(픽커/모달 포함·S2). scrollback(원시 ANSI)과 별도 라우트.
  {
    const frameId = parseFramePath(pathname);
    if (frameId !== null) {
      if (!opts.metaApi)
        return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
      return handleTerminalFrame(req, opts.metaApi, frameId, url);
    }
  }
  // ⭐P4 §4-1 — 렌더 프레임의 온디맨드 PNG(text→SVG→sharp·크로스-프로세스·상시비용 0).
  {
    const pngId = parsePngPath(pathname);
    if (pngId !== null) {
      if (!opts.metaApi)
        return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
      return handleTerminalPng(req, opts.metaApi, pngId);
    }
  }
  // CV-3 P5.x — note: agent CLI POST/DELETE endpoints are mounted in
  // the `if (method !== 'GET')` block above (this block is GET-only).
  // See lines ~360 for the actual mounts.
  // R6 FU.4 (2026-05-09) — moved here from the `method !== 'GET'`
  // block so the GET request actually reaches the handler. PWA
  // Settings Pushcut card reads the audit log tail.
  if (pathname === "/v1/hitl/audit/recent") {
    return handleHitlAuditRecent(req);
  }
  // micro.3 (2026-05-09) — LLM model list proxy. PWA Showroom
  // header dropdown reads this to enumerate deployed models.
  if (pathname === "/v1/llm/models") {
    return handleLlmModels(req);
  }
  // R-OCR.4.2 (2026-05-09) — snapshot of the camera-notes metric
  // collector. PWA Settings card polls this. Returns an empty
  // snapshot (wired:false) when the collector isn't wired so the
  // card can render gracefully even pre-runNexus-rewire.
  if (pathname === "/v1/metrics/notes-from-image") {
    return handleNotesMetricsSnapshot(req, opts.notesMetrics ?? {});
  }
  // R5.0 (2026-05-09) — active sessions snapshot for the PWA card
  // deck. Sibling to /v1/sessions; this one filters to recent +
  // adds a status pill (active / idle / stale).
  if (pathname === "/v1/sessions/active") {
    return handleSessionsActive(req, opts.sessionsActive ?? {});
  }
  // 통합 로그 패브릭 (LF1 · 2026-07-13) — 조회/스트림/레벨. logs.db(LF0) 위의
  // adb logcat 서버 반쪽. 설계: PLAN-unified-log-fabric-2026-07-13 §LF1.
  if (pathname === "/v1/logs" && method === "GET") {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
    return handleLogsQuery(req, opts.metaApi);
  }
  // Trace (v6 T1 · 2026-09-28) — 판단 사슬 L0–L3 ⊕ 증거 한 줄. 읽기만 한다.
  if (pathname === "/v1/trace" && method === "GET") {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
    return handleTrace(req, opts.metaApi);
  }
  if (pathname.startsWith("/v1/trace/evidence/") && method === "GET") {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
    return handleTraceEvidence(
      req,
      opts.metaApi,
      pathname.slice("/v1/trace/evidence/".length),
    );
  }
  if (pathname === "/v1/logs/stream" && method === "GET") {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
    return handleLogsStream(req, opts.metaApi);
  }
  if (pathname === "/v1/logs/level" && method === "GET") {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
    return handleLogsLevelGet(req, opts.metaApi);
  }
  if (pathname === "/v1/logs/facets" && method === "GET") {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
    return handleLogsFacets(req, opts.metaApi);
  }
  if (pathname === "/v1/logs/histogram" && method === "GET") {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
    return handleLogsHistogram(req, opts.metaApi);
  }
  // LF7-d — 연합 뷰: 인스턴스 목록(셀렉터 데이터). 조회/스트림/집계는
  // `?store=<name>` 파라미터로 타 인스턴스 read-only 조회.
  if (pathname === "/v1/logs/instances" && method === "GET") {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
    return handleLogsInstances(req, opts.metaApi);
  }
  // 라이브 세션 관리 — on-disk 세션(CLI+텔레그램 실화) 목록/내용.
  if (pathname === "/v1/sessions/store" && method === "GET") {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
    phonePageAsked(req, pathname);
    return handleSessionsStoreList(req, opts.metaApi);
  }
  // CHAT-PLACE-PANEL(0.4.27) — «이 대화의 자리» 뷰. 일반 :id GET 보다 앞에.
  if (
    pathname.startsWith("/v1/sessions/store/") &&
    pathname.endsWith("/place") &&
    method === "GET"
  ) {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
    const id = decodeURIComponent(
      pathname.slice("/v1/sessions/store/".length, -"/place".length),
    );
    return handleSessionsStorePlace(req, id, opts.metaApi);
  }
  if (pathname.startsWith("/v1/sessions/store/") && method === "GET") {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
    const id = decodeURIComponent(pathname.slice("/v1/sessions/store/".length));
    return handleSessionsStoreGet(req, id, opts.metaApi);
  }
  // R6.2 (2026-05-09) — daily reflection. /v1/reflection/today +
  // /v1/reflection/:date both go through the same handler with a
  // path-segment that the parser narrows.
  {
    const seg = parseReflectionPath(pathname);
    if (seg !== null) {
      return handleReflection(req, seg, opts.reflection ?? {});
    }
  }
  // 통합 시그널 보드(2026-07-10) — 4소스(버즈·디깅/타임라인·국면·회고) recency 감지 피드.
  if (pathname === "/v1/signals/board") {
    return handleSignalBoard(req);
  }
  // R4 (2026-07-07) — finance dashboard read API (organic-signal-engine).
  // /v1/dashboard/{summary|timeline|heatmap|digs} — 캐시/SQLite read-only.
  {
    const seg = parseDashboardPath(pathname);
    if (seg !== null) {
      return handleDashboard(req, seg, opts.dashboard ?? {});
    }
  }
  // Autopilot Phase B1 (2026-07-09) — /v1/autopilot/{repo-watch|autonomy|arming} read.
  {
    const seg = parseAutopilotPath(pathname);
    if (seg !== null) {
      return handleAutopilotGet(req, seg);
    }
  }
  // Obsidian Vault PWA 이식 OP0 (2026-07-09) — /v1/vault/{info|list|read|search|notes|
  // backlinks|tags|templates|poll-changes|orphans|graph} read(기존 obsidian 헬퍼 wrap).
  {
    const seg = parseVaultPath(pathname);
    if (seg !== null) {
      if (!opts.metaApi || !checkAuth(req, opts.metaApi))
        return jsonResponse({ error: "unauthorized" }, 401);
      return handleVaultGet(req, seg);
    }
  }
  // SE 격리 빌드 관측 (2026-07-13·PLAN B4) — /v1/builds[/<id>[/stream]]. list/snapshot=json,
  // stream=SSE(원격/PWA 가 빌드 안 로그를 라이브 follow·adb logcat 스타일). READ-ONLY.
  {
    const route = parseBuildsPath(pathname);
    if (route !== null) {
      const r = await handleBuildsGet(req);
      if (r) return r;
    }
  }
  // FU.A3 (2026-05-09) — multi-host config GET. Returns the
  // effective host config + source label ('override' | 'env' |
  // 'legacy') with apiKey fields redacted.
  if (pathname === "/v1/llm/hosts") {
    return handleLlmHostsConfig(req);
  }
  // iOS Phase 1.5 (2026-05-13) — provider rotation list + active.
  // POST sibling lives in the mutation block above.
  if (pathname === "/v1/llm/rotation") {
    return handleLlmRotationGet(req);
  }
  // NEXUS-LLM-POLICY-PANEL (0.3.33 · UX) — GET sibling of the mutation-block
  // PUT. Owner-only (same gate shape as the PUT).
  if (pathname === "/v1/llm/policy" && method === "GET") {
    if (
      !opts.metaApi ||
      !checkAuth(req, opts.metaApi) ||
      setupBearerScopeDenied(req, opts.metaApi)
    )
      return jsonResponse({ error: "unauthorized" }, 401);
    return handleLlmPolicyGet(req, {
      authorizeOwner: (request) =>
        !!opts.metaApi &&
        checkAuth(request, opts.metaApi) &&
        !setupBearerScopeDenied(request, opts.metaApi),
    });
  }
  // PWA `/setup` wizard Phase 1 (2026-05-19) — provider catalog 표시.
  // POST sibling (`/v1/setup/llm-provider`) 는 위 mutation 블록.
  if (pathname === "/v1/setup/codex-login") {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    return handleSetupCodexLoginGet();
  }
  if (pathname === "/v1/credentials/slots" && method === "GET") {
    return handleCredentialSlotsGet(req, {
      authorizeOwner: (request) =>
        !!opts.metaApi &&
        checkAuth(request, opts.metaApi) &&
        !setupBearerScopeDenied(request, opts.metaApi),
      ...(opts.credentialHealthObserver
        ? { healthObserver: opts.credentialHealthObserver }
        : {}),
    });
  }
  if (
    pathname === "/v1/credentials/openrouter/oauth/callback" &&
    method === "GET"
  ) {
    return handleOpenRouterOAuthCallback(req);
  }
  if (pathname === "/v1/credentials/openrouter/import" && method === "GET") {
    if (
      !opts.metaApi ||
      !checkAuth(req, opts.metaApi) ||
      setupBearerScopeDenied(req, opts.metaApi)
    )
      return jsonResponse({ error: "unauthorized" }, 401);
    return handleOpenRouterImportCandidates(req);
  }
  if (pathname === "/v1/setup/llm-providers") {
    return handleLlmProvidersList(req);
  }
  if (pathname === "/v1/setup/obsidian-skills") {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    return handleObsidianSkillsGet();
  }
  if (pathname === "/v1/setup/channel-bots") {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    return handleChannelBotsGet();
  }
  if (
    pathname === "/v1/setup/child-llm" ||
    pathname === "/v1/setup/answer-priority"
  ) {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    return pathname === "/v1/setup/child-llm"
      ? handleChildLlmGet()
      : handleAnswerPriorityGet();
  }
  // P1-FU1 (2026-05-14) — mission router prediction is POST-only.
  // GET reaches here AFTER the mutation block (which only fires when
  // `method !== 'GET'`); routing the path here lets the handler
  // return its 405 fallback (with `error: 'method-not-allowed'`)
  // instead of falling through to the catch-all 404.
  if (pathname === "/v1/llm/route/predict") {
    return handleLlmRoutePredict(req, { missionRouter: opts.missionRouter });
  }
  // CV-3 FP-B — Showroom layout cross-device store (GET routes).
  if (pathname === "/v1/showroom/layouts") {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
    return handleShowroomLayoutsList(req, opts.metaApi);
  }
  // R6 FU.3 (2026-05-09) — SSE for sidebar widget refresh. Must
  // match BEFORE the `:name` regex so the literal 'events' segment
  // isn't misread as a layout id (cf. §6.4 SSE precedence pattern).
  if (pathname === "/v1/showroom/layouts/events") {
    return handleShowroomLayoutsEvents(req);
  }
  {
    const layoutName = parseShowroomLayoutPath(pathname);
    if (layoutName !== null) {
      if (!opts.metaApi)
        return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
      return handleShowroomLayoutGet(req, opts.metaApi, layoutName);
    }
  }
  if (pathname === "/v1/diag/auth-trace") {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
    return handleAuthTraceGet(req, opts.metaApi);
  }
  if (pathname === "/v1/intake") {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
    return handleIntakeListGet(req, url, opts.metaApi);
  }
  if (pathname === "/v1/fleet/view") {
    const { handleFleetView } = await import("./fleet-view.js");
    return handleFleetView(req, { authorize: () => !!opts.metaApi && checkAuth(req, opts.metaApi) && ownerCredentialAuth(req),
      snapshot: opts.workerRegistrySnapshot, telemetry: opts.fleetTelemetry });
  }
  // DESKTOP-UTILITIES-MENU · Absorb — what this person dropped in from the app, newest first (no text).
  if (pathname === "/v1/intake-ledger/items" && method === "GET") {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    const { handleIntakeLedgerList } = await import("./intake-ledger-api.js");
    return handleIntakeLedgerList(url);
  }
  // 흡수 원장 추적 — 인증 필수(PWA 칸은 user-private · 넣기는 위 method!=='GET' 블록).
  if (pathname.startsWith("/v1/intake-ledger/items/")) {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    const { handleIntakeLedgerGet } = await import("./intake-ledger-api.js");
    return handleIntakeLedgerGet(
      decodeURIComponent(pathname.slice("/v1/intake-ledger/items/".length)),
    );
  }
  // I10 (2026-05-12) — dogfood retrospective. Reads recent rows from
  // ~/.elanous/intake/pipeline-runs.jsonl + aggregates across the full
  // file. Sibling to the POST emitters (pipeline-preview / commit ·
  // dispatched in the method!=='GET' block above). Must dispatch
  // before the `/v1/intake/` catch-all so it doesn't get swallowed
  // as an intake id.
  if (pathname === "/v1/intake/runs") {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
    return handleIntakeRunsList(req, opts.metaApi);
  }
  // D8 (2026-05-12) — Phase 2 dispatch dogfood retrospective. Sibling
  // to /v1/intake/runs (I10). Reads ~/.elanous/dispatch/runs.jsonl +
  // aggregates per-axis success rates / top reject reasons.
  if (pathname === "/v1/dispatch/runs") {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
    return handleDispatchRunsList(req, opts.metaApi);
  }
  if (pathname.startsWith("/v1/intake/")) {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
    const suffix = pathname.slice("/v1/intake/".length);
    return handleIntakeIdRoute(req, suffix, opts.metaApi);
  }
  if (pathname === "/v1/sessions") {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
    return handleSessionsList(req, opts.metaApi);
  }
  if (pathname.startsWith("/v1/sessions/")) {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
    const id = decodeURIComponent(pathname.slice("/v1/sessions/".length));
    return handleSessionGet(req, id, opts.metaApi);
  }
  if (pathname === "/v1/control-signals") {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
    return handleControlSignalsList(req, url, opts.metaApi);
  }
  // T5.C — last-screenshot + recordings 흡수 (daemon-public-server lift).
  if (
    pathname === "/v1/turns/last/screenshot" ||
    pathname === "/last-screenshot"
  ) {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
    return handleLastScreenshotGet(req, url, opts.metaApi);
  }
  if (pathname.startsWith("/v1/recordings/")) {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
    return handleRecordingGet(req, pathname, opts.metaApi);
  }
  // T5.G — task / scheduler board APIs lift (daemon-public-server →
  // NEXUS). PWA `/tasks` · `/scheduler` 가 SSoT NEXUS baseUrl 로 바로
  // 접근. 둘 다 process-singleton store (TaskStore · getSchedulerStore)
  // 라 zero-migration. metaApi 미wired 환경에서는 503 — daemon-public
  // grace-window 가 닫힌 후에도 PWA 가 stable error 만 보도록.
  if (pathname === "/v1/schedules" && method === "GET") {
    if (!opts.metaApi) return jsonResponse({ error: "unauthorized" }, 401);
    return handleSchedulesList(req, opts.metaApi);
  }
  const scheduleRunsMatch = /^\/v1\/schedules\/([^/]+)\/runs$/.exec(pathname);
  if (scheduleRunsMatch && method === "GET") {
    if (!opts.metaApi) return jsonResponse({ error: "unauthorized" }, 401);
    let id: string;
    try {
      id = decodeURIComponent(scheduleRunsMatch[1]!);
    } catch {
      return jsonResponse({ error: "bad_request" }, 400);
    }
    return handleScheduleRuns(req, id, opts.metaApi);
  }
  if (pathname.startsWith("/v1/schedules/") && method === "GET") {
    if (!opts.metaApi) return jsonResponse({ error: "unauthorized" }, 401);
    let id: string;
    try {
      id = decodeURIComponent(pathname.slice("/v1/schedules/".length));
    } catch {
      return jsonResponse({ error: "bad_request" }, 400);
    }
    return handleScheduleDetail(req, id, opts.metaApi);
  }
  if (
    method === "GET" &&
    (pathname === "/v1/task-cards" ||
      /^\/v1\/task-cards\/[^/]+$/.test(pathname))
  ) {
    return handleTaskCardsGet(pathname);
  }
  if (pathname === "/v1/tasks") {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-not-wired" }, 503);
    return handleTasksList(req, opts.metaApi);
  }
  if (pathname.startsWith("/v1/tasks/")) {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-not-wired" }, 503);
    const taskId = decodeURIComponent(pathname.slice("/v1/tasks/".length));
    if (
      !taskId ||
      taskId.includes("/") ||
      taskId.includes("\\") ||
      taskId.includes("..")
    ) {
      return jsonResponse(
        { error: "bad_request", reason: "invalid taskId" },
        400,
      );
    }
    return handleTaskDetail(req, taskId, opts.metaApi);
  }
  // Surface-unification v2.2 V2.2-6 v2 (2026-05-11) — `/v1/scheduler` +
  // `/v1/scheduler/:taskId` routes retired (scheduler view 폐기). Workflows
  // surface (`/v1/workflows` · `~/.elanous/workflows-runs/`) covers the same
  // user need.

  if (method === "GET" && pathname === "/v1/studios") {
    if (!opts.metaApi) return jsonResponse({ error: "unauthorized" }, 401);
    return handleStudiosGet(req, opts.metaApi, opts.pluginStateRoot);
  }

  if (method === "GET" && pathname === "/v1/plugins/wizard") {
    if (!opts.metaApi) return jsonResponse({ error: "unauthorized" }, 401);
    return handlePluginWizardList(req, opts.metaApi, opts.pluginStateRoot);
  }
  const pluginCredentialsGet = /^\/v1\/plugins\/([^/]+)\/credentials$/.exec(
    pathname,
  );
  if (method === "GET" && pluginCredentialsGet) {
    if (!opts.metaApi) return jsonResponse({ error: "unauthorized" }, 401);
    return handlePluginsCredentialsGet(
      req,
      pluginCredentialsGet[1]!,
      opts.metaApi,
      opts.pluginStateRoot,
    );
  }
  if (method === "GET" && pathname === "/v1/plugins/kept") {
    if (!opts.metaApi) return jsonResponse({ error: "unauthorized" }, 401);
    return handlePluginsKeptGet(req, opts.metaApi, opts.pluginStateRoot);
  }
  if (
    method === "GET" &&
    (pathname === "/v1/plugins/index" || pathname === "/v1/plugins")
  ) {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    return pathname === "/v1/plugins/index"
      ? handlePluginsIndexGet(req, opts.metaApi, opts.pluginStateRoot)
      : handlePluginsGet(req, opts.metaApi, opts.pluginStateRoot);
  }
  if (method === "GET" && pathname === "/v1/graph/kinds") {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi))
      return jsonResponse({ error: "unauthorized" }, 401);
    try {
      syncInstalledPluginNodes(opts.pluginStateRoot ?? elanousStateRoot());
    } catch (error) {
      debug.log("graph.kinds", "installed-sync-failed", {
        reason: String(error),
      });
    }
    return handleGraphKindsGet(req, opts.metaApi);
  }
  if (method === "GET" && /^\/v1\/graphs\/[^/]+\/access$/.test(pathname)) {
    if (!opts.metaApi || bearerCredential(req, opts.metaApi) === undefined)
      return jsonResponse({ error: "unauthorized" }, 401);
    return handleGraphAccess(pathname, req);
  }
  // F-M1 read + P-F1 raw YAML. Writes live in the mutation block and never touch core graphs/.
  if (
    method === "GET" &&
    (pathname === "/v1/graphs" ||
      /^\/v1\/graphs\/[^/]+$/.test(pathname) ||
      /^\/v1\/graphs\/[^/]+\/(?:yaml|flat)$/.test(pathname))
  ) {
    return handleGraphsGet(pathname);
  }
  if (method === "GET" && /^\/v1\/graphs\/[^/]+\/versions$/.test(pathname)) {
    return handleGraphVersionsGet(pathname);
  }
  // Archon-port T2.3 (2026-05-08) — workflow GET surface.
  // (POST /validate · POST /:name/run · PUT/DELETE /:name landed
  // inside the mutation block above.)
  if (pathname === "/v1/workflows") {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-not-wired" }, 503);
    return handleWorkflowsList(req, opts.metaApi);
  }
  // Surface-unification §E1 (2026-05-11) — trigger snapshot. Flat list
  // of every trigger node (Schedule · Webhook · Discord · Telegram ·
  // Manual · Chat) across the discovered workflows. Drives the PWA
  // 'Active triggers' panel (E2). SSE event stream is v2.
  if (pathname === "/v1/triggers") {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-not-wired" }, 503);
    return handleTriggersSnapshot(req, opts.metaApi);
  }
  // NEXUS-TRIGGERS-ONE-VIEW — the one Nexus Triggers list (graph registry ·
  // eln schedule · chat schedules · watch promises). `?all=1` unfolds system loops.
  if (pathname === "/v1/nexus/triggers") {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-not-wired" }, 503);
    return handleNexusTriggers(req, opts.metaApi);
  }
  // Surface-unification §F2 (2026-05-11) — starter workflow templates
  // for the PWA '+ New' picker. Returns metadata + raw YAML so the
  // client can render a card grid + copy into the user's project on
  // Apply (via existing PUT /v1/workflows/<name>).
  if (pathname === "/v1/workflows/templates") {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-not-wired" }, 503);
    return handleWorkflowTemplatesList(req, opts.metaApi);
  }
  // D4 · §6.4 SSE — workflow yaml fs.watch stream. Client side
  // subscribes via `useWorkflows` to drop the cross-client refresh
  // latency from 30s polling to <500ms.
  if (pathname === "/v1/workflows/events") {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-not-wired" }, 503);
    const metaApi = opts.metaApi;
    return handleWorkflowsEvents(req, {
      checkAuth: (r) => checkAuth(r, metaApi),
    });
  }
  // Caveat #2 follow-up — disk-backed run history list.
  if (pathname === "/v1/workflows/runs") {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-not-wired" }, 503);
    return handleWorkflowRunsList(req, opts.metaApi);
  }
  // §5.1 — pending-approvals discovery. Matched BEFORE the runs/<id>
  // branch so 'pending' isn't read as a runId.
  if (pathname === "/v1/workflows/runs/pending") {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-not-wired" }, 503);
    return handleWorkflowApprovalsPending(req, opts.metaApi);
  }
  if (pathname.startsWith("/v1/workflows/runs/")) {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-not-wired" }, 503);
    const runId = decodeURIComponent(
      pathname.slice("/v1/workflows/runs/".length),
    );
    if (!runId || runId.includes("/")) {
      return jsonResponse(
        { error: "bad_request", reason: "invalid runId" },
        400,
      );
    }
    return handleWorkflowRunGet(req, runId, opts.metaApi);
  }
  if (pathname.startsWith("/v1/workflows/")) {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-not-wired" }, 503);
    const segments = pathname.slice("/v1/workflows/".length).split("/");
    let wfName: string;
    try {
      wfName = decodeURIComponent(segments[0] ?? "");
    } catch {
      return jsonResponse(
        { error: "bad_request", reason: "invalid workflow name" },
        400,
      );
    }
    if (
      !wfName ||
      wfName.includes("/") ||
      wfName.includes("\\") ||
      wfName.includes("..")
    ) {
      return jsonResponse(
        { error: "bad_request", reason: "invalid workflow name" },
        400,
      );
    }
    if (segments.length === 2 && segments[1] === "history") {
      return handleWorkflowHistoryList(req, wfName, opts.metaApi);
    }
    if (segments.length === 3 && segments[1] === "history") {
      let id: string;
      try {
        id = decodeURIComponent(segments[2] ?? "");
      } catch {
        return jsonResponse(
          {
            error: "bad_request",
            reason: "invalid workflow history version id",
          },
          400,
        );
      }
      return handleWorkflowHistoryVersionGet(req, wfName, id, opts.metaApi);
    }
    if (segments.length === 1)
      return handleWorkflowGet(req, wfName, opts.metaApi);
  }
  if (pathname.startsWith("/v1/nexus/templates/")) {
    const name = pathname.slice("/v1/nexus/templates/".length);
    return handleTemplateGet(name);
  }
  if (pathname.startsWith("/v1/nexus/tabs/")) {
    const tail = pathname.slice("/v1/nexus/tabs/".length);
    const segments = tail.split("/");
    const id = segments[0] ?? "";
    const action = segments[1];
    if (action === "logs") {
      return handleTabLogs(opts.registry, id, url);
    }
    return handleTabDetail(opts.registry, opts.state, id || tail);
  }
  if (pathname.startsWith("/v1/nexus/errors")) {
    const parsed = parseErrorsPath(pathname);
    if (parsed) {
      if (parsed.tabId && parsed.ts)
        return handleErrorGet(parsed.tabId, parsed.ts);
      if (parsed.tabId) return handleErrorsForTab(parsed.tabId);
      return handleErrorsList(url);
    }
  }
  // PWA mirror track PR 1 — chat-backend Quick Setup snapshot. Wraps
  // `buildQuickSetupSnapshot()` so the PWA SettingsPanel (PR 2-3)
  // can render the same card the TUI Settings tab does.
  if (pathname === "/v1/nexus/chat-backend-detection") {
    return handleChatBackendDetection();
  }
  // T4.A — connect-info metadata endpoint. `elanous nexus connect <host>`
  // (T4.B) 가 처음 fetch · PWA Generate Token card (T4.D) 가 함께 사용.
  if (pathname === "/v1/nexus/connect-info") {
    const ci = opts.connectInfo;
    const requestHost = req.headers.get("host") || new URL(req.url).host;
    const ctx: ConnectInfoCtx = {
      hostname: bind.hostname,
      port: bind.port,
      nexusVersion: ci?.nexusVersion ?? opts.state.nexusVersion ?? "0.0.0",
      ...(ci?.serverLabel !== undefined ? { serverLabel: ci.serverLabel } : {}),
      ...(ci?.acpTokenPath !== undefined
        ? { acpTokenPath: ci.acpTokenPath }
        : {}),
      ...(ci?.acpTokenOverride !== undefined
        ? { acpTokenOverride: ci.acpTokenOverride }
        : {}),
      ...(requestHost ? { requestHost } : {}),
      allowAutoToken: connectInfoTokenAllowed(
        req.headers.get("origin"),
        requestHost || null,
      ),
    };
    return handleConnectInfoGet(ctx);
  }
  if (pathname === "/v1/board" || pathname.startsWith("/v1/board/")) {
    const response = await handleBoardRoute(req, pathname, {
      store: opts.boardEventStore,
      dispatchApproved: opts.boardApprovalDispatch,
      resolveOwner: (request) =>
        resolveVerifiedMemberOwner(
          request,
          opts.membersApi ?? defaultMembersApi(opts.appHost),
          opts.appHost?.slugs,
        ),
      publish: (event) => {
        pushEvent(opts.state, event);
      },
    });
    if (response) return response;
  }
  if (pathname.startsWith("/v1/graph-runs/")) {
    const graphRunEvents = handleGraphRunEvents(req, url);
    if (graphRunEvents) return graphRunEvents;
  }
  if (pathname === "/v1/events") {
    const topics = (url.searchParams.get("topics") ?? "")
      .split(",")
      .map((topic) => topic.trim())
      .filter(Boolean);
    if (requestsPluginEvents(topics)) {
      // Same-origin, member cookies, setup/temp tokens and noAuth are not operator credentials.
      if (
        !opts.metaApi ||
        bearerCredential(req, opts.metaApi) !== "bearer-match"
      )
        return jsonResponse({ error: "unauthorized" }, 401);
      const devices = url.searchParams.getAll("deviceId");
      if (devices.length !== 1 || !isPluginEventDeviceId(devices[0]))
        return jsonResponse({ error: "device_scope_required" }, 400);
      return handleSseEvents(opts.eventBus, url, {
        operatorBriefings: true,
        operatorDeviceId: devices[0],
      });
    }
    const hasBoardTopic = topics.includes("board.card");
    const hasBriefingTopic = topics.includes("briefing.ready");
    const hasSummaryTopic = topics.includes("scrap.summary.result");
    const memberOnlyTopics =
      topics.length > 0 &&
      topics.every(
        (topic) =>
          topic === "board.card" ||
          topic === "briefing.ready" ||
          topic === "scrap.summary.result",
      );
    const operatorAuthorized =
      !!opts.metaApi && !!bearerCredential(req, opts.metaApi);
    if (hasBoardTopic && !memberOnlyTopics && !operatorAuthorized) {
      return jsonResponse({ error: "member_topic_must_be_isolated" }, 400);
    }
    if (hasBriefingTopic && !memberOnlyTopics && !operatorAuthorized)
      return jsonResponse({ error: "unauthorized" }, 401);
    if (hasSummaryTopic && !memberOnlyTopics)
      return jsonResponse({ error: "member_topic_must_be_isolated" }, 400);
    const needsMemberScope = memberOnlyTopics;
    const memberApi = opts.membersApi ?? defaultMembersApi(opts.appHost);
    const owner = needsMemberScope
      ? hasSummaryTopic && memberApi
        ? await resolveVerifiedShareSummaryOwner(req, memberApi)
        : await resolveVerifiedMemberOwner(req, memberApi, opts.appHost?.slugs)
      : null;
    if (
      needsMemberScope &&
      !owner &&
      (hasSummaryTopic ||
        !operatorAuthorized ||
        (hasBoardTopic && !hasBriefingTopic))
    )
      return jsonResponse({ error: "unauthorized" }, 401);
    return handleSseEvents(
      opts.eventBus,
      url,
      owner?.memberId ??
        (operatorAuthorized ? { operatorBriefings: true } : undefined),
    );
  }
  // Phase 0.5 (2026-05-08) — intent-prediction REST + SSE.
  // /v1/intent-prediction/:sessionId{,/sse,/feedback}
  if (pathname.startsWith("/v1/intent-prediction/") && opts.intentPrediction) {
    const result = await dispatchIntentPredictionRoute(req, url, {
      service: opts.intentPrediction,
    });
    if (result) return result;
  }
  if (pathname === "/v1/bots/control") {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi)) return jsonResponse({ error: "unauthorized" }, 401);
    const result = await dispatchBotControl(req, pathname);
    if (result) return result;
  }
  if (pathname.startsWith("/v1/bots/") && pathname.includes("/memory")) {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi)) return jsonResponse({ error: "unauthorized" }, 401);
    const result = await dispatchBotMemory(req, pathname);
    if (result) return result;
  }
  // R3 (BACKLOG-pwa-mobile-readiness #5 · 2026-05-09) —
  // POST /v1/notification-action lives in the method!=='GET' block
  // above (around line 445) where the other POST routes are.
  // §6.4 (2026-05-09) — personas REST (read-only · global registry).
  if (pathname.startsWith('/v1/secretary/')) {
    if (!opts.metaApi || !checkAuth(req, opts.metaApi)) return jsonResponse({ error: 'unauthorized' }, 401);
    const result = await dispatchSecretaryFirstRun(req, pathname);
    if (result) return result;
  }
  // /v1/personas[/:personaId]
  if (pathname === "/v1/personas" || pathname.startsWith("/v1/personas/")) {
    const result = await dispatchPersonaRoute(req, pathname);
    if (result) return result;
  }
  if (pathname === "/v1/context/now") {
    try {
      if (!opts.metaApi || !checkAuth(req, opts.metaApi))
        return jsonResponse({ error: "unauthorized" }, 401);
      const audiences = url.searchParams.getAll("audience");
      if (audiences.length > 1)
        return jsonResponse({ error: "invalid_audience" }, 400);
      const requested = audiences[0];
      if (
        requested !== undefined &&
        requested !== "operator" &&
        requested !== "user" &&
        requested !== "public-demo"
      ) {
        return jsonResponse({ error: "invalid_audience" }, 400);
      }
      const forced = getUserConfig().nexus?.demoMode === true;
      // CONTEXT-OWNER-ISOLATION-AUDIT #9 · UX 감사 ① — 릴레이 신뢰채널 회원 턴은
      // operator 문맥을 아예 열어주지 않는다(fail-closed). ?audience= 지정이
      // 있어도 무시되며, 허용 목록 2경로(채팅 쌍 · 세션 저장소) 밖의 회원
      // 요청은 checkAuth 단계에서 이미 401 로 닫혀 있다.
      const memberTurn = relayHostWebChatMember(req, opts.metaApi) !== undefined;
      if (memberTurn && !forced) {
        return jsonResponse({ error: "member-forbidden-context-now" }, 403);
      }
      const audience: ContextNowAudience = forced
        ? "public-demo"
        : (requested ?? "operator");
      const answer = contextNow(
        {
          audience,
          ...(url.searchParams.has("topic")
            ? { topic: url.searchParams.get("topic") ?? "" }
            : {}),
        },
        opts.contextNowDeps,
      );
      debug.log("context.now", "served", {
        audience,
        hidden: answer.hiddenCount ?? 0,
        forced,
      });
      return jsonResponse(
        url.searchParams.get("format") === "voice"
          ? {
              text: renderVoiceNow(answer, audience),
              audience,
              hiddenCount: answer.hiddenCount ?? 0,
            }
          : { ...answer, audience, hiddenCount: answer.hiddenCount ?? 0 },
      );
    } catch {
      return jsonResponse({ error: "context-now-failed" }, 500);
    }
  }
  // §6.3 (2026-05-09) — context URL fetch (showroom).
  // POST /v1/context/fetch-url
  if (pathname === "/v1/context/fetch-url") {
    return handleContextFetchUrl(req);
  }
  // R6 Task 5 · §6.1 — POST handler lives inside the method !== 'GET'
  // block above (this stub keeps the surface searchable; non-POST
  // requests fall through and surface the canonical 405 below).
  // Phase B-4 (PWA chat streaming · 2026-05-06) — observer SSE for
  // chat turn events. Long-lived; subscriber filters by sessionId.
  // Foundation for multi-tab `/chat` consistency.
  if (pathname === "/v1/chat/events") {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-runtime-not-wired" }, 503);
    return handleChatEventsGet(req, url, opts.metaApi);
  }
  if (pathname === "/v1/agent-status") {
    if (!opts.metaApi)
      return jsonResponse({ error: "meta-api-not-wired" }, 503);
    return handleAgentStatusGet(req, opts.metaApi);
  }
  if (pathname === "/v1/config") return handleConfigGet();
  // M1-2b — friction-free model selection GET. Returns only the
  // typed sub-trees (modelTier/budget/smartDefaults) so the PWA can
  // hydrate the slider without parsing the full UserConfig.
  if (pathname === "/v1/config/model-tier") {
    const { handleModelTierGet } = await import("./config-model-tier.js");
    return handleModelTierGet();
  }
  // M3-1 (Phase 3) — BudgetGuard evaluation. Joins the live voice cost
  // tracker month-so-far with the user-config `budget` sub-tree so the
  // PWA threshold modal can decide whether to nag. Applying the
  // recommended fallback goes through the existing `PUT /v1/config/
  // model-tier` route — this endpoint is read-only.
  if (pathname === "/v1/budget/status") {
    const { handleBudgetStatusGet } = await import("./budget-status.js");
    return handleBudgetStatusGet();
  }
  // M2-2b-v2 — ElevenLabs voice library proxy (10-min TTL cache · API
  // key never crosses to the browser). Returns { voices, configured,
  // fromCache, cacheTtlMs }.
  if (pathname === "/v1/elevenlabs/voices") {
    const { handleElevenLabsVoicesGet } =
      await import("./elevenlabs-voices.js");
    return handleElevenLabsVoicesGet();
  }
  if (pathname === "/v1/config/switches")
    return handleSwitchesList(opts.registry);
  if (pathname.startsWith("/v1/config/switches/")) {
    const switchId = pathname.slice("/v1/config/switches/".length);
    return handleSwitchGet(switchId, opts.registry);
  }
  if (pathname === "/v1/config/secrets") return handleSecretsList();
  // BACKLOG #2 — platform connection summary (Discord/Telegram/
  // Pushcut/ACP/Tailscale share). Read-only · no secret values.
  if (pathname === "/v1/platforms") return handlePlatforms();
  // BACKLOG #1 / RFC #2161 retirement (2026-05-11) — the legacy
  // `/v1/providers` snapshot was absorbed by `/v1/registry/catalog`
  // (RFC #2161 Phase 3) + the LlmCatalogCard matrix view (#2198 FU A4).
  // No remaining production consumers — endpoint removed in PR for
  // PR #2198 FU.
  // BACKLOG #5 — active worktree visualization. Aggregates `git
  // worktree list` + `~/.elanous/worktrees/*.json` session records.
  if (pathname === "/v1/worktrees") return handleWorktrees();
  // Read-only bot command catalog. Returns `botCommandCatalog()` as-is
  // (no execution, no extra fields). Same auth posture as `/v1/worktrees`.
  if (pathname === "/v1/bots/commands") return handleBotCommands();
  // B4 — the `elanous repo design-check` verdict over the wire, so the PWA
  // renders the SAME resolution the CLI prints instead of re-deriving it.
  if (pathname === "/v1/design-check") return handleDesignCheck();
  // RFC design loop §A2 — HTML previews under the same repository as design-check.
  if (
    pathname === DESIGN_PREVIEWS_PATH ||
    pathname.startsWith(DESIGN_PREVIEW_PATH_PREFIX)
  ) {
    return handleDesignPreviews(pathname);
  }
  // RFC #2161 Phase 3 — Layer A static catalog snapshot. Read-only ·
  // refreshed on demand by the PWA Showroom dropdown + future
  // LlmCatalogCard. Phase 5 adds /v1/registry/resolved for live
  // (apiKey + health) state.
  if (pathname === "/v1/registry/catalog") return handleRegistryCatalog();
  // RFC #2161 Phase 5 — Layer A ⊕ Layer B (live state). Phase 6 layers
  // health-probe + rate-limit data on top.
  if (pathname === "/v1/registry/resolved") return handleRegistryResolved();
  if (pathname === "/v1/registry/events") return handleRegistryEvents();
  // RFC #2161 Phase 6 — Layer D auto-discovery snapshot. GET returns
  // the cached snapshot · POST triggers a fresh run (PWA refresh
  // button + future cron tick).
  if (pathname === "/v1/registry/discovery") return handleDiscoveryGet();
  if (pathname.startsWith("/v1/registry/bindings")) {
    const parsed = parseBindingPath(pathname);
    if (parsed && !parsed.channel && !parsed.key) {
      return handleBindingsList(url);
    }
    if (parsed?.channel && parsed?.key) {
      return handleBindingGet(parsed.channel, parsed.key);
    }
    if (parsed?.channel && !parsed.key) {
      // List bindings for this channel via path form (vs query string).
      const u = new URL(`x://x?channel=${encodeURIComponent(parsed.channel)}`);
      return handleBindingsList(u);
    }
  }

  if (method === "GET") {
    try {
      const handler = await loadDeclaredPluginHttpGet<
        (
          request: Request,
          context: { operator: boolean },
        ) => Response | Promise<Response>
      >(BUILTIN_DIR, pathname);
      if (handler) {
        const signal = opts.metaApi
          ? operatorSignal(req, opts.metaApi)
          : { operator: false, operatorSource: null };
        const owner =
          !!opts.metaApi &&
          bearerCredential(req, opts.metaApi) === "bearer-match";
        if (!owner) return jsonResponse({ error: "unauthorized" }, 401);
        return handler(req, { operator: signal.operator });
      }
    } catch {
      return jsonResponse({ error: "plugin-read-unavailable" }, 503);
    }
  }
  return jsonResponse({ error: "not-found", path: pathname }, 404);
}

function makeConfigCtx(opts: NexusHttpServerOpts): ConfigCtx {
  return {
    state: opts.state,
    registry: opts.registry,
    ...(opts.supervisor ? { supervisor: opts.supervisor } : {}),
    ...(opts.hotApplyHandler ? { hotApplyHandler: opts.hotApplyHandler } : {}),
  };
}

type AcpFeedbackBroadcaster = (
  sessionId: string,
  env: FeedbackEnvelope,
) => unknown;

/** Delivers every feedback envelope to SSE and, when present, the ACP peer. */
export function createFeedbackEmitter(
  eventBus: NexusEventBus,
  sessionId: string,
  broadcast: AcpFeedbackBroadcaster | undefined,
): (env: FeedbackEnvelope) => void {
  return (env) => {
    eventBus.publish({
      ts: Date.now(),
      kind: "media.feedback",
      detail: env as unknown as Record<string, unknown>,
    });
    if (broadcast) void broadcast(sessionId, env);
  };
}

export { corsPreflight, jsonResponse } from "./json-response.js";
