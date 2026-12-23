import { createVoiceTranscriptHandler } from '../../../voice/addressee.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49601-1',
  title: 'Addressed voice command with a URL keeps its request verb and reaches submit',
  async run(ctx) {
    const submitted: string[] = [];
    const notified: string[] = [];
    const handler = createVoiceTranscriptHandler({
      submit: text => { submitted.push(text); },
      notify: text => { notified.push(text); },
    });

    const cases: ReadonlyArray<{ input: string; expectedSubmit?: string; expectedAsk?: boolean }> = [
      { input: 'Elanous, open https://example.com', expectedSubmit: 'open https://example.com' },
      { input: 'Elanous, summarize http://example.com:8080/report', expectedSubmit: 'summarize http://example.com:8080/report' },
      { input: 'Elanous, Notes: open https://example.com', expectedSubmit: 'Notes: open https://example.com' },
      { input: '엘라누스, 메모: 오늘 회의록 정리해줘', expectedSubmit: '메모: 오늘 회의록 정리해줘' },
      { input: 'Elanous, https://example.com', expectedAsk: true },
    ];

    for (const c of cases) {
      submitted.length = 0;
      notified.length = 0;
      handler({ kind: 'final', text: c.input });
      if (c.expectedSubmit !== undefined) {
        if (submitted.length !== 1 || submitted[0] !== c.expectedSubmit || notified.length !== 0) {
          return simWorldFailure(
            'addressed command with URL must reach submit without re-ask',
            JSON.stringify({ input: c.input, expectedSubmit: c.expectedSubmit, submitted, notified }),
          );
        }
      } else if (c.expectedAsk) {
        if (submitted.length !== 0 || notified.length !== 1) {
          return simWorldFailure(
            'addressed bare URL without verb must ask addressee',
            JSON.stringify({ input: c.input, submitted, notified }),
          );
        }
      }
    }

    ctx.recorder.event('corefix.addressee.url', { checked: cases.length });
    return { ok: true };
  },
}];
