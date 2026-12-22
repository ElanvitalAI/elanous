import { createVoiceTranscriptHandler } from '../../../voice/addressee.js';
import type { SimWorldScenario } from '../types.js';

// Synthetic final STT events enter the same handler used by the live PWA socket.
// Only playback, transport and dispatch are sinks; the addressee/branch logic is real.
// Process lifecycle edges (setsid, double-fork, sync-busy, reaper, Windows,
// inherited-fd): n/a — this route does not create processes or own descriptors.
const cases = {
  stop: [
    ['Elanous, stop speaking.', ['interrupt'], ['stop']],
    ['엘라누스, 멈춰', ['interrupt'], ['stop']],
  ],
  revise: [
    ['Elanous, change the title to Meeting notes', ['interrupt', 'submit:change the title to Meeting notes'], ['revise']],
    ['엘라누스, 제목 바꿔줘', ['interrupt', 'submit:제목 바꿔줘'], ['revise']],
  ],
  continue: [
    ['Elanous, continue.', [], ['continue']],
    ['엘라누스, 계속해줘', [], ['continue']],
    ['She said Elanous, stop speaking.', ['context'], ['continue']],
    ['Elanous, stop. Open the browser', ['context'], ['continue']],
    ['stop', ['ask'], ['continue']],
    ['엘라누스, “멈춰”라고 했어', ['context'], ['continue']],
  ],
} satisfies Record<string, [string, string[], string[]][]>;

function scene(branch: keyof typeof cases): SimWorldScenario {
  return {
    id: `RTCU-BARGE-IN-${branch.toUpperCase()}`,
    title: `Speaking interruption: ${branch}`,
    async run(ctx) {
      for (const [text, expectedEffects, expectedDecisions] of cases[branch]) {
        let speaking = true;
        const effects: string[] = [], decisions: string[] = [];
        const receive = createVoiceTranscriptHandler({
          submit: value => effects.push(`submit:${value}`),
          notify: () => effects.push('ask'),
          context: () => effects.push('context'),
          bargeIn: {
            speaking: () => speaking,
            interrupt: () => { effects.push('interrupt'); speaking = false; },
            observe: value => decisions.push(value),
          },
        });
        receive({ kind: 'partial', text });
        receive({ kind: 'assistant', text });
        if (effects.length || decisions.length || !speaking) return { ok: false, diff: 'Non-final speech interrupted playback' };
        receive({ kind: 'final', text });
        const actual = { effects, decisions, speaking };
        ctx.recorder.event('voice.barge-in.scene', { branch, ...actual });
        if (JSON.stringify(effects) !== JSON.stringify(expectedEffects)
          || JSON.stringify(decisions) !== JSON.stringify(expectedDecisions)
          || speaking !== (branch === 'continue')) {
          return { ok: false, diff: JSON.stringify({ text, expectedEffects, expectedDecisions, actual }) };
        }
        // The next ordinary command remains usable after stopping or revising.
        speaking = false;
        effects.length = 0;
        decisions.length = 0;
        receive({ kind: 'final', text: 'Elanous, open the notes' });
        if (effects.join('|') !== 'submit:open the notes' || decisions.length) {
          return { ok: false, diff: 'Idle command path did not recover' };
        }
      }
      return { ok: true };
    },
  };
}

const branches = [scene('stop'), scene('revise'), scene('continue')];
export const simWorldScenarios: readonly SimWorldScenario[] = [
  ...branches,
  {
    id: 'GOAL-RTCU-BARGE-IN-THREE-BRANCHES-PROOF',
    title: 'Stop, revise and continue through the live speech entry point',
    async run(ctx) {
      for (const branch of branches) {
        const result = await branch.run(ctx);
        if (!result.ok) return result;
      }
      return { ok: true };
    },
  },
];
