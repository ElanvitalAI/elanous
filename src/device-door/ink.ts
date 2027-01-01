import type { MakeDoorRule } from './door-rules.js';
import { INK_INVALID, validInk } from '../exec-requests/guest-ink.js';

/** Until ink can be approved and published, never start work with its contents. */
export const ink: MakeDoorRule = () => ({
  acts: {
    ink: {
      needs: 'say',
      do(m) {
        if (!validInk(m.strokes)) return { why: 'ink', text: INK_INVALID };
        return { why: 'unavailable', text: 'Handwriting is not available yet.' };
      },
    },
  },
});
