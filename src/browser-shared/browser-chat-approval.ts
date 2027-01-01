// Host context, never a tool argument. The same ACP permission door owns browser waits.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { AcpTurnContext } from '../acp/server.js';

export interface BrowserChatApproval {
  session?: string;
  interactive?: boolean;
  /** Original human turn text; injected by the host, never accepted as a tool argument. */
  userText?: string;
  /** The owner's own chat (core-turn-bridge.ts `ownersOwnChat`): not a room, a member, a scheduled or a started turn. */
  ownChat?: boolean;
  /** Only in the owner's own chat: what the person typed there, without a page beside the chat. */
  ownWords?: string;
  /** The same, message by message with a mark each: one order to sign up gives one press. */
  ownMessages?: string;
  request: AcpTurnContext['requestApproval'];
  /** The person's own words ask about the page beside this chat (front-page.ts). Set by the host for this turn only. */
  frontPage?: boolean;
  signal: AbortSignal;
  stopped(): boolean;
  /** Tried before the person is asked to sign in or finish a check. True: the job went on elsewhere, so no card is shown. */
  insteadOfPerson?(answer: Record<string, unknown>): Promise<boolean>;
}
export const browserChatApproval = new AsyncLocalStorage<BrowserChatApproval>();

// Routing only, set by the loopback transport; never an approval or a tool argument.
export const browserChatRoute = new AsyncLocalStorage<boolean>();

// Set by the bridge from the host's header: this call belongs to a turn of the owner's own chat.
export const browserOwnChatRoute = new AsyncLocalStorage<boolean>();

// The call comes from a scheduled turn. No conversation at all (a terminal, MCP) is neither this nor a chat route.
export const browserScheduledRoute = new AsyncLocalStorage<boolean>();

// Separate authenticated bridge flag: an ordinary approval route may also serve a scheduled turn.
export const browserFormPreviewRoute = new AsyncLocalStorage<boolean>();
// Set by the bridge from the host's header: this one call may read the text of the person's tab in front.
export const browserFrontPageRoute = new AsyncLocalStorage<boolean>();
/** Trusted browser-door provenance, populated only after the bridge verifies its signed header. */
export interface BrowserPersonText { readonly text: string; readonly from: 'chat' | 'command' }
export const BROWSER_PERSON_MESSAGE_SEPARATOR = '\u241e';
export const browserPersonTextRoute = new AsyncLocalStorage<BrowserPersonText | undefined>();
