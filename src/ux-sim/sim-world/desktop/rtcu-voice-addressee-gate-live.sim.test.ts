import { expect, test } from 'bun:test';
import { createScreenChatGate, submitDictatedScreenTask, type ScreenChatEvent } from '../../../../apps/pwa/src/lib/chat-screen-gate';
import { createComputerUseProvider } from '../../../graph-runner/capability-providers/computer-use';
import { runOutputFirstCard } from '../../../rtcu/output-first-card';
import { fakeBrain } from '../graph/rtcu-capability-adapter';

// One scene, two seeds. Synthetic STT events enter the same gate as the composer;
// only the external computer is fake. Oracles count actual execute calls and cards.
test.each([1, 2])('RTCU-VOICE-ADDRESSEE-GATE-LIVE seed %i', async seed => {
  const events: ScreenChatEvent[] = [];
  const executed: string[] = [];
  let runs = 0;
  let fail = false;
  const gate = createScreenChatGate({
    consent: { granted: () => true, grant() {} },
    providers: { screen: 'configured screen provider', voice: 'configured voice provider' },
    ask: async () => true, confirm: async () => true,
    emit: event => events.push(event),
    async run(instruction, control) {
      runs++;
      if (fail) throw new Error('private provider tool call must not be shown');
      const brain = fakeBrain();
      brain.session.targetApp = instruction.app;
      const card = await runOutputFirstCard(instruction,
        { graph: 'voice-addressee', run: `seed-${seed}-${runs}`, node: 'hand' },
        { provider: createComputerUseProvider(brain.host), focus: { current: () => 'user:document' },
          onProgress: control.onProgress, signal: control.signal });
      executed.push(...brain.executed);
      return card;
    },
  });
  const cards = () => events.flatMap(event => event.type === 'card' ? [event.card] : []);
  async function speak(transcript: string) {
    const heard = gate.hearVoice({ local: true, transcript });
    expect(heard.state).toBe('transcript');
    if (heard.state !== 'transcript') throw new Error('missing transcript');
    return submitDictatedScreenTask(gate, heard.text, '');
  }
  // Both meeting speech and unaddressed imperative text must execute nothing.
  const meeting = seed === 1 ? '회의에서 Notes: open the report 라고 했어' : 'She said Elanous, Notes: open the report';
  // Speech without the wake word executes nothing and says nothing (no event, no card).
  for (const heard of [meeting, 'Notes: open the report']) {
    expect(await speak(heard)).toBe(false);
    expect(events).toEqual([]);
    expect(runs).toBe(0);
    expect(executed).toEqual([]);
  }
  // The wake word with no clear app or task asks the person once.
  await speak(seed === 1 ? 'Elanous, open the report' : '엘라누스, 보고서 열어줘');
  expect(runs).toBe(0);
  expect(cards()).toHaveLength(1);
  expect(cards()[0]?.status).toBe('needs-human');
  expect(cards()[0]?.blocked?.humanAction).toBe('Say “Elanous, App: task” with the app you want to use.');
  events.length = 0;
  const command = seed === 1 ? 'Elanous, Notes: open the report' : '엘라누스, Notes: 보고서 열어줘';
  // Existing composer drafts must remain editable, even for a clear voice command.
  expect(await submitDictatedScreenTask(gate, command, 'unfinished draft')).toBe(false);
  expect(runs).toBe(0);
  expect(await speak(command)).toBe(true);
  expect(runs).toBe(1);
  expect(executed).toEqual(['click 12 34']);
  expect(cards()).toHaveLength(1);
  expect(cards()[0]?.status).toBe('done');
  expect(events[0]).toEqual({ type: 'addressee', kind: 'command' });
  expect(JSON.stringify(events)).not.toContain('click 12 34');
  events.length = 0;
  await gate.submit({ text: ':screen Notes: open the report', via: 'text' });
  expect(runs).toBe(2);
  expect(cards()).toHaveLength(1);
  expect(cards()[0]?.status).toBe('done');
  events.length = 0;
  fail = true;
  await speak(command);
  expect(cards()).toHaveLength(1);
  expect(cards()[0]?.status).toBe('needs-human');
  expect(cards()[0]?.blocked?.humanAction).toBe('Try the instruction again.');
  expect(JSON.stringify(events)).not.toContain('private provider');
  expect(gate.running()).toBe(false);
});
