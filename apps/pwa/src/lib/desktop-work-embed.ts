// DESKTOP-WORK-RIGHT-TAB (대표 12-04) — the Work page inside the desktop app's right panel (Browser | Files | Work). The
// desktop loads <daemon>/app/work/?embed=desktop in a sandboxed view (apps/desktop/src/right-panel.ts) and the page talks
// back with two plain channels, no bridge:
//   console line  `elanous-work-badge <n>`                 the strip's Work tab shows «Work · n» (0 = no badge)
//   navigation    `elanous-work://reveal?path=<absolute>`  Reveal in Finder / Explorer
//   navigation    `elanous-work://open?path=<absolute>`    Open with the default app (programs and scripts: revealed instead)
// The embed query is graphs/policies/desktop-panels-layout.yaml `work.query` — the same file the desktop reads. Pure helpers
// here (tests read them directly); the hook and the buttons are DesktopArtifactActions.tsx. Product text is English.

import { parse } from 'yaml';
import panelsPack from '../../../../graphs/policies/desktop-panels-layout.yaml';

export type DesktopWorkAction = 'reveal' | 'open';

/** The query the desktop adds to the Work page (`work.query` of the pack; webpack hands YAML as text, bun test as an object). */
export function parseDesktopEmbedQuery(raw: unknown): Readonly<Record<string, string>> {
  const doc = (typeof raw === 'string' ? parse(raw) : raw) as { work?: { query?: unknown } } | null;
  const query = doc?.work?.query;
  if (!query || typeof query !== 'object' || Array.isArray(query)) throw new Error('desktop-panels-layout: work.query must be a map');
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(query as Record<string, unknown>)) {
    if (typeof value !== 'string' || !value) throw new Error(`desktop-panels-layout: work.query.${key} must be a non-empty string`);
    out[key] = value;
  }
  if (Object.keys(out).length === 0) throw new Error('desktop-panels-layout: work.query must not be empty');
  return out;
}

let cached: Readonly<Record<string, string>> | null = null;
export function desktopEmbedQuery(): Readonly<Record<string, string>> {
  cached ??= parseDesktopEmbedQuery(panelsPack);
  return cached;
}

/** True when the page's query carries every pair of the desktop's embed query (`?embed=desktop`). */
export function isDesktopEmbed(search: string, query: Readonly<Record<string, string>> = desktopEmbedQuery()): boolean {
  const params = new URLSearchParams(search);
  return Object.entries(query).every(([key, value]) => params.get(key) === value);
}

/** Loads another page of the app where this one stands. A pane of the desktop or of the phone app shows pages without the menus of the web, and
 *  says so in the address (`?embed=`): a full load without that mark brought the whole web app, with its own terminal, into the chat of the
 *  phone (CEO 12-29). An address of another site is left alone. */
export function samePane(url: string | URL, here: { readonly href?: string; readonly search?: string } = window.location): string {
  const mark = new URLSearchParams(here.search ?? '').get('embed');
  if (!mark) return String(url);
  try {
    const next = new URL(String(url), here.href);
    if (next.origin !== new URL(here.href ?? '').origin || !next.pathname.startsWith('/app/') || next.searchParams.has('embed')) return String(url);
    next.searchParams.set('embed', mark);
    return `${next.pathname}${next.search}${next.hash}`;
  } catch { return String(url); }
}

/** The reveal button's words: the file manager of the machine the desktop runs on. */
export function revealLabel(platform: string): string {
  const p = platform.toLowerCase();
  if (p.startsWith('mac') || p.includes('darwin')) return 'Reveal in Finder';
  if (p.startsWith('win')) return 'Reveal in Explorer';
  return 'Show in Folder';
}

/** The navigation the desktop catches (right-panel.ts will-navigate) for one artifact file. */
export function desktopWorkActionUrl(action: DesktopWorkAction, path: string): string {
  return `elanous-work://${action}?path=${encodeURIComponent(path)}`;
}

/** The console line the desktop reads for the Work tab's badge (the cards that need the person). */
export function workBadgeLine(count: number): string {
  return `elanous-work-badge ${Math.max(0, Math.floor(count))}`;
}
