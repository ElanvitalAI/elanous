import type { LLMMessage } from '../llm/types.js';

export type DaemonSessionOrigin = 'cli' | 'pwa' | 'tg' | 'dc' | 'native';

export interface DaemonSessionSummary {
  id: string;
  msgCount: number;
  lastTurnAt: string;
  lastMsgPreview?: string;
  origin?: DaemonSessionOrigin;
}

export interface DaemonHistoryMessages {
  get(sessionId: string): LLMMessage[];
  append(sessionId: string, messages: LLMMessage[]): void;
}

export interface DaemonApiHistory extends DaemonHistoryMessages {
  summary(): DaemonSessionSummary[];
  register(sessionId: string, messages?: LLMMessage[], opts?: { origin?: DaemonSessionOrigin }): void;
  setOrigin(sessionId: string, origin: DaemonSessionOrigin): void;
  has(sessionId: string): boolean;
  forget(sessionId: string): void;
}

export interface DaemonToolCwdOptions {
  toolCwd?: string;
  acpSessionCwd?: boolean;
}
