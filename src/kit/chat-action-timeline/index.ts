// DESKTOP-CHAT-ACTION-TIMELINE — chat work view built only from structured tool calls / mission steps.
// No text regex. Expand of a terminal body switches the same session to Terminal mode in place (auto-open 0).

export type BodyKind = 'terminal' | 'browser';

export interface ToolCallStep {
  readonly toolCallId: string;
  readonly tool: string;
  readonly status: 'pending' | 'running' | 'done';
  readonly narration?: string;
  readonly body?: {
    readonly kind: BodyKind;
    readonly name: string;
    readonly sessionId: string;
    readonly tail?: readonly string[];
    readonly cursor?: boolean;
    readonly pointer?: boolean;
    /** Browser: the page url and the latest screenshot ref (structured tool output). */
    readonly url?: string;
    readonly screenshotRef?: string;
  };
}

/** Structured thumbnail data — what the line's mini picture draws (never a bare id string). */
export type Thumbnail =
  | { readonly kind: 'terminal'; readonly lines: readonly string[] }
  | { readonly kind: 'browser'; readonly url: string | null; readonly screenshotRef: string | null }
  | { readonly kind: 'step'; readonly tool: string; readonly status: ToolCallStep['status'] };

export interface TimelineLine {
  readonly id: string;
  readonly sentence: string;
  readonly thumbnail: Thumbnail;
  readonly narration?: string;
}

export type CardState = 'Pending' | 'Running' | 'Done' | 'Stopped';

export interface LiveBodyCard {
  readonly kind: BodyKind;
  readonly name: string;
  readonly sessionId: string;
  readonly state: CardState;
  /** Stop is offered only while the body runs. */
  readonly stop: boolean;
  readonly tail?: readonly string[];
  readonly cursor?: boolean;
  /** Browser mini view: the page it shows (url ⊕ the latest screenshot ref). */
  readonly miniView?: { readonly url: string | null; readonly screenshotRef: string | null };
  readonly pointer?: boolean;
}

export interface ChatWorkView {
  readonly title: string;
  readonly taskCount: number;
  readonly tasksLabel: string;
  readonly lines: readonly TimelineLine[];
  readonly thinking: boolean;
  readonly cards: readonly LiveBodyCard[];
  readonly summary: true;
  readonly mode: 'chat' | 'terminal';
  /** The terminal session Expand opened in place (null in chat mode). */
  readonly openSessionId: string | null;
  readonly autoOpen: 0;
}

const SENTENCE: Record<string, (id: string) => string> = {
  read: (id) => `Open ${id} and read the brief`,
  screenshot: (id) => `Screenshot ${id}`,
  wait: (id) => `Wait for ${id} to finish`,
  terminal: (id) => `Run ${id}`,
  browser: (id) => `Browse ${id}`,
};

export function actionSentence(step: ToolCallStep): string {
  const speak = SENTENCE[step.tool] ?? ((id: string) => `${step.tool} ${id}`);
  return speak(step.toolCallId);
}

export function thumbnailOf(step: ToolCallStep): Thumbnail {
  if (step.body?.kind === 'terminal') return { kind: 'terminal', lines: (step.body.tail ?? []).slice(-3) };
  if (step.body?.kind === 'browser') return { kind: 'browser', url: step.body.url ?? null, screenshotRef: step.body.screenshotRef ?? null };
  return { kind: 'step', tool: step.tool, status: step.status };
}

const STATE: Record<ToolCallStep['status'], CardState> = { pending: 'Pending', running: 'Running', done: 'Done' };

export function projectWorkView(title: string, steps: readonly ToolCallStep[]): ChatWorkView {
  const lines = steps.map((step) => ({
    id: step.toolCallId,
    sentence: actionSentence(step),
    thumbnail: thumbnailOf(step),
    narration: step.narration,
  }));
  const cards: LiveBodyCard[] = steps.flatMap((step) => step.body ? [{
    kind: step.body.kind,
    name: step.body.name,
    sessionId: step.body.sessionId,
    state: STATE[step.status],
    stop: step.status === 'running',
    tail: step.body.tail,
    cursor: step.body.cursor,
    ...(step.body.kind === 'browser' ? { miniView: { url: step.body.url ?? null, screenshotRef: step.body.screenshotRef ?? null } } : {}),
    pointer: step.body.pointer,
  }] : []);
  return {
    title,
    taskCount: steps.length,
    tasksLabel: `${title} · ${steps.length} tasks`,
    lines,
    thinking: steps.some((step) => step.status === 'running'),
    cards,
    summary: true,
    mode: 'chat',
    openSessionId: null,
    autoOpen: 0,
  };
}

/** Expand on a terminal card switches mode in place and names the session it opened. It never opens a new window. */
export function expandInPlace(view: ChatWorkView, sessionId: string): ChatWorkView {
  const card = view.cards.find((item) => item.sessionId === sessionId);
  if (!card || card.kind !== 'terminal') return view;
  return { ...view, mode: 'terminal', openSessionId: card.sessionId, autoOpen: 0 };
}

/** The real stop: one request through the one stop door (agent/stop-request.ts) for this body's session. */
export type StopPort = (sessionId: string, reason: string) => Promise<{ readonly stopped: boolean; readonly alreadyEnded: boolean }>;

export const stopDoorPort = (who: string): StopPort => async (sessionId, reason) => {
  const { requestStop } = await import('../../agent/stop-request.js');
  const { outcome } = await requestStop({ who, target: sessionId, reason });
  return { stopped: outcome.stopped, alreadyEnded: outcome.alreadyEnded };
};

/** Stop pressed on a running card: the port asks the session to stop; the card reads Stopped only when it did (or had ended). */
export async function stopCard(view: ChatWorkView, sessionId: string, port: StopPort, reason = 'stopped from chat work view'): Promise<ChatWorkView> {
  const card = view.cards.find((item) => item.sessionId === sessionId);
  if (!card?.stop) return view;
  const result = await port(sessionId, reason);
  if (!result.stopped && !result.alreadyEnded) return view;
  return { ...view, cards: view.cards.map((item) => item.sessionId === sessionId ? { ...item, state: 'Stopped', stop: false } : item) };
}
