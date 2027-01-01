// What was typed on the Design home, on its way to the drawing board: the board draws it once, in front of the person. It is not in the
// address, so opening the page again draws nothing a second time.
import type { DaemonClient } from '@/lib/daemon-client';
import { createDesignBoard, designStudioHref } from './design-boards-client';

const key = (board: string): string => `design.first-wish:${board}`;
type Kept = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const kept = (): Kept | null => { try { return typeof sessionStorage === 'undefined' ? null : sessionStorage; } catch { return null; } };

export function keepFirstWish(board: string, text: string, store: Kept | null = kept()): void { try { store?.setItem(key(board), text); } catch { /* the board opens empty */ } }
export function takeFirstWish(board: string, store: Kept | null = kept()): string {
  try { const text = store?.getItem(key(board)) ?? ''; store?.removeItem(key(board)); return text; } catch { return ''; }
}

/** «Start» on the Design home: an empty document, and its board draws the wish. */
export async function startDrawing(client: DaemonClient, title: string, wish: string, store: Kept | null = kept()): Promise<{ readonly ok: true; readonly id: string; readonly title: string; readonly href: string } | Extract<Awaited<ReturnType<typeof createDesignBoard>>, { ok: false }>> {
  const made = await createDesignBoard(client, { title, steps: [], frames: [] });
  if (!made.ok) return made;
  keepFirstWish(made.board.id, wish.trim(), store);
  return { ok: true, id: made.board.id, title: made.board.title, href: designStudioHref(made.board.id) };
}
