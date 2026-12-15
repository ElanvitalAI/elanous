import { appPolicy, defineAppCommand } from '../app-bridge.js';

const dimensions = {
  width_m: { type: 'number' }, depth_m: { type: 'number' }, height_m: { type: 'number' },
} as const;

export const boothPlace = defineAppCommand({
  id: 'booth.place',
  title: appPolicy.titles.place,
  input: {
    type: 'object', required: ['asset'],
    properties: {
      asset: { type: 'string' },
      wall: { type: 'string', enum: appPolicy.walls },
      height_m: { type: 'number' },
      booth: { type: 'object', properties: dimensions, required: Object.keys(dimensions) },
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
