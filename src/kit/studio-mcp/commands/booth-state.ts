import { appPolicy, defineAppCommand } from '../app-bridge.js';

export const boothState = defineAppCommand({
  id: 'booth.state', title: appPolicy.titles.state,
  input: { type: 'object', properties: {} }, output: { type: 'object' },
});
