// LAND-REPAIR-50119-1 — The scene proves an unprivileged sealed-lower edit uses the selected copy-on-write backend
// The scene drives the real selector with literal capability probes and records
// the independent expected choices for the sealed-lower boundary.
import { selectSealedLowerCowBackend } from '../../../worker/capsule-isolation.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'LAND-REPAIR-50119-COW-BACKEND',
    title: "The scene proves an unprivileged sealed-lower edit uses the selected copy-on-write backend",
    async run(ctx) {
      const observed = {
        fuse: selectSealedLowerCowBackend({ platform: 'linux', uid: 1000, available: ['overlay', 'fuse-overlayfs', 'reflink', 'copy'] }),
        fallback: selectSealedLowerCowBackend({ platform: 'linux', uid: 1000, available: ['overlay', 'copy'] }),
        privileged: selectSealedLowerCowBackend({ platform: 'linux', uid: 0, available: ['overlay', 'fuse-overlayfs', 'reflink', 'copy'] }),
      };
      const expected = { fuse: 'fuse-overlayfs', fallback: 'copy', privileged: 'overlay' };
      ctx.recorder.event('sealed-lower-cow-backend', { observed, expected });
      return JSON.stringify(observed) === JSON.stringify(expected)
        ? { ok: true }
        : { ok: false, reason: 'sealed-lower backend selection changed', diff: JSON.stringify({ expected, observed }) };
    },
  },
];
