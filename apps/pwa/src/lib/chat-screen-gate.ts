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
import { asksToDrawInApp, DRAW_APP } from '../../../../src/rtcu/draw-in-app/asked';
import { createAddresseeGate } from '../../../../src/voice/addressee';
import { twoPartRequest } from '../../../../src/rtcu/multi-os/two-part-request';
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
  | { readonly state: 'ignored'; readonly notice?: string }
  | { readonly state: 'busy' }
  | { readonly state: 'declined'; readonly runs: 0 }
  | { readonly state: 'card'; readonly card: ScreenChatCard }
  | { readonly state: 'stopped'; readonly card: ScreenChatCard };

// Korean verbs change their last syllable («지우다» is said as «지워 줘»), so each stem stands with the syllables it takes. A word too many only asks once more.
const IRREVERSIBLE_WORDS = /\b(?:delete|remove|erase|send|pay|purchase|submit|post)\b|삭제|제거|지[우워운울움웁웠]|없[애앨앤앴앱]|비[우워운울움웁웠]|버[리려린릴림립렸]|보[내낸낼냄냅냈]|전송|발송|결제|송금|이체|구매|주문|제출|게시|폐기|초기화|포맷|취소|해지|탈퇴/gi;

/** Recognize the narrow, explicit list form, not arbitrary prose. The original request still goes to the planner. */
export function extractConjoinedFillValues(text: string): string[] | null {
  const say = text.trim();
  const ko = /^엑셀에\s+(.+?)\s*(?:을|를)\s*(?:입력|넣|적어|써|채워)/.exec(say);
  if (ko) {
    const list = ko[1]!;
    if (!/(?:와|과|하고)\s+/.test(list)) return null;
    const values = list.split(/(?:와|과|하고)\s+/).map(value => value.trim());
    if (values.length >= 2 && values.every(value => /^[가-힣A-Za-z0-9]+$/.test(value) && !/^(?:표|목록|내용|데이터|입력|저장)$/.test(value))) return values;
    return null;
  }
  const en = /^(?:type|enter|put|write|fill)\s+(.+?)\s+(?:into|in)\s+excel\s*[.!?]?$/i.exec(say);
  if (!en || !/\s+and\s+/i.test(en[1]!)) return null;
  const values = en[1]!.split(/\s+and\s+/i).map(value => value.trim());
  return values.length >= 2 && values.every(value => /^[A-Za-z0-9]+$/.test(value) && !/^(?:the|a|an|table|list|data|it|save|and)$/i.test(value)) ? values : null;
}

/** Existing tabular input or a concrete conjunction list can be sent to the planner. */
export function hasConcreteFillValues(text: string): boolean {
  // Trailing punctuation alone is not cell content (for example, «fill the table:»).
  return /\d/.test(text) || /[,、，:\t\n|]\s*[^\s,、，:|.!?]/.test(text) || extractConjoinedFillValues(text) !== null;
}

/** An explicit `:screen <App>: <task>` addresses the agent; ambient voice is ordinary chat. */
const QUOTES: Readonly<Record<string, string>> = { '"': '"', '“': '”', '«': '»', "'": "'" };
/** A plain request to write one quoted text into Notepad. Anything less clear than that stays a chat message. */
function notepadRequest(say: string): ScreenInstruction | null {
  // An apostrophe inside a word (don't) is not a quote mark.
  const marks = [...say.matchAll(/["“”«»]|(?<![a-z])'|'(?![a-z])/gi)];
  const [open, close] = marks;
  if (marks.length !== 2 || QUOTES[open![0]] !== close![0]) return null;
  const content = say.slice(open!.index! + 1, close!.index);
  const request = `${say.slice(0, open!.index)} ${say.slice(close!.index! + 1)}`.replaceAll('’', "'");
  if (!/메모장|\bnotepad\b/i.test(request) || /엑셀|\bexcel\b/i.test(request) || !content || /[\r\n]/.test(content) || /[?？]/.test(request)) return null;
  if (/(?:까요|나요|습니까|니|는지|줄래|수\s*있어|수\s*있나요)\s*[.!]?$/i.test(request) || /^(?:can|could|would|will|does|do|is|how|what|why)\b/i.test(request.trim())) return null;
  if (/(?:입력|적|쓰)(?:하)?지\s*(?:마|말|않)|(?:써|적혀|입력돼|입력되어)\s*있|(?:don't|do not|never)\s+(?:write|type)/i.test(request)) return null;
  // «Explain how to write …» asks for words, not for the screen.
  if (/\bhow\s+to\b|\b(?:explain|describe|teach|tell|show\s+(?:me|us)|help\s+me\s+understand)\b|방법|설명|알려\s*(?:줘|주)|가르쳐|어떻게/i.test(request)) return null;
  if (!/써|적어|입력|\b(?:write|type)\b/i.test(request)) return null;
  const noSave = /저장[은는을를할]?\s*(?:하지|안|말|금지|없이|필요)|안\s*저장|\b(?:don't|do not|without|not|never|no need to)\s+sav/i.test(request);
  return { app: 'Notepad', say: `type "${content}"${!noSave && /저장|\bsave\b/i.test(request) ? ' and save' : ''}`, irreversible: [] };
}

/** Recognize explicit Notepad content or a narrow reference with supplied chat context. */
export function parseNotepadRequest(text: string, context?: string): ScreenInstruction | null {
  const say = text.trim();
  if (say.length > 4000) return null;
  // Only resolve the exact reference when a single, representable preceding text is available.
  // The start card still shows that text and requires approval before any input.
  if (/^메모장에\s+이 글을\s+적어\s+저장해\s*줘[.!?]?$/u.test(say) && context && context.trim() === context && context.length <= 3000 && !/["\r\n]/.test(context)) {
    return { app: 'Notepad', say: `type "${context}" and save`, irreversible: [] };
  }
  const ko = /^메모장에\s+"([^"\r\n]+)"\s*(?:을|를)?\s*(?:적어|써|입력하고)\s*저장해\s*줘[.!?]?$/u.exec(say);
  const en = /^write\s+"([^"\r\n]+)"\s+in\s+notepad\s+and\s+save\s+it[.!?]?$/i.exec(say);
  const content = ko?.[1] ?? en?.[1];
  // «메모장 열어서 안녕이라고 써 줘»: what stands before «이라고» or «라고» is the text itself, quoted or not.
  const said = /^메모장(?:을|에)?\s*(?:열어서?|열고|켜서|켜고)\s*(?:"([^"\r\n]+)"|([^"\r\n]+?))\s*(?:이라고|라고)\s*(?:(?:써|적어|입력해)\s*줘|(?:써서|적어서|입력하고|쓰고|적고)\s*(저장)해\s*줘)[.!?]?$/u.exec(say);
  const words = (said?.[1] ?? said?.[2])?.trim();
  if (words) return { app: 'Notepad', say: `type "${words}"${said?.[3] ? ' and save' : ''}`, irreversible: [] };
  return content ? { app: 'Notepad', say: `type "${content}" and save`, irreversible: [] } : null;
}

/** A plain request to put values into Excel («fill this table into Excel»). The daemon's planner decides whether it really is one. */
export function parseFillRequest(text: string): ScreenInstruction | null {
  const say = text.trim();
  if (say.startsWith(SCREEN_PREFIX) || say.length > 4000) return null;
  if (asksToDrawInApp(say)) return { app: DRAW_APP, say, irreversible: [] };
  if (twoPartRequest(say) || (/\bpc\b/i.test(say) && !/(?:윈도우|윈도|windows|맥|\bmac\b|virtual\s*(?:pc|machine)|parallels|가상|패러렐즈)/i.test(say))) return { app: 'EXCEL', say, irreversible: [] };
  const note = notepadRequest(say);
  if (note) return note;
  if (!/엑셀|\bexcel\b/i.test(say) && !(/\bsheet\b/i.test(say) && /https?:\/\//i.test(say))) return null;
  // A named page brings the values itself; without one the sentence must carry them.
  if (!/채워|채우|넣|적어|적고|입력|써|\b(?:fill|put|enter|write|type)\b/i.test(say) || !hasConcreteFillValues(say) && !/https?:\/\//i.test(say)) return null;
  return { app: 'EXCEL', say, irreversible: [] };
}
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

export function makeBlockedCard(what: string, humanAction: string): ScreenChatCard {
    return {
      kind: OUTPUT_CARD_KIND, status: 'needs-human', title: 'Voice instruction', app: '',
      result: what, blocked: { what, humanAction },
      ref: { graph: '', run: '', node: '' }, buttons: [], irreversible: [],
      evidence: { mode: 'voice-gate', steps: 0, frameHashes: [], stopReason: what, startedAt: null, endedAt: null },
      replay: { label: REPLAY_LABEL, href: '' }, focus: { before: '', after: '', changed: false },
    };
}

export function createScreenChatGate(deps: ScreenGateDeps) {
  const now = deps.now ?? Date.now;
  const addressee = createAddresseeGate('mic');
  function blocked(what: string, humanAction: string): ScreenSubmitResult {
    const card = makeBlockedCard(what, humanAction);
    deps.emit({ type: 'card', card });
    return { state: 'card', card };
  }
  function stopped(): ScreenSubmitResult {
    const card = stoppedCard(makeBlockedCard('You stopped this run before it finished.', 'Ask again when you want it to continue.'));
    deps.emit({ type: 'card', card });
    return { state: 'stopped', card };
  }
  let active: { readonly abort: AbortController; stoppedByUser: boolean } | null = null;
  let armedAt: number | null = null;
  let overlayExpanded = false;

  async function submit(input: { readonly text: string; readonly via: ScreenVia; readonly notepadContext?: string }): Promise<ScreenSubmitResult> {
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
    const cancelled = new Promise<false>((resolve) => run.abort.signal.addEventListener('abort', () => resolve(false), { once: true }));
    try {
      if (!deps.consent.granted()) {
        const disclosure = screenDisclosure(deps.providers);
        deps.emit({ type: 'disclosure', disclosure });
        const allowed = await Promise.race([deps.ask(disclosure), cancelled]);
        if (run.stoppedByUser) return stopped();
        if (!allowed) {
          deps.emit({ type: 'declined', why: 'consent' });
          return { state: 'declined', runs: 0 };
        }
        deps.consent.grant();
      }
      if (instruction.irreversible.length) {
        deps.emit({ type: 'confirm', irreversible: instruction.irreversible });
        const confirmed = await Promise.race([deps.confirm(instruction.irreversible), cancelled]);
        if (run.stoppedByUser) return stopped();
        if (!confirmed) {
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
      if (run.stoppedByUser) return stopped();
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

export type ScreenChatGate = ReturnType<typeof createScreenChatGate> & { readonly notify?: (text: string) => void };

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
