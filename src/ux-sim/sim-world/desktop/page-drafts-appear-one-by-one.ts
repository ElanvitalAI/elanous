// PAGE-DRAFTS-APPEAR-ONE-BY-ONE — three page drafts show one by one as each is ready, and the chosen page fills in by section.
// The brain is a script that answers each draft 4 seconds apart (and each page section 4 seconds apart). The clock is fake.
// The card is the real ChatMessageView: nothing here writes the words or the HTML the checks look for.
import { createRequire } from 'node:module';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = pwa('react');
const { renderToStaticMarkup } = pwa('react-dom/server');
const componentPath = '../../../../apps/pwa/src/components/chat/ChatMessage';

const FIRST_WITHIN_MS = 5_000;
const CHANGES_EVERY_MS = 3_000;
const SLOW_AFTER_MS = 10_000;
const APART_MS = 4_000;

const draft = (name: string, title: string): string => JSON.stringify({
  name, why: `${name} suits a quiet shop`, page: { theme: 'sand', first: 'nook', picture: 'salon', title, text: 'A short line.', button: 'Book' },
});
const DRAFTS = [draft('Oak', 'Oak street'), draft('Pine', 'Pine room'), draft('Elm', 'Elm light')];
const OPEN = '{"question":"Which draft?","about":"salon website","choices":[';

const section = (klass: string, heading: string): string => `<section class="${klass}"><h2>${heading}</h2><p>Ready.</p></section>`;
const PAGE_HEAD = '<!doctype html><html lang="en" data-kit="sand" data-seed="7"><head><meta charset="utf-8"><title>Oak street</title></head><body>';
const PAGE_SECTIONS = [section('hero hero-nook', 'Oak street'), section('sec say', 'What we believe'), section('sec list', 'The menu'), '<footer class="foot"><strong>Oak</strong></footer>'];

interface Shot { readonly at: number; readonly html: string }

function draw(view: (props: { message: object }) => unknown, text: string, streaming: boolean, stopped = false, at = 0): string {
  const message = {
    id: 'm-drafts', role: 'assistant' as const, text, timestamp: Date.now() - at, streaming,
    ...(stopped ? { incomplete: true, meta: { stopReason: 'aborted' } } : {}),
    blocks: [{ kind: 'text' as const, text }],
  };
  return renderToStaticMarkup(createElement(view, { message }));
}

/** The card as it stands after each piece the brain has finished, on the fake clock. */
function shotsOf(view: (props: { message: object }) => unknown, pieces: readonly string[], open: string, close: string): Shot[] {
  const shots: Shot[] = [];
  let text = open;
  pieces.forEach((piece, i) => {
    text += piece;
    shots.push({ at: (i + 1) * APART_MS, html: draw(view, text, true, false, (i + 1) * APART_MS) });
  });
  shots.push({ at: pieces.length * APART_MS, html: draw(view, `${text}${close}`, false) });
  return shots;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PAGE-DRAFTS-APPEAR-ONE-BY-ONE',
  title: 'The three page drafts appear one by one, the first within 5 seconds, with what is being made in plain words',
  brainPath: { door: 'scripted', network: 'scripted', provider: 'scripted' },
  async run(ctx) {
    const { ChatMessageView } = await import(componentPath) as { ChatMessageView: (props: { message: object }) => unknown };
    const fail = (diff: string) => simWorldFailure(diff, 'PAGE-DRAFTS-APPEAR-ONE-BY-ONE');
    const card = (text: string, streaming: boolean, stopped = false, at = 0): string => draw(ChatMessageView, text, streaming, stopped, at);
    const invalid = card('```choices\n{"choices":[{"name":"Only"}]}\n```', false);
    if (!invalid.includes('Only') || invalid.includes('data-elanous-choice=')) return fail('a finished invalid list did not stay text');
    const invalidWhileStreaming = card('```choices\n{"choices":[{"name":"Only"}]}\n```', true);
    if (!invalidWhileStreaming.includes('Only') || invalidWhileStreaming.includes('data-elanous-choices-writing') || invalidWhileStreaming.includes('data-elanous-choice=')) return fail('a complete invalid list was hidden while the answer continued');
    const drafts = shotsOf(ChatMessageView, DRAFTS.map((one, i) => (i ? `,${one}` : one)), `Here are three drafts.\n\n\`\`\`choices\n${OPEN}`, ']\n}\n```');
    const first = drafts[0]!;
    if (first.at > FIRST_WITHIN_MS) return fail(`first draft at ${first.at}ms, after ${FIRST_WITHIN_MS}ms`);
    if (!first.html.includes('data-elanous-choice="1"') || first.html.includes('data-elanous-choice="2"')) return fail('the first draft was not alone on the card');
    if (!first.html.includes('Making the first page draft.')) return fail('the card did not say the first draft was being made');
    if (!first.html.includes('>1. Oak<') || first.html.includes('>2. Pine<')) return fail('the first draft was not the one that was ready');
    for (let i = 1; i < 3; i += 1) {
      const shown = (drafts[i]!.html.match(/data-elanous-choice="/g) ?? []).length;
      if (shown !== i + 1) return fail(`after ${drafts[i]!.at}ms the card showed ${shown} drafts, not ${i + 1}`);
    }
    // Between two drafts the brain is quiet for 4 seconds. The card's own words still change inside every 3 seconds.
    const waiting = (at: number): string => /data-elanous-choices-waiting[^>]*>([^<]*)</.exec(card(`Here are three drafts.\n\n\`\`\`choices\n${OPEN}${DRAFTS[0]}`, true, false, at))?.[1] ?? '';
    const beats = [0, 1, 2, 3].map((step) => waiting(APART_MS + step * 1000));
    if (beats.some((line, i) => !line || (i > 0 && line === beats[i - 1]))) return fail(`the card stood still: ${beats.join(' | ')}`);
    // Keep the real message mounted while its real interval observes a fake clock.
    {
    const { act } = pwa('react');
    const renderer = pwa('react-test-renderer');
    const originalNow = Date.now, originalInterval = globalThis.setInterval, originalClear = globalThis.clearInterval;
    const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const previousEnv = env.IS_REACT_ACT_ENVIRONMENT;
    let now = 1_000_000;
    const timers = new Set<() => void>();
    let mounted: any;
    try {
      Date.now = () => now;
      globalThis.setInterval = ((fn: () => void) => { timers.add(fn); return fn; }) as unknown as typeof setInterval;
      globalThis.clearInterval = ((fn: unknown) => { timers.delete(fn as () => void); }) as typeof clearInterval;
      env.IS_REACT_ACT_ENVIRONMENT = true;
      const text = `Here are three drafts.\n\n\`\`\`choices\n${OPEN}${DRAFTS[0]}`;
      const message = { id: 'm-drafts', role: 'assistant', text, timestamp: now, streaming: true, blocks: [{ kind: 'text', text }] };
      await act(async () => { mounted = renderer.create(createElement(ChatMessageView, { message })); });
      const expected = ['Reading the next words.', 'Still on this one.', 'The next part is on its way.', 'Putting the words in place.'];
      for (let second = 1; second <= 7; second += 1) {
        now += 1000;
        await act(async () => { for (const tick of [...timers]) tick(); });
        if (second >= 4) {
          const line = mounted.root.findByProps({ 'data-elanous-choices-waiting': true }).children.join('');
          if (line !== expected[second - 4]) return fail(`mounted waiting at ${second}s: ${line}`);
        }
      }
    } finally {
      if (mounted) await act(async () => mounted.unmount());
      Date.now = originalNow; globalThis.setInterval = originalInterval; globalThis.clearInterval = originalClear;
      if (previousEnv === undefined) delete env.IS_REACT_ACT_ENVIRONMENT; else env.IS_REACT_ACT_ENVIRONMENT = previousEnv;
    }
    }
    if (drafts[1]!.html.includes('Making the second page draft.') === false) return fail('the card did not say the second draft was being made');
    if (drafts[2]!.html.includes('Making the next page draft.') === false) return fail('the card did not say the next draft was being made');
    const done = drafts[3]!;
    if (done.html.includes('data-elanous-choices-making') || (done.html.match(/data-elanous-choice="/g) ?? []).length !== 3) return fail('the finished list was still saying a draft was being made');
    for (const name of ['>1. Oak<', '>2. Pine<', '>3. Elm<']) if (!done.html.includes(name)) return fail(`a finished draft was missing: ${name}`);

    // One draft fails: its object never closes. The two that did stay, and can be chosen.
    const broken = `${OPEN}${DRAFTS[0]},${DRAFTS[1]},{"name":"Ash","why":"cut`;
    const kept = card(`\`\`\`choices\n${broken}`, false);
    if ((kept.match(/data-elanous-choice="/g) ?? []).length !== 2 || kept.includes('>3. Ash<')) return fail('the two ready drafts did not stay when one failed');
    if (!kept.includes('aria-pressed="false"') || !kept.includes('>1. Oak<') || !kept.includes('>2. Pine<')) return fail('the drafts that stayed could not be chosen');

    // Closing an inner section must not finish its still-open outer section.
    const nested = `${PAGE_HEAD}<section id="outer"><section id="inner">Inner</section>`;
    const innerClosed = card(`\`\`\`html-page\n${nested}`, true);
    if (innerClosed.includes('data-elanous-chat-page="card"')) return fail('closing an inner section finished the outer section');
    const outerClosed = card(`\`\`\`html-page\n${nested}<p>Outer end</p></section>`, true);
    if (!outerClosed.includes('data-elanous-chat-page="card"') || !outerClosed.includes('Outer end')) return fail('the outer section did not appear when it closed');

    // The chosen page fills in by section. Stopping keeps what was written and says so.
    const page = shotsOf(ChatMessageView, [...PAGE_SECTIONS.slice(0, -1), `${PAGE_SECTIONS.at(-1)}</body></html>`], `Making the page.\n\n\`\`\`html-page\n${PAGE_HEAD}`, '\n```');
    if (!page[0]!.html.includes('data-elanous-chat-page="card"') || !page[0]!.html.includes('Writing the top of the page.')) return fail('the top of the page was not on the card');
    if (!page[1]!.html.includes('Writing the next part of the page.') || !page[1]!.html.includes('What we believe')) return fail('the next section did not appear when it was ready');
    if (page[1]!.html.includes('>The menu<')) return fail('a section that was not ready was drawn');
    const pageWait = (at: number): string => /data-elanous-chat-page-waiting[^>]*>([^<]*)</.exec(card(`Making the page.\n\n\`\`\`html-page\n${PAGE_HEAD}${PAGE_SECTIONS[0]}`, true, false, at))?.[1] ?? '';
    const pageBeats = [0, 1, 2, 3].map((step) => pageWait(APART_MS + step * 1000));
    if (pageBeats.some((line, i) => !line || (i > 0 && line === pageBeats[i - 1]))) return fail(`the page card stood still: ${pageBeats.join(' | ')}`);
    const stopped = card(`\`\`\`html-page\n${PAGE_HEAD}${PAGE_SECTIONS[0]}${PAGE_SECTIONS[1]}<section class="sec list"><h2>`, false, true);
    if (!stopped.includes('data-elanous-chat-page-stopped') || !stopped.includes('Stopped here. What was written stays.')) return fail('stopping did not keep the page and say so');
    if (!stopped.includes('What we believe') || stopped.includes('>The menu<')) return fail('stopping drew a section that had not closed, or dropped one that had');
    if (page[3]!.html.includes('data-elanous-chat-page-making')) return fail('the finished page still said it was being written');

    // Inspect the actual frame's srcDoc, not the code retained elsewhere in the card.
    // Keep one mounted view so this also exercises updates and stopping in place.
    const { act, create } = pwa('react-test-renderer');
    const message = (text: string, streaming: boolean, isStopped = false) => ({
      id: 'm-drafts', role: 'assistant', text, timestamp: Date.now(), streaming,
      ...(isStopped ? { incomplete: true, meta: { stopReason: 'aborted' } } : {}),
      blocks: [{ kind: 'text', text }],
    });
    let mounted: any;
    const frame = async (text: string, streaming: boolean, isStopped = false): Promise<string> => {
      await act(async () => {
        const element = createElement(ChatMessageView, { message: message(text, streaming, isStopped) });
        if (mounted) mounted.update(element); else mounted = create(element);
      });
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
      return mounted.root.findAll((node: any) => node.type === 'iframe' && node.props['data-elanous-made-page'] !== undefined)[0]?.props.srcDoc ?? '';
    };
    try {
      const openPage = `Making the page.\n\n\`\`\`html-page\n${PAGE_HEAD}`;
      const firstFrame = await frame(openPage + PAGE_SECTIONS[0], true);
      const hasHeading = (html: string, heading: string) => new RegExp(`<h2[^>]*>${heading}</h2>`).test(html);
      if (!hasHeading(firstFrame, 'Oak street') || hasHeading(firstFrame, 'What we believe')) return fail(`first frame expected Oak street only; observed ${firstFrame}`);
      const secondFrame = await frame(openPage + PAGE_SECTIONS[0] + PAGE_SECTIONS[1], true);
      if (!hasHeading(secondFrame, 'Oak street') || !hasHeading(secondFrame, 'What we believe') || hasHeading(secondFrame, 'The menu')) return fail(`second frame expected Oak street and What we believe, no The menu; observed ${secondFrame}`);
      const thirdFrame = await frame(openPage + PAGE_SECTIONS[0] + PAGE_SECTIONS[1] + PAGE_SECTIONS[2], true);
      if (!hasHeading(thirdFrame, 'Oak street') || !hasHeading(thirdFrame, 'What we believe') || !hasHeading(thirdFrame, 'The menu')) return fail(`third frame expected all three finished sections; observed ${thirdFrame}`);
      const stoppedFrame = await frame(openPage + PAGE_SECTIONS[0] + PAGE_SECTIONS[1] + '<section class="sec list"><h2>', false, true);
      if (!hasHeading(stoppedFrame, 'Oak street') || !hasHeading(stoppedFrame, 'What we believe') || hasHeading(stoppedFrame, 'The menu')) return fail(`stopped frame expected both finished sections, no The menu; observed ${stoppedFrame}`);
    } finally { if (mounted) await act(async () => mounted.unmount()); }

    // A slow brain: nothing ready for 10 seconds. The card says it is slow and names a faster one.
    const slow = card('```choices\n{"question":"Which draft?","choices":[', true, false, SLOW_AFTER_MS);
    if (!slow.includes('data-elanous-choices-writing')) return fail('a slow start showed a draft that was not ready');
    if (!slow.includes('This is taking a while. A faster one is ready: type :model budget')) return fail('after 10 seconds the card did not say the brain was slow or name a faster one');
    const early = card('```choices\n{"question":"Which draft?","choices":[', true, false, SLOW_AFTER_MS - 1000);
    if (early.includes('This is taking a while.')) return fail('the slow note came before 10 seconds');
    ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: 0, costUsd: 0, timeMs: SLOW_AFTER_MS });
    ctx.recorder.event('desktop.page-drafts-one-by-one', { firstAt: first.at, drafts: 3, slowAfterMs: SLOW_AFTER_MS });
    return { ok: true };
  },
}];
