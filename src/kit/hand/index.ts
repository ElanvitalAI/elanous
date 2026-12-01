// HAND-CONTRACT-SPEC (내부 문서 `HAND-CONTRACT` §1) — single kit surface for
// hand capability declarations (graphs/hands/hand.schema.json) and §1d turn event streams.
export {
  HAND_EVENT_TYPES,
  HAND_FAILURE_CLASSES,
  HAND_TERMINAL_DISPOSITIONS,
  HAND_TERMINAL_STATUSES,
  checkHandEvent,
  checkHandTurn,
  isIsoTimestamp,
  validateHandEvent,
  validateHandTurn,
  type HandCheckResult,
  type HandEvent,
  type HandEventType,
  type HandFailure,
  type HandFailureClass,
  type HandTerminalDisposition,
  type HandTerminalEvent,
  type HandTerminalStatus,
} from './contract.js';

export {
  handDeclarationErrors,
  loadHandDeclarationFile,
  parseHandDeclaration,
  supportsHandCapability,
  validateHandDeclaration,
  type HandApprovalDecision,
  type HandAuthMode,
  type HandCapabilities,
  type HandDeclaration,
  type HandLimitSignal,
  type HandLimitWindow,
  type HandTransport,
} from './declaration.js';
