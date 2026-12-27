// Reuse the delivered booking journey; this scene does not exercise address admission limits.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { simWorldScenarios as bookingScenes } from './work-part-booking.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PAGE-TAKES-BOOKINGS-PART-REST-E3',
  title: 'The delivered booking journey, without an admission limit measurement',
  async run(ctx) {
    // Pin the journey and all its checks, so its scope cannot silently expand.
    const source = readFileSync(new URL('./work-part-booking.ts', import.meta.url), 'utf8');
    const digest = createHash('sha256').update(source).digest('hex');
    if (digest !== 'b2d9d7ec30f57ff9b3857fe42ec9ff6fb66d6f0c95626594c12b81aee28edf8e') {
      return simWorldFailure(`Booking journey changed: ${digest}`);
    }
    const booking = bookingScenes.find((scene) => scene.id === 'WORK-PART-BOOKING');
    if (!booking) return simWorldFailure('The delivered booking scene is missing');
    const result = await booking.run(ctx);
    if (!result.ok) return result;
    ctx.recorder.event('booking.scope', { addressAdmissionLimiting: 'not measured' });
    return { ok: true };
  },
}];
