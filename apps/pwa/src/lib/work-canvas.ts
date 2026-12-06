// DESKTOP-WORK-CANVAS — the Work view's data: the daemon's /v1/organs · /v1/artifacts calls and the pure helpers the page
// draws with (no React here; tests read it directly). The shapes mirror src/work-canvas/work-board.ts and
// src/work-canvas/artifacts-ledger.ts — the daemon folds, the page only draws. Product text is English.

export type ColumnId = 'todo' | 'doing' | 'review' | 'needs' | 'done';
export type CardStatus = 'waiting' | 'running' | 'needs-you' | 'failed' | 'verifying' | 'done';
export type NodeKind = 'llm' | 'code' | 'decision' | 'verify' | 'human' | 'unit' | 'autopsy';
export type PreviewKind = 'image' | 'video' | 'audio' | 'pdf' | 'html' | 'text';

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
  dissolved: boolean; startedAt: string | null; lastAt: string | null; lastSeq: number;
}
export interface OrganSummary { organ: string; title: string | null; project: string | null; gen: number; lastSeq: number; lastAt: string | null; dissolved: boolean }
export interface ArtifactView {
  id: string; ref: string; organ: string | null; project: string | null; node: string | null; dept: string | null; owner: string | null; color: string | null;
  kind: string; icon: string; title: string; sub: string | null; ext: string | null; preview: PreviewKind | null; url: string | null; thumb: string | null;
  hasFile: boolean; path?: string | null; at: string; firstAt: string; version: number; chain: { id: string; ref: string; version: number; title: string; at: string }[]; showcase: boolean;
}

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

/** The bytes of one artifact (same origin as the page — the daemon serves both). */
export const artifactFileUrl = (id: string): string => `/v1/artifacts/${encodeURIComponent(id)}/file`;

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

/** Shelf filters: All plus every kind present, in first-seen order. */
export function shelfKinds(list: readonly ArtifactView[]): string[] {
  const kinds: string[] = [];
  for (const a of list) if (!kinds.includes(a.kind)) kinds.push(a.kind);
  return kinds;
}

/** The artifact a board card produced last (its ref id → the shelf item, which may be a later version). */
export function artifactForRef(list: readonly ArtifactView[], organ: string | null, ref: string): ArtifactView | null {
  return list.find((a) => a.organ === organ && a.ref === ref) ?? null;
}

/** The thumbnail to draw: an image thumb (or the image itself) served by the daemon, else null (an icon is drawn). */
export function thumbUrl(a: ArtifactView, list: readonly ArtifactView[]): string | null {
  if (a.preview === 'image' && a.hasFile) return artifactFileUrl(a.id);
  if (a.thumb && /\.(png|jpe?g|gif|webp|avif|svg)$/i.test(a.thumb)) {
    const owner = list.find((x) => x.organ === a.organ && x.ref === a.thumb && x.hasFile);
    if (owner) return artifactFileUrl(owner.id);
  }
  return null;
}

/** A sheet often ships an html rendering as its thumb (the KD workbook does): the panel previews that instead. */
export function previewTarget(a: ArtifactView, list: readonly ArtifactView[]): { kind: PreviewKind; url: string } | null {
  if (a.preview && a.hasFile) return { kind: a.preview, url: artifactFileUrl(a.id) };
  if (a.url && a.preview) return { kind: a.preview, url: a.url };
  if (a.thumb && /\.html?$/i.test(a.thumb)) {
    const html = list.find((x) => x.organ === a.organ && x.ref === a.thumb && x.hasFile);
    if (html) return { kind: 'html', url: artifactFileUrl(html.id) };
  }
  const image = thumbUrl(a, list);
  return image ? { kind: 'image', url: image } : null;
}

/** What «Attach to chat» puts in the composer: one line the chat's agent can act on (title · kind · where it is). */
export function attachLine(a: ArtifactView, origin: string): string {
  const where = a.url ?? `${origin}${artifactFileUrl(a.id)}`;
  return `[artifact] ${a.title}${a.version > 1 ? ` (v${a.version})` : ''} · ${a.kind} · ${a.owner ?? 'unknown'} — ${where}`;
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

/** organ-event lines for the canvas (organ-view.js): artifact urls/thumbs point at the daemon's files. */
export function canvasEvents(events: readonly Record<string, unknown>[], list: readonly ArtifactView[], base: string): Record<string, unknown>[] {
  const byRef = new Map<string, string>();
  for (const a of list) {
    if (a.hasFile) byRef.set(a.ref, `${base}${artifactFileUrl(a.id)}`);
    // An older version keeps its own file (v1 of a revised image).
    for (const c of a.chain) if (!byRef.has(c.ref)) byRef.set(c.ref, `${base}${artifactFileUrl(c.id)}`);
  }
  return events.map((e) => {
    const art = e.artifact;
    if (!art || typeof art !== 'object') return e;
    const ref = art as { id?: string; url?: string; thumb?: string };
    const url = ref.url && byRef.get(ref.url);
    const thumb = ref.thumb && byRef.get(ref.thumb);
    return { ...e, artifact: { ...ref, ...(url ? { url } : {}), ...(thumb ? { thumb } : {}) } };
  });
}
