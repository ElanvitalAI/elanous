// PICKED-DRAFT-IS-A-PAGE — a draft picked in the chat becomes a page of that chat. The line after picking says «… 홈페이지 만들어 줘», the words
// that force app_build first (plugins/core/turn-route-pin.ts), so the person got an empty app folder instead of the page (12-25, twice in two).
// The turn that draws a page has no tool to go to instead: no app builder to be forced, no search to start research or to find one again.
// The same holds when a chat that already has a page is asked for its page again. Every other line keeps every tool.
import type { DaemonToolSurface } from '../boot/daemon-tools/types.js';
import { drawsInChat } from '../acp/chat-shows.js';
import { debug } from '../debug/log.js';
import { asksToTake } from '../works/asks.js';
import { pickedDraft } from './page-drafts.js';
import { asksForPage } from './page-guide.js';

/** The part that really takes bookings: only for a line that asks for it. */
const PART = 'PagePart';
/** Something for the outside world, or a program: that is not the page of this chat. */
const OTHER = /공개|배포|게시|주소|도메인|(?:^|[^가-힣])(?:앱|어플)|publish|deploy|online|domain|\bapps?\b/i;

/** `hasPage`: this chat already shows a page. */
export function drawsPageNow(line: string, hasPage = false): boolean {
  return !!pickedDraft(line) || (hasPage && asksForPage(line) && !OTHER.test(line));
}

export function withPageTurn<T extends DaemonToolSurface | undefined>(surface: T, line: string, promptMeta?: Readonly<Record<string, unknown>>, hasPage = false): T | DaemonToolSurface {
  if (!surface || surface.kind === 'none' || !drawsInChat(promptMeta) || !drawsPageNow(line, hasPage)) return surface;
  const kept = (name: string): boolean => name === PART && asksToTake(line);
  const specs = surface.specs;
  debug.log('design.page-turn', 'tools-left-out', { picked: !!pickedDraft(line), kept: specs.filter((spec) => kept(spec.name)).length, of: specs.length });
  return {
    kind: surface.kind,
    get specs() { return surface.specs.filter((spec) => kept(spec.name)); },
    async dispatch(name, args, ctx) {
      if (kept(name)) return surface.dispatch(name, args, ctx);
      return { output: `Not started: ${name} is not for this line. Write the whole page now as ONE fenced \`\`\`html-page block.` };
    },
  };
}

/** Last words of the instructions of the turn. null: nothing about a page. */
export function pageTurnNote(line: string, hasPage = false): string | null {
  if (drawsPageNow(line, hasPage)) return asksToTake(line) ? null
    : '[This answer] One short sentence, then the whole page as ONE fenced ```html-page block, written now. Not a description, not markdown, no tool, no question.';
  return hasPage ? '[The page of this chat] This chat already shows a page you drew. When this line asks to change anything in it, answer with one short sentence and the whole changed page as ONE fenced ```html-page block, and keep all the rest; do not build an app, search for a tool or describe the change instead. When the line is about bookings or messages from visitors, call PagePart.' : null;
}
