// Partial launch-story evidence: the page in this chat becomes a booking work without a path or key.
import { dispatchPagePart, pageOfChat, withWorkShown } from '../../../works/chat-part.js';
import { listWorks, readWork } from '../../../works/works.js';
import { handleWorks } from '../../../nexus/api/works-route.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAUNCH-STORY-PAGE-BOOKING-PART',
  title: 'A chat page is handed to the booking tool and shown back in the chat',
  brainPath: { door: 'scripted', network: 'scripted', provider: 'scripted' },
  async run(ctx) {
    // The brain boundary supplies a whole page, as a normal assistant answer does.
    const messages = [{ role: 'assistant', content: '```html-page\n<!doctype html><html lang="en"><head><title>Oak Salon</title></head><body><h1>Oak Salon</h1></body></html>\n```' }];
    const missing = await dispatchPagePart({ kind: 'booking', title: 'Book a visit' }, {
      root: ctx.universeRoot, page: () => null, zone: 'UTC',
    });
    if (missing.output !== 'This chat has no page yet. Write the whole page and give it as `html`.' || missing.workId || listWorks(ctx.universeRoot).length !== 0) {
      return simWorldFailure('A missing page was not reported, or created a work');
    }
    let shown = '';
    const turn = { sessionId: 'first', isAborted: () => false, push: async (text: string) => { shown += text; },
      pushToolResult: async (_call: { id: string; name: string; result: unknown }) => {} };
    let workId: string | undefined;
    let toolOutput = '';
    await withWorkShown<typeof turn>(async chat => {
      const result = await dispatchPagePart({ kind: 'booking', title: 'Book a visit' }, {
        root: ctx.universeRoot, page: () => pageOfChat(messages), zone: 'UTC',
      });
      workId = result.workId;
      toolOutput = result.output;
      await chat.pushToolResult({ id: 'booking', name: 'PagePart', result });
    })(turn);
    if (!workId || listWorks(ctx.universeRoot).length !== 1) return simWorldFailure('Retry did not create exactly one booking work');
    const work = readWork(ctx.universeRoot, workId);
    if (!work || work.parts.length !== 1 || work.parts[0]?.kind !== 'booking' || work.parts[0]?.title !== 'Book a visit') {
      return simWorldFailure('The work did not contain exactly one booking part');
    }
    const pageUrl = `http://localhost/v1/works/${workId}/page`;
    const denied = await handleWorks(new Request(pageUrl), { root: ctx.universeRoot, authorize: () => false });
    if (denied.status !== 401) return simWorldFailure('The booking page was accessible without owner authorization');
    const response = await handleWorks(new Request(pageUrl), { root: ctx.universeRoot, authorize: () => true });
    if (response.status !== 200) return simWorldFailure('The owner could not open the booking page');
    const html = await response.text();
    if (!html.includes('<h1>Oak Salon</h1>') || !html.includes('Book a visit')) {
      return simWorldFailure('The booking page did not retain the chat page and its booking title');
    }
    const selected = pageOfChat([{ role: 'assistant', content: shown }]);
    if (!selected || !('work' in selected) || selected.work !== workId) {
      return simWorldFailure('The chat did not show the booking work for the next turn');
    }
    if (/[\uac00-\ud7a3\u1100-\u11ff\u3130-\u318f]/u.test(`${shown}\n${toolOutput}\n${html}`)) {
      return simWorldFailure('The English page or booking result contains Korean');
    }
    const repeated = await dispatchPagePart({ kind: 'booking', title: 'Book a visit' }, {
      root: ctx.universeRoot, page: () => selected, zone: 'UTC',
    });
    if (repeated.workId !== workId || listWorks(ctx.universeRoot).length !== 1 || readWork(ctx.universeRoot, workId)?.parts.length !== 1) {
      return simWorldFailure('Repeating the booking request duplicated the work or booking part');
    }
    ctx.recorder.event('launch-story.page-booking-part', { bookingParts: 1, chatHandoff: true });
    return { ok: true };
  },
}];
