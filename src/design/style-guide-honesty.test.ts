import { expect, test } from 'bun:test';
import sharp from 'sharp';
import { styleGuideFromWorks } from './style-guide-from-works.js';

test('unmeasured fonts and imagery are not asserted even when the brain invents them', async () => {
  const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#ffffff' } }).png().toBuffer();
  const result = await styleGuideFromWorks([{ name: 'work.png', imageBase64: png.toString('base64') }], async () => JSON.stringify({ Colour: 'White', 'Format and layout': 'Square', Typography: 'Uses Helvetica', Imagery: 'Shows a cat', 'Do and avoid': 'Do not copy logos.' }));
  expect(result.guide).toContain('## Typography\nNot measured.');
  expect(result.guide).toContain('## Imagery\nNot measured.');
  expect(result.guide).not.toContain('Helvetica');
  expect(result.guide).not.toContain('cat');
  expect(result.status).toBe('draft');
});
