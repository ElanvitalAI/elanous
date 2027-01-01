// CAUSE-ELSEWHERE-E75E1A9520 — the existing host scene keeps greetings visible while the TV is busy.
// Reuse the host scene's real device-door and TV-page path so this cell cannot drift from its evidence.
import { simWorldScenarios as hostScene } from './host-welcomes-on-all-screens.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-E75E1A9520',
  title: 'Host screens keep busy greetings visible',
  async run(ctx) {
    return hostScene[0]!.run(ctx);
  },
}];
