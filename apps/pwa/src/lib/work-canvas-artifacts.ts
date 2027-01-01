// Artifact shelf shapes mirror src/work-canvas/artifacts-ledger.ts.

export type PreviewKind = 'image' | 'video' | 'audio' | 'pdf' | 'html' | 'text';
export interface ArtifactView {
  id: string; ref: string; organ: string | null; project: string | null; node: string | null; dept: string | null; owner: string | null; color: string | null;
  kind: string; icon: string; title: string; sub: string | null; ext: string | null; preview: PreviewKind | null; url: string | null; thumb: string | null;
  hasFile: boolean; path?: string | null; at: string; firstAt: string; version: number; chain: { id: string; ref: string; version: number; title: string; at: string }[]; showcase: boolean;
}

/** The bytes of one artifact (same origin as the page — the daemon serves both). */
export const artifactFileUrl = (id: string): string => `/v1/artifacts/${encodeURIComponent(id)}/file`;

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

/** A sheet often ships an html rendering as its thumb (the demo workbook does): the panel previews that instead. */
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
