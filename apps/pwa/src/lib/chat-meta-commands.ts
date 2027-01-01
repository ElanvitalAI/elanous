import type { ChatMessage } from './chat-message-types';
import type { DaemonClient } from './daemon-client';
import { forkSession } from './daemon-session';
import { forkConversation, userTurns } from './chat-fork';
import { SessionsStoreApi } from './sessions-store-api';
import { debugLog } from './debug';
import { fetchBudgetStatus, type BudgetStatusBody } from './budget-status';
import { remainingLines, statusText, type UsageBody } from './chat-status';
import { fetchDaemonModelTier, type DaemonHttpConfig } from './model-tier-sync';
import { isLlmTierProvider, lookupLlmTierSpec } from './model-tier-spec';
import { handleModelCommand, parseModelCommand } from './chat-model-commands';
import { handleSessionCommand, parseSessionCommand } from './chat-session-commands';
import { handleChatMemoryless, handleChatPersona } from './chat-persona';
import { randomId } from './random-id';
import { harnessAskText } from './chat-harness-ask';
import { submitGraph } from './intake-front-door-api';
import { samePane } from '@/lib/desktop-work-embed';
import { runSkillExec } from './skill-exec-client';

export interface MetaResult {
  text: string; // rendered as a `meta` message
  newSessionId?: string; // if :fork or :session changes id
  harnessAsk?: { acceptanceId: string };
}

export interface ChatRuntimeContext {
  personaId?: string;
  client: DaemonClient;
  sessionId: string;
  provider: string;
  setSessionId: (id: string) => void;
  /** Daemon HTTP settings for `:budget`. Injected when the caller has them
   *  outside this context (tests, or a surface that does not hold DaemonConfig). */
  daemon?: DaemonHttpConfig;
  /** Current screen message buffer. `:history` summarizes this; it does not
   *  query the server. */
  messages?: readonly ChatMessage[];
  /** Ephemeral turn (side question): never create a persisted session in the list. */
  ephemeral?: boolean;
}

const HISTORY_DEFAULT_N = 10;
const HISTORY_PREVIEW_CHARS = 80;
const EMPTY_HISTORY_TEXT = '아직 대화가 없습니다';
const BUDGET_UNREAD_TEXT = '예산 상태를 읽지 못했습니다';
const USAGE_UNREAD_TEXT = '남은 양을 읽지 못했습니다';
interface PendingWish {
  id: string;
  baseUrl: string;
  sessionId: string;
  text: string;
  ref: string;
}

const WISH_PENDING_PREFIX = 'elanous:wish:pending:';

// 출처: #39459 JUD-B HOLD #124078 — :wish 가 저장하는 id 는 secure 원점의 UUID 와
// insecure(http 랜) 원점의 generateSessionId 폴백 `s-<ts36>-<hex16>`(OP #123699 ·
// daemon-session.ts fallbackRandomHex64) 두 형식이다. pending/retry 도 같은
// 집합을 수용한다 — 소유권(baseUrl/sessionId/ref) 검사는 그대로다.
const WISH_PENDING_ID_RE = /^(?:[0-9a-f-]{36}|s-[0-9a-z]{1,16}-[0-9a-z]{1,16})$/i;

function pendingWish(id: string): PendingWish | undefined {
  if (!WISH_PENDING_ID_RE.test(id)) return undefined;
  const raw = localStorage.getItem(`${WISH_PENDING_PREFIX}${id}`);
  if (!raw) return undefined;
  const value: unknown = JSON.parse(raw);
  if (!value || typeof value !== 'object') return undefined;
  const wish = value as Record<string, unknown>;
  if (wish.id !== id || typeof wish.baseUrl !== 'string' || typeof wish.sessionId !== 'string'
    || typeof wish.text !== 'string' || typeof wish.ref !== 'string'
    || !wish.ref.startsWith(`${wish.sessionId}:`) || !wish.ref.endsWith(`:${id}`)) return undefined;
  return { id, baseUrl: wish.baseUrl, sessionId: wish.sessionId, text: wish.text, ref: wish.ref };
}

function pendingWishes(baseUrl: string, sessionId: string): PendingWish[] {
  const wishes: PendingWish[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key?.startsWith(WISH_PENDING_PREFIX)) continue;
    try {
      const wish = pendingWish(key.slice(WISH_PENDING_PREFIX.length));
      if (wish?.baseUrl === baseUrl && wish.sessionId === sessionId) wishes.push(wish);
    } catch { /* A corrupt entry does not hide other pending wishes. */ }
  }
  return wishes;
}

async function fetchChatStatusJson(cfg: DaemonHttpConfig | undefined, path: string): Promise<unknown | null> {
  if (!cfg?.baseUrl) return null;
  try {
    const res = await fetch(`${cfg.baseUrl.replace(/\/$/, '')}${path}`, {
      headers: cfg.token ? { authorization: `Bearer ${cfg.token}` } : {},
    });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

async function readUsage(cfg: DaemonHttpConfig | undefined): Promise<UsageBody | undefined> {
  const body = await fetchChatStatusJson(cfg, '/v1/usage');
  if (!body || typeof body !== 'object' || !('ok' in body) || body.ok !== true
    || !('rows' in body) || !Array.isArray(body.rows)) return undefined;
  return body as UsageBody;
}

async function readCurrentModel(cfg: DaemonHttpConfig | undefined, provider: string): Promise<{ provider: string; model?: string }> {
  const [selection, tier] = await Promise.all([
    fetchChatStatusJson(cfg, '/v1/setup/llm-providers'),
    cfg?.baseUrl ? fetchDaemonModelTier(cfg) : null,
  ]);
  const active = selection && typeof selection === 'object' && 'activeProvider' in selection
    && typeof selection.activeProvider === 'string' && selection.activeProvider
    ? selection.activeProvider : provider;
  return { provider: active,
    ...(selection && isLlmTierProvider(active) && tier?.llm
      ? { model: lookupLlmTierSpec(active, tier.llm).model } : {}) };
}

export function formatBudgetLine(body: BudgetStatusBody): string {
  const usd = Number.isFinite(body.monthSoFarUsd) ? body.monthSoFarUsd : 0;
  return `budget ${body.monthYYYYMM}: $${usd.toFixed(2)} · 알림 ${body.notifyAtPct}%`;
}

export function formatHistoryLines(
  messages: readonly ChatMessage[],
  n = HISTORY_DEFAULT_N,
): string {
  if (messages.length === 0) return EMPTY_HISTORY_TEXT;
  const recent = messages.slice(Math.max(0, messages.length - n));
  return recent
    .map((message) => `${message.role}: ${message.text.slice(0, HISTORY_PREVIEW_CHARS)}`)
    .join('\n');
}

export const META_COMMANDS: readonly { name: string; description: string; descriptionKey: string }[] = [
  { name: 'help', description: '이 도움말 보기', descriptionKey: 'Show command help' },
  { name: 'permissions', description: '스카이다이브 권한 페이지 열기 (/permissions)', descriptionKey: 'Open the skydive permissions page' },
  { name: 'session', description: '현재 대화 ID 보기', descriptionKey: 'Show the conversation ID' },
  { name: 'remaining', description: '계정별 남은 양과 초기화 시각 보기', descriptionKey: 'Show remaining usage and reset times' },
  { name: 'status', description: '현재 대화·모델·데몬 판·남은 양 보기', descriptionKey: 'Show conversation, model, daemon version and usage' },
  { name: 'fork', description: '현재 대화를 복사해 새 대화로 분기', descriptionKey: 'Copy this conversation to a new branch' },
  { name: 'new', description: '빈 새 대화 열기 (이전 대화는 그대로)', descriptionKey: 'Start an empty conversation and keep this one' },
  { name: 'rewind', description: 'N개 사용자 턴 이전으로 분기 (/rewind N)', descriptionKey: 'Branch before N user turns (/rewind N)' },
  { name: 'undo', description: '마지막 사용자 턴 이전으로 분기', descriptionKey: 'Branch before the last user turn' },
  { name: 'budget', description: '이번 달 지출과 알림 기준 보기', descriptionKey: 'Show monthly spending and alert limits' },
  { name: 'history', description: '최근 N개 로컬 대화 요약 (기본 10개, 역할: 앞 80자)', descriptionKey: 'Summarize recent local conversations' },
  { name: 'clear', description: '로컬 대화 기록 지우기', descriptionKey: 'Clear local conversation history' },
  { name: 'sessions', description: '최근 대화 목록 보기 (/sessions [N])', descriptionKey: 'Show recent conversations (/sessions [N])' },
  { name: 'resume', description: '대화 이어가기 (/resume <id 앞자리>)', descriptionKey: 'Resume a conversation (/resume <ID prefix>)' },
  { name: 'persona', description: '이 대화의 페르소나 보기·고르기·빼기 (/persona [이름|-])', descriptionKey: 'Show, choose or remove a persona' },
  { name: '기억없이', description: '«기억 없이» 켜기·끄기·보기 (/기억없이 [켬|끔]) — 켜면 고른 봇의 수첩을 읽지도 쓰지도 않습니다', descriptionKey: 'Toggle memoryless mode on, off or show it' },
  { name: 'memoryless', description: '«기억 없이» 켜기·끄기·보기 (영문 별칭 /memoryless [on|off])', descriptionKey: 'Toggle memoryless mode (English alias)' },
  { name: 'model', description: '모델 티어 보기·바꾸기 (/model <티어|별칭>)', descriptionKey: 'Show or change the model tier' },
  { name: 'reasoning', description: '추론 단계 보기·설정 안내 (/reasoning <low|medium|high>)', descriptionKey: 'Show reasoning level and setup' },
  { name: 'provider', description: '프로바이더 보기·바꾸기 (/provider next|use <이름>)', descriptionKey: 'Show or switch the provider' },
  { name: 'wish', description: '소원을 카드로 남기기 (:wish <소원 한 줄> · :wish --pending · :wish --retry <작업 ID>)', descriptionKey: 'Save a wish as a card' },
  { name: 'run-skill', description: '이름을 댄 스킬 하나 바로 실행 (/run-skill <이름> <할 일>)', descriptionKey: 'Run one named skill with a task' },
];

const LOCAL_META_NAMES = ['help', 'session', 'fork', 'budget', 'history', 'clear', 'wish'] as const;
const HELP_TEXT = [
  '메타 명령(:이름 또는 /이름) (Meta commands):',
  ...META_COMMANDS.map(({ name, description }) => `  ${(LOCAL_META_NAMES as readonly string[]).includes(name) ? ':' : '/'}${name.padEnd(16)}${description}`),
].join('\n');

// TUI src/chat/index.ts SLASH_COMMANDS names + aliases (not imported into the PWA bundle).
// Recheck: bun test apps/pwa/src/lib/chat-runtime.meta.test.ts -t 'keeps the local TUI-name snapshot'
const TUI_SLASH_NAMES = new Set([
  'help', '?', 'resume', 'clear', 'cls', 'status', 'st', 'now', 'wish',
  'remaining', 'setup', 'quit', 'q', 'exit', 'run-skill', 'rs', 'run',
  'ad', 'design', 'design-check', 'decide', 'dec',
  'local', 'll', 'session', 'sess', 'persona', 'fork', 'new', 'rewind',
  'resume-turn', 'context', 'ctx', 'paste', 'sync', 's', 'plugin',
  'plugins', 'widget', 'widgets', 'log', 'loops', 'board', 'memory', 'mem', 'export',
  'delta', 'diffs', 'theme', 'debug', 'api-allow', 'api',
  'prompt', 'prompts', 'history', 'hist', 'inputs', 'research', 'rsh',
  'harness', 'plan', 'chat', 'dashboard', 'dash', 'telegram', 'tg',
  'tablet', 'surface', 'term', 'terminal', 'side', 'claude', 'codex', 'gemini',
  'acp', 'conv', 'handoff', 'agent-room', 'showroom', 'sr', 'reply',
  'capture', 'inject', 'relay', 'lane', 'control', 'default', 'qc',
  'directive',
]);
const PWA_MODEL_ALIASES: Readonly<Record<string, string>> = {
  m: 'model', r: 'reasoning', think: 'reasoning', p: 'provider',
  rs: 'run-skill', run: 'run-skill',
};
const UNSUPPORTED_TUI_SLASH_NAMES = new Set([...TUI_SLASH_NAMES].filter((name) =>
  name !== 'harness' && !Object.hasOwn(PWA_MODEL_ALIASES, name) && !META_COMMANDS.some((command) => command.name === name),
));
const LEGACY_META_SLASH_NAMES = LOCAL_META_NAMES.filter((name) => name !== 'wish').map((name) => `/${name}`).join(' ');

async function forkFromCommand(
  command: 'fork' | 'rewind' | 'undo',
  args: string[],
  ctx: ChatRuntimeContext,
): Promise<MetaResult> {
  const turns = userTurns(ctx.messages ?? []);
  const fail = (outcome: string, text: string): MetaResult => {
    debugLog('webterm.chat.fork', { command, outcome, sessionId: ctx.sessionId });
    return { text };
  };
  if (command === 'fork' && args.length > 0) return fail('invalid', '쓰는 법: /fork');
  if (command === 'undo' && args.length > 0) return fail('invalid', '쓰는 법: /undo');
  if (command === 'rewind' && (args.length !== 1 || !/^[1-9]\d*$/.test(args[0]!))) {
    return fail('invalid', '쓰는 법: /rewind N (양의 정수)');
  }
  const count = command === 'undo' ? 1 : command === 'rewind' ? Number(args[0]) : 0;
  if (command !== 'fork' && (!Number.isSafeInteger(count) || count > turns)) {
    return fail('out-of-range', `되돌릴 사용자 턴이 부족합니다 (${turns}개)`);
  }
  const result = await forkConversation(
    new SessionsStoreApi(ctx.client),
    ctx.sessionId,
    command === 'fork' ? {} : { beforeUser: turns - count + 1 },
  );
  if (result.kind === 'error') return fail('error', `대화 분기 실패 — ${result.error}`);
  if (result.kind === 'empty' && command !== 'fork') {
    return fail('empty', '저장된 대화가 없어 되돌릴 수 없습니다');
  }
  const id = result.kind === 'forked' ? result.id : forkSession();
  debugLog('webterm.chat.fork', {
    command, outcome: result.kind === 'empty' ? 'empty' : 'forked',
    sessionId: ctx.sessionId, newSessionId: id,
    ...(command === 'fork' ? {} : { beforeUser: turns - count + 1 }),
  });
  return {
    text: command === 'fork' ? `forked → new session ${id}` : `${count}개 사용자 턴 이전으로 분기했습니다 → ${id}`,
    newSessionId: id,
  };
}

async function submitHarnessAsk(text: string, ctx: ChatRuntimeContext): Promise<MetaResult> {
  if (!text) return { text: '무엇을 맡길까요? /harness <한 줄>' };
  try {
    const { acceptanceId } = await submitGraph(ctx.client, text);
    return { text: `하니스 접수 · ${acceptanceId.slice(0, 8)}`, harnessAsk: { acceptanceId } };
  } catch (error) {
    const firstLine = (error instanceof Error ? error.message : String(error)).split(/\r?\n/, 1)[0]!.slice(0, 200);
    return { text: `하니스 접수 실패 — ${firstLine}` };
  }
}

export const META_HANDLERS: Record<
  string,
  (args: string[], ctx: ChatRuntimeContext) => Promise<MetaResult>
> = {
  ':help': async () => ({ text: HELP_TEXT }),
  ':permissions': async () => {
    if (typeof window !== 'undefined') window.location.assign(samePane('/app/skydive-permissions/'));
    return { text: '스카이다이브 권한 페이지를 열었습니다' };
  },
  ':session': async (_args, ctx) => ({ text: `session = ${ctx.sessionId}` }),
  ':remaining': async (_args, ctx) => {
    const usage = await readUsage(ctx.daemon);
    const lines = usage ? remainingLines(usage) : [];
    const ok = usage !== undefined;
    debugLog('webterm.chat.status', { cmd: 'remaining', rows: lines.length, ok });
    return { text: ok ? (lines.length ? lines.join('\n') : '등록된 계정이 없습니다') : USAGE_UNREAD_TEXT };
  },
  ':status': async (_args, ctx) => {
    const [health, usage, selected] = await Promise.all([
      fetchChatStatusJson(ctx.daemon, '/v1/health'), readUsage(ctx.daemon), readCurrentModel(ctx.daemon, ctx.provider),
    ]);
    const version = health && typeof health === 'object' && 'nexusVersion' in health
      && typeof health.nexusVersion === 'string' ? health.nexusVersion : undefined;
    const lines = usage ? remainingLines(usage) : [];
    debugLog('webterm.chat.status', { cmd: 'status', rows: lines.length, ok: !!version || usage !== undefined });
    return { text: statusText({ sessionId: ctx.sessionId, ...selected,
      ...(version ? { version } : {}), ...(usage ? { usage } : {}) }) };
  },
  ':fork': async () => {
    const id = forkSession();
    return { text: `forked → new session ${id}`, newSessionId: id };
  },
  ':new': async () => {
    const id = forkSession();
    return { text: '', newSessionId: id };
  },
  ':rewind': async (args, ctx) => forkFromCommand('rewind', args, ctx),
  ':undo': async (args, ctx) => forkFromCommand('undo', args, ctx),
  ':budget': async (_args, ctx) => {
    const cfg = ctx.daemon;
    if (!cfg?.baseUrl) return { text: BUDGET_UNREAD_TEXT };
    const body = await fetchBudgetStatus(cfg);
    if (!body) return { text: BUDGET_UNREAD_TEXT };
    return { text: formatBudgetLine(body) };
  },
  ':history': async (args, ctx) => {
    const requested = Number(args[0]);
    const n = Number.isFinite(requested) && requested > 0 ? Math.floor(requested) : HISTORY_DEFAULT_N;
    return { text: formatHistoryLines(ctx.messages ?? [], n) };
  },
  ':clear': async () => ({ text: '__CLEAR__' }), // sentinel; UI clears its buffer
  ':sessions': async (args, ctx) => handleSessionCommand(parseSessionCommand('sessions', args), ctx),
  ':resume': async (args, ctx) => handleSessionCommand(parseSessionCommand('resume', args), ctx),
  ':persona': async (args, ctx) => ({ text: await handleChatPersona(args, ctx.sessionId, ctx.client, localStorage) }),
  ':기억없이': async (args, ctx) => ({ text: handleChatMemoryless(args, ctx.sessionId, localStorage) }),
  ':memoryless': async (args, ctx) => ({ text: handleChatMemoryless(args, ctx.sessionId, localStorage) }),
  ':model': async (args, ctx) => ({ text: await handleModelCommand(parseModelCommand('model', args), ctx) }),
  ':reasoning': async (args, ctx) => ({ text: await handleModelCommand(parseModelCommand('reasoning', args), ctx) }),
  ':provider': async (args, ctx) => ({ text: await handleModelCommand(parseModelCommand('provider', args), ctx) }),
  ':wish': async (args, ctx) => {
    const text = args.join(' ').trim();
    if (!text) return { text: ':wish <소원 한 줄>' };
    const cfg = ctx.daemon;
    if (!cfg?.baseUrl) return { text: '소원 카드 저장 실패 — 데몬 연결이 없습니다' };
    const baseUrl = cfg.baseUrl.replace(/\/$/, '');
    let wish: PendingWish;
    try {
      if (text === '--pending') {
        const pending = pendingWishes(baseUrl, ctx.sessionId);
        return { text: pending.length
          ? pending.map(({ id, text: pendingText }) => `${id} — ${pendingText}`).join('\n')
          : '재시도할 소원이 없습니다' };
      }
      if (text.startsWith('--retry ')) {
        const id = text.slice('--retry '.length).trim();
        const saved = pendingWish(id);
        if (!saved || saved.baseUrl !== baseUrl || saved.sessionId !== ctx.sessionId) {
          return { text: '소원 카드 저장 실패 — 재시도할 작업을 찾을 수 없습니다' };
        }
        wish = saved;
      } else {
        // 출처: #39459 — crypto.randomUUID 는 secure context 전용; http 랜 원점 폴백(randomId).
        const id = randomId();
        wish = { id, baseUrl, sessionId: ctx.sessionId, text,
          ref: `${ctx.sessionId}:${Date.now()}:${id}` };
        // Persist before sending: a committed request can lose its response or be interrupted by reload.
        localStorage.setItem(`${WISH_PENDING_PREFIX}${id}`, JSON.stringify(wish));
      }
    } catch (error) {
      return { text: `소원 카드 저장 실패 — 작업 보존 불가: ${error instanceof Error ? error.message : String(error)}` };
    }
    try {
      const res = await fetch(`${baseUrl}/v1/task-cards/wish`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(cfg.token ? { authorization: `Bearer ${cfg.token}` } : {}) },
        body: JSON.stringify({ text: wish.text, ref: wish.ref, sessionId: wish.sessionId }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const card: unknown = await res.json();
      if (!card || typeof card !== 'object' || !('title' in card) || typeof card.title !== 'string') throw new Error('잘못된 응답');
      localStorage.removeItem(`${WISH_PENDING_PREFIX}${wish.id}`);
      return { text: `소원 카드로 남겼습니다 — ${card.title}` };
    } catch (error) {
      return { text: `소원 카드 저장 실패 — ${error instanceof Error ? error.message : String(error)} · 재시도: :wish --retry ${wish.id}` };
    }
  },
  ':run-skill': async (args, ctx) => {
    if (args.length < 2) return { text: '쓰는 법: /run-skill <이름> <할 일>' };
    const skill = args[0]!;
    const task = args.slice(1).join(' ');
    const result = await runSkillExec(ctx.daemon, skill, task);
    debugLog('webterm.chat.run-skill', { skill, kind: result.kind });
    if (result.kind === 'rejected') return { text: `이 스킬은 바로 실행할 수 없습니다 — 대화로 «${skill} 으로 …» 라고 부탁해 보세요` };
    if (result.kind === 'failed') return { text: `스킬 실행을 확인하지 못했습니다(${result.error})` };
    const output = result.output.length > 8000 ? `${result.output.slice(0, 8000)}… (잘림)` : result.output;
    return { text: result.ok ? output : `스킬이 실패했습니다\n${output}` };
  },
};

// The existing command catalog is also the legacy help snapshot; keep its enumeration stable.
Object.defineProperty(META_HANDLERS, ':harness', {
  value: async (args: string[], ctx: ChatRuntimeContext) => submitHarnessAsk(args.join(' '), ctx),
});

const IN_APP_META_NAMES = new Set(['help', 'session', 'new', 'history', 'clear']);

export function isMetaCommand(line: string): boolean {
  const trimmed = line.trimStart();
  if (trimmed.startsWith(':')) return true;
  if (!trimmed.startsWith('/') || trimmed.length < 2 || /\s/.test(trimmed[1]!)) return false;
  const [entered] = trimmed.split(/\s+/);
  return !entered.slice(1).includes('/');
}

export function isInAppMetaCommand(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.startsWith(':') && !trimmed.startsWith('/')) return false;
  const [entered] = trimmed.split(/\s+/);
  if (!entered || (entered.startsWith('/') && !isMetaCommand(line))) return false;
  const slash = entered.startsWith('/');
  const name = entered.slice(1);
  const alias = slash && Object.hasOwn(PWA_MODEL_ALIASES, name) ? PWA_MODEL_ALIASES[name]! : name;
  if (IN_APP_META_NAMES.has(alias)) return true;
  if (!slash && alias === 'fork') return true;
  if (alias === 'harness') return false;
  return !Object.hasOwn(META_HANDLERS, `:${alias}`);
}

export async function dispatchMeta(
  line: string,
  ctx: ChatRuntimeContext,
): Promise<MetaResult | null> {
  const trimmed = line.trim();
  const harnessText = harnessAskText(line);
  if (harnessText !== null && !trimmed.startsWith('/')) return submitHarnessAsk(harnessText, ctx);
  if (!trimmed.startsWith(':') && !trimmed.startsWith('/')) return null;
  const [entered, ...args] = trimmed.split(/\s+/);
  if (entered.startsWith('/') && !isMetaCommand(line)) return null;
  if (entered === '/harness' && harnessText === null) return { text: '무엇을 맡길까요? /harness <한 줄>' };
  const slash = entered.startsWith('/');
  const cmd = slash ? `:${entered.slice(1)}` : entered;
  const alias = slash && Object.hasOwn(PWA_MODEL_ALIASES, entered.slice(1))
    ? PWA_MODEL_ALIASES[entered.slice(1)] : entered.slice(1);
  const key = `:${alias}`;
  // Keep legacy unknown-colon behavior for unrecognized provider subcommands;
  // slash commands use the new parser's available-values response.
  const unknownColonProviderAction = !slash && key === ':provider'
    && args.length > 0 && args[0] !== 'next' && args[0] !== 'use';
  const handler = slash && key === ':fork'
    ? (forkArgs: string[], forkCtx: ChatRuntimeContext) => forkFromCommand('fork', forkArgs, forkCtx)
    : !unknownColonProviderAction && Object.hasOwn(META_HANDLERS, key)
      ? META_HANDLERS[key] : undefined;
  if (!handler) {
    if (slash) {
      const supportedInTui = UNSUPPORTED_TUI_SLASH_NAMES.has(entered.slice(1));
      debugLog('webterm.chat.meta-command', { cmd, outcome: supportedInTui ? 'unsupported-tui' : 'unknown' });
      return { text: supportedInTui
        ? `${entered} 은 PWA 채팅에서 아직 안 됩니다 — 지금 되는 명령: ${LEGACY_META_SLASH_NAMES}`
        : `모르는 명령입니다: ${entered} — /help 로 목록 보기` };
    }
    debugLog('webterm.chat.meta-command', { cmd, outcome: 'unknown' });
    return { text: `unknown meta command: ${entered}` };
  }
  debugLog('webterm.chat.meta-command', { cmd, outcome: 'ok' });
  return handler(args, ctx);
}
