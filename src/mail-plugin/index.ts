// ELANOUS-MAIL-PLUGIN — Unified barrel for MCP mail tools, HMAC seat tokens, and cross-CLI hooks (agy · Claude Code · codex).
export {
  MAIL_SEAT_SECRET_ENV,
  MAIL_SEAT_TOKEN_ENV,
  mintSeatToken,
  normalizeSeatId,
  resolveVerifiedSeatFromEnv,
  verifySeatToken,
  type SeatTokenVerification,
  type VerifiedSeatIdentity,
} from './seat-token.js';
export {
  INFORMATIONAL_MAIL_KINDS,
  MAIL_PLUGIN_TOOLS,
  createMailPluginMcpHandler,
  isInformationalMail,
  requiresExplicitAck,
  startMailPluginMcpStdio,
  type MailInboxToolResult,
  type MailPluginMcpDeps,
  type MailPluginToolDescriptor,
} from './mcp-server.js';
export {
  runAgyPreInvocationHook,
  runPromptContextHook,
  runStopGuardHook,
  type AgyPreInvocationResult,
  type MailHookDeps,
  type MailHookRuntime,
  type MailHookState,
  type PromptContextHookResult,
  type StopGuardHookResult,
} from './hooks.js';
