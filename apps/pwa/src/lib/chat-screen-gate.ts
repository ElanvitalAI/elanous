// RTCU-CHAT-VOICE-SCREEN (0.4.23) — the chat-side gate in front of a background computer-use run.
//
// An explicit `:screen <App>: <task>` line, typed or spoken (on-device STT first), starts ONE background run and the
// chat shows exactly one result card for it. The first run is gated by a disclosure of where screen frames and voice
// go, plus the user's consent; declining starts nothing. Esc twice stops the run and still yields one card (a
// «stopped» card). An irreversible step asks for a chat confirmation first. Command lines and frames stay in the
// card's collapsed detail; the live overlay is folded unless the user opens it.
//
// Browser-safe shared addressee classifier; the daemon-side run is injected as `run`.
//
// Three faces —
//   observe:  every state change is an event (`emit`): disclosure · declined · confirm · thinking · card · stop-armed · overlay.
//   judge:    voice addressee first, then consent, then irreversible confirmation, then the run; one run at a time; one card per accepted run.
//   repair:   no on-device STT → «type the task instead»; a run cut short → a stopped card with the one next step.
import { createAddresseeGate } from '../../../../src/voice/addressee';
import { OUTPUT_CARD_KIND, REPLAY_LABEL } from '../../../../src/rtcu/output-card-types';
import type { OutputCard } from '../../../../src/rtcu/output-card-types';

export const SCREEN_PREFIX = ':screen';
export const LOCAL_STT_MISSING = 'On-device speech recognition is unavailable. Type the task instead.';
export const STOP_HINT = 'Press Esc again to stop the run.';
export const ESC_WINDOW_MS = 1500;

export type ScreenVia = 'voice' | 'text';
export type ScreenChatCard = OutputCard & { readonly stopped?: true };

export interface ScreenInstruction {
  readonly say: string;
  readonly app: string;
  readonly irreversible: readonly string[];
}

export interface ScreenDisclosure {
  readonly title: string;
  readonly lines: readonly string[];
}

export type ScreenChatEvent =
  | { readonly type: 'addressee'; readonly kind: 'command' | 'context' | 'unknown' | 'recall' }
  | { readonly type: 'disclosure'; readonly disclosure: ScreenDisclosure }
  | { readonly type: 'declined'; readonly why: 'consent' | 'irreversible' }
  | { readonly type: 'confirm'; readonly irreversible: readonly string[] }
  | { readonly type: 'thinking'; readonly line: string }
  | { readonly type: 'card'; readonly card: ScreenChatCard }
  | { readonly type: 'stop-armed'; readonly hint: string }
  | { readonly type: 'type-instead'; readonly message: string }
  | { readonly type: 'overlay'; readonly expanded: boolean };

export interface ScreenConsentStore {
  granted(): boolean;
  grant(): void;
}

export interface ScreenGateDeps {
  readonly consent: ScreenConsentStore;
  /** Provider labels from the user's configuration — never literals in this file. */
  readonly providers: { readonly screen: string; readonly voice: string };
  /** Shows the first-use disclosure; resolves true only on an explicit «Allow». */
  readonly ask: (disclosure: ScreenDisclosure) => Promise<boolean>;
  /** Chat confirmation card for irreversible steps. */
  readonly confirm: (irreversible: readonly string[]) => Promise<boolean>;
  /** The background run (daemon side). Ends in exactly one card; `onProgress` carries the «thinking» line. */
  readonly run: (
    instruction: ScreenInstruction,
    control: { readonly signal: AbortSignal; readonly onProgress: (line: string) => void },
  ) => Promise<OutputCard>;
  readonly emit: (event: ScreenChatEvent) => void;
  readonly now?: () => number;
}

export type ScreenSubmitResult =
  | { readonly state: 'ignored' }
  | { readonly state: 'busy' }
  | { readonly state: 'declined'; readonly runs: 0 }
  | { readonly state: 'card'; readonly card: ScreenChatCard }
  | { readonly state: 'stopped'; readonly card: ScreenChatCard };

const IRREVERSIBLE_WORDS = /\b(delete|remove|erase|send|pay|purchase|submit|post)\b/gi;

/** An explicit `:screen <App>: <task>` addresses the agent; ambient voice is ordinary chat. */
export function parseScreenCommand(text: string, _via: ScreenVia = 'text'): ScreenInstruction | null {
  const trimmed = text.trim();
  const prefixed = new RegExp(`^${SCREEN_PREFIX}\\s+`).exec(trimmed);
  const body = prefixed ? trimmed.slice(prefixed[0].length) : null;
  if (body === null) return null;
  const match = /^([^:]{1,60}):\s*([\s\S]*\S)$/.exec(body);
  if (!match || !match[1]!.trim()) return null;
  const irreversible = [...new Set((match[2]!.match(IRREVERSIBLE_WORDS) ?? []).map((word) => word.toLowerCase()))];
  return { app: match[1]!.trim(), say: match[2]!.trim(), irreversible };
}

export function screenDisclosure(providers: ScreenGateDeps['providers']): ScreenDisclosure {
  return {
    title: 'Let Elanous work on your screen in the background?',
    lines: [
      `Screen frames of the target app are sent to ${providers.screen}.`,
      `Voice is recognized on this device when possible; otherwise audio goes to ${providers.voice}.`,
      'The run never takes over your focused window. Press Esc twice to stop it.',
    ],
  };
}

/** The one card for a run the user cut short. */
export function stoppedCard(card: OutputCard): ScreenChatCard {
  return {
    ...card,
    status: 'failed',
    result: 'Stopped — you pressed Esc twice.',
    evidence: { ...card.evidence, stopReason: 'stopped by user' },
    buttons: card.buttons.map((button) => ({ ...button, disabled: true })),
    blocked: { what: 'You stopped this run before it finished.', humanAction: 'Ask again when you want it to continue.' },
    stopped: true,
  };
}

export function createScreenChatGate(deps: ScreenGateDeps) {
  const now = deps.now ?? Date.now;
  const addressee = createAddresseeGate('mic');
  function blocked(what: string, humanAction: string): ScreenSubmitResult {
    const card: ScreenChatCard = {
      kind: OUTPUT_CARD_KIND, status: 'needs-human', title: 'Voice instruction', app: '',
      result: what, blocked: { what, humanAction },
      ref: { graph: '', run: '', node: '' }, buttons: [], irreversible: [],
      evidence: { mode: 'voice-gate', steps: 0, frameHashes: [], stopReason: what, startedAt: null, endedAt: null },
      replay: { label: REPLAY_LABEL, href: '' }, focus: { before: '', after: '', changed: false },
    };
    deps.emit({ type: 'card', card });
    return { state: 'card', card };
  }
  let active: { readonly abort: AbortController; stoppedByUser: boolean } | null = null;
  let armedAt: number | null = null;
  let overlayExpanded = false;

  async function submit(input: { readonly text: string; readonly via: ScreenVia }): Promise<ScreenSubmitResult> {
    let text = input.text;
    // Voice (CEO 12-22 #49587×#49601): an explicit `:screen` line runs as typed; speech without the wake word is
    // ignored silently (no event); a wake word with an unclear app or task gets one needs-human card; a wake word
    // with a clear `App: task` runs.
    if (input.via === 'voice' && !text.trim().startsWith(SCREEN_PREFIX)) {
      const decision = addressee.decide(text);
      if (decision.kind !== 'command') return { state: 'ignored' };
      deps.emit({ type: 'addressee', kind: decision.kind });
      text = `${SCREEN_PREFIX} ${decision.text.trim()}`;
      if (!parseScreenCommand(text, input.via)) return blocked(
        'The target app or task is unclear.', 'Say “Elanous, App: task” with the app you want to use.');
    }
    const instruction = parseScreenCommand(text, input.via);
    if (!instruction) return { state: 'ignored' };
    if (active) return { state: 'busy' };
    // Reserve the slot before the first await so two submits cannot both pass.
    const run = { abort: new AbortController(), stoppedByUser: false };
    active = run;
    try {
      if (!deps.consent.granted()) {
        const disclosure = screenDisclosure(deps.providers);
        deps.emit({ type: 'disclosure', disclosure });
        if (!await deps.ask(disclosure)) {
          deps.emit({ type: 'declined', why: 'consent' });
          return { state: 'declined', runs: 0 };
        }
        deps.consent.grant();
      }
      if (instruction.irreversible.length) {
        deps.emit({ type: 'confirm', irreversible: instruction.irreversible });
        if (!await deps.confirm(instruction.irreversible)) {
          deps.emit({ type: 'declined', why: 'irreversible' });
          return { state: 'declined', runs: 0 };
        }
      }
      let thinking = false;
      const result = await deps.run(instruction, {
        signal: run.abort.signal,
        onProgress: (_line) => {
          if (thinking) return; // one «thinking» line per run — never a tool line
          thinking = true;
          deps.emit({ type: 'thinking', line: 'Thinking…' });
        },
      });
      const card: ScreenChatCard = run.stoppedByUser ? stoppedCard(result) : result;
      deps.emit({ type: 'card', card });
      return run.stoppedByUser ? { state: 'stopped', card } : { state: 'card', card };
    } catch {
      return blocked('The screen task could not finish.', 'Try the instruction again.');
    } finally {
      active = null;
      armedAt = null;
    }
  }

  /** Esc: the first press arms, a second one inside the window stops the run. */
  function escape(): 'idle' | 'armed' | 'stopping' {
    if (!active) return 'idle';
    const at = now();
    if (armedAt !== null && at - armedAt <= ESC_WINDOW_MS) {
      armedAt = null;
      active.stoppedByUser = true;
      active.abort.abort();
      return 'stopping';
    }
    armedAt = at;
    deps.emit({ type: 'stop-armed', hint: STOP_HINT });
    return 'armed';
  }

  /** Voice prefers on-device STT. Without it the user is told to type — audio never leaves silently. */
  function hearVoice(heard: { readonly local: boolean; readonly transcript?: string }):
    { readonly state: 'transcript'; readonly text: string } | { readonly state: 'type-instead'; readonly message: string } {
    if (!heard.local || !heard.transcript?.trim()) {
      deps.emit({ type: 'type-instead', message: LOCAL_STT_MISSING });
      return { state: 'type-instead', message: LOCAL_STT_MISSING };
    }
    return { state: 'transcript', text: heard.transcript.trim() };
  }

  /** The live view is folded by default; the user may open it. */
  function toggleOverlay(): boolean {
    overlayExpanded = !overlayExpanded;
    deps.emit({ type: 'overlay', expanded: overlayExpanded });
    return overlayExpanded;
  }

  return { submit, escape, hearVoice, toggleOverlay, overlayExpanded: () => overlayExpanded, running: () => active !== null };
}

export type ScreenChatGate = ReturnType<typeof createScreenChatGate>;

/** Route a completed dictation through the same consent gate as Send. Existing drafts stay drafts. */
export async function submitDictatedScreenTask(
  gate: ScreenChatGate | undefined, transcript: string, draft: string,
): Promise<boolean> {
  if (!gate || draft.trim()) return false;
  // Classify at the live gate: wake-addressed speech has no typed :screen prefix.
  const result = await gate.submit({ text: transcript, via: 'voice' });
  // Keep the words editable when the gate could not accept them.
  return result.state === 'card' || result.state === 'stopped';
}
