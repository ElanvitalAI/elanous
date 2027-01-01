// ROOMS-ONE-PERSON-AND-BOTS (내부 문서 `ELANOUS-ROOMS` §8) — what the server and the page read the same way: which lines
// make the talk of a room, and what a line of the server says. Pure; no imports, so the page can use it as it is.

export interface TalkLine {
  readonly id: string;
  readonly fromKind: 'human' | 'agent' | 'server';
  readonly thread?: string;
  readonly replyTo?: string;
}

/** A line of the main talk: not in a thread, or an agent's or the server's direct answer to a line of the main talk. */
export function inMainTalk(m: Pick<TalkLine, 'thread' | 'replyTo' | 'fromKind'>): boolean {
  return !m.thread || (m.fromKind !== 'human' && m.replyTo === m.thread);
}

/** ROOMS-BOT-TOOLS — a card with this mark is a bot's question before it does something. Its line names the tool and nothing else. */
export const TOOL_ASK = 'tool-ask:';
/** The id of a bot's turn with tools: the room is its record, so nothing else of it is kept. */
export const ROOM_TURN = 'room-turn-';
export const isRoomTurn = (sessionId: string | null | undefined): boolean => !!sessionId?.startsWith(ROOM_TURN);
export const askLine = (tool: string): string => `asks: ${tool}`;
export const askedTool = (body: string): string => body.replace(/^asks: /, '');
export const isToolAsk = (m: { readonly card?: { readonly decisionRef?: string } }): boolean => !!m.card?.decisionRef?.startsWith(TOOL_ASK);

export type ServerLine =
  | { readonly kind: 'invited' | 'removed'; readonly who: string; readonly agent: string }
  | { readonly kind: 'topic'; readonly who: string; readonly topic: string }
  | { readonly kind: 'chose'; readonly who: string; readonly choice: string }
  | { readonly kind: 'failed'; readonly agent: string; readonly why: string }
  | { readonly kind: 'stopped'; readonly agents: readonly string[] }
  | { readonly kind: 'automation'; readonly agent: string; readonly title: string; readonly text: string }
  | { readonly kind: 'paused' };

/** The line that opens a run of an Automation in a room: who does it, its first line, and the work itself. */
export const automationLine = (agent: string, text: string): string => `automation: ${agent}\n${text}`;

/** The server writes its lines in one fixed English form (also the ones stored long ago). Read here so a page can say them in the
 *  person's language with the bots' names; a line that is not one of these is shown as it is. */
export function serverLine(body: string): ServerLine | undefined {
  let m = /^(.+) (invited|removed) ([a-z]+:[A-Za-z0-9_.-]+)$/.exec(body);
  if (m) return { kind: m[2] as 'invited' | 'removed', who: m[1]!, agent: m[3]! };
  m = /^(.+) set the topic: ([\s\S]+)$/.exec(body);
  if (m) return { kind: 'topic', who: m[1]!, topic: m[2]! };
  m = /^(.+) cleared the topic$/.exec(body);
  if (m) return { kind: 'topic', who: m[1]!, topic: '' };
  m = /^(.+) chose «(.+)»(?: \([^)]*\))?$/.exec(body);
  if (m) return { kind: 'chose', who: m[1]!, choice: m[2]! };
  m = /^([a-z]+:[A-Za-z0-9_.-]+) did not answer: ([\s\S]*)$/.exec(body) ?? /^([a-z]+:[A-Za-z0-9_.-]+) reply refused ([\s\S]*)$/.exec(body);
  if (m) return { kind: 'failed', agent: m[1]!, why: m[2]! };
  m = /^stopped: ([a-z]+:[A-Za-z0-9_.-]+(?:, [a-z]+:[A-Za-z0-9_.-]+)*)$/.exec(body);
  if (m) return { kind: 'stopped', agents: m[1]!.split(', ') };
  m = /^automation: ([a-z]+:[A-Za-z0-9_.-]+)\n([\s\S]+)$/.exec(body);
  if (m) return { kind: 'automation', agent: m[1]!, title: m[2]!.split('\n\n')[0]!, text: m[2]! };
  if (/^paused: /.test(body)) return { kind: 'paused' };
  return undefined;
}
