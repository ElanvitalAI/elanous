/**
 * APP-BUILD-NATURAL-ROUTE-DETERMINISTIC — plugin-declared intent → forced first route.
 *
 * Manifest route tools are always deferred (tier-flip `manifestRoute`), so a one-line app request
 * reached app_build only if the model chose to call ToolSearch and its paraphrase hit a trigger.
 * The same ticketing line therefore picked app_build once and Bash/deploy-check the next time.
 *
 * Policy lives here, in the plugin layer. Core only asks «does a plugin pin this turn?» and, when
 * it does, exposes that one route tool on the first request with a named tool choice — the same
 * mechanism as the named-skill → skill_exec route. A pin applies only when the pinned plugin tool
 * is in the turn's live pool; otherwise nothing is forced and the ordinary pool is untouched.
 */
import type { LLMToolSpec } from '../../llm/tool-spec.js';
import { talkTrimPolicy, trimAsk } from '../../video-pipeline/recipes/talk-trim-plan.js';
import { remindsAsk, scheduleAskInChat, scheduleLineWords } from '../../domains/schedule-line.js';
import { APP_BUILD_PLUGIN_ID, APP_BUILD_TOOL_NAME, classifyAppBuildIntent } from './app-build-autofill.js';

/** force = expose and make it the named first tool · expose = only put it in the pool (model still decides). */
export type TurnRoutePinMode = 'force' | 'expose';

/** The person's line before this one and the answer to it, for a line that only goes on with them («응», «9시»). */
export interface TurnBefore { asked?: string; answered?: string }

export interface TurnRoutePin {
  /** Absent = a core tool, not a plugin's. */
  pluginId?: string;
  toolName: string;
  /** Observation label for the pinned route. */
  reason: string;
  /** undefined = this pin does not apply to the line. */
  mode(line: string, before?: TurnBefore): TurnRoutePinMode | undefined;
  /** An exposed pin is not a research question either: the turn stays an ordinary one. */
  staysOrdinary?: boolean;
  /** Only for a line a person typed: the text of an Automation that runs by itself may name its own time. */
  personOnly?: boolean;
  /** One line for the model on this turn. */
  note?(mode: TurnRoutePinMode): string;
}

export interface TurnRoutePinDecision {
  tool: LLMToolSpec;
  pluginId?: string;
  reason: string;
  mode: TurnRoutePinMode;
  /** The research route is skipped: the pin is forced, or it asked for an ordinary turn. */
  skipsResearch: boolean;
  note?: string;
}

/** Explicit opt-outs win over the creation cue («앱 만들지 말고 …», «don't build an app»). */
const APP_BUILD_OPT_OUT = /((?:만들|생성하|구축하|개발하|제작하)지\s*(?:말|마|않)|\b(?:don'?t|do not|never|without)\s+(?:build|create|make|develop|building|creating|making)\b)/i;

export function wantsAppBuildRoute(line: string): boolean {
  return classifyAppBuildIntent(line) && !APP_BUILD_OPT_OUT.test(line);
}

/** Work about code/ops rather than a user-facing product (tests, prompts, docs, checks) never forces app_build. */
const NOT_A_PRODUCT = /(테스트|시험|프롬프트|문서|주석|설명서|스크립트|함수|클래스|모듈|확인|점검|상태|로그|\b(?:tests?|unit|specs?|prompts?|docs?|documentation|readme|scripts?|functions?|class|modules?|sure|check|status|running|logs?|logging)\b)/i;
/** Nouns that are themselves a user-facing product. */
const PRODUCT_NOUN = /(앱|어플|애플리케이션|어플리케이션|웹앱|웹사이트|홈페이지|사이트|\b(?:apps?|application|web ?app|website|site)\b)/i;
/** «서비스·시스템·플랫폼» are a product only next to something end users do there. */
const GENERIC_NOUN = /(서비스|시스템|플랫폼|\b(?:service|system|platform)\b)/i;
const USER_DOMAIN = /(예약|예매|티켓|티케팅|쇼핑|주문|게시판|커뮤니티|회원|신청|접수|강습|수강|\b(?:booking|reservations?|tickets?|ticketing|shop(?:ping)?|store|orders?|community|signups?|members?)\b)/i;

/** The person asks for research as a step of the request («리서치해서 … 만들어줘»): that step must not be skipped. */
const EXPLICIT_RESEARCH_ASK = /(리서치|조사|찾아보|검색해|알아보|분석해|\b(?:research|investigate|look\s*up|search)\b)/i;

/** High confidence → force; any other app-creation cue → expose only; otherwise no pin. An app line that asks for
 *  research is exposed, never forced (#38215 REVIEW-2): the research runs and the app route is offered after it. */
export function appBuildRouteMode(line: string): TurnRoutePinMode | undefined {
  if (!wantsAppBuildRoute(line)) return undefined;
  if (NOT_A_PRODUCT.test(line) || EXPLICIT_RESEARCH_ASK.test(line)) return 'expose';
  return PRODUCT_NOUN.test(line) || (GENERIC_NOUN.test(line) && USER_DOMAIN.test(line)) ? 'force' : 'expose';
}

export const TURN_ROUTE_PINS: readonly TurnRoutePin[] = [
  { pluginId: APP_BUILD_PLUGIN_ID, toolName: APP_BUILD_TOOL_NAME, reason: 'app-build-intent', mode: appBuildRouteMode },
  // «매주 월요일 아침에 쓰레기 버리라고 해 줘» is no work for an AI: it was asked «when?» for an Automation. Before the schedule pin, which takes the same words.
  { toolName: 'remind_me', reason: 'remind-ask', staysOrdinary: true, personOnly: true, mode: (line) => (remindsAsk(line) ? 'expose' : undefined), note: () => scheduleLineWords().remind },
  // MOTION-TRIMS-TALK-BY-WORDS — «이 영상에서 군더더기 말을 빼고 자막을 넣어 줘»: work on a file of the person, no research.
  { toolName: 'film_trim', reason: 'film-trim-ask', staysOrdinary: true, personOnly: true, mode: (line) => (trimAsk(line) ? 'expose' : undefined), note: () => talkTrimPolicy.line.note.ko },
  // CHAT-SCHEDULE-LINE-ROAD — «매주 월요일 9시에 …» was answered as web research, without the schedule tool.
  {
    toolName: 'propose_schedule', reason: 'schedule-ask', staysOrdinary: true, personOnly: true,
    mode: (line, before) => { const ask = scheduleAskInChat(line, before); return ask === 'set' ? 'force' : ask === 'when' ? 'expose' : undefined; },
    note: (mode) => (mode === 'force' ? `${scheduleLineWords().propose} Keep all requested work in the automation, including work that precedes a reminder.` : scheduleLineWords().ask_when),
  },
];

/** Tokens shaped like a work-cell id. Only a candidate: whether it IS a cell is the ledger's answer (`registeredCellIds`). */
const CELL_ID_CANDIDATE = /\b[A-Z][A-Z0-9]*(?:[-_][A-Z0-9]+)+\b/g;

/** Remove the tokens the cell ledger knows («APP-BUILD-TOOLS-IN-DAEMON-TURN» names a ticket, not an app request). A
 *  person's own noun («WEB-APP 만들어줘») is not a registered cell and stays. Ledger unreadable (null) → line unchanged. */
export function stripRegisteredCellIds(line: string, registered: (ids: readonly string[]) => ReadonlySet<string> | null): string {
  const candidates = [...new Set(line.match(CELL_ID_CANDIDATE) ?? [])];
  if (!candidates.length) return line;
  let known: ReadonlySet<string> | null;
  try { known = registered(candidates); } catch { known = null; }
  if (!known?.size) return line;
  return line.replace(CELL_ID_CANDIDATE, (token) => (known.has(token) ? ' ' : token));
}

export interface TurnRoutePinContext {
  /** The seat this turn runs in (OP · TC · …), null/undefined = no seat (member web chat, desktop chat).
   *  A seat turn carries org text — mail, scheduled notices, crown orders to delegate («TC 에게 … 만들라고 해») — so a
   *  pin there only exposes its route: forcing it handed the DIRECTOR a turn whose one tool was app_build
   *  (DIR-ROUTE-PIN-COORD · 12-19 live: a scheduled auto-turn naming cell APP-BUILD-TOOLS-IN-DAEMON-TURN). */
  seat?: string | null;
  /** Cell-ledger membership for id-shaped tokens (DIR-ROUTE-PIN-COORD). Omitted = no stripping (old behaviour). */
  registeredCellIds?: (ids: readonly string[]) => ReadonlySet<string> | null;
  before?: TurnBefore;
  /** The turn was started by a schedule or another program, not by a person. */
  machine?: boolean;
}

/** First matching pin whose exact plugin route tool is in `tools`; undefined leaves the turn unchanged. */
export function resolveTurnRoutePin(
  userText: string | undefined,
  tools: readonly LLMToolSpec[],
  pins: readonly TurnRoutePin[] = TURN_ROUTE_PINS,
  context: TurnRoutePinContext = {},
): TurnRoutePinDecision | undefined {
  const raw = userText?.trim();
  if (!raw) return undefined;
  const line = context.registeredCellIds ? stripRegisteredCellIds(raw, context.registeredCellIds).trim() : raw;
  if (!line) return undefined;
  const seatTurn = !!context.seat?.trim();
  for (const pin of pins) {
    if (pin.personOnly && context.machine) continue;
    const tool = tools.find((candidate) => candidate.name === pin.toolName && candidate.pluginId === pin.pluginId);
    const verdict = tool ? pin.mode(line, context.before) : undefined;
    const mode = verdict === 'force' && seatTurn ? 'expose' : verdict;
    if (tool && mode) {
      // a seat's line carries org text: its pin only offers the tool, so it says nothing to the model and skips nothing
      const note = seatTurn ? undefined : pin.note?.(mode);
      return { tool, ...(pin.pluginId ? { pluginId: pin.pluginId } : {}), reason: pin.reason, mode, skipsResearch: mode === 'force' || (!seatTurn && pin.staysOrdinary === true), ...(note ? { note } : {}) };
    }
  }
  return undefined;
}
