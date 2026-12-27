// CHART-SAME-IN-APP-AND-TERMINAL — one ```chart block of an answer, drawn by the app's chat and by the terminal's answer
// printer: the same head, ticks, key numbers and labels. The chat page's assistant is told about the block, a messenger's
// is not. An address or a tag in a title stays words; a wrong or cut block stays code.
import { createRequire } from 'node:module';
import { chartFromBlock, chartView, labelStep } from '../../../../apps/pwa/src/lib/chat-chart.js';
import { CHAT_CHART_GUIDE } from '../../../acp/chat-shows.js';
import { composeDaemonSystemPrompt } from '../../../boot/daemon-runtime.js';
import { logViewLines } from '../../../tui/chat/log-view.js';
import { CHART_BLOCK_GUIDE } from '../../../ui/chart-spec.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = pwa('react');
const { renderToStaticMarkup } = pwa('react-dom/server');
const componentPath = '../../../../apps/pwa/src/components/chat/ChatMessage';
const id = 'CHART-SAME-IN-APP-AND-TERMINAL';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'A chart block is the same chart in the app and in the terminal',
  async run(ctx) {
    const { ChatMessageView } = await import(componentPath);
    const fail = (reason: string) => simWorldFailure(reason, id);
    const draw = (text: string, streaming = false): string => renderToStaticMarkup(createElement(ChatMessageView, { message: { id: 'm', role: 'assistant', text, timestamp: 0, streaming, blocks: [{ kind: 'text', text }] } }));
    const fence = (body: string) => `\`\`\`chart\n${body}\n\`\`\``;
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

    // The web page imports the shared rules: they must import nothing.
    if (new Bun.Transpiler({ loader: 'ts' }).scanImports(ctx.readProduct('src/ui/chart-spec.ts')).length !== 0) return fail('the shared rules import something');

    // The eight half hours, as JSON (which is YAML).
    const example = JSON.parse(ctx.readProduct('src/ui/chart-spec.example.json')) as { description: object; ticks: number[]; labels: string[] };
    const block = fence(JSON.stringify(example.description));
    const read = chartFromBlock(JSON.stringify(example.description));
    if (!read.ok) return fail(read.reason);
    const view = chartView(read.chart);
    const terminal = logViewLines([{ role: 'assistant', content: block, ts: '2026-12-26T00:00:00Z' }], 80).map((row) => row.replace(/\x1b\[[0-9;]*m/g, ''));
    const at = terminal.findIndex((row) => row.includes(view.head));
    if (at < 0) return fail('the terminal has another head row, or no chart');
    const ticks = terminal.flatMap((row) => { const found = /^\s*([\d.,KMB-]+) [┤└]/.exec(row); return found ? [found[1]!] : []; }).reverse();
    if (!same(ticks, view.tickTexts) || !same(view.ticks, example.ticks)) return fail(`ticks differ: ${ticks.join(' ')} | ${view.tickTexts.join(' ')}`);
    const key = view.keys[0]!;
    const keys = [`max ${key.max} at ${key.at}`, `last ${key.last}`, `min ${key.min}`, `mean ${key.mean}`];
    if (terminal[at + 1]!.trim() !== keys.join('  ') || keys.join(' ') !== 'max 67 at 04:22 last 41 min 6 mean 26.6') return fail(`key numbers differ: ${terminal[at + 1]!.trim()}`);
    const under = [...terminal].reverse().find((row) => row.trim() !== '')!.trim().split(/\s+/);
    if (!same(under, view.labels) || !same(view.labels, example.labels)) return fail(`labels differ: ${under.join(' ')}`);

    const app = draw(block);
    const texts = (what: string) => [...app.matchAll(new RegExp(`data-elanous-chart-${what}=""[^>]*>([^<]*)<`, 'g'))].map((found) => found[1]!);
    if (!app.includes('data-elanous-chat-chart="drawn"')) return fail('the app shows the block as code');
    if (!same(texts('tick'), view.tickTexts) || !same(texts('label'), view.labels) || keys.some((words) => !app.includes(`>${words}<`))) return fail('the app draws other ticks, labels or key numbers');
    if (app.indexOf('>max ') > app.indexOf('>last ') || app.indexOf('>last ') > app.indexOf('>min ') || app.indexOf('>min ') > app.indexOf('>mean ')) return fail('the key numbers are in another order');
    if (!app.includes('fill-[#257de0] dark:fill-[#338ced]') || !app.includes('stroke-border')) return fail('dark and light are not the sheet chart classes');

    // The assistant of a chat page that draws is told, in the terminal's words; no other place is.
    const told = composeDaemonSystemPrompt(undefined, { elanous: { chatWidgets: true } });
    if (!told.includes(CHAT_CHART_GUIDE) || CHAT_CHART_GUIDE !== CHART_BLOCK_GUIDE.replaceAll('terminal', 'chat')) return fail('the chat was not told about chart blocks');
    for (const meta of [undefined, {}, { elanous: { debugTap: true } }]) if (composeDaemonSystemPrompt(undefined, meta).includes('```chart')) return fail('a place that draws no chart was told about chart blocks');

    const hostile = draw(fence(JSON.stringify({ title: '<script>x()</script> <img src=https://site.example.test/p.png> https://site.example.test/', x: ['<b>a</b>'], values: [1] })));
    if (!hostile.includes('data-elanous-chat-chart="drawn"') || !hostile.includes('&lt;script&gt;') || /<(script|img|b|a|iframe)\b|\s(src|href)="/.test(hostile)) return fail('a title became something else than words');
    for (const wrong of [fence('values: [10, 18'), '```chart\nvalues: [10, 18', fence('values: many')]) {
      const shown = draw(wrong);
      if (!shown.includes('data-elanous-chat-chart="wrong"') || shown.includes('data-elanous-chart-mark') || !shown.includes('<pre')) return fail(`not left as code: ${wrong}`);
    }
    if (!draw('```chart\nvalues: [1, 2]', true).includes('data-elanous-chat-chart="waiting"')) return fail('an arriving block was drawn');

    const many = Array.from({ length: 24 }, (_, i) => `${String(i).padStart(2, '0')}:00`);
    if (labelStep(many, 320 / many.length) < 2) return fail('360 px does not thin the labels');

    ctx.recorder.event('desktop.chart-same-in-app-and-terminal', { values: view.labels.length });
    return { ok: true };
  },
}];
