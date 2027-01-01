// ROOMS-BOT-TOOLS — one bot turn of the owner's own room, run by the chat's own turn: the same tools and the same rule of what is asked first. A grant is
// never kept: every question of a room is answered once. An Automation has the look-only list of the chat. Nothing of the turn is kept but the answer.
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import type { AcpServerOptions, AcpTurnContext } from '../acp/server.js';
import { toolPermissionOptions } from '../acp/approval-options.js';
import { automationMayUse } from '../acp/automation-tools.js';
import { writeInputSourceMeta } from '../acp/input-source-meta.js';
import { acpApprovalTitle, createAcpSessionApprovalPolicy, type AcpToolApprovalResult } from '../acp/tool-approval.js';
import { redactSecretText } from '../debug/secret-redaction.js';
import { DESIGN_CHANGE_TOOL } from '../design/design-change-tool.js';
import { toolNeedsFinger } from '../graph-runner/needs-finger.js';
import { askInWords, type AskWords } from '../acp/ask-in-words.js';
import { askDetail, type RoomAskAnswer } from './room-asks.js';
import { ROOM_TURN } from './room-talk.js';
import { holdRoomTurn, leftOutOfRooms, type RoomTurnMaterial } from './room-turn-material.js';

type RunTurn = NonNullable<AcpServerOptions['runTurn']>;
let runner: RunTurn | undefined;
/** Set once by the service (nexus/index.ts): the turn its chat uses. */
export const setRoomTurnRunner = (run: RunTurn | undefined): void => { runner = run; };
export const roomToolsReady = (): boolean => runner !== undefined;

export interface RoomQuestion { /** A page on a phone cannot say yes to it. */ readonly needsFinger: boolean; readonly title: string; readonly detail: string; readonly plain?: AskWords; readonly options: readonly { readonly key: string; readonly label: string }[] }
export interface RoomToolTurn extends RoomTurnMaterial {
  readonly bot: string;
  readonly ask: (question: RoomQuestion) => Promise<RoomAskAnswer>;
  readonly onText?: (soFar: string) => void;
  readonly signal: AbortSignal;
}

/** One plain sentence for the card; the exact input stands folded below it. */
const plainOf = (name: string, args: Record<string, unknown> | undefined): { plain?: AskWords } => {
  const plain = askInWords(name, args);
  return plain ? { plain: { ...plain, ...(plain.vars ? { vars: Object.fromEntries(Object.entries(plain.vars).map(([k, v]) => [k, redactSecretText(v)])) } : {}) } } : {};
};

/** What a person reads at the end: the last words, and before them only parts that show something (a drawn block). */
const answerOf = (parts: readonly string[]): string => {
  const said = parts.map((p) => p.trim()).filter(Boolean);
  return said.filter((p, i) => i === said.length - 1 || p.includes('```')).join('\n\n');
};

/** The front page is read by this tool alone, and only when this argument is given (browser-shared/front-page.ts). */
const readsFrontPage = (name: string, args: Record<string, unknown> | undefined): boolean => /(^|[._])desktop_browser_snapshot$/.test(name) && args?.page !== undefined;

export async function runRoomToolTurn(turn: RoomToolTurn, run: RunTurn | undefined = runner): Promise<string> {
  if (!run) throw new Error('the tools of this room are not ready');
  const sessionId = `${ROOM_TURN}${randomUUID()}`, parts: string[] = [''], refused = new Set<string>(), policy = createAcpSessionApprovalPolicy();
  const show = (): void => { const now = parts.at(-1)!.trim(); if (now) turn.onText?.(answerOf(parts)); };
  const requestApproval: AcpTurnContext['requestApproval'] = async (asked) => {
    const offered = toolPermissionOptions(asked.toolCallId, asked.toolName, 'en', true, asked.toolArgs).filter((o) => o.kind !== 'allow_always');
    const prefix = `${asked.toolCallId}-choice-`;
    const options = offered.map((o, i) => ({ key: o.kind === 'reject_once' ? 'no' : o.optionId.startsWith(prefix) ? `c${i}` : 'yes', label: o.name.slice(0, 40), id: o.optionId }));
    const answer = await turn.ask({ title: acpApprovalTitle(asked.toolName, asked.toolArgs), detail: askDetail(asked.toolArgs), needsFinger: asked.finger === true || toolNeedsFinger(asked.toolName, asked.toolArgs), ...plainOf(asked.toolName, asked.toolArgs), options: options.map(({ key, label }) => ({ key, label })) });
    if (answer === 'timeout' || answer === 'cancelled') return answer;
    const pressed = options.find((o) => o.key === answer);
    return !pressed ? 'cancelled' : pressed.key === 'no' ? 'deny-once' : pressed.key === 'yes' ? 'allow-once' : `choice:${pressed.id.slice(prefix.length)}`;
  };
  const approveTool = async (asked: Parameters<AcpTurnContext['requestApproval']>[0]): Promise<AcpToolApprovalResult> => {
    if (leftOutOfRooms(asked.toolName)) return { allowed: false, reason: 'cancelled' };
    // One reading for one line, however many bots it calls. Whether the line asks about the page is the chat's own rule, applied where the tool runs.
    if (readsFrontPage(asked.toolName, asked.toolArgs)) {
      if (!turn.person || !turn.page || turn.page.read) return { allowed: false, reason: 'cancelled' };
      turn.page.read = true;
    }
    // The drawing tool asks by itself; without a person's line it always does.
    if (!turn.person && asked.toolName !== DESIGN_CHANGE_TOOL) return automationMayUse(asked.toolName, false) ? { allowed: true } : { allowed: false, reason: 'away' };
    return policy.resolve(sessionId, asked, requestApproval, refused);
  };
  const letGo = holdRoomTurn(sessionId, turn);
  try {
    await run({
      sessionId, cwd: homedir(), codexArgs: [], userText: turn.line, promptBlocks: [{ type: 'text', text: turn.line }], audience: 'operator', webClient: true,
      promptMeta: { elanous: { chatWidgets: true, pwaPersonaId: turn.bot, pwaMemoryless: true, ...(turn.person && turn.page && !turn.page.read ? { besidePage: { said: turn.line.length } } : {}) }, ...(turn.person ? {} : writeInputSourceMeta({ kind: 'scheduled', jobId: sessionId })) },
      isAborted: () => turn.signal.aborted,
      push: async (chunk) => { parts[parts.length - 1] += chunk; show(); },
      pushWithMeta: async (chunk, meta) => {
        const replaces = (meta?.elanous as { textOperation?: unknown } | undefined)?.textOperation === 'replace';
        if (replaces) parts.splice(0, parts.length, chunk); else parts[parts.length - 1] += chunk;
        show();
      },
      pushToolCall: async ({ name }) => { if (parts.at(-1)!.trim()) parts.push(''); turn.onStep?.(acpApprovalTitle(name)); },
      pushToolResult: async () => { turn.onStep?.(''); },
      pushSessionUpdate: async () => { turn.onStep?.(); }, pushUsage: async () => { /* counted where every turn is */ },
      requestApproval, approveTool, approvePaidTool: approveTool,
    });
  } finally { letGo(); policy.clearSession(sessionId); }
  return answerOf(parts);
}
