import { lookAtClipboard } from '../../../clipboard/hidden.js';
import { simWorldScenarios as pageScenarios } from '../desktop/chat-question-comes-back-by-the-page.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-66316-PROOF',
  title: 'Clipboard validation and chat reconnect continue to work together',
  async run(ctx) {
    // Only the Windows helper response is faked; the product reader decides what can be kept.
    const cases = [
      { out: '{"formats":["UnicodeText"],"numbers":{},"text64":"SGVsbG8="}', expected: { state: 'text', text: 'Hello' } },
      { out: '{"formats":["UnicodeText"],"numbers":{},"text64":""}', expected: { state: 'text', text: '' } },
      { out: '{"formats":["UnicodeText"],"numbers":{},"text64":"YQ"}', expected: { state: 'unreadable', why: 'helper-form' } },
      { out: '{"formats":["UnicodeText"],"numbers":{},"text64":"/w=="}', expected: { state: 'unreadable', why: 'helper-form' } },
      { out: '{"formats":["Clipboard Viewer Ignore"],"numbers":{},"text64":"SGVsbG8="}', expected: { state: 'hidden', mark: 'Clipboard Viewer Ignore' } },
    ];
    for (const row of cases) {
      const actual = await lookAtClipboard({ platform: 'win32', run: async () => ({ ok: true, out: row.out }) });
      if (JSON.stringify(actual) !== JSON.stringify(row.expected)) return simWorldFailure(JSON.stringify(row.expected), JSON.stringify(actual));
    }
    const failed = await lookAtClipboard({ platform: 'win32', run: async () => ({ ok: false, out: '' }) });
    if (failed.state !== 'unreadable' || failed.why !== 'helper-failed') return simWorldFailure('unreadable helper failure', JSON.stringify(failed));
    ctx.recorder.event('clipboard.reader.validated', { cases: cases.length, helperFailure: failed.state });
    // Run main's page reconnect behavior through the same product scene as the desktop device.
    const page = pageScenarios.find(scene => scene.id === 'CHAT-QUESTION-COMES-BACK-BY-THE-PAGE');
    if (!page) return simWorldFailure('page reconnect scene missing', 'CHAT-QUESTION-COMES-BACK-BY-THE-PAGE');
    const result = await page.run(ctx);
    if (!result.ok) return result;
    return { ok: true };
  },
}];
