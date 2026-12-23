import { expect, test } from 'bun:test';
import { applyPaletteToBoard } from './apply-palette';

test('applies saved short and whitespace-padded hex colors through the board save', async () => {
  let saved: any;
  const client = { fetchResponse: async (_path: string, init?: RequestInit) => {
    if (init?.method === 'PUT') { saved = JSON.parse(String(init.body)); return Response.json({ ok: true, board: saved }); }
    return Response.json({ ok: true, board: { id: 'b', revision: 'r', themeTokens: { '--keep': 'yes' } } });
  } };
  await applyPaletteToBoard(client, 'b', { primary: ' #abc ', secondary: '#123456', accent: '#abc', surface: '#fff', text: '#000' }, 'p');
  expect(saved.revision).toBe('r');
  expect(saved.themeTokens).toEqual({ '--keep': 'yes', '--primary': '#abc', '--secondary': '#123456', '--accent': '#abc', '--surface': '#fff', '--text': '#000', '--bg': '#fff', '--fg': '#000', '--border': '#123456' });
});
