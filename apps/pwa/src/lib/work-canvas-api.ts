import type { ArtifactView } from './work-canvas-artifacts';
import type { WorkBoard } from './work-canvas-board';

export interface OrganSummary { organ: string; title: string | null; project: string | null; gen: number; lastSeq: number; lastAt: string | null; dissolved: boolean }

export interface WorkFetcher { fetchJson<T>(path: string, init?: RequestInit): Promise<T> }

/** Long-poll window per request — the daemon caps it (graphs/policies/work-canvas.yaml store.waitMaxMs). */
export const WORK_WAIT_MS = 25_000; // 출처: graphs/policies/work-canvas.yaml store.waitMaxMs

const organPath = (organ: string) => `/v1/organs/${encodeURIComponent(organ)}`;
export const workApi = {
  organs: (c: WorkFetcher) => c.fetchJson<{ organs: OrganSummary[] }>('/v1/organs'),
  board: (c: WorkFetcher, organ: string) => c.fetchJson<{ board: WorkBoard }>(`${organPath(organ)}/board`),
  /** Resolves when the organ has lines past `after` (or the wait ends): the caller then re-reads the board. */
  waitEvents: (c: WorkFetcher, organ: string, after: number, signal?: AbortSignal) =>
    c.fetchJson<{ organ: string; gen: number; events: { seq: number }[]; done: boolean; lastSeq: number }>(`${organPath(organ)}/events?after=${after}&waitMs=${WORK_WAIT_MS}`, signal ? { signal } : undefined),
  events: (c: WorkFetcher, organ: string) => c.fetchJson<{ events: Record<string, unknown>[] }>(`${organPath(organ)}/events?after=0`),
  artifacts: (c: WorkFetcher, q: { organ?: string; project?: string }) => {
    const p = new URLSearchParams();
    if (q.organ) p.set('organ', q.organ);
    if (q.project) p.set('project', q.project);
    return c.fetchJson<{ artifacts: ArtifactView[] }>(`/v1/artifacts${p.size ? `?${p}` : ''}`);
  },
};
