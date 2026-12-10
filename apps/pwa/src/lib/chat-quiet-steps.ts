// DESKTOP-DIRECTOR-CHAT · quiet chat (대표 12-09 16:3x «도중 툴 콜이나 중간 내용은 생략 · '생각하는 중' 같은 표시만 — 사용자
// 브레인을 보호»). Pure halves for the minimal assistant body (apps/pwa/src/components/chat/ChatMessage.tsx):
//  · a reloaded conversation stores tool calls as `🔧 <name>` lines in the text (src/session/index.ts persistMessageContent),
//    so a resumed turn showed every tool call as prose — fold them (and the narration before the last one) into the steps
//    capsule exactly like a live turn;
//  · while a turn runs, one quiet phase line instead of raw tool names.

/** The persisted tool-call marker line (`🔧 Bash` · `[tool_use]`), the whole line only, from column 0. */
const MARKER = /^(?:🔧 [^\s].*|\[tool_use\])$/u;

export interface FoldedTranscript {
  /** Narration and the tool-call lines up to the last one (shown only when the person opens the steps). */
  readonly prior: string;
  /** The answer after the last tool call. */
  readonly final: string;
  /** Tool calls found. */
  readonly steps: number;
}

/** Split a stored answer at its last tool-call marker. No marker → null (the text is the answer as it is).
 *  Lines inside a ``` / ~~~ code fence are never markers (a code example stays whole). The folded part keeps its
 *  marker lines, so opening the steps shows every call in order. */
export function foldPersistedToolMarkers(text: string): FoldedTranscript | null {
  const lines = text.split('\n');
  let last = -1;
  let steps = 0;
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
    if (fence === null && MARKER.test(line.replace(/\r$/, ''))) { last = index; steps++; }
  });
  if (last < 0) return null;
  return { prior: lines.slice(0, last + 1).join('\n').trim(), final: lines.slice(last + 1).join('\n').trim(), steps };
}

/** Phase words for the one-line progress (a tool name is an implementation detail). Unknown tools read «Working». */
const PHASES: ReadonlyArray<readonly [RegExp, string]> = [
  [/bash|shell|exec|terminal|command/i, 'Running a command'],
  [/read|grep|glob|search|find|list|ls/i, 'Looking things up'],
  [/edit|write|patch|apply/i, 'Making changes'],
  [/web|fetch|browse|browser|navigate|screenshot/i, 'Browsing'],
  [/task|agent|delegate|mission|harness/i, 'Handing off work'],
];

export function phaseWords(toolName: string | undefined): string {
  if (!toolName) return 'Thinking';
  return PHASES.find(([pattern]) => pattern.test(toolName))?.[1] ?? 'Working';
}
