import assert from 'node:assert/strict';
import type { SimWorldScenario } from '../types.js';
import { renderPwa } from './overview-render.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-NEXT-STEPS-REST-C1',
  title: 'Finished chat answers offer next steps',
  async run(ctx) {
    const sent: string[] = [];
    const message = { id: 'answer', role: 'assistant', timestamp: 1, text: 'The report is ready.\n\n## Next steps\n- Review the report\n- Share the report\n- Archive the report' };
    const props = (extra: Record<string, unknown> = {}) => ({ messages: [{ ...message, ...extra }], pending: false, onNextStep: (step: string) => sent.push(step) });
    const page = await renderPwa('../../../../apps/pwa/src/components/chat/ChatHistory.tsx', 'ChatHistory', () => ({ decisions: [] }), props());
    try {
      const buttons = () => Array.from(page.doc.querySelectorAll('[data-elanous-next-steps] button')) as HTMLButtonElement[];
      // a finished answer ends with up to three next-step buttons taken from its labelled list
      assert.deepEqual(buttons().map(b => b.textContent), ['Review the report', 'Share the report', 'Archive the report']);
      assert.ok(page.doc.body.textContent?.includes('The report is ready.'));
      await page.act(() => buttons()[1]!.click());
      assert.deepEqual(sent, ['Share the report']);
      // no chips while the answer streams or the session waits for its turn
      await page.update!(props({ streaming: true }));
      assert.equal(buttons().length, 0);
      await page.update!({ ...props(), pending: true });
      assert.equal(buttons().length, 0);
      // an answer without the labelled final list offers no chips
      await page.update!(props({ text: 'The report is ready.' }));
      assert.equal(buttons().length, 0);
      ctx.recorder.event('next-steps.checked', { buttons: 3, sent: 'Share the report' });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: String(error) };
    } finally { await page.close(); }
  },
}];
