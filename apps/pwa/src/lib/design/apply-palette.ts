import { getDesignBoard, saveDesignBoard, type DesignBoard } from './design-boards-client';
import type { PaletteRoles as BoardPaletteRoles } from '../../../../../src/design/palette-roles';
import type { DaemonClient } from '../daemon-client';

export type PaletteRoles = Readonly<Record<'primary' | 'secondary' | 'accent' | 'surface' | 'text', string>>;
export const paletteKeys = ['primary', 'secondary', 'accent', 'surface', 'text'] as const;

/** Apply the editor palette using the same revision-checked save as the board screen. */
export async function applyPaletteToBoard(client: Pick<DaemonClient, 'fetchResponse'>, boardId: string, roles: PaletteRoles | BoardPaletteRoles, projectId: string | null): Promise<DesignBoard> {
  const values = Object.values(roles);
  if (!values.every(value => /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(value.trim()))) throw new Error('Use hex colors such as #fff or #ffffff.');
  const result = await getDesignBoard(client, boardId, projectId);
  if (!result.ok) throw new Error(result.reason);
  const tokens = '--bg' in roles
    ? Object.fromEntries(Object.entries(roles).map(([key, value]) => [key, value.trim()]))
    : (() => {
        const own = Object.fromEntries(paletteKeys.map(key => [`--${key}`, roles[key].trim()]));
        return { ...own, '--bg': own['--surface'], '--fg': own['--text'], '--border': own['--secondary'] };
      })();
  const saved = await saveDesignBoard(client, { ...result.board, themeTokens: { ...result.board.themeTokens, ...tokens }, updatedAt: new Date().toISOString() }, undefined, projectId);
  if (!saved.ok) throw new Error(saved.reason);
  return saved.board;
}
