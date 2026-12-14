import { organEvents, elanEvents, organEventSay } from '../../../kit/elan-organ/events.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-ORGAN-SAY-LINES',
  title: 'Organ events narrate their work and refusals',
  async run(ctx) {
    const spec = { id: 'scene', title: 'Scene', goal: 'Show the work', members: [] } as never;
    const context = { spec, gen: 1, at: 'scene', seq0: 0, slotRole: () => 'design' };
    const moves = ['convene', 'open-channel', 'elect', 'split', 'stage', 'run', 'reap', 'bind', 'dissolve'].map(kind =>
      ({ kind, by: 'captain', slot: 'design', units: ['work'], why: 'work in progress', shadow: false })) as never;
    const lines = [...organEvents(moves, context), ...elanEvents([
      { kind: 'ended', slot: 'design', elan: 'worker', role: 'design', units: ['work'], verdict: 'failed', reason: 'no response' },
      { kind: 'refused', slot: 'design', role: 'design', by: 'door', why: 'permission denied' },
    ], context), organEventSay({ v: 1, seq: 1, at: 'scene', organ: 'scene', gen: 1, type: 'human.timeout', say: 'No answer\nreceived.' })];
    ctx.recorder.event('organ.narration', { lines });
    if (lines.some(line => !line.say?.trim() || /[\r\n]/u.test(line.say))) return { ok: false, diff: 'missing or multiline narration' };
    if (!lines.some(line => line.say?.includes('permission denied')) || !lines.some(line => line.say?.includes('no response'))) return { ok: false, diff: 'refusal reason missing' };
    return { ok: true };
  },
}];
