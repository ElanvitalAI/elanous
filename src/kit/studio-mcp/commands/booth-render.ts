import boothPolicy from '../../../../graphs/policies/booth-studio.yaml';
import { appPolicy, defineAppCommand } from '../app-bridge.js';

export const boothRenderViews: readonly string[] = boothPolicy.export.views;

export const boothRender = defineAppCommand({
  id: 'booth.render',
  title: appPolicy.titles.render,
  input: {
    type: 'object',
    properties: {
      view: { type: 'string', enum: boothRenderViews },
    },
  },
  output: {
    type: 'object',
    required: ['png_path'],
    properties: {
      png_path: { type: 'string' },
    },
  },
});
