// A-STOP-HOLDS-UNTIL-THE-PERSON-ACTS — after the person's stop every hand of this computer waits until the person acts: a message
// of the owner that was written after the stop, or a press on «Continue» in our own window. Both live in files beside the stop, so
// a restart changes nothing. What cannot be read counts as stopped.
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import policy from '../../graphs/policies/computer-use.yaml';

/** The turn a call belongs to, as the service knows it. Never read from a tool argument. */
export interface HandTurn {
  /** When the owner wrote the message of this turn; for a turn without one, when the turn began. */
  readonly begunAt: number;
  /** The turn answers a message of the owner in their own chat. */
  readonly said: boolean;
}
export const handTurn = new AsyncLocalStorage<HandTurn | undefined>();

export const handStopFile = (stateRoot: string): string => join(stateRoot, 'computer-use', 'hand-stop.json');
// Not in the stop file: any change of that one ends live runs (hand-stop.ts watchHandStop).
const goOnFile = (stateRoot: string): string => join(stateRoot, 'computer-use', 'hand-go-on.json');

type Row = Record<string, unknown>;
const read = (path: string): Row | null | 'unreadable' => {
  let text: string;
  try { text = readFileSync(path, 'utf8'); } catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : 'unreadable'; }
  try { const row: unknown = JSON.parse(text); return row && typeof row === 'object' && !Array.isArray(row) ? row as Row : 'unreadable'; } catch { return 'unreadable'; }
};
type Stop = { id: string; at: number };
/** A stop that an older Elanous wrote has no `holds`: it ended the runs of its time and holds nothing. */
function stopOf(stateRoot: string): Stop | null | 'unreadable' {
  const row = read(handStopFile(stateRoot));
  if (row === null || row === 'unreadable') return row;
  if (row.holds === undefined) return null;
  const at = Date.parse(String(row.at));
  return row.holds === true && typeof row.id === 'string' && row.id && Number.isFinite(at) ? { id: row.id, at } : 'unreadable';
}
/** `at`: when the person acted. A message whose time cannot be read lets nobody else go on. */
function goOnOf(stateRoot: string, stop: Stop): { by: 'continue' | 'message'; at: number } | null {
  const row = read(goOnFile(stateRoot));
  if (!row || row === 'unreadable' || row.stopId !== stop.id || (row.by !== 'continue' && row.by !== 'message')) return null;
  const at = Date.parse(String(row.at));
  return row.by === 'continue' || Number.isFinite(at) ? { by: row.by, at } : null;
}
function writeGoOn(stateRoot: string, stop: Stop, by: 'continue' | 'message', at: number): void {
  put(goOnFile(stateRoot), { stopId: stop.id, by, at: new Date(at).toISOString() });
}
/** Always a new file: a link that somebody made to the old one leads nowhere. */
function put(path: string, row: Row): void {
  const next = `${path}.${randomUUID()}`;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(next, JSON.stringify(row), { mode: 0o600 });
  renameSync(next, path);
}

/** Every stop of the person writes here. Any change of this file also ends the runs that live now. */
export function writeHandStop(stateRoot: string, via: string): void {
  put(handStopFile(stateRoot), { id: randomUUID(), at: new Date().toISOString(), via, holds: true });
}

export interface HandHold { readonly held: boolean; /** The stop this answer is about. */ readonly stop?: string }

/** May this call use a hand of this computer? A message of the owner frees its own turn and turns that begin after it. A turn that was
 *  running at the stop or began by itself before that message (a schedule), and a call whose turn nobody knows (an older service, a program of its own), wait for «Continue». */
export function handHold(stateRoot: string, turn: HandTurn | undefined = handTurn.getStore()): HandHold {
  const stop = stopOf(stateRoot);
  if (stop === null) return { held: false };
  if (stop === 'unreadable') return { held: true };
  const later = Boolean(turn && turn.begunAt > stop.at);
  if (turn?.said && later) personSaid(stateRoot, turn.begunAt);
  const act = goOnOf(stateRoot, stop);
  return { held: !(act?.by === 'continue' || (later && (turn!.said || (act !== null && turn!.begunAt > act.at)))), stop: stop.id };
}
/** Does our window offer «Continue»? Until the person has acted, and after that while a call that was refused still waits for it. */
export function handsWait(stateRoot: string, refusedStop?: string): boolean {
  const stop = stopOf(stateRoot);
  if (stop === null || stop === 'unreadable') return stop !== null;
  const act = goOnOf(stateRoot, stop);
  return act === null || (act.by === 'message' && refusedStop === stop.id);
}

/** The owner wrote a message at `at`, by the service's own clock. */
export function personSaid(stateRoot: string, at: number): void {
  const stop = stopOf(stateRoot);
  if (!stop || stop === 'unreadable' || at <= stop.at || goOnOf(stateRoot, stop)) return;
  try { writeGoOn(stateRoot, stop, 'message', at); } catch { /* this turn goes on by its own message; others wait for the next one */ }
}

/** The person pressed «Continue» in our own window. A stop that cannot be read is written anew first, so that it can end. */
export function personContinues(stateRoot: string): void {
  if (stopOf(stateRoot) === 'unreadable') writeHandStop(stateRoot, 'tray');
  const stop = stopOf(stateRoot);
  if (stop && stop !== 'unreadable') writeGoOn(stateRoot, stop, 'continue', Date.now());
}

/** When the owner wrote a message. `typed` is the page's word: when it was typed and when it was sent. It can only make the message
 *  older than its arrival (it waited in the page's queue), never newer. Without it the time is not known. */
export function saidAt(arrivedAt: number, typed: unknown): number | undefined {
  const { at, sent } = (typed && typeof typed === 'object' ? typed : {}) as Row;
  if (!Number.isSafeInteger(at) || !Number.isSafeInteger(sent) || (at as number) > (sent as number)) return undefined;
  return Math.min(arrivedAt, at as number, arrivedAt - ((sent as number) - (at as number)));
}

const BEGUN = 'x-elanous-turn-begun', SAID = 'x-elanous-turn-said';
/** The turn, for the app's own door. */
export function handTurnHeaders(turn: HandTurn | undefined = handTurn.getStore()): Record<string, string> {
  return turn ? { [BEGUN]: String(turn.begunAt), ...(turn.said ? { [SAID]: '1' } : {}) } : {};
}
/** Read by the app's door, behind its key. A service from before this sends nothing: its calls wait for «Continue». */
export function handTurnOf(headers: Readonly<Record<string, string | string[] | undefined>>): HandTurn | undefined {
  const begun = headers[BEGUN];
  return typeof begun === 'string' && /^\d{1,15}$/.test(begun) ? { begunAt: Math.min(Number(begun), Date.now()), said: headers[SAID] === '1' } : undefined;
}

/** What the assistant hears. */
export const HAND_HELD: string = (policy as { hand_hold: { refusal: string } }).hand_hold.refusal;
/** What a tool answers that would write the files of the stop. */
export const HAND_FILES_SHUT: string = (policy as { hand_hold: { files: string } }).hand_hold.files;
/** What the person reads on a screen card. */
export const HAND_HELD_CARD: string = (policy as { hand_hold: { card: string } }).hand_hold.card;
