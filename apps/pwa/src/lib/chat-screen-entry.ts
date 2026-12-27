// SKYDIVE-APP-ENTRY — connects ChatInput's screenGate to the daemon's single `elanous/screen` door.
import {
  createScreenChatGate, makeBlockedCard, stoppedCard, parseFillRequest, parseNotepadRequest, parseScreenCommand, SCREEN_PREFIX, screenDisclosure, ESC_WINDOW_MS, STOP_HINT,
  type ScreenChatCard, type ScreenChatEvent, type ScreenChatGate, type ScreenConsentStore, type ScreenDisclosure, type ScreenSubmitResult, type ScreenVia,
} from './chat-screen-gate';

import { sitesInRequest } from '../../../../src/rtcu/request-sites';
import { isKorean, screenWords } from './screen-words';

const CLOSED_MESSAGE = 'Screen control is off on this computer.';
const CLOSED_ENABLE_HINT = 'Screen control is off on this computer. Turn on Screen commands in Settings to let Elanous control apps on your screen.';
const CLOSED_NO_SETTING_HINT = 'Elanous cannot control apps on this computer yet, so it answered here in the chat.';
// The switch stands in Settings on a Mac only (components/settings/ScreenCommandCard.tsx).
const closedHint = (): string => typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform ?? '') ? CLOSED_ENABLE_HINT : CLOSED_NO_SETTING_HINT;
const STOP_NOT_CONFIRMED = 'The stop is not confirmed. If the screen still moves, press Stop in the Elanous tray menu.';
const CONNECTION_LOST_MESSAGE = 'Could not reach the desktop app. Please try again.';

export interface ScreenCells { readonly rows: readonly (readonly string[])[]; readonly added: readonly string[]; readonly start: string; /** A new file to make instead of an open window. */ readonly file?: string; /** The list this file was filled with last time; no model was asked. */ readonly saved?: boolean }
export interface ScreenStartPrompt { readonly cells?: ScreenCells; readonly app: string; /** Title of the one window the approval covers. */ readonly window?: string; /** The only web sites this run may use, when it uses any. */ readonly sites?: readonly string[]; readonly text: string | null; readonly save: boolean; readonly disclosure?: ScreenDisclosure }
export interface ScreenAcpClient { send(method: string, params: Record<string, unknown>): Promise<unknown> }
export interface ChatScreenEntryDeps {
  readonly acp: ScreenAcpClient | null;
  readonly sessionId: string | null;
  readonly isDesktop: boolean;
  readonly consent: ScreenConsentStore;
  readonly providers: { readonly screen: string; readonly voice: string };
  readonly askStart: (prompt: ScreenStartPrompt) => Promise<boolean>;
  readonly confirm: (irreversible: readonly string[]) => Promise<boolean>;
  readonly onCard: (card: ScreenChatCard) => void;
  readonly onMessage: (text: string) => void;
  /** A plain sentence is being turned into a list (true), then taken over (its text) or given back to the chat (false). */
  readonly onPlain?: (state: { readonly planning: boolean; readonly taken?: string }) => void;
  readonly onEvent?: (event: ScreenChatEvent) => void;
  readonly now?: () => number;
}

type PrepareReply = { readonly ok: boolean; readonly approvalId?: string; readonly planHash?: string; readonly run?: string; readonly app?: string; readonly window?: string; readonly sites?: readonly string[]; readonly text?: string | null; readonly save?: boolean; readonly cells?: ScreenCells; readonly reason?: string; readonly message?: string };
type RunReply = { readonly ok: boolean; readonly card?: ScreenChatCard; readonly message?: string };

/** Create the ScreenChatGate instance wired to the daemon's `elanous/screen` door. */
export function createChatScreenEntry(deps: ChatScreenEntryDeps): ScreenChatGate & { leave(gone?: boolean): void } {
  // The person moved to another conversation: a card or a late reply of this one must not start anything there.
  let left = false;
  // A later remount must not revive a request from the conversation that was closed.
  let departure = 0;
  let preparing = false;
  let cancelPreparing: (() => void) | null = null;
  let armedAt: number | null = null;
  let pendingApproval: { readonly approvalId: string; readonly planHash: string; readonly run?: string; readonly say: string; readonly rows?: ScreenCells['rows'] } | null = null;
  let lastDaemonCard: ScreenChatCard | null = null;

  // Say what the door answered. A door that gave no answer confirmed nothing, so say that and where to stop it.
  const sendStop = (acp: ScreenAcpClient, sessionId: string) => void acp.send('elanous/screen', { action: 'stop', sessionId })
    .then(reply => { const { ok, message } = (reply ?? {}) as RunReply; if (message) deps.onMessage(message); else if (ok !== true) deps.onMessage(STOP_NOT_CONFIRMED); })
    .catch(() => deps.onMessage(STOP_NOT_CONFIRMED));

  const gate = createScreenChatGate({
    consent: { granted: () => true, grant: () => undefined },
    providers: deps.providers, ask: async () => true, confirm: deps.confirm, now: deps.now,
    emit: (event) => {
      deps.onEvent?.(event);
      if (event.type === 'card') {
        const card = event.card.stopped && lastDaemonCard?.evidence.stopReason === 'stopped'
          ? { ...event.card, result: lastDaemonCard.result, blocked: lastDaemonCard.blocked } : event.card;
        deps.onCard(card);
      }
    },
    run: async (instruction, control) => {
      const approval = pendingApproval;
      pendingApproval = null;
      lastDaemonCard = null;
      if (!approval || !deps.acp || !deps.sessionId) throw new Error(CLOSED_MESSAGE);
      const { acp, sessionId } = { acp: deps.acp, sessionId: deps.sessionId };
      const onAbort = () => sendStop(acp, sessionId);
      control.signal.addEventListener('abort', onAbort, { once: true });
      control.onProgress('Thinking…');
      try {
        const reply = await acp.send('elanous/screen', {
          action: 'run', sessionId, approvalId: approval.approvalId, planHash: approval.planHash, run: approval.run, app: instruction.app, say: approval.say, ...(approval.rows ? { rows: approval.rows } : {}),
        }) as RunReply;
        if (!reply?.ok || !reply.card) throw new Error(reply?.message ?? 'The screen task could not finish.');
        lastDaemonCard = reply.card;
        return reply.card;
      } finally {
        control.signal.removeEventListener('abort', onAbort);
      }
    },
  });

  const closedMessage = () => screenWords(CLOSED_MESSAGE, isKorean(typeof navigator === 'undefined' ? undefined : navigator.language));

  async function submit(input: { readonly text: string; readonly via: ScreenVia }): Promise<ScreenSubmitResult> {
    if (preparing || gate.running()) return { state: 'busy' };
    preparing = true;
    const startedAt = departure;
    const abandoned = () => left || startedAt !== departure;
    const cancelledToken = Symbol('cancelled');
    const cancelled = new Promise<typeof cancelledToken>((resolve) => { cancelPreparing = () => resolve(cancelledToken); });
    const stopped = (): ScreenSubmitResult => {
      const card = stoppedCard(makeBlockedCard('You stopped this run before it finished.', 'Ask again when you want it to continue.'));
      deps.onEvent?.({ type: 'card', card });
      deps.onCard(card);
      return { state: 'stopped', card };
    };
    try {
    const notepad = input.via === 'text' ? parseNotepadRequest(input.text) : null;
    const plain = input.via === 'text' ? notepad ?? parseFillRequest(input.text) : null;
    const parsed = plain ?? parseScreenCommand(input.text, input.via);
    if (!parsed) return gate.submit(input);
    // A plain sentence is taken over only when this computer can really do it. Otherwise it stays an ordinary chat message.
    if (plain && (gate.running() || !deps.isDesktop || !deps.acp || !deps.sessionId)) return { state: 'ignored' };
    if (!deps.isDesktop || !deps.acp || !deps.sessionId) { deps.onMessage(closedMessage()); return { state: 'declined', runs: 0 }; }
    let prep: PrepareReply | typeof cancelledToken;
    if (plain) deps.onPlain?.({ planning: true });
    try {
      prep = await Promise.race([deps.acp.send('elanous/screen', { action: 'prepare', sessionId: deps.sessionId, app: parsed.app, say: parsed.say, sites: sitesInRequest(parsed.say) }) as Promise<PrepareReply>, cancelled]);
    } catch {
      if (abandoned()) return { state: 'declined', runs: 0 };
      if (plain) deps.onPlain?.({ planning: false, taken: input.text });
      deps.onEvent?.({ type: 'declined', why: 'consent' });
      deps.onMessage(CONNECTION_LOST_MESSAGE);
      return { state: 'declined', runs: 0 };
    }
    if (abandoned()) return { state: 'declined', runs: 0 };
    if (prep === cancelledToken) { if (plain) deps.onPlain?.({ planning: false, taken: input.text }); return stopped(); }
    if (plain && !prep?.ok && ['closed', 'not_a_fill', 'unauthorized'].includes(prep?.reason ?? 'closed')) {
      deps.onPlain?.({ planning: false });
      return {
        state: 'ignored',
        ...(notepad && (prep?.reason ?? 'closed') === 'closed' ? { notice: closedHint() } : {}),
      };
    }
    if (plain) deps.onPlain?.({ planning: false, taken: input.text });
    if (!prep?.ok || !prep.approvalId || !prep.planHash) { deps.onMessage(prep?.message == null || prep.message === CLOSED_MESSAGE ? closedMessage() : prep.message); return { state: 'declined', runs: 0 }; }
    const disclosure = deps.consent.granted() ? undefined : screenDisclosure(deps.providers);
    if (disclosure) deps.onEvent?.({ type: 'disclosure', disclosure });
    const approved = await Promise.race([deps.askStart({ app: prep.app ?? parsed.app, ...(prep.window ? { window: prep.window } : {}), ...(prep.sites?.length ? { sites: prep.sites } : {}), text: prep.text ?? null, save: prep.save ?? false, ...(prep.cells ? { cells: prep.cells } : {}), disclosure }), cancelled]);
    if (abandoned()) return { state: 'declined', runs: 0 };
    if (approved === cancelledToken) return stopped();
    if (!approved) { deps.onEvent?.({ type: 'declined', why: 'consent' }); return { state: 'declined', runs: 0 }; }
    if (!deps.consent.granted()) deps.consent.grant();
    pendingApproval = { approvalId: prep.approvalId, planHash: prep.planHash, run: prep.run, say: parsed.say, ...(prep.cells ? { rows: prep.cells.rows } : {}) };
    return await gate.submit(plain ? { text: `${SCREEN_PREFIX} ${plain.app}: ${plain.say}`, via: 'text' } : input);
    } finally { preparing = false; cancelPreparing = null; armedAt = null; }
  }

  function escape(): 'idle' | 'armed' | 'stopping' {
    if (gate.running()) return gate.escape();
    if (!preparing || !cancelPreparing) return 'idle';
    const at = (deps.now ?? Date.now)();
    if (armedAt !== null && at - armedAt <= ESC_WINDOW_MS) {
      armedAt = null;
      cancelPreparing();
      // Before the card the app is already reading the page or asking the model: that ends too, not only the waiting here.
      if (deps.acp && deps.sessionId) sendStop(deps.acp, deps.sessionId);
      return 'stopping';
    }
    armedAt = at;
    deps.onEvent?.({ type: 'stop-armed', hint: STOP_HINT });
    return 'armed';
  }
  return { ...gate, submit, escape, running: () => preparing || gate.running(), notify: (text: string) => { if (!left) deps.onMessage(text); }, leave: (gone = true) => {
    left = gone;
    if (gone) { departure++; pendingApproval = null; cancelPreparing?.(); }
  } };
}
