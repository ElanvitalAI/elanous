import { createVoiceTranscriptHandler } from '../../../voice/addressee';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types';

// Synthetic socket events enter the exact final-transcript handler used by the
// PWA. No model, network, audio capture or process lifecycle is involved.
export function runWakeScene(kind: 'wake' | 'nonfinal' | 'closed'): SimWorldScenarioOutcome {
  const states: string[] = [], commands: string[] = [], notices: string[] = [];
  const make = () => createVoiceTranscriptHandler({
    submit: text => commands.push(text), notify: text => notices.push(text),
    onWakeState: state => states.push(state),
  });
  let handler = make();
  const fail = (reason: string): SimWorldScenarioOutcome => ({ ok: false, reason,
    diff: JSON.stringify({ state: handler.state(), states, commands, notices }) });
  if (handler.state() !== 'standby') return fail('session must begin in standby');
  if (kind === 'nonfinal') {
    handler({ kind: 'partial', text: 'Elanous' });
    handler({ kind: 'assistant', text: 'Elanous' });
    for (const text of ['', '   ', 'Elanousian', 'She said Elanous', 'hello Elanous']) {
      handler({ kind: 'final', text });
    }
    if (handler.state() !== 'standby' || states.length || commands.length) {
      return fail('partial, assistant, empty or embedded address woke the session');
    }
    notices.length = 0;
  }
  handler({ kind: 'final', text: kind === 'nonfinal' ? '엘라누스야!' : 'Hey Elanous' });
  const question = '엘라누스에게 하신 지시인가요? “엘라누스”로 시작해 다시 말씀해 주세요.';
  if (handler.state() !== 'listening' || JSON.stringify(states) !== '["listening"]'
      || commands.length || notices.length !== 1 || notices[0] !== question) {
    return fail('one local wake must release standby and ask once without dispatch');
  }
  if (kind === 'closed') {
    handler.close();
    handler({ kind: 'final', text: 'Elanous' });
    handler({ kind: 'final', text: 'Elanous, open Notes' });
    if (handler.state() !== 'standby' || states.length !== 1 || commands.length || notices.length !== 1) {
      return fail('late socket event revived closed session');
    }
    handler = make();
    handler({ kind: 'final', text: 'Elanous' });
    if (handler.state() !== 'listening' || JSON.stringify(states) !== '["listening","listening"]') return fail('fresh session cannot wake');
  }
  const priorNotices = notices.length;
  handler({ kind: 'final', text: 'Elanous' });
  const wakes = states.length;
  handler({ kind: 'final', text: 'Elanous' });
  handler({ kind: 'final', text: 'open Notes' });
  if (states.length !== wakes || commands.length || notices.length !== priorNotices + 3
      || notices.slice(priorNotices).some(notice => notice !== question)) {
    return fail('wake duplicated, missed clarification, or bypassed addressee check');
  }
  handler({ kind: 'final', text: 'Elanous, open Notes' });
  if (handler.state() !== 'standby' || JSON.stringify(commands) !== '["open Notes"]') {
    return fail('addressed command failed to dispatch once and rearm standby');
  }
  handler.close();
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GOAL-RTCU-VOICE-WAKE-WORD-PROOF', title: 'One local wake releases standby without submitting a command',
    async run(ctx) { const result = runWakeScene('wake'); ctx.recorder.event('voice.wake-proof', result); return result; } },
  { id: 'RTCU-VOICE-WAKE-WORD-NONFINAL', title: 'Partial, assistant and false matches stay asleep; a final wake works',
    async run(ctx) { const result = runWakeScene('nonfinal'); ctx.recorder.event('voice.wake-edge', result); return result; } },
  { id: 'RTCU-VOICE-WAKE-WORD-CLOSED', title: 'Late events cannot revive a closed session; a new session wakes',
    async run(ctx) { const result = runWakeScene('closed'); ctx.recorder.event('voice.wake-edge', result); return result; } },
];
