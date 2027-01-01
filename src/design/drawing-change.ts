import type { SharedThing } from '../share/shared-thing.js';

/** ROOMS-BOT-TOOLS — what a chat or a room keeps of one change of a drawing: enough to show it and to take it back. Pure: the page reads it too. */
export interface DrawingChange {
  readonly board: string;
  readonly title: string;
  readonly project?: string;
  /** The first picture that changed. */
  readonly frame?: string;
  /** The document as this change left it: it is taken back only while it is still that. */
  readonly revision: string;
  /** Somebody else changed the same thing meanwhile: this change stands in a document of its own. */
  readonly kept?: { readonly id: string; readonly title: string };
  /** It was not there before: nothing to take back. */
  readonly made?: true;
}

export interface Drawing { readonly id: string; readonly title: string; readonly project?: string }

/** The drawings among shared things: a design document of this app, by the address its card opens. */
export function sharedDrawings(things: readonly SharedThing[]): Drawing[] {
  return things.flatMap((thing) => {
    const [path, query = ''] = (thing.href ?? '').split('?'), asked = new URLSearchParams(query), id = asked.get('board'), project = asked.get('project');
    return thing.kind === 'design' && path === '/design/studio' && id ? [{ id, title: thing.title, ...(project ? { project } : {}) }] : [];
  });
}

export const plain = (text: string): string => text.normalize('NFC').toLocaleLowerCase().replace(/\s+/gu, ' ').trim();
export const once = (list: readonly Drawing[]): Drawing[] => [...new Map(list.map((d) => [d.id, d])).values()];

/** Which drawings a sentence can mean: the ones it names, else the ones shared in the talk. One = clear. */
export function drawingsMeant(line: string, shared: readonly Drawing[], own: readonly Drawing[]): Drawing[] {
  const said = plain(line), all = once([...own, ...shared]);
  const named = all.filter((d) => plain(d.title).length > 1 && said.includes(plain(d.title)));
  // «Poster 2» also holds the words of «Poster»: the longer name is the one that was said.
  const exact = named.filter((d) => !named.some((o) => plain(o.title) !== plain(d.title) && plain(o.title).includes(plain(d.title))));
  return exact.length ? exact : once(shared);
}

const text = (value: unknown, max: number): string | undefined => (typeof value === 'string' && value && value.length <= max ? value : undefined);

export function readDrawingChange(raw: unknown): DrawingChange | null {
  if (!raw || typeof raw !== 'object') return null;
  const from = raw as Record<string, unknown>, board = text(from.board, 128), title = text(from.title, 400), revision = text(from.revision, 64);
  if (!board || !title || !revision) return null;
  const project = text(from.project, 128), frame = text(from.frame, 128), kept = from.kept as Record<string, unknown> | undefined, id = text(kept?.id, 128), copy = text(kept?.title, 400);
  return { board, title, revision, ...(project ? { project } : {}), ...(frame ? { frame } : {}), ...(id && copy ? { kept: { id, title: copy } } : {}), ...(from.made === true ? { made: true } : {}) };
}

/** The tool result, however the brain's transport wrapped it (object, JSON text, MCP content list). */
export function drawingChangeFromOutput(toolName: string, raw: unknown, depth = 0): DrawingChange | null {
  if (!/(^|[._])design_change$/.test(toolName) || depth > 5 || raw == null) return null;
  if (typeof raw === 'string') { try { return drawingChangeFromOutput(toolName, JSON.parse(raw), depth + 1); } catch { return null; } }
  if (typeof raw !== 'object') return null;
  const own = Array.isArray(raw) ? null : readDrawingChange((raw as Record<string, unknown>).drawing);
  if (own) return own;
  for (const item of Object.values(raw)) { const found = drawingChangeFromOutput(toolName, item, depth + 1); if (found) return found; }
  return null;
}
