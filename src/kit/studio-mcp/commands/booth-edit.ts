import { appPolicy, defineAppCommand } from '../app-bridge.js';

export const boothEdit = defineAppCommand({
  id: 'booth.edit',
  title: appPolicy.titles.edit,
  input: { type: 'object', required: ['steps'], properties: {
    steps: { type: 'array', minItems: 1, maxItems: appPolicy.edit_max_steps, items: { type: 'object', additionalProperties: true, properties: {
      type: { type: 'string', enum: ['size', 'light', 'view', 'move', 'turn', 'height', 'remove', 'text', 'clear', 'undo', 'redo'] },
      width_m: { type: 'number' }, depth_m: { type: 'number' }, height_m: { type: 'number' }, preset: { type: 'string' },
      view: { type: 'string', enum: ['corner', 'front', 'top'] }, prop: { type: 'string' }, wall: { type: 'string', enum: appPolicy.walls },
      x_m: { type: 'number' }, z_m: { type: 'number' }, degrees: { type: 'number' }, panel: { type: 'string', enum: appPolicy.panels },
      text: { type: 'string', maxLength: appPolicy.max_text_length }, steps: { type: 'number' },
    } } },
  } },
  output: { type: 'object' },
});
