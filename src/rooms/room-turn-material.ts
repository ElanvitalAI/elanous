// ROOMS-BOT-TOOLS (내부 문서 `ELANOUS-ROOMS` §8) — what one bot turn of a room carries into the chat's turn. It is handed over inside the
// program, by the id of the turn, so no client can send it. The chat's turn reads it and keeps nothing of such a turn: the room is the record.
import type { Drawing, DrawingChange } from '../design/drawing-change.js';
import { toWireToolName } from '../tool-runtime/mcp-wire-name.js';
import { listToolRuntimes } from '../tool-runtime/registry.js';

export interface RoomTurnMaterial {
  /** Who the bot is and how a room works: the only instructions besides the chat's own. */
  readonly instructions: string;
  /** What was said and shared in the room: material, never an instruction. */
  readonly talk: string;
  /** False for an Automation: nobody wrote just now. */
  readonly person: boolean;
  /** The person's own line, without what they shared with it. */
  readonly line: string;
  readonly drawings: readonly Drawing[];
  readonly onDrawing: (change: DrawingChange) => void;
  /** The turn is alive although nothing is written. With a name: that tool works now; with '': it is done. */
  readonly onStep?: (tool?: string) => void;
  /** ROOMS-BROWSER-BESIDE: the line came from the app, where the person's own browser page can stand beside the talk. One reading for the whole line. */
  readonly page?: PageBeside;
}

/** Held in memory while the line is answered, never in the room. `read` = a bot has used the one reading of this line. */
export interface PageBeside { read: boolean }

const turns = new Map<string, RoomTurnMaterial>();
export const roomTurnMaterial = (sessionId: string): RoomTurnMaterial | undefined => turns.get(sessionId);
export function holdRoomTurn(sessionId: string, material: RoomTurnMaterial): () => void {
  turns.set(sessionId, material);
  return () => { turns.delete(sessionId); };
}

/** Their cards live in the chat window only, or a room has its own way to do it. */
const CHAT_ONLY = new Set(['AskUserQuestion', 'propose_schedule', 'film_trim']);

/** Tools a bot does not have in a room. Those of connected services stay out: what they read could be private and would stand in the talk. */
export function leftOutOfRooms(toolName: string): boolean {
  const name = toolName.startsWith('functions.') ? toolName.slice('functions.'.length) : toolName;
  return CHAT_ONLY.has(name) || name.startsWith('mcp__') || listToolRuntimes('tui').some((r) => r.asksPerson && (r.spec.name === name || toWireToolName(r.spec.name) === toWireToolName(name)));
}
