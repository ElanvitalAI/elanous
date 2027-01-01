// POST-LAND-CORE-61216 — the real voice handler keeps “응 좋아” as nearby conversation.
// The only synthetic boundary is the transcript fixture read from the isolated universe.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { askAddressee, createVoiceTranscriptHandler } from '../../../voice/addressee.js';
import { createVoiceMode } from '../../../voice/voice-mode.js';
import { createBrowserVoiceRouter } from '../../../../apps/pwa/src/lib/browser-voice-command.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-61216-PROOF',
  title: 'Bare 응 좋아 stays in voice context without clarification; real voice routes stay intact',
  async run(ctx) {
    const fixture = join(ctx.universeRoot, 'transcript-fixture.json');
    writeFileSync(fixture, JSON.stringify({ reportedFailure: '응 좋아', unchangedShortAnswer: '좋아', addressedCommand: '엘라누스, 불 꺼' }));
    const input = JSON.parse(readFileSync(fixture, 'utf8')) as Record<string, string>;
    const context: string[] = [];
    const questions: string[] = [];
    const commands: string[] = [];
    const postLandHandle = createVoiceTranscriptHandler({
      submit: text => commands.push(text),
      notify: text => questions.push(text),
      context: text => context.push(text),
    });

    // The transcript enters through the real final-transcript voice handler; only the fixture is fake.
    postLandHandle({ kind: 'final', text: input.reportedFailure });
    postLandHandle({ kind: 'final', text: input.unchangedShortAnswer });
    postLandHandle({ kind: 'final', text: input.addressedCommand });

    // C1: the reported utterance is preserved in context and produces no clarification.
    assert.deepEqual(context, ['응 좋아'], '응 좋아 is retained as other-speaker context');
    // E1: unrelated existing routes remain unchanged.
    assert.deepEqual(commands, ['불 꺼'], 'addressed command still reaches submit');
    assert.deepEqual(questions, [askAddressee], 'a bare short answer still asks once');
    assert.equal(questions.length, 1, '응 좋아 adds no clarification of its own');

    const contexts: string[] = [], notifications: string[] = [], mainCommands: string[] = [];
    const handler = createVoiceTranscriptHandler({
      context: text => contexts.push(text), notify: text => notifications.push(text), submit: text => mainCommands.push(text),
    });
    const failures: string[] = [];
    const check = (label: string, actual: unknown, expected: unknown) => {
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    // Enter through production push-to-talk: only microphone capture and STT are fake.
    const voiceContexts: string[] = [], voiceCommands: string[] = [], voiceLabels: string[] = [];
    const pcm = Buffer.from([1, 0]);
    const mode = createVoiceMode({
      startCapture: async push => { push(pcm); return true; },
      stopCapture() {}, writeKitty() {},
      transcribe: async captured => {
        if (!captured.equals(pcm)) throw new Error('unexpected microphone bytes');
        return { text: '응 좋아' };
      },
      onContext: text => voiceContexts.push(text),
      onTranscript: text => { voiceCommands.push(text); },
      onIndicator: (_visible, label) => { if (label) voiceLabels.push(label); },
    });
    try {
      mode.enter();
      mode.pressSpace();
      mode.releaseSpace();
      await new Promise<void>(resolve => setImmediate(resolve));
      check('C1 real voice entrance', { voiceContexts, voiceCommands, voiceLabels, state: mode.getState().kind }, { voiceContexts: ['응 좋아'], voiceCommands: [], voiceLabels: ['🎙 Voice mode', '🔴 Recording', '✨ Transcribing', '🎙 Voice mode'], state: 'active' });
    } finally { mode.dispose(); }
    const browserSends: string[] = [];
    const browserRoute = createBrowserVoiceRouter(line => browserSends.push(line));
    check('C1 PWA voice entrance', { result: browserRoute({ kind: 'final', text: '응 좋아' }, true), browserSends }, { result: { kind: 'ignored', message: 'Background conversation — no action taken.' }, browserSends: [] });
    handler({ kind: 'partial', text: '응 좋아' });
    check('U1 partial is ignored', contexts, []);
    handler({ kind: 'final', text: '응 좋아' });
    check('C1 context retained', contexts, ['응 좋아']);
    check('C1 no confirmation', notifications, []);
    check('C1 no command', mainCommands, []);
    check('C1 synthetic other-speaker result', { contexts, notifications, commands: mainCommands }, { contexts: ['응 좋아'], notifications: [], commands: [] });
    check('U1 synthetic transcript retained', contexts, ['응 좋아']);
    handler({ kind: 'final', text: '엘라누스, 주변 대화 보여줘' });
    check('C1 recall retained', notifications, ['응 좋아']);
    handler({ kind: 'final', text: '좋아' });
    check('E1 ambiguous answer asks', notifications, ['응 좋아', '엘라누스에게 하신 지시인가요? “엘라누스”로 시작해 다시 말씀해 주세요.']);
    handler({ kind: 'final', text: '엘라누스, 불 꺼' });
    check('E1 addressed command', mainCommands, ['불 꺼']);
    handler({ kind: 'final', text: '오늘 날씨가 좋아' });
    check('E1 ordinary context', contexts, ['응 좋아', '오늘 날씨가 좋아']);
    handler.close();
    handler({ kind: 'final', text: '엘라누스, 불 꺼' });
    check('E1 closed handler', mainCommands, ['불 꺼']);
    check('E1 other routes preserved', { contexts, notifications, commands: mainCommands }, { contexts: ['응 좋아', '오늘 날씨가 좋아'], notifications: ['응 좋아', '엘라누스에게 하신 지시인가요? “엘라누스”로 시작해 다시 말씀해 주세요.'], commands: ['불 꺼'] });
    ctx.recorder.event('voice.post-land-61216', {
      utterance: '응 좋아',
      contextRecorded: context.includes('응 좋아'),
      clarificationGenerated: questions.includes(askAddressee) && questions.length > 1,
      commandSubmitted: commands.includes('불 꺼'),
    });
    ctx.recorder.event('voice.regression', { contexts, notifications, commands: mainCommands, failures });
    return failures.length ? { ok: false, diff: failures.join('\\n') } : { ok: true };
  },
}];
