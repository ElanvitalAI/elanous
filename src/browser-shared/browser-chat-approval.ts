// Host context, never a tool argument. The same ACP permission door owns browser waits.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { AcpTurnContext } from '../acp/server.js';

export interface BrowserChatApproval {
  session?: string;
  interactive?: boolean;
  /** Original human turn text; injected by the host, never accepted as a tool argument. */
  userText?: string;
  request: AcpTurnContext['requestApproval'];
  signal: AbortSignal;
  stopped(): boolean;
  /** Tried before the person is asked to sign in or finish a check. True: the job went on elsewhere, so no card is shown. */
  insteadOfPerson?(answer: Record<string, unknown>): Promise<boolean>;
}
export const browserChatApproval = new AsyncLocalStorage<BrowserChatApproval>();

// Routing only, set by the loopback transport; never an approval or a tool argument.
export const browserChatRoute = new AsyncLocalStorage<boolean>();

// The call comes from a scheduled turn. No conversation at all (a terminal, MCP) is neither this nor a chat route.
export const browserScheduledRoute = new AsyncLocalStorage<boolean>();

// Separate authenticated bridge flag: an ordinary approval route may also serve a scheduled turn.
export const browserFormPreviewRoute = new AsyncLocalStorage<boolean>();
/** Trusted browser-door provenance, populated only after the bridge verifies its signed header. */
export interface BrowserPersonText { readonly text: string; readonly from: 'chat' | 'command' }
export const BROWSER_PERSON_MESSAGE_SEPARATOR = '\u241e';
export const browserPersonTextRoute = new AsyncLocalStorage<BrowserPersonText | undefined>();
