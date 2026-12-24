import { browserWidget } from '../../../../apps/pwa/src/lib/browser-activity.js';
import type { ChatBlock } from '../../../../apps/pwa/src/lib/chat-runtime.js';
import type { SimWorldScenario } from '../types.js';

const open = (id: string, url: string, requested: boolean): ChatBlock => ({
  kind: 'tool_use', id, name: 'desktop_browser_open', status: 'done', startedAt: 1, endedAt: 2,
  args: { url }, browser: { url, title: id, ...(requested ? { shownByRequest: true as const } : {}) },
});

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49598', title: 'Requested browser page followed by a background page',
  async run(ctx) {
    const a = open('A', 'https://a.example/', true);
    const b = open('B', 'https://b.example/', false);
    const failures: string[] = [];
    const check = (part: string, blocks: ChatBlock[], expected: unknown) => {
      const widget = browserWidget(blocks, false, 3);
      const actual = { url: widget?.url, requested: widget?.shownByRequest === true };
      ctx.recorder.event('browser-request.check', { part, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
    };
    check('C1 background page must not inherit request', [a, b], { url: 'https://b.example/', requested: false });
    check('E1 requested then background page', [a, b], { url: 'https://b.example/', requested: false });
    check('E1 requested page remains requested', [a], { url: 'https://a.example/', requested: true });
    check('E1 later step on requested page', [a, { kind: 'tool_use', id: 's', name: 'desktop_browser_screenshot', status: 'done', startedAt: 3, endedAt: 4 }], { url: 'https://a.example/', requested: true });
    check('E1 background page remains background', [b], { url: 'https://b.example/', requested: false });
    check('U1 shipped browser widget entry point', [a, b], { url: 'https://b.example/', requested: false });
    const diff = failures.join('\u2028');
    if (diff) console.error(diff);
    return failures.length ? { ok: false, diff } : { ok: true };
  },
}];
