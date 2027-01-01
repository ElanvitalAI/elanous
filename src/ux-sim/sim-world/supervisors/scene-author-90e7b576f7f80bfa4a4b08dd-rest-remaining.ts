import { simWorldScenarios as proof } from './goal-fu-recovery-794fbdf32a17f4882ef8-6041-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCENE-AUTHOR-90E7B576F7F80BFA4A4B08DD-REST-REMAINING',
  title: 'Recovery proof measures capacity request, host recheck, and repair',
  async run(ctx) {
    const events: { kind: string; data: any }[] = [];
    const recorder = new Proxy(ctx.recorder, {
      get(target, property) {
        if (property === 'event') return (kind: string, data?: Readonly<Record<string, unknown>>) => {
          events.push({ kind, data });
          target.event(kind, data);
        };
        return Reflect.get(target, property, target);
      },
    });
    const scenario = proof.find((row) => row.id === 'GOAL-FU-RECOVERY-794FBDF32A17F4882EF8-6041-PROOF');
    if (!scenario) return simWorldFailure('recovery proof scenario is missing');
    const result = await scenario.run({ ...ctx, recorder });
    if (!result || result.ok !== true) return simWorldFailure(`recovery proof did not pass: ${JSON.stringify(result)}`);
    const first = events[0]?.data;
    const recheck = events[1]?.data;
    const repair = events[2]?.data;
    const why = 'cheap check running, room-0, avoided, spot draining, spot-gcp-12240239-136c5c70 busy (2 slots) (pregate:overloaded=3)';
    const actual = [events.map((event) => event.kind), first?.steps?.length, first?.steps?.[0]?.code, first?.steps?.[0]?.way, first?.steps?.[0]?.why,
      recheck?.settled?.undo?.length, recheck?.second?.steps?.length, recheck?.second?.steps?.[0]?.code, recheck?.second?.steps?.[0]?.way, recheck?.second?.steps?.[0]?.why,
      repair?.settledAgain?.undo?.length, repair?.third?.steps?.length, repair?.third?.steps?.[0]?.code, repair?.third?.steps?.[0]?.way];
    const expected = [['first', 'recheck', 'repair'], 1, 'no lane room', 'gate-room-request', why,
      1, 1, 'no lane room', 'closed-hosts-recheck', why, 1, 1, 'no lane room', 'repair'];
    ctx.recorder.event('proof-observed', { actual });
    if (JSON.stringify(actual) !== JSON.stringify(expected)) return simWorldFailure(`expected ${JSON.stringify(expected)}; observed ${JSON.stringify(actual)}`);
    return { ok: true };
  },
}];
