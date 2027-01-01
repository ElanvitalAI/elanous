// Reuse the delivered booking journey; this scene does not exercise address admission limits.
import { simWorldScenarios as bookingScenes } from './work-part-booking.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PAGE-TAKES-BOOKINGS-PART-REST-E3',
  title: 'The delivered booking journey, without an admission limit measurement',
  async run(ctx) {
    const booking = bookingScenes.find((scene) => scene.id === 'WORK-PART-BOOKING');
    if (!booking) return simWorldFailure('The delivered booking scene is missing');
    const result = await booking.run(ctx);
    if (!result.ok) return result;
    ctx.recorder.event('booking.scope', { addressAdmissionLimiting: 'not measured' });
    return { ok: true };
  },
}];
