import { expect, test } from 'bun:test';
import sharp from 'sharp';
import { handleDesignBoards } from './design-boards.js';

const path = '/v1/design/boards';
async function post(body: object, screen?: any) {
  const response = await handleDesignBoards(new Request(`http://sim${path}`, { method: 'POST', body: JSON.stringify(body) }), path, screen ? { screen } : {});
  return { status: response.status, body: await response.json() as any };
}
test('extracts and maps page measurements, and rejects a failed browser read', async () => {
  const counts = ['#FF0000', '#00FF00', '#0000FF', '#FFFFFF', '#000000'].map(hex => ({ hex, area: 1 }));
  const result = await post({ action: 'extract-palette', source: 'page' }, async () => ({ ok: true, value: JSON.stringify(counts) }));
  expect(result.status).toBe(200);
  expect(result.body.palette.map((row: any) => row.hex)).toEqual(['#000000', '#0000FF', '#00FF00', '#FF0000', '#FFFFFF']);
  expect(result.body.system.provenance.length).toBeGreaterThan(0);
  const failed = await post({ action: 'extract-palette', source: 'page' }, async () => ({ ok: false }));
  expect(failed.status).toBe(422);
});
test('decodes an image and refuses a one-colour page', async () => {
  const pixels = Buffer.from([255,0,0, 0,255,0, 0,0,255, 255,255,255, 0,0,0]);
  const image = await sharp(pixels, { raw: { width: 5, height: 1, channels: 3 } }).png().toBuffer();
  const result = await post({ action: 'extract-palette', source: 'image', imageBase64: image.toString('base64') });
  expect(result.status).toBe(200);
  expect(result.body.palette).toHaveLength(5);
  const one = await post({ action: 'extract-palette', source: 'page' }, async () => ({ ok: true, value: '[{"hex":"#FFFFFF","area":1}]' }));
  expect(one.status).toBe(422);
  expect(one.body.reason).toBe('Not enough distinct colours to map roles.');
});
