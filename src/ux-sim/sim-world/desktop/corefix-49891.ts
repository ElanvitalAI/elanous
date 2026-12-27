import { createVoiceTranscriptHandler } from '../../../voice/addressee';
import type { SimWorldScenario } from '../types';

const run: SimWorldScenario['run'] = async () => {
  const failures: string[] = [];
  const check = (part: string, expected: unknown, actual: unknown) => {
    if (JSON.stringify(expected) !== JSON.stringify(actual)) failures.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
  };
  const commands: string[] = [], states: string[] = [];
  let interrupts = 0;
  const handler = createVoiceTranscriptHandler({ submit: text => commands.push(text), notify: () => {}, onWakeState: state => states.push(state), bargeIn: { speaking: () => true, interrupt: () => { interrupts++; }, observe: () => {} } });
  handler({ kind: 'final', text: '엘라누스' });
  check('C1', 'listening', handler.state());
  check('C1-wake-count', ['listening'], states);
  check('C1-dispatch', [], commands);
  handler({ kind: 'final', text: '엘라누스, stop' });
  check('stop', 'standby', handler.state());
  check('stop-dispatch', [], commands);
  check('stop-interrupt', 1, interrupts);
  handler({ kind: 'final', text: '엘라누스' });
  handler({ kind: 'final', text: '엘라누스, continue' });
  check('continue', 'standby', handler.state());
  check('continue-dispatch', [], commands);
  check('continue-interrupt', 1, interrupts);
  const ambientCommands: string[] = [];
  const ambient = createVoiceTranscriptHandler({ submit: text => ambientCommands.push(text), notify: () => {} });
  ambient({ kind: 'final', text: '민수야, 새 셸 열어줘' });
  check('E1', 'standby', ambient.state());
  check('E1-dispatch', [], ambientCommands);
  ambient({ kind: 'final', text: '엘라누스' });
  check('U1', 'listening', ambient.state());
  ambient({ kind: 'final', text: '엘라누스, open Notes' });
  check('ordinary-command', ['open Notes'], ambientCommands);
  check('ordinary-rearm', 'standby', ambient.state());
  return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'COREFIX-49891', title: 'Wake and playback controls use the shipped transcript handler', run },
];
