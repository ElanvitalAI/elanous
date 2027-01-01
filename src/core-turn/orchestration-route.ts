// DEMO-FANOUT-LIVE-OP-SEAT (0.3.36 P0 · demo-check 11-25 S2): an orchestration request — one that hands work to other
// agents (els tabs via ElsControl, subagents via Agent) — is not a research question. The research/grounding route used
// to take it whenever the text also said «research» («split into 3 research tabs»): the coordinator then answered by
// itself with no tool call, «미확인» and raw search links. The verdict here is structural, never a sentence classifier:
//   ① the caller is a coordinator seat (OP / the declared HQ coordinator) and an orchestration tool is in the live pool;
//   ② the person's text names an orchestration tool that is in the live pool (exact tool name, as a whole token).
//   ③ the caller runs in a worker pane another agent opened (ELANOUS_ELS_PARENT_PANE): its task has a return path.
//   ④ DESKTOP-BROWSER-CHAT-ROUTE (mbp 12-03 21:24): the person's text names ANY tool in the live pool by its exact,
//      identifier-shaped name («use desktop_browser_open …»). The research route answered that line from web search
//      («미확인: I have not opened your desktop browser pane») with the tool in the pool. Asking for a tool by name is
//      the person's own routing; the ordinary tool loop keeps the web tools for anything it also needs to look up.
//   ⑤ DESKTOP-OPEN-SITE-SIDE-BROWSER (대표 12-07 22:2x): desktop_browser_open is in the live pool and the line asks to open/show
//      a site («apple.com 사이트 열어줘» · «open apple.com» · «애플 홈페이지 보여줘» — browser-open-intent.ts). The research
//      route answered it with search links and never opened the page.
//   ⑥ FORM-FILL-ONE-TOUCH: desktop_browser_fill_form is in the live pool and the line asks to fill the open form.
//   ⑦ ROOMS-BROWSER-BESIDE: the host holds a tool for this one turn because the person's line asks for what it does (the page in
//      front of them). Searchers of the research route cannot see that page: they answered «I could not check the page».

import { isBrowserOpenRequest } from './browser-open-intent.js';
import { isFormFillRequest } from './form-fill-intent.js';

/** Tools that hand work to other agents. The verdict only counts the ones actually in the turn's pool. */
export const ORCHESTRATION_TOOL_NAMES: ReadonlySet<string> = new Set(['ElsControl', 'Agent']);

export type OrchestrationSkipReason = 'orchestration-tool-named' | 'coordinator-orchestrates' | 'delegated-worker' | 'pool-tool-named' | 'browser-open-request' | 'form-fill-request' | 'held-tool-request';

/** A tool name that cannot be an ordinary word in a sentence: it has an underscore (desktop_browser_open) or two or more
 *  capitalised humps (WebSearch). One-word names (Read · Edit · Bash · Plan · Agent) do not count — «Read this and plan»
 *  is prose, not a tool request. */
function isIdentifierShapedToolName(name: string): boolean {
  return name.includes('_') || /^[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]*)+$/.test(name);
}

/** Whole tokens of the text (letters, digits, underscore) — the same split a tool name is written in. */
function tokens(text: string): ReadonlySet<string> {
  return new Set(text.split(/[^\p{L}\p{N}_]+/u).filter(Boolean));
}

/**
 * Why this turn skips the research route because it is an orchestration request, or null.
 * `coordinatorSeats` = the seats that coordinate (OP and the declared HQ coordinator); a seatless caller is never one.
 * `delegatedWorker` = this process runs in a pane another agent opened as its worker (els sets ELANOUS_ELS_PARENT_PANE):
 * its task carries a return path (mail the result back), which the text-only research route cannot take — the ordinary
 * tool loop researches with the same web tools and then reports.
 */
export function orchestrationSkipReason(
  userText: string | undefined,
  seat: string | null,
  toolNames: readonly string[],
  coordinatorSeats: ReadonlySet<string>,
  delegatedWorker = false,
  toolHeld = false,
): OrchestrationSkipReason | null {
  if (delegatedWorker) return 'delegated-worker';
  const words = tokens(userText ?? '');
  const pool = toolNames.filter((name) => ORCHESTRATION_TOOL_NAMES.has(name));
  if (pool.some((name) => words.has(name))) return 'orchestration-tool-named';
  if (pool.length > 0 && seat && coordinatorSeats.has(seat.toUpperCase())) return 'coordinator-orchestrates';
  if (toolNames.some((name) => isIdentifierShapedToolName(name) && words.has(name))) return 'pool-tool-named';
  const asked = personAskedBrowserTool(userText, toolNames);
  return asked === undefined ? toolHeld ? 'held-tool-request' : null : (asked === 'desktop_browser_open' || asked === 'desktop_browser_steps') ? 'browser-open-request' : 'form-fill-request';
}

/** The browser tool that the person's line itself asks for, when it is in the live pool: the turn holds it from its first call
 *  (no ToolSearch hop). */
export function personAskedBrowserTool(userText: string | undefined, toolNames: readonly string[]): 'desktop_browser_open' | 'desktop_browser_steps' | 'desktop_browser_fill_form' | undefined {
  if ((toolNames.includes('desktop_browser_open') || toolNames.includes('desktop_browser_steps')) && isBrowserOpenRequest(userText)) {
    return toolNames.includes('desktop_browser_open') ? 'desktop_browser_open' : 'desktop_browser_steps';
  }
  if (toolNames.includes('desktop_browser_fill_form') && isFormFillRequest(userText)) return 'desktop_browser_fill_form';
  return undefined;
}

/** What the turn holds from its first call when the person asks to fill a form: the saved-details preview, and the ordinary way for
 *  values written in the chat. With the preview alone the AI was refused every other browser tool it tried. */
export function toolsHeldFor(asked: string | undefined): readonly string[] {
  if (asked === undefined) return [];
  return asked === 'desktop_browser_fill_form' ? [asked, 'desktop_browser_snapshot', 'desktop_browser_steps'] : [asked];
}

/** OP always coordinates; federation.yaml / the els journal may name another HQ coordinator seat. Fail-open to OP alone. */
export function coordinatorSeatSet(declaredHq: () => string | undefined): ReadonlySet<string> {
  const seats = new Set(['OP']);
  try {
    const hq = declaredHq()?.trim().toUpperCase();
    if (hq) seats.add(hq);
  } catch { /* an unreadable declaration leaves OP as the one coordinator */ }
  return seats;
}
