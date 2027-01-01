import { appPolicy, defineAppCommand } from '../app-bridge.js';
import shelf from '../../../../graphs/policies/booth-studio-shelf.yaml';
import forms from '../../../../graphs/policies/booth-studio-forms.yaml';

const dimensions = {
  width_m: { type: 'number' }, depth_m: { type: 'number' }, height_m: { type: 'number' }, form: { type: 'string', enum: Object.keys(forms.forms) },
} as const;

export const boothPlace = defineAppCommand({
  id: 'booth.place',
  title: appPolicy.titles.place,
  input: {
    type: 'object', required: ['asset'],
    properties: {
      asset: { type: 'string', description: `Furniture of Pavilion: ${shelf.items.map((item: { id: string }) => `shelf:${item.id}`).join(', ')}. Or the path of a GLB file, or the id of a thing in booth.state to move it.` },
      wall: { type: 'string', enum: appPolicy.walls },
      height_m: { type: 'number' },
      booth: { type: 'object', properties: dimensions, required: ['width_m', 'depth_m', 'height_m'] },
      x_m: { type: 'number' }, z_m: { type: 'number' }, degrees: { type: 'number' },
    },
  },
  output: {
    type: 'object', required: ['id', 'wall', 'size_m', 'position_m'],
    properties: {
      id: { type: 'string' }, wall: { enum: appPolicy.walls },
      size_m: { type: 'array', items: { type: 'number' } },
      position_m: { type: 'array', items: { type: 'number' } },
      notes: { type: 'array', items: { type: 'string' } },
    },
  },
});
