import { macAXScenario } from '../ops/rtcu-accessibility-api-mac-ax.js';
import { replayBrain } from '../desktop/rtcu-native-input-engine.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type Fields = Record<string, unknown>;
export type ResultFault = 'missing' | 'wrong-id' | 'duplicate' | 'missing-command';

// Faults sit on the real engine's protocol boundary. The first refusal remains
// visible so dropping the next result reproduces the review's stale-result hole.
export function faultyBrain(fault: ResultFault): ReturnType<typeof replayBrain> {
  const brain = replayBrain();
  const send = brain.link.send;
  brain.link.send = text => {
    const envelope = JSON.parse(text) as { type: string; data: { results?: Fields[] } };
    if (envelope.type === 'computer.command.results' && envelope.data.results?.[0]?.cmd_id === 'bad-3') {
      if (fault === 'missing') return;
      if (fault === 'wrong-id') envelope.data.results[0].cmd_id = 'bad-2';
      if (fault === 'duplicate') send(text);
      text = JSON.stringify(envelope);
    }
    send(text);
  };
  const play = brain.play;
  brain.play = (type, data, extra) => {
    if (fault === 'missing-command' && type === 'computer.commands' &&
        (data.cmds as Fields[])[0]?.cmd_id === 'bad-3') return;
    play(type, data, extra);
  };
  return brain;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-RED-WAVE-661',
  title: 'Mac AX refuses each command with a fresh correlated receipt across a session restart',
  async run(ctx) {
    const normal = await macAXScenario().run(ctx);
    if (!normal.ok) return normal;
    for (const fault of ['missing', 'wrong-id', 'duplicate', 'missing-command'] as const) {
      const result = await macAXScenario(() => faultyBrain(fault)).run(ctx);
      if (result.ok || result.reason !== 'admission' || !result.diff.startsWith('bad-3:')) {
        return simWorldFailure(`${fault}: expected bad-3 admission failure, got ${JSON.stringify(result)}`, 'mutation-survived');
      }
      ctx.recorder.event('mac-ax.mutation-rejected', { fault, command: 'bad-3' });
    }
    return { ok: true };
  },
}];
