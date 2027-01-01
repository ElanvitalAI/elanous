import { resolve } from 'node:path';
import { appPolicy, defineAppCommand } from '../app-bridge.js';

export const panelGenerate = defineAppCommand({
  id: 'panel.generate',
  title: appPolicy.titles.panel,
  input: {
    type: 'object', required: ['text'],
    properties: {
      panel: { type: 'string', enum: appPolicy.panels, description: appPolicy.panel_words },
      text: { type: 'string', maxLength: appPolicy.max_text_length },
      brand_kit: { type: 'string' },
      background: { type: 'string', enum: ['gradient'] },
      style_kit_use: { type: 'string', enum: ['newsletter', 'thumbnail'] },
    },
  },
  output: {
    type: 'object', required: ['panel_id', 'png_path'],
    properties: { panel_id: { type: 'string' }, on_the_wall: { type: 'boolean' }, png_path: { type: 'string' }, notes: { type: 'array', items: { type: 'string' } } },
  },
  resolvePaths: (cwd, args) => typeof args.brand_kit === 'string'
    ? { ...args, brand_kit: resolve(cwd, args.brand_kit) } : args,
});
