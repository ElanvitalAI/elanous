// CHAT-DRAWS-TABLES-AND-PAGES — «매출 표를 만들어 줘», «그래프 보고서를 보여 줘» in the desktop chat. The first line goes to the chat and not to
// a goal card («홈페이지 만들어서 배포해 줘» still gets its card); the AI is told what this chat draws, and only this chat; its answer becomes a sheet
// and a page. The page is drawn in the closed frame: it cannot call the app or an address, and half a page is not drawn.
import { createRequire } from 'node:module';
import { madePageDoc } from '../../../../apps/pwa/src/lib/made-page.js';
import { CHAT_SHOWS_PROMPT } from '../../../acp/chat-shows.js';
import { composeDaemonSystemPrompt } from '../../../boot/daemon-runtime.js';
import { draftDoneWhen, noFolderWorld } from '../../../copilot/entry-draft.js';
import { loadCopilotPolicy } from '../../../copilot/goal.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = pwa('react');
const { renderToStaticMarkup } = pwa('react-dom/server');
const componentPath = '../../../../apps/pwa/src/components/chat/ChatMessage';
const id = 'CHAT-DRAWS-TABLES-AND-PAGES';
const PAGE = '<!doctype html>\n<html><head><title>주간 매출</title></head><body><script>fetch("/v1/projects");fetch("https://site.example.test/")</script><h1>주간 매출</h1></body></html>';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'The chat draws a table as a sheet and a page as a page',
  async run(ctx) {
    const { ChatMessageView } = await import(componentPath);
    const draw = (text: string): string => renderToStaticMarkup(createElement(ChatMessageView, { message: { id: 'm', role: 'assistant', text, timestamp: 0, blocks: [{ kind: 'text', text }] } }));
    const fail = (reason: string) => simWorldFailure(reason, id);
    const policy = loadCopilotPolicy();
    const card = JSON.stringify({ doneWhen: [{ kind: 'file', path: 'index.html' }], deliverable: 'index.html', questions: [] });
    const entry = async (line: string) => (await draftDoneWhen(line, { policy, world: noFolderWorld(), llm: async () => card })).kind;
    for (const line of ['이번 주 매출 표를 만들어 줘(요일, 건수, 금액, 합계)', '매출 그래프가 있는 HTML 보고서를 만들어 보여 줘', '사이트를 열어 세 줄로 요약해 줘']) if (await entry(line) !== 'chat') return fail(`a work card came for: ${line}`);
    // Drafts to choose from are drawn in chat; the picked one is made as a page.
    if (await entry('미용실 홈페이지 시안 세 개 보여 줘') !== 'chat') return fail('a work card came for drafts to choose from');
    for (const line of ['홈페이지 만들어서 배포해 줘', '동네 빵집 홈페이지 두 개 만들어 줘', '동네 빵집 홈페이지 두 개 만들어서 각각 배포해 줘', '사이트를 열어 요약해서 파일로 저장해 줘', '표를 만들어 이메일로 보내줘']) if (await entry(line) !== 'goal') return fail(`no work card for: ${line}`);

    if (!composeDaemonSystemPrompt(undefined, { elanous: { chatWidgets: true } }).includes(CHAT_SHOWS_PROMPT)) return fail('the AI was not told what the chat draws');
    for (const meta of [undefined, {}, { elanous: { debugTap: true } }]) if (composeDaemonSystemPrompt(undefined, meta).includes(CHAT_SHOWS_PROMPT)) return fail('a chat that cannot draw was told to use the blocks');

    const sheet = draw('```csv\n요일,건수,금액\n월,12,240000\n화,9,180000\n합계,21,420000\n```');
    if (!sheet.includes('data-elanous-sheet=') || !sheet.includes('data-elanous-sheet-download-xlsx')) return fail('the table is not a sheet');
    const page = draw(`보고서입니다.\n\n\`\`\`html-page\n${PAGE}\n\`\`\``);
    if (!page.includes('data-elanous-chat-page="card"') || !page.includes('data-elanous-chat-page-code')) return fail('the page is not drawn, or its code is gone');
    if (draw(`\`\`\`html-page\n${PAGE.slice(0, 90)}`).includes('data-elanous-chat-page="card"')) return fail('half a page was drawn');
    const code = draw(`\`\`\`html\n${PAGE}\n\`\`\``);
    if (code.includes('data-elanous-chat-page="card"') || !code.includes('data-elanous-chat-page-draw')) return fail('code somebody asked for was drawn');

    const drafts = draw('```choices\n{"question":"어느 쪽?","choices":[{"name":"나무결","page":{"theme":"sand","first":"nook","picture":"salon","title":"결"}},{"name":"숲","colors":["#1f6b4a","#f2f5ee"]}]}\n```');
    if (drafts.split('data-elanous-choice="').length !== 3 || !drafts.includes('aria-pressed="false"')) return fail('the choices are not cards to press');

    // What the frame is given: the closed policy stands before the page's first script (the frame itself = MADE-SAYS-WHAT-IS-THERE part 4).
    const doc = madePageDoc(PAGE);
    if (!/default-src 'none'[^"]*connect-src 'none'/.test(doc) || doc.indexOf('connect-src') > doc.indexOf('fetch(')) return fail('the page could call the app or an address');
    ctx.recorder.event('desktop.chat-draws-tables-and-pages', { drawn: 2 });
    return { ok: true };
  },
}];
