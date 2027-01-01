// CHAT-QUIET-WORK (CEO 12-28: «do not show internal work in the talk») — the one rule for every chat: what of a conversation is the answer,
// what is work, where the work of a turn may be opened, and the plain words while it goes on. No tool name leaves this file as a line
// of the talk. Used by ChatHistory (computer, phone width, bots, the terminal's chat) and TurnWork.
//  · a reloaded conversation stores tool calls as `🔧 <name>` lines in the text (src/session/index.ts persistMessageContent), often
//    each in a message of its own, beside the tool row itself;
//  · the terminal's chat maps the same rows to `🛠️ <name>`.
import type { ChatBlock, ChatMessage } from './chat-message-types';

/** The persisted tool-call marker line (`🔧 Bash` · `🛠️ Bash` · `[tool_use]`), the whole line only, from column 0. */
const MARKER = /^(?:(?:🔧|🛠️) [^\s].*|\[tool_use\])$/u;

export interface FoldedTranscript {
  /** Narration up to the last tool call, without the tool-call lines. */
  readonly prior: string;
  /** The answer after the last tool call. */
  readonly final: string;
  /** The tools called, in order ('' = a call without a name). */
  readonly tools: readonly string[];
}

/** Split a stored answer at its last tool-call marker. No marker → null (the text is the answer as it is).
 *  Lines inside a ``` / ~~~ code fence are never markers (a code example stays whole). */
export function foldPersistedToolMarkers(text: string): FoldedTranscript | null {
  const lines = text.split('\n');
  const marks: number[] = [];
  const tools: string[] = [];
  let fence: string | null = null;
  lines.forEach((line, index) => {
    const opener = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence === null) {
      if (opener) { fence = opener; return; }
    } else {
      // CommonMark: only a bare run of the same fence char, at least as long, closes it (```not-close is code).
      const closer = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line)?.[1];
      if (closer && closer[0] === fence[0] && closer.length >= fence.length) fence = null;
      return;
    }
    // The stored form starts at column 0; an indented line is an indented code block, never a call.
    const whole = line.replace(/\r$/, '');
    if (!MARKER.test(whole)) return;
    marks.push(index);
    if (whole !== '🛠️ result') tools.push(whole === '[tool_use]' ? '' : whole.replace(/^\S+ /u, '').trim());
  });
  const last = marks.at(-1);
  if (last === undefined) return null;
  return {
    prior: lines.slice(0, last + 1).filter((_, index) => !marks.includes(index)).join('\n').trim(),
    final: lines.slice(last + 1).join('\n').trim(), tools,
  };
}

export interface AnswerSplit {
  /** Shown in the talk. */
  readonly finalText: string;
  /** Said on the way, kept in «What was done». */
  readonly priorText: string;
  /** Tool calls known only from the stored text. */
  readonly tools: readonly string[];
}

/** What of an assistant message is the answer and what was said on the way to it. */
export function splitAnswer(message: ChatMessage): AnswerSplit {
  const { text } = message;
  const from = message.finalTextStart;
  const stored = !message.streaming && from === undefined ? foldPersistedToolMarkers(text) : null;
  const tools = stored?.tools ?? [];
  const plain = stored ? [stored.prior, stored.final].filter(Boolean).join('\n\n') : text;
  if (message.halfAnswer) return { finalText: plain, priorText: '', tools };
  if (stored && !message.incomplete) return { finalText: stored.final, priorText: stored.prior, tools };
  // While the answer streams its text is shown as it is written (a page or drafts too), but only when the runtime says where the current
  // part starts (the ACP path): the SSE fallback cannot tell narration from the answer. An answer that was cut off stays in the same way.
  const split = (!message.streaming && !message.incomplete) || from !== undefined;
  return split ? { finalText: text.slice(from ?? 0), priorText: text.slice(0, from ?? 0), tools } : { finalText: '', priorText: plain, tools };
}

/** The terminal's chat keeps tool rows as lines of their own (`🛠️ Bash` · `🛠️ result`): they are work of the turn, not something said. */
function asWork(message: ChatMessage): ChatMessage {
  if (message.role !== 'meta' && message.role !== 'user') return message;
  const lines = message.text.split('\n').filter((line) => line.trim());
  const row = message.role === 'meta' ? /^🛠️ \S/u : /^🛠️ result$/u;
  if (message.blocks?.length || lines.length === 0 || !lines.every((line) => row.test(line))) return message;
  return { ...message, role: 'assistant' };
}

export interface QuietEntry {
  readonly message: ChatMessage;
  /** The whole turn, on the last answer of a finished turn: its work can be opened there. null everywhere else. */
  readonly turn: readonly ChatMessage[] | null;
}

/** One entry for each message, in order. A turn = everything between two messages of the person. */
export function quietTurns(messages: readonly ChatMessage[]): QuietEntry[] {
  const all = messages.map(asWork);
  const out: QuietEntry[] = all.map((message) => ({ message, turn: null }));
  for (let from = 0; from < all.length;) {
    let to = from + 1;
    while (to < all.length && all[to]!.role !== 'user') to++;
    const turn = all.slice(from, to).filter((message) => message.role === 'assistant');
    const last = turn.at(-1);
    if (last && !turn.some((message) => message.streaming)) out[all.indexOf(last, from)] = { message: last, turn };
    from = to;
  }
  return out;
}

export type WorkKind = 'think' | 'read' | 'find' | 'web' | 'command' | 'picture' | 'write' | 'ask' | 'helper' | 'team' | 'step' | 'answer';

/** While it goes on (the line at the end of the talk). */
export const WORKING_WORDS: Readonly<Record<WorkKind, string>> = {
  think: 'Working · thinking', read: 'Working · reading files', find: 'Working · looking for files', web: 'Working · looking on the web',
  command: 'Working · running a command', picture: 'Working · changing the picture', write: 'Working · making changes', ask: 'Working · waiting for your answer',
  helper: 'Working · waiting for a helper', team: 'Working · waiting for the terminal team', step: 'Working · taking the next step', answer: 'Working · writing the answer',
};
/** Afterwards (a row of the opened list). */
export const STEP_WORDS: Readonly<Record<Exclude<WorkKind, 'answer'>, string>> = {
  think: 'Thought about it', read: 'Read a file', find: 'Looked for files', web: 'Looked on the web', command: 'Ran a command', picture: 'Changed the picture',
  write: 'Changed a file', ask: 'Asked you', helper: 'Gave work to a helper', team: 'Gave work to the terminal team', step: 'Did a step',
};

const KINDS: ReadonlyArray<readonly [Exclude<WorkKind, 'answer' | 'step' | 'picture'>, ReadonlySet<string>]> = [
  ['web', new Set(['web', 'websearch', 'webfetch', 'browser', 'browse', 'fetch', 'navigate', 'url', 'http', 'https', 'firecrawl', 'tavily'])],
  ['helper', new Set(['task', 'agent', 'subagent', 'delegate', 'mission', 'harness', 'spawn'])],
  ['command', new Set(['bash', 'shell', 'exec', 'execute', 'terminal', 'command', 'run', 'sh', 'zsh', 'powershell'])],
  ['ask', new Set(['ask', 'askuserquestion', 'question'])],
  ['write', new Set(['edit', 'multiedit', 'write', 'patch', 'apply', 'create', 'replace', 'save'])],
  ['read', new Set(['read', 'open', 'view', 'cat'])],
  ['find', new Set(['grep', 'glob', 'search', 'find', 'list', 'ls', 'rg'])],
  ['think', new Set(['think', 'plan', 'todo'])],
];

/** The kind of step, from the words of the tool's name («mcp__x__read_file» → read); unknown → step. */
export function workKind(toolName: string): Exclude<WorkKind, 'answer'> {
  // A title may carry a path or a command after its first words («Read src/web/run.ts»): only the name part counts.
  const name = toolName.trim().split(/[\s(:]/, 1)[0] ?? '';
  const words = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  if (name === 'terminal_team' || name.endsWith('__terminal_team')) return 'team'; // it waits for others: no command of its own
  if (/(?:^|_)EditPicture$/.test(name)) return 'picture';
  return KINDS.find(([, known]) => words.some((word) => known.has(word)))?.[0] ?? 'step';
}

/** The lines of those who work together on this turn. They stand in «What was done»; while the turn goes on, the line of the team speaks (TeamLine). */
export const isMemberBlock = (block: ChatBlock): boolean => block.kind === 'tool_progress' && block.blockId.includes(':work-together:');
export const memberLinesOf = (turn: readonly ChatMessage[]): string[] => turn.flatMap((message) => (message.blocks ?? []).flatMap((block) => block.kind === 'tool_progress' && isMemberBlock(block) ? block.lines : []));

export interface WorkingNow { readonly kind: WorkKind; readonly since: number | null }

/** What the line at the end of the talk says now · null = nothing is being worked on. */
export function workingNow(messages: readonly ChatMessage[], pending: boolean, waitingForPerson = false): WorkingNow | null {
  const live = [...messages].reverse().find((message) => message.role === 'assistant' && message.streaming);
  if (!live && !pending) return null;
  const since = live ? live.turnStartedAt ?? live.timestamp : null;
  if (waitingForPerson) return { kind: 'ask', since };
  if (!live) return { kind: 'think', since };
  const running = [...(live.blocks ?? [])].reverse().find((block) => block.kind === 'tool_use' && block.status === 'running');
  if (running?.kind === 'tool_use') return { kind: workKind(running.name), since };
  const written = live.finalTextStart !== undefined ? live.text.slice(live.finalTextStart) : live.blocks?.length ? '' : live.text;
  return { kind: written.trim() ? 'answer' : 'think', since };
}
