'use client';

// DESKTOP-COPILOT-VIEW — where the copilot page reads a run and where it sends a goal or an answer. The daemon door is
// src/nexus/api/copilot-route.ts (on top of the conductor · `eln copilot run`); the events are the conductor's schema v1
// (src/copilot/event-schema.ts) — the page folds them with src/copilot/copilot-view.ts, it keeps no schema of its own.
// A Needs-you answer goes through the decision door every surface uses (POST /v1/decisions/<card>/decide).
import { ASK_CARD } from '../../../../src/copilot/ask-here';
import type { DaemonClient } from './daemon-client';

export const COPILOT_RUNS_PATH = '/v1/copilot/runs';
export const COPILOT_PRACTICE_PATH = '/v1/copilot/practice';

export type SourceAnswer<T> = { readonly kind: 'ok'; readonly value: T } | { readonly kind: 'unavailable' } | { readonly kind: 'error'; readonly message: string };

export interface CopilotRunRow {
  readonly run: string; readonly goal: string | null; readonly workdir: string | null; readonly project?: string | null; readonly startedAt: string | null;
  readonly verdict: 'done' | 'needs-you' | 'failed' | null; readonly active: boolean; readonly error: string | null;
}
/** One Practice track (graphs/policies/copilot-practice.yaml · demo-PRACTICE-SIMPLE-TRACKS). */
export interface CopilotPracticeRow {
  readonly id: string; readonly track: string; readonly label: string; readonly minutes: number; readonly goal: string;
  readonly deliverable: string; readonly seed: readonly string[]; readonly checks: number;
}
export interface CopilotEventsAnswer { readonly events: unknown[]; readonly active: boolean; readonly error: string | null }

export interface CopilotSource {
  runs(): Promise<SourceAnswer<CopilotRunRow[]>>;
  /** Events with seq > after (the page follows a run by seq). */
  events(run: string, after: number): Promise<SourceAnswer<CopilotEventsAnswer>>;
  start(goal: string, dir: string): Promise<SourceAnswer<{ run: string }>>;
  /** The Practice tracks; `unavailable` on a daemon without them. */
  practice(): Promise<SourceAnswer<CopilotPracticeRow[]>>;
  /** Seeds a track's files into the folder (never overwrites) and runs it with its own checks. */
  startPractice(id: string, dir: string): Promise<SourceAnswer<{ run: string }>>;
  answer(card: string, note: string): Promise<SourceAnswer<null>>;
  notNow(card: string): Promise<SourceAnswer<null>>;
  cancel(run: string): Promise<SourceAnswer<null>>;
  /** The preview copy of an `artifact-landed` event: text, or an object URL for images. */
  preview(run: string, seq: number, mime: string): Promise<SourceAnswer<{ text: string } | { url: string }>>;
}

/** A 404 / 501 on the runs list = this daemon has no copilot door yet (an older Elanous). */
export function isUnavailable(message: string): boolean {
  return /\b(404|501)\b|not.?found|not implemented/i.test(message.trim());
}

async function answer<T>(run: () => Promise<T>, listCall = false): Promise<SourceAnswer<T>> {
  try { return { kind: 'ok', value: await run() }; } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return listCall && isUnavailable(message) ? { kind: 'unavailable' } : { kind: 'error', message };
  }
}

function named(body: unknown): { run: string } {
  const run = (body as { run?: unknown } | null)?.run;
  if (typeof run !== 'string') throw new Error('the daemon did not name the run');
  return { run };
}

/** A question the run asks in the chat (no decision ledger on this computer) → its own door; null = a decision card. */
function askedHere(card: string): string | null {
  const run = ASK_CARD.exec(card)?.[1];
  return run ? `${COPILOT_RUNS_PATH}/${encodeURIComponent(run)}/answer` : null;
}

export function liveCopilotSource(client: Pick<DaemonClient, 'fetchJson' | 'fetchResponse'>): CopilotSource {
  const post = (path: string, body: unknown) => client.fetchJson(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const enc = encodeURIComponent;
  return {
    runs: () => answer(async () => ((await client.fetchJson<{ runs?: CopilotRunRow[] }>(COPILOT_RUNS_PATH)).runs ?? []), true),
    events: (run, after) => answer(async () => {
      const body = await client.fetchJson<Partial<CopilotEventsAnswer>>(`${COPILOT_RUNS_PATH}/${enc(run)}/events?after=${after}`);
      return { events: Array.isArray(body.events) ? body.events : [], active: body.active === true, error: typeof body.error === 'string' ? body.error : null };
    }),
    start: (goal, dir) => answer(async () => named(await post(COPILOT_RUNS_PATH, { goal, dir }))),
    practice: () => answer(async () => ((await client.fetchJson<{ tracks?: CopilotPracticeRow[] }>(COPILOT_PRACTICE_PATH)).tracks ?? []), true),
    startPractice: (id, dir) => answer(async () => named(await post(COPILOT_RUNS_PATH, { practice: id, dir }))),
    answer: (card, note) => answer(async () => { if (askedHere(card)) await post(askedHere(card)!, { card, note }); else await post(`/v1/decisions/${enc(card)}/decide`, { choice: 'a', note }); return null; }),
    notNow: (card) => answer(async () => { if (askedHere(card)) await post(askedHere(card)!, { card, later: true }); else await post(`/v1/decisions/${enc(card)}/decide`, { choice: 'b' }); return null; }),
    cancel: (run) => answer(async () => { await post(`${COPILOT_RUNS_PATH}/${enc(run)}/cancel`, {}); return null; }),
    preview: (run, seq, mime) => answer(async () => {
      const res = await client.fetchResponse(`${COPILOT_RUNS_PATH}/${enc(run)}/preview?seq=${seq}`);
      if (!res.ok) throw new Error(String(res.status));
      if (/^image\//.test(mime)) return { url: URL.createObjectURL(await res.blob()) };
      return { text: await res.text() };
    }),
  };
}

/** The folder a goal last worked in (the goal box offers it again). */
export const COPILOT_FOLDER_KEY = 'elanous.copilot.folder';
export function readCopilotFolder(): string {
  try { return typeof localStorage === 'undefined' ? '' : localStorage.getItem(COPILOT_FOLDER_KEY) ?? ''; } catch { return ''; }
}
export function writeCopilotFolder(dir: string): void {
  try { if (typeof localStorage !== 'undefined') localStorage.setItem(COPILOT_FOLDER_KEY, dir); } catch { /* private mode */ }
}
