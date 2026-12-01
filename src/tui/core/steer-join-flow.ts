// TUI-STEER-ECHO-BELOW-LATEST-TOOL (대표 11-30 16:1x «스트리밍 중에 들어간 사용자 발화가 가장 최신 툴 콜링 하단으로 나와야
// 하는데 너무 위로 에코된다»).
// S: a person's line typed while a turn runs is saved as a user row where it joined (MIDTURN-STEER-ORDER-PERSIST) — the
//    store order is right: … tool, tool, ❯ steer, tool …
// C: the chat view hides saved tool rows and draws the RUNNING turn's tools and streamed text as one live flow BELOW the
//    transcript (NEXT-TUI-TOOL-LOG-NOT-PINNED), so the joined row sat in the transcript right under the turn's opening
//    line — above every tool row of the turn, also the ones that ran before it joined. At settle all tool rows were
//    anchored after the opening line, so the row then jumped below every tool, also the ones that ran after it.
// Q: where does the person's line show?
// A: at the join point of the flow — after the tool rows and streamed text that existed when the model took it, before
//    everything that came later. While the turn runs it is a line of the live flow (its saved row is hidden from the
//    transcript so it shows once); at settle the tool rows are split at the join so each part sits under its own row.
//    Before it joins it is only the waiting row above the input (the queue panel) — never in the transcript.

import type { SerializedMessage } from '../../session/index.js';

/** One person line that joined the running turn, and what the flow already showed at that moment. */
export interface SteerJoinMark {
  /** The person's words as shown (model-only heads already stripped). */
  readonly text: string;
  /** Ids of the tool rows on screen when the line joined — those rows sit above it. */
  readonly toolIds: readonly string[];
  /** Streamed preview length when the line joined — text before it sits above, text after it below. */
  readonly textAt: number;
}

/** One part of the turn flow; every part but the last is followed by its person line. */
export interface SteerFlowSegment<R> {
  readonly rows: readonly R[];
  readonly text: string;
  /** Where `text` starts in the whole preview (tool offsets are shifted by it). */
  readonly textStart: number;
  readonly steer?: string;
}

/** Split the turn's tool rows and streamed text at each join. Rows unknown to every mark belong to the last part. */
export function splitTurnAtSteers<R extends { readonly id: string }>(
  rows: readonly R[], text: string, marks: readonly SteerJoinMark[],
): SteerFlowSegment<R>[] {
  if (marks.length === 0) return [{ rows, text, textStart: 0 }];
  const owner = new Map<string, number>();
  marks.forEach((mark, index) => { for (const toolId of mark.toolIds) if (!owner.has(toolId)) owner.set(toolId, index); });
  const segments: SteerFlowSegment<R>[] = [];
  let cursor = 0;
  for (const [index, mark] of marks.entries()) {
    const end = Math.min(text.length, Math.max(cursor, mark.textAt));
    segments.push({ rows: rows.filter((row) => owner.get(row.id) === index), text: text.slice(cursor, end), textStart: cursor, steer: mark.text });
    cursor = end;
  }
  segments.push({ rows: rows.filter((row) => !owner.has(row.id)), text: text.slice(cursor), textStart: cursor });
  return segments;
}

/** The person's line inside the live flow: «❯ » head like the transcript row, continuation lines indented. */
export function steerFlowLines(text: string): string[] {
  return text.split('\n').map((part, index) => `${index === 0 ? '❯ ' : '  '}${part}`);
}

/**
 * The live turn flow with each joined person line at its join point. `renderPart` draws one part exactly as the flow
 * drew the whole turn before (rows, their text offsets inside the part, the part's text).
 */
export function steerJoinedFlowLines<R extends { readonly id: string }>(
  rows: readonly R[], offsets: ReadonlyMap<string, number>, text: string, marks: readonly SteerJoinMark[],
  renderPart: (rows: readonly R[], offsets: ReadonlyMap<string, number>, text: string) => string[],
  // PERSON-UTTERANCE-FOLD/COLOR — how the joined person line draws (the screen passes the banded, folded rows).
  personRows: (text: string) => string[] = steerFlowLines,
): string[] {
  if (marks.length === 0) return renderPart(rows, offsets, text);
  const lines: string[] = [];
  for (const segment of splitTurnAtSteers(rows, text, marks)) {
    const shifted = new Map<string, number>();
    for (const row of segment.rows) {
      const at = offsets.get(row.id);
      if (at !== undefined) shifted.set(row.id, Math.max(0, at - segment.textStart));
    }
    lines.push(...renderPart(segment.rows, shifted, segment.text));
    if (segment.steer !== undefined) lines.push(...personRows(segment.steer));
  }
  return lines;
}

/** The running turn's joined person rows (saved at or after `since`), in saved order — their indexes. */
export function liveJoinedSteerIndexes(messages: readonly SerializedMessage[], since: number): number[] {
  const indexes: number[] = [];
  messages.forEach((message, index) => {
    if (message.role === 'user' && message.steerJoined === true && Date.parse(message.ts) >= since) indexes.push(index);
  });
  return indexes;
}

/** While the turn runs its joined rows are drawn in the live flow, so the transcript keeps their index but not the row. */
export function hideLiveJoinedSteers(messages: readonly SerializedMessage[], since: number): readonly SerializedMessage[] {
  const hide = new Set(liveJoinedSteerIndexes(messages, since));
  if (hide.size === 0) return messages;
  return messages.map((message, index) => hide.has(index) ? { role: 'system', content: '', ts: message.ts } as SerializedMessage : message);
}

/**
 * A settled turn's tool rows by anchor: the rows before the first joined person row under the turn's own line, the rows
 * after each joined row under that row. A joined row count that does not match the marks keeps every row under the
 * turn's line (the old layout) — never a row lost or shown twice.
 */
export function settledToolParts<R extends { readonly id: string }>(
  rows: readonly R[], turnAnchor: number, joinedRowIndexes: readonly number[], marks: readonly SteerJoinMark[],
): { readonly anchor: number; readonly rows: readonly R[] }[] {
  const joined = joinedRowIndexes.filter((index) => index > turnAnchor);
  if (marks.length === 0 || joined.length !== marks.length) return [{ anchor: turnAnchor, rows }];
  return splitTurnAtSteers(rows, '', marks)
    .map((part, index) => ({ anchor: index === 0 ? turnAnchor : joined[index - 1]!, rows: part.rows }))
    .filter((part, index) => index === 0 || part.rows.length > 0);
}
