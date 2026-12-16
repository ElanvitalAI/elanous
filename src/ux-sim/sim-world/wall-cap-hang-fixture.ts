// SIM-RUNNER-WALL-CAP test fixture (kernel-wall-cap.test.ts only · no pack lists it): a scenario that never settles while the
// event loop stays busy — the 12-16 ATELIER-BYOK-KEYS-EDGES shape. Never register it in a real pack.
import type { SimWorldScenario } from './types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WALL-CAP-HANG',
  title: 'never settles (wall cap fixture)',
  async run() {
    const spin = (): void => { setTimeout(spin, 5); };
    spin();
    await new Promise<never>(() => {});
    return { ok: true };
  },
}];
