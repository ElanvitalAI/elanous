// Board shapes mirror the daemon fold in src/work-canvas/work-board.ts.

export type ColumnId = 'todo' | 'doing' | 'review' | 'needs' | 'done';
export type CardStatus = 'waiting' | 'running' | 'needs-you' | 'failed' | 'verifying' | 'done';
export type NodeKind = 'llm' | 'code' | 'decision' | 'verify' | 'human' | 'unit' | 'autopsy';

export interface BoardOwner { kind: 'elan' | 'human' | 'agent'; id: string; name: string; dept: string | null; deptLabel: string | null; color: string }
/** DESKTOP-HITL-CARD — the open decision a Needs you card stands for (src/work-canvas/work-board.ts BoardDecision). */
export interface BoardDecision { id: string; options: { key: string; label: string }[]; default: string | null; dueAt: string | null; tier: string | null }
export interface BoardCard {
  /** The unit id — or its decision id while it waits on one. */
  id: string; node: string; decision: BoardDecision | null; label: string; dept: string | null; owner: BoardOwner; kind: NodeKind; kindDerived: boolean; status: CardStatus; column: ColumnId;
  startedAt: string | null; endedAt: string | null; elapsedMs: number | null; note: string | null; ask: string | null; deps: string[];
  inputs: { from: string; text: string; artifact: string | null }[]; artifacts: string[]; log: { seq: number; at: string; type: string; text: string }[]; lastSeq: number;
}
export interface WorkBoard {
  organ: string; gen: number; title: string; goal: string | null; project: string | null; captain: string | null;
  depts: Record<string, { label: string; color: string; elan: string | null }>;
  columns: { id: ColumnId; label: string; cards: BoardCard[]; total: number }[];
  progress: { done: number; total: number };
  checks: { id: string; label: string; ok: boolean | null; detail: string | null }[];
  dissolved: boolean; /** absent on an older service = finished */ end?: 'finished' | 'failed' | 'needs-you' | null; startedAt: string | null; lastAt: string | null; lastSeq: number;
}

export const KIND_LABEL: Record<NodeKind, string> = { llm: 'LLM', code: 'Code', decision: 'Decision', verify: 'Verify', human: 'Human', unit: 'Unit', autopsy: 'Autopsy' };

/** The four status words of the swarm demo: running · needs you · done · waiting (theme tokens --status-*). */
export function statusWord(status: CardStatus): 'running' | 'need' | 'ok' | 'idle' {
  if (status === 'running' || status === 'verifying') return 'running';
  if (status === 'needs-you' || status === 'failed') return 'need';
  if (status === 'done') return 'ok';
  return 'idle';
}

export function elapsedLabel(ms: number | null): string {
  if (ms === null) return '';
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

/** Keyboard: j/k (or ↓/↑) move within a column, h/l (or ←/→) across columns. Returns the next [column, row]. */
export function moveFocus(counts: readonly number[], at: readonly [number, number], key: string): [number, number] {
  let [c, r] = at;
  const clampRow = (col: number, row: number) => Math.max(0, Math.min(row, Math.max(0, (counts[col] ?? 0) - 1)));
  if (key === 'j' || key === 'ArrowDown') r += 1;
  else if (key === 'k' || key === 'ArrowUp') r -= 1;
  else if (key === 'l' || key === 'ArrowRight') { for (let n = c + 1; n < counts.length; n++) if ((counts[n] ?? 0) > 0) { c = n; break; } }
  else if (key === 'h' || key === 'ArrowLeft') { for (let n = c - 1; n >= 0; n--) if ((counts[n] ?? 0) > 0) { c = n; break; } }
  return [c, clampRow(c, r)];
}

/** The state word of a run (keys of screen-words.ts) and its dot. A run that made nothing is never «Finished». */
export function runEndWord(live: boolean, board: Pick<WorkBoard, 'dissolved' | 'end'> | null | undefined): { word: string; dot: 'running' | 'ok' | 'need' | 'idle' } {
  if (live) return { word: 'Live', dot: 'running' };
  if (!board?.dissolved) return { word: 'Paused', dot: 'idle' };
  return board.end === 'failed' ? { word: 'Not finished', dot: 'need' } : board.end === 'needs-you' ? { word: 'Waiting for your answer', dot: 'need' } : { word: 'Finished', dot: 'ok' };
}
