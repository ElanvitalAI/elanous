import { recognizeSteeringWords } from '../../../rtcu/multi-os/steer-words.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINMAC-STEER-WORDS-STOP',
  title: 'Bounded steering words recognize stops',
  async run(ctx) {
    const cases = [
      ['stop', { kind: 'stop', target: 'both' }],
      ['멈춰', { kind: 'stop', target: 'both' }],
      ['stop both', { kind: 'stop', target: 'both' }],
      ['둘 다 멈춰', { kind: 'stop', target: 'both' }],
      ['Stop the Windows side, go on with the Mac', { kind: 'stop', target: 'windows' }],
      ['stop mac', { kind: 'stop', target: 'mac' }],
      ['윈도우 쪽은 멈춰, 맥은 계속해', { kind: 'stop', target: 'windows' }],
      ['맥은 멈춰', { kind: 'stop', target: 'mac' }],
      ['stop windows and mac', { kind: 'clarify' }],
      ['윈도우 멈춰 맥 멈춰', { kind: 'clarify' }],
      ['tell me about Windows', { kind: 'unrelated' }],
      ['', { kind: 'unrelated' }],
    ] as const;
    for (const [text, expected] of cases) {
      const observed = recognizeSteeringWords(text);
      ctx.recorder.event('recognition', { text, observed });
      if (JSON.stringify(observed) !== JSON.stringify(expected)) return simWorldFailure(`${text}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    }
    return { ok: true };
  },
}];
