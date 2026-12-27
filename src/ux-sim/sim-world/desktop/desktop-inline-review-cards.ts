import type { FeedbackEnvelope } from '../../../feedback/envelope.js';
import { mcpResultImages } from '../../../feedback/media.js';
import type { SimWorldScenario } from '../types.js';
import { renderPwa } from './overview-render.js';

const HISTORY = '../../../../apps/pwa/src/components/chat/ChatHistory.tsx';
const ACCUMULATOR = '../../../../apps/pwa/src/lib/feedback-block-accumulator.ts';
const screenshot = 'https://example.test/review.png';
const decision = {
  id: 'publish-review', title: 'Publish the draft?', situation: 'The preview is ready for review.',
  options: [{ id: 'publish', label: 'Publish' }, { id: 'hold', label: 'Keep draft' }],
  recommendation: { option: 'hold', why: 'Wait for sign-off.' },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-INLINE-REVIEW-CARDS',
  title: 'Review steps, a diff and a screenshot in chat; the pending decision in Headquarters',
  async run(ctx) {
    const { applyFeedbackEnvelope } = await import(ACCUMULATOR) as {
      applyFeedbackEnvelope: (blocks: Array<Record<string, unknown>>, event: FeedbackEnvelope) => void;
    };
    const blocks: Array<Record<string, unknown>> = [{ kind: 'tool_use', id: 'edit', name: 'Edit', status: 'done' }];
    applyFeedbackEnvelope(blocks, {
      envelopeVersion: 1, sessionId: 'review', blockId: 'review-edit', parentToolCallId: 'edit',
      kind: 'tool.diff', phase: 'end', emittedAt: 1, seq: 1, asciiFallback: [],
      payload: {
        filePath: 'draft.txt',
        hunks: [{
          oldStart: 1, oldLines: 2, newStart: 1, newLines: 4,
          lines: [
            { kind: 'ctx', text: 'Heading' },
            { kind: 'del', text: 'Old draft' },
            { kind: 'add', text: 'New draft' },
            { kind: 'add', text: 'Review notes' },
            { kind: 'add', text: 'Next steps' },
          ],
        }],
      },
    });
    blocks.push(...mcpResultImages({ content: [{ uri: screenshot, description: 'Draft preview' }] })
      .map((image) => ({ kind: 'image', ...image })));
    const message = { id: 'review-turn', role: 'assistant', timestamp: 1, text: 'The draft is ready.', blocks };

    let open = true;
    const answer = (path: string, method: string) => {
      if (path === '/v1/decisions?status=open') return { headquarters: true, decisions: open ? [decision] : [] };
      if (method === 'POST' && path === '/v1/decisions/publish-review/decide') {
        open = false;
        return {};
      }
      if (path === '/v1/graph/approvals') return { items: [] };
      throw new Error(`Unexpected request: ${method} ${path}`);
    };
    const page = await renderPwa(HISTORY, 'ChatHistory', answer, { messages: [message], pending: false }, { pretendToBeVisual: true });

    let pageClosed = false;
    try {
      const steps = page.doc.querySelector<HTMLDetailsElement>('[data-elanous-steps-capsule]');
      const diff = page.doc.querySelector('[data-elanous-block-kind="tool_diff"]');
      const summary = diff?.querySelector('button');
      const image = page.doc.querySelector<HTMLImageElement>('[data-elanous-image-gallery] img');
      const card = page.doc.querySelector('[data-decision-card="publish-review"]');
      const check = (name: string, ok: boolean) => {
        ctx.recorder.event('desktop.inline-review.check', { name, ok });
        if (!ok) throw new Error(name);
      };
      const click = (element: Element | null | undefined) => page.act(() => (element as HTMLElement).click());
      const preview = () => Array.from(diff?.querySelectorAll('[data-elanous-diff-preview] [data-elanous-line-kind]') ?? [])
        .map((line) => line.textContent?.trim());

      check('steps start folded', steps?.open === false && !!steps.querySelector('[data-elanous-tool-status="done"]'));
      check('diff is visible while steps stay folded', !!diff && !diff.closest('details') &&
        summary?.getAttribute('aria-expanded') === 'false' && ['draft.txt', '+3', '-1'].every((text) => summary.textContent?.includes(text)));
      check('collapsed diff previews three changed lines', JSON.stringify(preview()) === JSON.stringify(['-Old draft', '+New draft', '+Review notes']));
      check('screenshot is visible in the conversation and pending decision is not', image?.getAttribute('src') === screenshot &&
        !image.closest('details') && !card);

      await click(steps?.querySelector('summary'));
      check('steps expand', steps?.open === true);
      await click(steps?.querySelector('summary'));
      check('steps fold again', steps?.open === false);
      await click(summary);
      check('diff expands independently to show the full hunk', summary?.getAttribute('aria-expanded') === 'true' &&
        !!diff?.querySelector('[data-elanous-hunk-index]')?.textContent?.includes('Next steps') && steps?.open === false);
      await click(summary);
      check('diff folds back to its preview', summary?.getAttribute('aria-expanded') === 'false' && preview().length === 3);
      await click(image?.closest('button'));
      const viewer = page.doc.querySelector('[data-elanous-image-viewer]');
      check('screenshot opens inline', !!viewer);
      await click(Array.from(viewer?.querySelectorAll('button') ?? []).find((button) => button.textContent === 'Close'));
      check('screenshot viewer closes', !page.doc.querySelector('[data-elanous-image-viewer]'));
      await page.close();
      pageClosed = true;
      const hq = await renderPwa('../../../../apps/pwa/src/components/hq/HeadquartersPage.tsx', 'HeadquartersPage', answer);
      try {
        const hqCard = hq.doc.querySelector('[data-decision-card="publish-review"]');
        check('headquarters shows the pending decision with both choices', !!hqCard && !hqCard.closest('details') && hqCard.querySelectorAll('button').length === 2);
        await hq.act(() => (Array.from(hqCard!.querySelectorAll('button')).find((button) => button.textContent?.includes('Publish')) as HTMLElement).click());
        await hq.settle();
        check('decision submits the selected choice once and clears', JSON.stringify(hq.requests.filter((r) => r.method === 'POST')) ===
          JSON.stringify([{ path: '/v1/decisions/publish-review/decide', method: 'POST', body: { choice: 'publish' } }]) &&
          !hq.doc.querySelector('[data-decision-card]'));
      } finally { await hq.close(); }
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: String(error) };
    } finally {
      if (!pageClosed) await page.close();
    }
  },
}];
