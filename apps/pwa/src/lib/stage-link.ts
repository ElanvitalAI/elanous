// DESKTOP-ELAN-STAGE ⇄ Work (대표 12-04 06:37) — the stage in the chat and the Work board are one view of the same run.
// Three things travel between them, never the run itself (each side reads the organ's own long-poll):
//   live      the stage bloomed for this organ        → Work opens on it (desktop: the right panel's Work tab opens)
//   focus     an Elan was pointed at (tile or card)   → the other side highlights that Elan's tile / cards
//   artifact  the stage's shelf fly landed an artifact → Work's shelf highlights the same artifact (organ ⊕ ref)
//   dissolved the organ dissolved                   → Work's Artifacts shelf is emphasised once (desktop: the side panel's
//             Work tab marks «Artifacts ready» until the person opens it · DESKTOP-SIDE-PANEL-WORK)
// Channels, no bridge and no Node in either page:
//   browser   the stage embeds Work in an iframe (?embed=stage): window.postMessage both ways, same origin only
//   desktop   both pages are separate views: a console line `elanous-stage-link <json>` (right-panel.ts reads it) and the
//             desktop hands the other side a `elanous:stage-link` CustomEvent.
// Pure helpers here (tests read them directly); the hook is useStageLink. Product text is English.

import { parse } from 'yaml';
import stagePack from '../../../../graphs/policies/elan-stage.yaml';

export type StageLink =
  | { readonly kind: 'live'; readonly organ: string }
  | { readonly kind: 'focus'; readonly organ: string; readonly elan: string; readonly node: string | null; readonly from: 'stage' | 'work' }
  | { readonly kind: 'artifact'; readonly organ: string; readonly ref: string }
  | { readonly kind: 'dissolved'; readonly organ: string };

export const STAGE_LINK_LINE = 'elanous-stage-link ';
export const STAGE_LINK_EVENT = 'elanous:stage-link';
/** The key a postMessage payload carries the link under (other messages on the window are not ours). */
export const STAGE_LINK_KEY = 'elanousStageLink';

const word = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

/** A link from anywhere (a message payload, a CustomEvent detail, a parsed line) — null unless it is a whole one. */
export function parseStageLink(value: unknown): StageLink | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (!word(v.organ)) return null;
  if (v.kind === 'live') return { kind: 'live', organ: v.organ };
  if (v.kind === 'focus' && word(v.elan) && (v.from === 'stage' || v.from === 'work')) {
    return { kind: 'focus', organ: v.organ, elan: v.elan, node: word(v.node) ? v.node : null, from: v.from };
  }
  if (v.kind === 'artifact' && word(v.ref)) return { kind: 'artifact', organ: v.organ, ref: v.ref };
  if (v.kind === 'dissolved') return { kind: 'dissolved', organ: v.organ };
  return null;
}

export function stageLinkLine(link: StageLink): string {
  return `${STAGE_LINK_LINE}${JSON.stringify(link)}`;
}

/** A console line of either page → the link it carries; null when the line is not one. */
export function parseStageLinkLine(line: string): StageLink | null {
  if (!line.startsWith(STAGE_LINK_LINE)) return null;
  try { return parseStageLink(JSON.parse(line.slice(STAGE_LINK_LINE.length))); } catch { return null; }
}

/** True when the page's query carries every pair of the stage's embed query (`?embed=stage`). */
export function isStageEmbed(search: string, query: Readonly<Record<string, string>>): boolean {
  const params = new URLSearchParams(search);
  const pairs = Object.entries(query);
  return pairs.length > 0 && pairs.every(([key, value]) => params.get(key) === value);
}

/** The Work page the stage embeds beside its tiles for one organ. */
export function stageWorkUrl(organ: string, query: Readonly<Record<string, string>>): string {
  const params = new URLSearchParams({ organ, ...query });
  return `/app/work/?${params.toString()}`;
}

/** The cards of one Elan on the board (the card's owner is the Elan the tile is). */
export function cardsOfElan<C extends { readonly id: string; readonly owner: { readonly id: string } }>(cards: readonly C[], elan: string | null): string[] {
  return elan ? cards.filter((c) => c.owner.id === elan).map((c) => c.id) : [];
}

type LinkWindow = Pick<Window, 'postMessage' | 'addEventListener' | 'removeEventListener'> & { parent?: unknown; location?: { origin: string } };

/**
 * Send a link: to an embedded Work frame (`to`), to the page that embeds this one (iframe), and — inside the desktop
 * app — as the console line the desktop relays to the other view.
 */
export function postStageLink(link: StageLink, opts: { to?: { postMessage(message: unknown, targetOrigin: string): void } | null; desktop: boolean; win?: LinkWindow | null }): void {
  const win = opts.win ?? (typeof window === 'undefined' ? null : (window as unknown as LinkWindow));
  const origin = win?.location?.origin ?? '*';
  const payload = { [STAGE_LINK_KEY]: link };
  try { opts.to?.postMessage(payload, origin); } catch { /* the frame is gone: the next link finds the new one */ }
  const parent = win?.parent as { postMessage?(message: unknown, targetOrigin: string): void } | undefined;
  if (win && parent && parent !== (win as unknown) && typeof parent.postMessage === 'function') {
    try { parent.postMessage(payload, origin); } catch { /* not embedded after all */ }
  }
  if (opts.desktop) console.log(stageLinkLine(link));
}

/** Listen for links from either channel (same-origin messages · the desktop's CustomEvent). Returns the unsubscribe. */
export function onStageLink(handler: (link: StageLink) => void, win: LinkWindow | null = typeof window === 'undefined' ? null : (window as unknown as LinkWindow)): () => void {
  if (!win) return () => {};
  const onMessage = (e: Event) => {
    const m = e as MessageEvent;
    if (win.location && m.origin && m.origin !== win.location.origin) return;
    const link = parseStageLink((m.data as Record<string, unknown> | null)?.[STAGE_LINK_KEY]);
    if (link) handler(link);
  };
  const onEvent = (e: Event) => {
    const link = parseStageLink((e as CustomEvent).detail);
    if (link) handler(link);
  };
  win.addEventListener('message', onMessage);
  win.addEventListener(STAGE_LINK_EVENT, onEvent);
  return () => { win.removeEventListener('message', onMessage); win.removeEventListener(STAGE_LINK_EVENT, onEvent); };
}

/** The shelf card that holds an artifact the stage named (organ ⊕ ref) — its head or any earlier version of its chain. */
export function shelfIdOfRef<A extends { readonly id: string; readonly ref: string; readonly organ: string | null; readonly chain: readonly { readonly ref: string }[] }>(
  shelf: readonly A[], organ: string, ref: string | null,
): string | null {
  if (!ref) return null;
  const hit = shelf.find((a) => a.organ === organ && (a.ref === ref || a.chain.some((c) => c.ref === ref)));
  return hit?.id ?? null;
}

/** The stage's embed query (`link.embedQuery` of graphs/policies/elan-stage.yaml; webpack hands YAML as text, bun test as an object). */
export function parseStageEmbedQuery(raw: unknown): Readonly<Record<string, string>> {
  const doc = (typeof raw === 'string' ? parse(raw) : raw) as { link?: { embedQuery?: unknown } } | null;
  const query = doc?.link?.embedQuery;
  if (!query || typeof query !== 'object' || Array.isArray(query)) throw new Error('elan-stage: link.embedQuery must be a map');
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(query as Record<string, unknown>)) {
    if (typeof value !== 'string' || !value) throw new Error(`elan-stage: link.embedQuery.${key} must be a non-empty string`);
    out[key] = value;
  }
  if (Object.keys(out).length === 0) throw new Error('elan-stage: link.embedQuery must not be empty');
  return out;
}

let cachedEmbed: Readonly<Record<string, string>> | null = null;
export function stageEmbedQuery(): Readonly<Record<string, string>> {
  cachedEmbed ??= parseStageEmbedQuery(stagePack);
  return cachedEmbed;
}
