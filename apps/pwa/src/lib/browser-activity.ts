// DESKTOP-SIMPLE-MODE (대표 12-06 18:0x «채팅과 단순 브라우저 — 기본기부터 잘» · 18:1x «브라우저 화면은 명시 클릭했을 때만 ·
// 채팅 안에서 판단할 수 있는 것들이 다 나오면 굳이 브라우저까지 안 넘어가도 된다») — the chat's read of the agent's browser work.
//
// Pure helpers only: the turn's desktop_browser_* tool steps → one browser widget (page title · URL · latest capture · the
// «Using browser · <step>» line · step list · handoff), and the turn's «Worked for Ns» span. Rendered by
// components/chat/BrowserWidget.tsx · ChatMessage.tsx (StepsSummary). Product text is English.
//
// Widget data shape (kept small on purpose so the shared chat widget pieces — value chips · key-region crop · source line —
// can plug in): { title, url, capture, crop, chips[], sources[], steps[], live, step, handoff, elapsedMs, startedAt }.
//
// 세 얼굴: 관측 = data-elanous-browser-widget* attributes (step count · live · handoff) / 판단 근거 = the step list (every
//          browser step the agent took, in order, with its page) / 수복과 인계 = a sign-in · CAPTCHA · 2FA wall marks the
//          widget «Open browser to continue» (the person's hand) — the browser still never opens by itself.

import type { ChatBlock } from './chat-runtime';
import { TOOL_FAILURE_WORDS } from '../../../../src/acp/tool-outcome';
import type { Words } from '@/lib/screen-words';

type ToolBlock = Extract<ChatBlock, { kind: 'tool_use' }>;

/** Facts one desktop_browser_* result carries about the page (attached to its tool_use block by chat-runtime). */
export interface BrowserFacts {
  box?: string;
  recipeBadge?: string;
  shownByRequest?: true;
  url?: string;
  title?: string;
  /** A capture of the page the chat can draw (data: URL of the screenshot the step returned). */
  capture?: string;
  /** The page asks for the person's hand (sign-in · CAPTCHA · 2FA · the agent's own handoff). */
  handoff?: string;
  /** The result said the tab is no longer the person's turn (the person pressed Done · the agent took it back). */
  handedBack?: true;
  /** VIEW-BROWSER-AGENT-TAB A4 — the browser session actor the step ran in (the widget follows its events by seq). */
  session?: string;
}

export interface BrowserWidgetStep { id: string; text: string; status: ToolBlock['status']; url?: string; session?: string; waiting?: true }

export interface BrowserWidgetData {
  box?: string | null;
  shownByRequest?: true;
  title: string | null;
  url: string | null;
  /** Latest capture (frozen on the last one when the turn ends). */
  capture: string | null;
  /** Key region of the capture (CSS pixels of the capture) — filled by the shared crop piece when it lands. */
  crop: { x: number; y: number; w: number; h: number } | null;
  /** Found values (price · date · …) — filled by the shared value-chip piece when it lands. */
  chips: string[];
  /** Pages a finished step reached, in first-seen order (attempts that failed or still run are not sources). */
  sources: string[];
  steps: BrowserWidgetStep[];
  /** A browser step is running now. */
  live: boolean;
  /** The step running now (live) or the last step (done). */
  step: string | null;
  handoff: string | null;
  elapsedMs: number | null;
  /** First browser step's start (the card counts the time on from it while the turn runs). */
  startedAt: number | null;
  /** VIEW-BROWSER-AGENT-TAB A4 — the latest browser session actor of the turn (null = the result named none). */
  session: string | null;
}

const BROWSER_TOOL = /desktop_browser_([a-z_]+)/;

/** The desktop_browser_* verb of a tool name (the ACP path names the tool in its title), or null. */
export function browserVerb(name: string): string | null {
  return BROWSER_TOOL.exec(name)?.[1] ?? null;
}

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);

function hostOf(url: string): string {
  try { return new URL(url).host || url; } catch { return url; }
}

/** The words as written here, in English — for a caller that shows nothing to a person. */
const english: Words = (words, values = {}) => words.replace(/\{(\w+)\}/gu, (whole, key: string) => (Object.hasOwn(values, key) ? String(values[key]) : whole));

/** What the widget says when the page needs the person and gave no words of its own. */
const PAGE_NEEDS_YOU = 'The page needs you';

/** One browser step in a few plain words («Open example.com» · «Click #buy» · «Read the page»). */
export function browserStepWords(name: string, args: Record<string, unknown> | undefined, t: Words = english): string {
  const verb = browserVerb(name) ?? name;
  const a = args ?? {};
  const why = text(a.note) ?? text(a.reason) ?? text(a.intent);
  const sel = text(a.selector);
  const url = text(a.url);
  const target = why ?? sel;
  switch (verb) {
    case 'steps': return t('Run browser steps');
    case 'open': return url ? t('Open {page}', { page: hostOf(url) }) : t('Open a page');
    case 'snapshot': return t('Read the page');
    case 'screenshot': return t('Capture the page');
    case 'click': return target ? t('Click {target}', { target }) : t('Click on the page');
    case 'type': return sel ? t('Type into {field}', { field: sel }) : t('Type into a field');
    case 'wait': return t('Wait for {target}', { target: why ?? text(a.text) ?? sel ?? t('the page to stop changing') });
    case 'scroll': return t('Scroll the page');
    case 'evaluate': return t('Read the page with a script');
    case 'pick': return t('Read the element you picked');
    case 'handoff': return `${t('Hand the page to you')}${why ? ` · ${why}` : ''}`;
    case 'takeover': return t('Take the page back');
    case 'state': return t('Check the browser');
    case 'fill_credential': return t('Sign in with a saved sign-in');
    case 'import_session': return t('Bring a sign-in over');
    case 'fill_otp': return t('Fill the verification code');
    default: return verb.replace(/_/g, ' ');
  }
}

const record = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null);

/**
 * Pure: the page facts in one desktop_browser_* result (`rawOutput` of either chat path: the runtime's body itself, or an ACP
 * `{ output, structured }` envelope). A capture is kept only when it is small enough to sit in the transcript.
 */
export function browserFactsFromOutput(rawOutput: unknown, maxCaptureChars: number): BrowserFacts | null {
  const top = record(rawOutput);
  if (!top) return null;
  const body = record(top.structured) ?? top;
  const facts: BrowserFacts = {};
  const replay = record(body.replay);
  if (body.outcome === 'done' && replay && Number.isSafeInteger(replay.revision) && Number(replay.revision) > 0
    && Number.isSafeInteger(replay.modelCalls) && Number(replay.modelCalls) >= 0)
    facts.recipeBadge = `r${replay.revision} · LLM ${replay.modelCalls}`;
  if (body.shownByRequest === true) facts.shownByRequest = true;
  const url = text(body.url);
  const title = text(body.title);
  const box = text(body.box);
  if (url) facts.url = url;
  if (title) facts.title = title;
  if (box) facts.box = box;
  const session = text(body.actorSession);
  if (session && /^browser-[\w-]{1,80}$/.test(session)) facts.session = session;
  const b64 = text(body.dataB64);
  if (b64 && b64.length <= maxCaptureChars) facts.capture = `data:image/png;base64,${b64}`;
  const h = record(body.handoff);
  const mode = h ? text(h.mode) : null;
  // «handed-off» = the person's turn (sign-in · CAPTCHA · 2FA · the agent asked) · «returned» = the person pressed Done.
  if (mode === 'handed-off') facts.handoff = text(h!.prompt) ?? text(h!.note) ?? PAGE_NEEDS_YOU;
  else if (mode) facts.handedBack = true;
  return Object.keys(facts).length ? facts : null;
}

/** A step that did not work never reads as if it had. */
const stepLine = (step: ToolBlock, t: Words): string => browserStepWords(step.name, step.args, t)
  + (step.status === 'error' ? ` · ${t(TOOL_FAILURE_WORDS[step.failure ?? 'failed'])}` : '');

/** Pure: the turn's browser widget — null when the turn never used the browser (a simple answer stays a simple answer). */
export function browserWidget(blocks: readonly ChatBlock[], streaming: boolean, now: number, words: Words = english): BrowserWidgetData | null {
  const tools = blocks.filter((b): b is ToolBlock => b.kind === 'tool_use' && browserVerb(b.name) !== null);
  if (!tools.length) return null;
  let url: string | null = null;
  let title: string | null = null;
  let capture: string | null = null;
  let handoff: string | null = null;
  let session: string | null = null;
  let box: string | null = null;
  const sources: string[] = [];
  let recipeBadge: string | undefined;
  let shownByRequest = false;
  const steps: BrowserWidgetStep[] = [];
  for (const t of tools) {
    const f = t.browser;
    recipeBadge = t.status === 'done' ? f?.recipeBadge : undefined;
    const stepUrl = text(f?.url) ?? (browserVerb(t.name) === 'open' ? text(t.args?.url) : null);
    // A new page: the old page's title and capture go with it (never one card mixing two pages).
    if (stepUrl && stepUrl !== url) { title = null; capture = null; box = null; shownByRequest = false; }
    if (stepUrl) url = stepUrl;
    if (f?.shownByRequest) shownByRequest = true;
    // Sources = pages a step actually reached (a running or failed open is an attempt, not a page read).
    if (stepUrl && t.status === 'done' && !sources.includes(stepUrl)) sources.push(stepUrl);
    if (f?.title) title = f.title;
    if (f?.box) box = f.box;
    if (f?.capture) capture = f.capture;
    if (f?.session) session = f.session;
    // The person's turn lasts until a result says it is over (a step that says nothing about it keeps it).
    if (f?.handoff) handoff = f.handoff === PAGE_NEEDS_YOU ? words(PAGE_NEEDS_YOU) : f.handoff;
    else if (f?.handedBack) handoff = null;
    steps.push({ ...(browserVerb(t.name) === 'wait' ? { waiting: true as const } : {}), id: t.id, text: stepLine(t, words), status: t.status, ...(stepUrl ? { url: stepUrl } : {}), ...(f?.session ? { session: f.session } : {}) });
  }
  const running = streaming ? tools.filter((t) => t.status === 'running').at(-1) : undefined;
  const starts = tools.map((t) => t.startedAt).filter((v): v is number => typeof v === 'number');
  const ends = tools.map((t) => t.endedAt ?? (streaming && t.status === 'running' ? now : undefined)).filter((v): v is number => typeof v === 'number');
  const elapsedMs = starts.length && ends.length ? Math.max(0, Math.max(...ends) - Math.min(...starts)) : null;
  return {
    ...(shownByRequest ? { shownByRequest: true as const } : {}),
    box, title, url, capture, crop: null, chips: recipeBadge ? [recipeBadge] : [], sources, steps,
    live: !!running,
    step: running ? browserStepWords(running.name, running.args, words) : steps.at(-1)?.text ?? null,
    handoff, elapsedMs, startedAt: starts.length ? Math.min(...starts) : null, session,
  };
}

/** Pure: how long the turn worked on its tool steps (first start → last end), or null when the steps carry no times. */
export function workedForMs(blocks: readonly ChatBlock[], turnStartedAt?: number, turnEndedAt?: number): number | null {
  const tools = blocks.filter((b): b is ToolBlock => b.kind === 'tool_use');
  const starts = tools.map((t) => t.startedAt).filter((v): v is number => typeof v === 'number');
  const ends = tools.map((t) => t.endedAt).filter((v): v is number => typeof v === 'number');
  if (!starts.length || !ends.length) return null;
  // CUSTOMER-A-REHEARSAL-1208 — the turn's own start (the assistant message's timestamp) counts when it precedes the first tool:
  // a 35 s turn whose one tool ran for a second read «Worked for 1s». A restored message (timestamp after the tools, or 0)
  // keeps the tool span.
  const first = Math.min(...starts);
  const startKnown = typeof turnStartedAt === 'number' && turnStartedAt > 0 && turnStartedAt <= first;
  const from = startKnown ? turnStartedAt : first;
  // CUSTOMER-A-WORKED-FOR (예행 3 D13) — a live turn knows its own end (the answer after the last tool): the whole turn counts.
  const last = Math.max(...ends);
  const to = startKnown && typeof turnEndedAt === 'number' && turnEndedAt >= last ? turnEndedAt : last;
  return Math.max(0, to - from);
}

/** «57s» · «2m 5s» · «1h 3m» — the «Worked for …» words. */
export function durationWords(ms: number, korean = false): string {
  const s = Math.max(1, Math.round(ms / 1000));
  if (korean) {
    const parts: Array<[number, string]> = [[Math.floor(s / 3600), '시간'], [Math.floor((s % 3600) / 60), '분'], [s < 3600 ? s % 60 : 0, '초']];
    return parts.filter(([n]) => n > 0).map(([n, unit]) => `${n}${unit}`).join(' ');
  }
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m}m ${s % 60}s` : `${m}m`;
  return m % 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${Math.floor(m / 60)}h`;
}

// ---- the chat ⇄ desktop words of the widget ----

/** Window event: stop the running turn (the widget's Stop · the desktop browser toolbar's Stop) — ChatLayout listens. */
export const CHAT_STOP_EVENT = 'elanous:chat-stop';
/** Window event the desktop sends into the page: its side browser opened/closed (detail { open }) — the widget shrinks. */
export const BROWSER_SIDE_EVENT = 'elanous:desktop-browser';
/** The window property the desktop keeps current next to that event, so a card made later reads the state it missed. */
export const BROWSER_SIDE_FLAG = '__elanousSideBrowserOpen';

/** Whether the desktop's side browser is open now (false outside the desktop / before it said anything). */
export function sideBrowserOpen(win: object | null = typeof window === 'undefined' ? null : window): boolean {
  return !!win && (win as Record<string, unknown>)[BROWSER_SIDE_FLAG] === true;
}
/** Console line the desktop reads: open the side browser beside the chat on the agent's tab (the widget was clicked). */
export const BROWSER_WIDGET_LINE = 'elanous-browser-widget ';

export function requestChatStop(win: { dispatchEvent(e: Event): boolean; CustomEvent?: typeof CustomEvent } | null = typeof window === 'undefined' ? null : window): void {
  if (!win) return;
  // The window's own event class (a page in another realm refuses a foreign Event).
  const Ctor = win.CustomEvent ?? CustomEvent;
  win.dispatchEvent(new Ctor(CHAT_STOP_EVENT, { detail: { from: 'browser-widget' } }));
}

/** The line the widget writes for the desktop: «expand» shows the side browser on the agent's tab · «cover» / «uncover»
 *  (DESKTOP-HTML-WIDGET-INLINE-RENDER W3) = a chat card went full screen: the side browser steps aside until it comes back. */
export function browserWidgetLine(kind: 'expand' | 'cover' | 'uncover'): string {
  return `${BROWSER_WIDGET_LINE}${JSON.stringify({ kind })}`;
}

/** A new human message ends a visible page wait before the normal chat queue accepts the message. */
export function stopBrowserWaitForMessage(controller: AbortController | null, doc: Pick<Document, 'querySelector'> | null = typeof document === 'undefined' ? null : document): boolean {
  if (!doc?.querySelector?.('[data-elanous-browser-wait="running"]')) return false;
  controller?.abort(new Error('new-message'));
  requestChatStop();
  return true;
}
