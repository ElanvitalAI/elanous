// CODING-AGENT-ASKS — a coding AI works on its own, under the sign-in of this computer. In the person's own chat (web,
// phone, desktop) it starts after a yes to one question, with nothing that switches its own questions or closed place off.
// Members, rooms, scheduled and started turns never start one there. Other roads (the terminal, the harness, the fleet,
// the loops, the prompt API) do not pass here and are as before.
// 세 얼굴: 관측 = `acp.approval coding-agent` / 판단 근거 = the rules below / 인계 = the question, or the refusal in words.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { AskWords } from '../shell-primitive/closed-place.js';

export const START_TOOLS: ReadonlySet<string> = new Set(['SpawnCodingAgentHeadless', 'DriveCodingAgentHeadless', 'SelfImplement', 'app_fix', 'ElanousHold',
  'AcpSessionCreate', 'AcpSessionResume', 'AcpSessionSpawnSub', 'AcpSessionStartBackground', 'AcpPlanThenExecute']);
/** A task given to a session that is there already: asked about unless the person said yes to that session in this chat. */
const SEND = 'AcpSessionSend';
const bare = (name: string): string => name.replace(/^functions\./u, '');
export const startsCodingAgent = (name: string): boolean => START_TOOLS.has(bare(name)) || bare(name) === SEND;

export const CODING_AGENT_NEVER = 'A coding AI is started only from the owner\'s own chat, after the owner says yes. Members, rooms, scheduled and started turns cannot start one. Nothing was started.';

const refused = (what: string): string => `${what} is not allowed when a coding AI is started from the chat: nothing may switch off its own questions or its closed place, and no settings or environment may be given. Nothing was started. Call again without it.`;
const PTY_ARGS = new Set(['brand', 'prompt', 'cwd', 'extra_args', 'cols', 'rows', 'timeout_ms']);
const PLAIN = /^[A-Za-z0-9._:/-]{1,80}$/u; // not-policy: a model or effort name
const FLAGS: Readonly<Record<string, readonly { flag: RegExp; value: RegExp }[]>> = {
  'claude-code': [{ flag: /^--(model|effort)$/u, value: PLAIN }],
  codex: [{ flag: /^(-m|--model)$/u, value: PLAIN }, { flag: /^(-c|--config)$/u, value: /^model_reasoning_effort="?[a-z]{1,12}"?$/u }],
};

/** Why the start may not be made, or null. */
export function codingAgentRefusal(name: string, args: Record<string, unknown>): string | null {
  if (/CodingAgentHeadless$/u.test(bare(name))) {
    const other = Object.keys(args).find((key) => !PTY_ARGS.has(key));
    if (other) return refused(`The argument «${other}»`);
    if (args.extra_args === undefined) return null;
    if (!Array.isArray(args.extra_args)) return refused('extra_args that is not a list');
    const words = args.extra_args.map(String);
    const allowed = FLAGS[String(args.brand)] ?? [];
    for (let i = 0; i < words.length; i += 1) {
      const [, flag, joined] = /^(--?[A-Za-z][\w-]*)(?:=(.*))?$/su.exec(words[i]!) ?? [];
      const rule = flag ? allowed.find((one) => one.flag.test(flag)) : undefined;
      const value = joined ?? (rule ? words[++i] : undefined);
      if (!rule || value === undefined || !rule.value.test(value)) return refused(`«${words[i] ?? flag}» (only a model and how hard it thinks may be given)`);
    }
    return null;
  }
  if (args.sandboxMode === 'danger-full-access') return refused('sandboxMode danger-full-access');
  if (args.approvalPolicy === 'never' || args.approvalPolicy === 'on-failure') return refused(`approvalPolicy ${String(args.approvalPolicy)}`);
  if (args.networkAccessEnabled === true) return refused('networkAccessEnabled');
  if (args.additionalDirectories !== undefined) return refused('additionalDirectories');
  return null;
}

const line = (value: unknown, most = 120): string => String(value).replace(/\s+/gu, ' ').trim().slice(0, most); // not-policy: one line of a card

/** The one question before a start: the task in one line, the folder, and whose subscription. */
export function codingAgentQuestion(args: Record<string, unknown>, personLine: string, name = ''): AskWords {
  if (bare(name) === 'app_fix') {
    const files = line(Array.isArray(args.files) ? args.files.map((file) => String(file).split('/').pop()).join(', ') : '-', 160); // not-policy: names of files
    const cause = line(args.cause, 300); // not-policy: one sentence
    return { en: `Shall I repair this? ${cause} · In: ${files}`, ko: `고칠까요? ${args.sure === true ? '' : '(짐작) '}${cause} · 고칠 곳: ${files}` };
  }
  const task = line(args.prompt ?? args.initialMessage ?? args.planPrompt ?? args.message ?? args.task ?? args.goal ?? personLine);
  const folder = line(args.cwd ?? '-', 200); // not-policy: a path
  const who = line(args.brand ?? '-', 30);
  return {
    en: `Shall I hand this work to a coding AI${who === '-' ? '' : ` (${who})`}? Task: ${task} · Folder: ${folder} · It runs on the subscription signed in on this computer`,
    ko: `코딩 AI${who === '-' ? '' : `(${who})`}에게 이 일을 맡길까요? 일: ${task} · 폴더: ${folder} · 이 컴퓨터에 로그인된 구독으로 돌아갑니다`,
  };
}

/** Set only while a tool runs that the person has just said yes to. A tool that must never start without that yes looks here, so a road
 *  that asks nothing cannot start it. */
export const saidYesTo = new AsyncLocalStorage<string>();

// What the person said yes to, per chat: a session or a terminal of it is not asked about again.
const agreed = new Map<string, Set<string>>();
export function rememberAgreed(chat: string, result: unknown): void {
  const found = result as { sessionId?: unknown; backgroundId?: unknown; ptyId?: unknown; output?: unknown } | null;
  const ids = [found?.sessionId, found?.backgroundId, found?.ptyId, /process_id=([\w-]+)/u.exec(String(found?.output ?? ''))?.[1]];
  for (const id of ids) if (typeof id === 'string' && id) (agreed.get(chat) ?? agreed.set(chat, new Set()).get(chat)!).add(id);
}
export const isAgreed = (chat: string, id: unknown): boolean => typeof id === 'string' && !!agreed.get(chat)?.has(id);

const TYPES: ReadonlySet<unknown> = new Set(['input-text', 'input-key', 'input-mouse', 'terminate']);
export const typesIntoTerminal = (name: string, args: Record<string, unknown>): boolean => bare(name) === 'PtyControl' && TYPES.has(args.action);
const DELETES = /\b(rm|rmdir|unlink|shred|truncate|mkfs|dd|mv|del|erase|remove-item|rmtree)\b|--delete\b|\s-delete\b|\bgit\s+(clean|reset|checkout|restore|push)\b/iu;
const SECRET = /\.ssh|id_rsa|id_ed25519|token|secret|passw|passphrase|credential|keychain|api[_-]?key|\.env\b|비밀번호|암호/iu;
/** What is asked anew even in a terminal the person said yes to: ending it, a delete, a key, a password prompt. */
export const typingAsksAnew = (args: Record<string, unknown>, screen: string): boolean =>
  args.action === 'terminate' || DELETES.test(String(args.text ?? '')) || SECRET.test(String(args.text ?? '')) || /passw|passphrase|비밀번호|암호/iu.test(screen);
export function typingQuestion(args: Record<string, unknown>): AskWords {
  if (args.action === 'terminate') return { en: 'It wants to end a running terminal', ko: '실행 중인 터미널을 끝내려고 해요' };
  const typed = line(args.text ?? args.kind ?? args.action);
  return { en: `It wants to type into a running terminal: ${typed}`, ko: `실행 중인 터미널에 입력하려고 해요: ${typed}` };
}
