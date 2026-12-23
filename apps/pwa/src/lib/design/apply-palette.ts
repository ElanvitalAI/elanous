import { getDesignBoard, saveDesignBoard } from './design-boards-client';
import type { DaemonClient } from '../daemon-client';

export type PaletteRoles = Readonly<Record<'primary' | 'secondary' | 'accent' | 'surface' | 'text', string>>;
export const paletteKeys = ['primary', 'secondary', 'accent', 'surface', 'text'] as const;

/** Apply the editor palette using the same revision-checked save as the board screen. */
export async function applyPaletteToBoard(client: Pick<DaemonClient, 'fetchResponse'>, boardId: string, roles: PaletteRoles, projectId: string | null): Promise<void> {
  if (!paletteKeys.every(key => /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(roles[key].trim()))) throw new Error('Use hex colors such as #fff or #ffffff.');
  const result = await getDesignBoard(client, boardId, projectId);
  if (!result.ok) throw new Error(result.reason);
  const own = Object.fromEntries(paletteKeys.map(key => [`--${key}`, roles[key].trim()]));
  // Boards draw with the names of src/design/palette-roles.ts; without them the palette would be saved and change nothing.
  const tokens = { ...own, '--bg': own['--surface'], '--fg': own['--text'], '--border': own['--secondary'] };
  const saved = await saveDesignBoard(client, { ...result.board, themeTokens: { ...result.board.themeTokens, ...tokens }, updatedAt: new Date().toISOString() }, undefined, projectId);
  if (!saved.ok) throw new Error(saved.reason);
}
