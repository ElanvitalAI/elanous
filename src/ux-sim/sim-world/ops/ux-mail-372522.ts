// The salvaged device-frames implementation already landed on main in #45672.
// Exercise its real UI and persistence contract on the moved base.
import { simWorldScenarios as deviceFrames } from './design-device-frames-ui.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'UX-MAIL-372522',
  title: 'Device frames implementation on the current base',
  async run(ctx) {
    return deviceFrames[0]!.run(ctx);
  },
}];
