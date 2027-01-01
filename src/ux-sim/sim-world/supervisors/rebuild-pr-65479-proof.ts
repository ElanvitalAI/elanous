import { simWorldScenarios as phoneScenes } from '../desktop/winmac-seen-and-stopped-on-the-phone-rest-open.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Reuse the landed ACP scene: it exercises the real server and screen entry service.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-65479-PROOF',
  title: 'A paired phone watches and stops an attached screen session',
  async run(ctx) {
    const scene = phoneScenes.find(row => row.id === 'WINMAC-SEEN-AND-STOPPED-ON-THE-PHONE-REST-OPEN');
    if (!scene) return simWorldFailure('Missing landed phone screen scene');
    return scene.run(ctx);
  },
}];
