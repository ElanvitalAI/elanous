import { expect, test } from 'bun:test';
import sharp from 'sharp';
import { handleDesignBoards } from '../nexus/api/design-boards.js';

const path = '/v1/design/boards';
const draft = JSON.stringify({ Colour: 'Red is prominent.', 'Format and layout': 'Square source; layout unknown.', Typography: 'Not measured.', Imagery: 'Not measured.', 'Do and avoid': 'Do not copy logos or people.' });
async function call(works: unknown, ask: (system: string, user: string) => Promise<string>) {
  return handleDesignBoards(new Request(`http://sim${path}`, { method: 'POST', body: JSON.stringify({ action: 'draft-style-guide', works }) }), path, { ask });
}

test('unreadable images are named but excluded from the draft source', async () => {
  const image = (await sharp({ create: { width: 1, height: 1, channels: 3, background: '#ff0000' } }).png().toBuffer()).toString('base64');
  let source = '';
  const res = await call([{ name: 'good', imageBase64: image }, { name: 'bad', imageBase64: 'AAAA' }], async (_system, user) => { source = user; return draft; });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ ok: true, status: 'draft', guide: '## Colour\nRed is prominent.\n\n## Format and layout\nSquare source; layout unknown.\n\n## Typography\nNot measured.\n\n## Imagery\nNot measured.\n\n## Do and avoid\nDo not copy logos or people.\n\nUnreadable works (not used as sources): bad', sources: ['good'], unreadable: ['bad'] });
  expect(source).toBe('[{"name":"good","width":1,"height":1,"colours":["#FF0000"]}]');
});

test('invalid inputs, unreadable-only images and failed or empty brain answers are not success', async () => {
  const image = (await sharp({ create: { width: 1, height: 1, channels: 3, background: '#ffffff' } }).png().toBuffer()).toString('base64');
  const works = [{ name: 'good', imageBase64: image }];
  expect((await call([], async () => 'unexpected')).status).toBe(400);
  expect((await call([{ name: 'bad', imageBase64: 'AAAA' }], async () => 'unexpected')).status).toBe(422);
  for (const answer of ['', 'unknown', 'done', 'passed', '{}', '{broken', JSON.stringify({ Colour: 'Red' })]) expect((await call(works, async () => answer)).status).toBe(422);
  expect((await call(works, async () => { throw new Error('timeout'); })).status).toBe(422);
});
