// SHARE-AND-KEY-TURNS-ASK-NOBODY — `/v1/prompt` and `/v1/prompt/stream` had no question before any tool. A turn that comes
// there with a phone's or a browser's key, or as a share, may carry somebody else's words (a picture, a page). Nobody can be
// asked on that road, so it follows the chat's rules with every question answered «no»: reading and drawing run, a command
// runs in the closed place only, and everything else is not run. Callers at this computer without those marks are as before.
// 세 얼굴: 관측 = `acp.approval nobody-to-ask` / 판단 근거 = the list below / 인계 = one line that sends the person to the chat.
import { acpApprovalGatedDispatch } from './core-turn-bridge.js';
import { plainShellCommand } from './look-only-command.js';
import type { AcpTurnContext } from './server.js';
import { matchPhoneKey } from '../auth/phone-keys.js';
import { requestDevice } from '../nexus/api/request-device.js';
import type { CoreTurnDispatchTool } from '../core-turn/types.js';
import { cameFromOutside } from '../hq-door/outside.js';
import { debug } from '../debug/log.js';

export const NOBODY_TO_ASK = 'Nobody can be asked on this road, so this was NOT done and nothing changed. Do not try another way. Answer with what you can, then add one line in the person\'s language: «이 일은 대화에서 허락해 주시면 할게요».';

/** What runs there without anybody's yes: it reads, looks or draws in the chat. A tool not named here does not run. */
export const RUNS_THERE: ReadonlySet<string> = new Set(['Read', 'Grep', 'WebSearch', 'firecrawl', 'KnowledgeQuery', 'capability_search',
  'NotesSearch', 'NotesRead', 'PlacesNear', 'memory_recall', 'self_recall', 'context_now', 'fact_check', 'ops_status', 'logs_query', 'app_code', 'release_status',
  'ops_seats', 'decisions_pending', 'elanous_skills_list', 'BrowserRead', 'WebTerminalList', 'WebTerminalSnapshot', 'WebTerminalScreenshot',
  'LiveCameraFrame', 'PtyShellPoll', 'PtyShellList', 'PtyShellSnapshot', 'PtyShellScreenshot', 'AcpSessionList', 'AcpSessionStatus',
  'creative_jobs', 'creative_cost', 'Plan', 'MarkStepDone', 'AskUserQuestion', 'app_card',
  // Finding a tool reads a list; a picture of this very chat becomes a new one at the person's own account, for nothing extra.
  'ToolSearch', 'EditPicture']);

// HQ-OUTSIDE — a turn that came through the outside door of a headquarters. Whoever holds that page (a stolen window too) reaches what the door is open
// for and no more: no command, not even in the closed place; no look at a terminal, at the camera or at a page of the person's own signed-in browser,
// which ask the finger of their own. A list of its own, so that a tool added above is not open to the outside by that.
export const RUNS_FROM_OUTSIDE: ReadonlySet<string> = new Set(['Read', 'Grep', 'WebSearch', 'firecrawl', 'KnowledgeQuery', 'capability_search',
  'NotesSearch', 'NotesRead', 'memory_recall', 'self_recall', 'context_now', 'fact_check', 'ops_status', 'release_status', 'ops_seats', 'decisions_pending',
  'elanous_skills_list', 'creative_jobs', 'creative_cost', 'Plan', 'MarkStepDone', 'AskUserQuestion', 'app_card']);
export const NOT_FROM_OUTSIDE = 'This chat is used from outside the headquarters, so this was NOT done and nothing changed. Do not try another way. Answer with what you can, then add one line in the person\'s language: «이 일은 밖에서는 할 수 없어요. 본부 컴퓨터에서 이어서 시켜 주세요.»';

/** The tools that open a file by its path: from outside only inside what `reads` allows (src/boot/daemon-tools/outside-reads.ts). */
const READS: ReadonlySet<string> = new Set(['Read', 'Grep']);
export const NOT_READ_FROM_OUTSIDE = 'This chat is used from outside the headquarters, so this was NOT read: only files attached to this chat and the folder of its project can be read. Do not try another way. Answer with what you can, then add one line in the person\'s language: «그 파일은 밖에서는 볼 수 없어요. 이 대화에 붙여 주시면 읽을게요.»';

/** Who can be asked before a tool runs. `false`: the person at this computer, as ever. `true`: nobody. `'outside'`: nobody, and the words came through the outside door. */
export type NobodyToAsk = boolean | 'outside';

// SHARE-FETCHES-ONLY-NAMED — a shared thing may say «read my note and open this address with it in the name». In a share
// turn a page is fetched only from an address that stands in what was shared, or that a search of this turn found.
const FETCHES: ReadonlySet<string> = new Set(['firecrawl', 'BrowserRead']);
export const ADDRESS_NOT_NAMED = 'This address was NOT opened: here only an address that is written in what the person sent, or that a search of this turn found, can be opened. Do not try another spelling. Answer with what you can.';

/** One address as it is compared: the host without «www.», the path and the query. Null when it is none. */
function asAddress(value: string): string | null {
  const text = value.replace(/[.,;:!?)\]}>'"]+$/u, '');
  try {
    const url = new URL(/^https?:\/\//iu.test(text) ? text : `https://${text}`);
    return url.hostname.includes('.') ? `${url.hostname.replace(/^www\./u, '')}${url.port ? `:${url.port}` : ''}${url.pathname.replace(/\/+$/u, '')}${url.search}` : null;
  } catch { return null; }
}
const addressesIn = (text: string): string[] => (text.match(/https?:\/\/[^\s"'<>\\]+|(?<![@\w.-])(?:[\w-]+\.)+[a-z]{2,}(?:\/[^\s"'<>\\]*)?/giu) ?? [])
  .map(asAddress).filter((address): address is string => !!address);

const shared = new WeakSet<Request>();
export const isShared = (request: Request): boolean => shared.has(request);
/** The share door's own inner step: whatever key it carries, what it brings is a shared thing. */
export const markShared = (request: Request): void => { shared.add(request); };

/** A share, a phone's key, or a browser (it sends where it came from). The command line, loops and seats send neither. */
export function comesFromPhoneBrowserOrShare(request: Request, relay = false): boolean {
  if (relay || shared.has(request)) return true;
  if (request.headers.has('origin') || request.headers.has('sec-fetch-site')) return true;
  const key = /^Bearer (.+)$/u.exec(request.headers.get('authorization') ?? '')?.[1]?.trim();
  return !!key && !!matchPhoneKey(key, { device: requestDevice(request) });
}

/** What a turn that this request starts must be told. The key of the outside door decides first and alone: nothing else the request says makes it less. */
export const nobodyToAskOf = (request: Request, relay = false): NobodyToAsk => cameFromOutside(request) ? 'outside' : comesFromPhoneBrowserOrShare(request, relay);

export function nobodyToAskDispatch(turn: { sessionId: string; userText: string; signal: AbortSignal; shared?: boolean; outside?: boolean; reads?: (tool: string, args: Record<string, unknown>) => boolean }, dispatch: CoreTurnDispatchTool): CoreTurnDispatchTool {
  const narrow = turn.shared || turn.outside, runs = turn.outside ? RUNS_FROM_OUTSIDE : RUNS_THERE;
  const named = new Set(narrow ? addressesIn(turn.userText) : []);
  const not = (tool: string): unknown => {
    debug.log('acp.approval', 'nobody-to-ask', { sessionId: turn.sessionId, tool, ...(turn.outside ? { outside: true } : {}) });
    if (turn.outside) return { error: READS.has(tool) ? NOT_READ_FROM_OUTSIDE : NOT_FROM_OUTSIDE, code: 'not-from-outside' };
    return { error: NOBODY_TO_ASK, code: 'nobody-to-ask' };
  };
  return async (name, args, ctx) => {
    if (narrow && FETCHES.has(name) && args.url !== undefined && !named.has(asAddress(String(args.url)) ?? '')) {
      debug.log('acp.approval', 'address-not-named', { sessionId: turn.sessionId, tool: name });
      return { error: ADDRESS_NOT_NAMED, code: 'address-not-named' };
    }
    if (turn.outside && READS.has(name) && turn.reads?.(name, args) !== true) return not(name);
    if (runs.has(name)) {
      const result = await dispatch(name, args, ctx);
      if (narrow && name === 'WebSearch') for (const found of addressesIn(JSON.stringify(result ?? ''))) named.add(found);
      return result;
    }
    if (turn.outside || !plainShellCommand(name, args)) return not(name);
    // The chat's own gate: a command runs in the closed place; whatever it would ask is answered «no».
    let asked = false;
    const turnCtx = { sessionId: turn.sessionId, audience: 'operator', webClient: true, userText: turn.userText, promptMeta: {},
      isAborted: () => turn.signal.aborted, approveTool: async () => { asked = true; return { allowed: false, reason: 'denied' }; } } as unknown as AcpTurnContext;
    const result = await acpApprovalGatedDispatch(turnCtx, dispatch, turn.signal)(name, args, ctx);
    return asked ? not(name) : result;
  };
}
