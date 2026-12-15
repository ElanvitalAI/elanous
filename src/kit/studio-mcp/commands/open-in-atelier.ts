import { resolve } from 'node:path';
import { appPolicy, defineAppCommand } from '../app-bridge.js';

export const openInAtelier = defineAppCommand({
  id: 'open.in_atelier',
  title: appPolicy.titles.open,
  input: {
    type: 'object', required: ['path'],
    properties: { path: { type: 'string' } },
  },
  output: {
    type: 'object', required: ['opened', 'id'],
    properties: { opened: { enum: ['prop', 'picture'] }, id: { type: 'string' } },
  },
  resolvePaths: (cwd, args) => ({ path: resolve(cwd, args.path as string) }),
});
