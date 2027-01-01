// DESKTOP-ELAN-STAGE — the page side of the chat's Elan stage: the daemon reads (stage policy · organs list long-poll · organ
// event long-poll), which organ belongs to the open chat, the keyboard, the tile words, and the «Effects» preference.
// Pure helpers only (the component is components/chat/ElanStage.tsx). Product text is English.

import type { StagePolicy, StageState, StageTile, TileStatus } from '../../../../src/work-canvas/elan-stage';
import { WORK_WAIT_MS, type OrganSummary, type WorkFetcher } from './work-canvas';

const organPath = (organ: string) => `/v1/organs/${encodeURIComponent(organ)}`;

export const stageApi = {
  policy: (c: WorkFetcher) => c.fetchJson<{ policy: StagePolicy }>('/v1/work/stage-policy'),
  /** The organs list; with `after` it waits (≤ the daemon's long-poll bound) for any append past that version. */
  organs: (c: WorkFetcher, after: number | null, signal?: AbortSignal) =>
    c.fetchJson<{ organs: OrganSummary[]; version: number }>(after === null ? '/v1/organs' : `/v1/organs?after=${after}&waitMs=${WORK_WAIT_MS}`, signal ? { signal } : undefined),
  /** organ-event@1 lines past `after`; waits for the next append when there are none. */
  events: (c: WorkFetcher, organ: string, after: number, signal?: AbortSignal) =>
    c.fetchJson<{ organ: string; gen: number; events: Record<string, unknown>[]; done: boolean; lastSeq: number }>(
      `${organPath(organ)}/events?after=${after}&waitMs=${WORK_WAIT_MS}`, signal ? { signal } : undefined),
};

/** The runs one chat started (`open` = they still go on in the service), with the numbers of the one line. */
export interface ChatTeams { organs: OrganSummary[]; version: number; open: string[]; line: { showAfterMs: number; quietAfterMs: number }; stopSentences: string[] }
export const teamApi = {
  of: (c: WorkFetcher, chat: string, after: number | null, signal?: AbortSignal) =>
    c.fetchJson<ChatTeams>(`/v1/organs?chat=${encodeURIComponent(chat)}${after === null ? '' : `&after=${after}&waitMs=${WORK_WAIT_MS}`}`, signal ? { signal } : undefined),
  /** The lines past `after`, without waiting. */
  lines: (c: WorkFetcher, organ: string, after: number, signal?: AbortSignal) =>
    c.fetchJson<{ events: Record<string, unknown>[]; lastSeq: number }>(`${organPath(organ)}/events?after=${after}`, signal ? { signal } : undefined),
  stop: (c: WorkFetcher, organ: string) => c.fetchJson<{ ended: string[]; left: string[] }>(`${organPath(organ)}/stop`, { method: 'POST' }),
};

/** Pure: the newest run of one owner (a chat for its line) that has not dissolved. */
export function organForChat(organs: readonly OrganSummary[], project: string | null | undefined): OrganSummary | null {
  if (!project) return null;
  return organs.filter((o) => o.project === project && !o.dissolved).sort((a, b) => ((a.lastAt ?? '') < (b.lastAt ?? '') ? 1 : -1))[0] ?? null;
}

/**
 * CUSTOMER-A-REHEARSAL-1208 D5 — the run the one line of a chat follows: the newest live one of the
 * chat, but never one OLDER than the organ already shown. An earlier run whose runner died (nexus restart, owner never
 * answered) stays «live» in the store; without this rule the stage kept tailing it while the new run worked, and fell back
 * to it once the new run dissolved. `shown` = the organ on stage now (live or just dissolved) · null = nothing yet.
 */
export function stageOrganToFollow(organs: readonly OrganSummary[], project: string | null | undefined, shown: { organ: string; lastAt: string | null } | null): OrganSummary | null {
  const next = organForChat(organs, project);
  if (!next || !shown || next.organ === shown.organ) return next;
  const shownStart = organs.find((o) => o.organ === shown.organ)?.lastAt ?? shown.lastAt ?? '';
  // a different organ wins only when it moved after the shown one did (a newer run) — an older «live» one is the past
  return (next.lastAt ?? '') > shownStart ? next : null;
}

/**
 * DESKTOP-SIDE-PANEL-WORK — organ starts and ends seen on the organs list (the real organ-event@1 store), for the desktop's side
 * panel. `seen` = organ → dissolved on the last read (null = the first read: everything already there is the past, not a start).
 * started = an organ that appears not dissolved, or comes back from dissolved (a new gen) · dissolved = one seen live, now ended.
 * Why the list and not only the bloom: the stage blooms only for its own project's organ, and a chat with no project (the first
 * screen's «What do you want to do?» opens one) never bloomed at all — so the side panel never heard «live» (대표 12-06 18:0x).
 */
export function organMoves(seen: ReadonlyMap<string, boolean> | null, organs: readonly OrganSummary[]): { started: string[]; dissolved: string[]; seen: Map<string, boolean> } {
  const next = new Map<string, boolean>();
  const started: string[] = [];
  const dissolved: string[] = [];
  for (const o of organs) {
    next.set(o.organ, o.dissolved);
    if (!seen) continue;
    const was = seen.get(o.organ);
    if (!o.dissolved && (was === undefined || was === true)) started.push(o.organ);
    else if (o.dissolved && was === false) dissolved.push(o.organ);
  }
  return { started, dissolved, seen: next };
}

export type StageKey = { kind: 'focus'; index: number } | { kind: 'toggle' } | null;

/** Pure: ⌘1…⌘9 (Ctrl on Windows/Linux) focus a tile (1 = captain) · ⌘⇧T folds/unfolds the stage. */
export function stageKey(e: { key: string; code?: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }, focusKeys: number): StageKey {
  const mod = e.metaKey || e.ctrlKey;
  if (!mod || e.altKey) return null;
  if (e.shiftKey && (e.key === 'T' || e.key === 't' || e.code === 'KeyT')) return { kind: 'toggle' };
  if (e.shiftKey) return null;
  const n = Number(e.key);
  return Number.isInteger(n) && n >= 1 && n <= focusKeys ? { kind: 'focus', index: n - 1 } : null;
}

/** Pure: the status word and its dot class (DESKTOP-STATUS-VOCAB four words · running · need · ok · idle). */
export function tileStatusWord(status: TileStatus): { label: string; dot: 'running' | 'need' | 'ok' | 'idle' } {
  switch (status) {
    case 'running': return { label: 'Working', dot: 'running' };
    case 'needs-you': return { label: 'Needs you', dot: 'need' };
    case 'rework': return { label: 'Rework', dot: 'need' };
    case 'failed': return { label: 'Failed', dot: 'need' };
    case 'stopped': return { label: 'Stopped', dot: 'idle' };
    case 'done': return { label: 'Done', dot: 'ok' };
    case 'down': return { label: 'Down', dot: 'idle' };
    case 'joining': return { label: 'Joining', dot: 'idle' };
    default: return { label: 'Idle', dot: 'idle' };
  }
}

/** Pure: the node-kind badge word. */
export function nodeKindWord(tile: Pick<StageTile, 'nodeKind' | 'nodeKindDerived'>): string | null {
  if (!tile.nodeKind) return null;
  const word = tile.nodeKind === 'llm' ? 'LLM' : `${tile.nodeKind.charAt(0).toUpperCase()}${tile.nodeKind.slice(1)}`;
  return tile.nodeKindDerived ? `${word}*` : word;
}

/** Pure: elapsed of a tile's node — the organ's own clock (a replay keeps the run's times) plus wall time since the last line. */
export function tileElapsed(tile: StageTile, state: Pick<StageState, 'clock'>, wallSinceLastLineMs: number): number | null {
  if (!tile.since || !state.clock) return null;
  const base = Date.parse(tile.until ?? state.clock) - Date.parse(tile.since);
  if (!Number.isFinite(base) || base < 0) return null;
  return tile.status === 'running' || tile.status === 'needs-you' ? base + Math.max(0, wallSinceLastLineMs) : base;
}

// ---- «Effects» preference (Settings · a user preference, not a mode) ----
export const STAGE_EFFECTS_KEY = 'elanous.stage.effects';
export const STAGE_EFFECTS_EVENT = 'elanous:stage-effects';

export function readStageEffects(): boolean {
  try { return typeof localStorage === 'undefined' || localStorage.getItem(STAGE_EFFECTS_KEY) !== 'off'; } catch { return true; }
}
export function writeStageEffects(on: boolean): void {
  try { localStorage.setItem(STAGE_EFFECTS_KEY, on ? 'on' : 'off'); } catch { /* private mode: the toggle still applies to this page */ }
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(STAGE_EFFECTS_EVENT, { detail: on }));
}
/** Motion is drawn only when the person wants effects AND the OS does not ask for reduced motion. */
export function stageMotion(effectsOn: boolean, prefersReducedMotion: boolean): boolean {
  return effectsOn && !prefersReducedMotion;
}
