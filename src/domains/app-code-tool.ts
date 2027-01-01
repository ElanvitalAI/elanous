// PHONE-PICTURE-FINDS-ITS-CODE — the person sends a picture of a screen of Elanous with a few words («이거 왜 이래?»). This tool tells
// the chat's AI which screen it is, reads the code of today without a shell and without a question, and gives the log lines of that minute.
// It reads one clean checkout (`paths.trainRepo`), tracked files only, and never a place of keys. A computer without the source says so.
// 세 얼굴: 관측 = `app.code call` (no words, no paths) / 판단 근거 = apps/ios/SCREENS.md / 인계 = «고쳐 줘» → SelfImplement (asks once).
import { execFile } from 'node:child_process';
import { closeSync, existsSync, openSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';
import type { LLMToolSpec } from '../llm/tool-spec.js';
import { liveTrainRepo } from '../kit/host-paths/live.js';
import { LogStore, logsDbPath, type LogStoreRow } from '../mss/logging/log-store.js';
import { keptPlace } from '../shell-primitive/closed-place.js';
import { lineText } from '../cli/phone-diary.js';
import { phoneTimeline } from '../phone-diary/timeline.js';
import { debug } from '../debug/log.js';

export const APP_CODE_SPEC: LLMToolSpec = {
  name: 'app_code',
  description: '사람이 엘라누스 화면 캡처를 보내며 «이거 왜 이래?», «안 눌려», «이상해» 라고 하면 이 도구를 맨 먼저 쓴다. 우리 앱(아이폰 앱·채팅 화면·서비스)의 오늘 코드를 읽는다 — 읽기 전용, 셸도 허락도 필요 없다. Bash·Grep·Read 로 코드 폴더를 찾아다니지 않는다.\n'
    + 'op=start: 화면→파일 지도, 코드 판, 휴대폰 앱 판 뒤에 바뀐 것. phone-screen.json 이 함께 왔으면 path 에 그 경로를 준다.\n'
    + 'op=find: 화면에 보이는 글자(words)로 찾는다. 화면 글자는 따옴표 그대로 한 조각씩. where=apps/ios|apps/pwa/src|src 로 좁힌다.\n'
    + 'op=read: file 의 from 줄부터.\n'
    + 'op=history: file 이 최근 왜 바뀌었나(이미 고친 것인지 본다).\n'
    + 'op=fixes: 이 대화에서 맡긴 고침들이 어떻게 됐나.\n'
    + 'op=logs: at(시각)과 chat(대화 id) 둘레 1분의 기록. phoneDiary 는 그 앞 10분 동안 휴대폰이 스스로 적은 일(연결, 화면, 오류의 파일과 줄)이다. «폰이 이상해» 처럼 캡처가 없으면 이것부터 본다.\n'
    + '열 번 안팎 보면 충분하다. 한 군데를 오래 파지 말고, 그때까지 본 것으로 답한다.\n'
    + '«고쳐 줘» 라고 했으면 까닭을 다시 설명하지 말고 app_fix 를 부른다(이 대화에서 까닭을 이미 말했으면 바로, 아니면 까닭과 파일을 찾은 뒤). 아래 답 꼴은 «고쳐 줘» 가 아닐 때만.\n'
    + '답: 첫 문장은 쉬운 말로 까닭 하나(파일 이름 없이). 그 아래 짧게: 화면 이름, 까닭(코드에서 확인했으면 파일과 함께, 아니면 «짐작»), 이미 고쳐졌는지, 다음에 할 일을 쉬운 말로 짧게. 묻는 말로 끝내지 않는다(«고칠까요?», «진행할까요?» 금지). 고칠 것이 있으면 마지막 줄은 이것 하나: 고치려면 «고쳐 줘»라고 하세요.',
  parameters: { type: 'object', properties: {
    op: { type: 'string', enum: ['start', 'find', 'read', 'history', 'logs', 'fixes'] },
    path: { type: 'string', description: 'op=start: 함께 온 phone-screen.json 의 경로.' },
    words: { type: 'string', description: 'op=find: 찾을 글자 한 조각(정규식 아님).' },
    where: { type: 'string', description: 'op=find: 찾을 폴더(선택).' },
    file: { type: 'string', description: 'op=read·history: 저장소 안 경로.' },
    from: { type: 'number', description: 'op=read: 첫 줄(기본 1).' },
    at: { type: 'string', description: 'op=logs: ISO 시각(생략하면 지금).' },
    chat: { type: 'string', description: 'op=logs: 대화 id(선택).' },
  }, required: ['op'] },
};

const MAP = 'apps/ios/SCREENS.md';
const PLACES = ['apps/ios', 'apps/pwa/src', 'apps/desktop/src', 'src', 'docs/conductor'];
const LINES = 220, HITS = 40; // not-policy: what one answer to a model holds
const ENOUGH = 18, TOO_MANY = 30; // not-policy: looks between «start» and the answer; the person is waiting on a phone
const LOG_BYTES = 64 * 1024; // not-policy: phone-screen.json is a small file

export interface AppCodeDeps { readonly repo?: () => string; readonly logs?: (since: number, until: number, chat?: string) => LogStoreRow[]; /** PHONE-DIARY: what the phone itself wrote, in words. */ readonly diary?: (since: number, until: number) => string[]; readonly now?: () => number }

const git = (repo: string, args: readonly string[]): Promise<{ code: number; out: string }> => new Promise((done) => {
  // Only what is on this disk: a partial clone never goes to the network for a question.
  execFile('git', ['-C', repo, '--no-optional-locks', ...args], { maxBuffer: 8 << 20, timeout: 20_000, env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' } }, // not-policy: a stuck disk
    (error, stdout) => done({ code: error ? Number((error as { code?: unknown }).code) || 1 : 0, out: String(stdout) }));
});

/** A tracked file of the checkout, or null: no way out of it by «..», a link, or a file named like a key. */
export async function fileInside(repo: string, file: string): Promise<string | null> {
  const name = file.replace(/^\.?\//, '');
  if (!name || name.split('/').includes('..') || !PLACES.some((place) => name.startsWith(`${place}/`)) || keptPlace(`/${name}`)) return null;
  if ((await git(repo, ['ls-files', '--error-unmatch', '--', `:(literal)${name}`])).code !== 0) return null;
  try { const real = realpathSync(join(repo, name)); return real.startsWith(realpathSync(repo) + sep) && statSync(real).isFile() ? name : null; } catch { return null; }
}

/** What the phone said about the screen of the picture; only the agreed fields, and never its words. */
export function phoneFacts(path: string): Record<string, unknown> | null {
  if (!/(^|[/\\-])phone-screen\.json$/u.test(path)) return null;
  try {
    const fd = openSync(path, 'r');
    try {
      const buffer = Buffer.alloc(LOG_BYTES);
      const raw = JSON.parse(buffer.toString('utf8', 0, readSync(fd, buffer, 0, LOG_BYTES, 0))) as Record<string, unknown>;
      return Object.fromEntries(['at', 'app', 'device', 'screen', 'sheet', 'page', 'chat', 'service', 'line', 'look', 'letters', 'log', 'marked', 'kind', 'part', 'pictures'].flatMap((key) => key in raw ? [[key, raw[key]]] : []));
    } finally { closeSync(fd); }
  } catch { return null; }
}

/** What the new facts mean, in words: his own drawing on a capture is his pointing, not a part of the screen. */
export function phoneWords(facts: Record<string, unknown> | null): string | undefined {
  if (!facts) return undefined;
  const list = Array.isArray(facts.pictures) ? facts.pictures as { file?: unknown; marked?: unknown; kind?: unknown }[] : [];
  const drawn = list.filter((one) => one?.marked === true).map((one) => String(one.file ?? '')).filter((name) => /^[\w.-]{1,60}$/u.test(name));
  const said = [
    facts.marked === true || drawn.length ? `The person drew on ${drawn.length ? drawn.join(', ') : 'the picture'}: the lines, circles, arrows and written words are his pointing. Start from what they point at. They are not part of the screen and not a fault.` : '',
    facts.kind === 'paper' || list.some((one) => one?.kind === 'paper') ? 'An empty sheet he drew himself is not a screen of the app: it is what he means or wants.' : '',
    facts.kind === 'page' || list.some((one) => one?.kind === 'page') ? 'A whole long page: more than was seen on the screen at once.' : '',
    facts.part === true ? 'Only a part was cut out: what is missing around it is not a fault.' : '',
    list.length > 1 ? `${list.length} pictures, in the order he sent them; the other facts are about the last screen.` : '',
  ].filter(Boolean);
  return said.length ? said.join(' ') : undefined;
}

const readLogs = (since: number, until: number, chat?: string): LogStoreRow[] => {
  const path = logsDbPath();
  if (!existsSync(path)) return [];
  const store = new LogStore(path);
  try {
    // The phone's own lines and the chat's lines; the loops of a headquarters write into the same store.
    const own = store.query({ sinceMs: since, untilMs: until, surfaces: ['ios', 'pwa'], limit: 60 }); // not-policy: one answer
    const service = store.query({ sinceMs: since, untilMs: until, limit: 60, ...(chat ? { sessionId: chat } : { surfaces: ['nexus'], categories: ['acp', 'chat', 'share', 'attachments', 'webterm'] }) }); // not-policy: one answer
    return [...new Map([...own, ...service].map((row) => [row.id, row])).values()].sort((a, b) => a.id - b.id);
  } finally { store.close(); }
};

/** The phone's diary knows only names, times and numbers, so nobody's talk can be in it. */
const diaryLines = (since: number, until: number): string[] => {
  try { return phoneTimeline({ since, until }).filter((line) => line.from !== 'chat').slice(-60).map(lineText); } // not-policy: one answer
  catch (error) { debug.log('app.code', 'diary-unread', { kind: (error as Error).name }); return []; }
};

/** How often the AI looked in this turn, by the stop signal of the turn: every message of the person starts a new one, and two chats never
 *  count together. A long hunt ends without an answer; the person is better served by what is known. */
const looksOf = new WeakMap<AbortSignal, number>();

/** The chats in which the source was looked at, with the turn it was. */
const lookedIn = new Map<string, WeakRef<AbortSignal>>();
const FEW = 4; // not-policy: to be sure of a file's name before the repair is handed on

/** Whether a line names a chat or a room other than `chat`. Such a line is somebody else's talk and is left out. */
const ofAnother = (row: LogStoreRow, chat: string | undefined): boolean => {
  if (row.session_id) return row.session_id !== chat;
  const named = [...(row.data ?? '').matchAll(/"[A-Za-z]*(?:session|chat|room|conversation)(?:Id|_id)?":"([^"]+)"/giu)].map((found) => found[1]);
  const ids = (row.data ?? '').match(/\belanous-session-[A-Za-z0-9]+/gu) ?? [];
  return [...named, ...ids].some((id) => id !== chat);
};

/** «고쳐 줘» and its like; «이미 고쳐졌어?» is a question. */
const REPAIR = /고쳐\s*(?:줘|주|봐|라|$|[.!])|고치자|고쳐야|수정해|\bfix (?:it|this)\b/iu;

/** The chats whose last turn looked into the source and told a cause: the next message may simply be «응». */
const justTold = new Set<string>();
export const repairHandedOn = (chat: string): void => { justTold.delete(chat); };

const HAND_ON = 'your first and only tool call in this turn is app_fix, with the likeliest cause and its file(s) from your last explanation; sure=false if it was a guess: whoever repairs it checks the cause first. Do not search, read, look at logs or explain again. app_fix asks the person its own question; do not ask yourself. After it, say in one or two sentences what came of it.';
/** For the turn itself. «고쳐 줘» after the cause was told in this chat is the order to hand it on, also when the cause is a guess. In the one
 *  turn right after the cause was told, any words may agree to it, and the AI reads which; the question of app_fix comes before anything starts. */
export function repairGuide(said: string | undefined, chat: string | undefined): string | undefined {
  if (!said || !chat || !lookedIn.has(chat)) return undefined;
  const told = justTold.delete(chat);
  if (REPAIR.test(said)) return `The person now says to repair what you explained in this chat: ${HAND_ON}`;
  return told ? `In your last answer you explained the cause of a fault. Read the person's message first. If it agrees to the repair or asks for it (also with one word), ${HAND_ON} If it says no or to leave it, say so in one short sentence and call nothing. If it is a new question, answer that question and forget this note.` : undefined;
}

export async function dispatchAppCode(args: Record<string, unknown>, deps: AppCodeDeps = {}, turn?: AbortSignal, said = '', chat?: string): Promise<unknown> {
  const text = (key: string): string => typeof args[key] === 'string' ? (args[key] as string).trim() : '';
  const op = text('op') || 'start', repo = (deps.repo ?? liveTrainRepo)();
  const looks = turn ? (looksOf.get(turn) ?? 0) + (op === 'start' ? 0 : 1) : 0;
  if (turn) looksOf.set(turn, looks);
  // The cause was looked for in an earlier turn of this chat: «고쳐 줘» then hands it on instead of looking again.
  const repair = REPAIR.test(said), known = !!chat && !!turn && lookedIn.get(chat)?.deref() !== turn && lookedIn.has(chat);
  if (chat && turn && !repair) { lookedIn.delete(chat); lookedIn.set(chat, new WeakRef(turn)); justTold.add(chat); if (lookedIn.size > 500) { const oldest = lookedIn.keys().next().value!; lookedIn.delete(oldest); justTold.delete(oldest); } } // not-policy: chats remembered
  const done = (answer: Record<string, unknown>): Record<string, unknown> => {
    debug.log('app.code', 'call', { op, looks, ok: !('error' in answer) });
    if (repair) return { next: `The person said to repair it. ${known ? 'You told the cause in this chat already: call' : 'As soon as the likeliest cause and its file are known, call'} app_fix now (cause, after, files, sure=false when it is a guess). It asks the person itself. Do not explain again and do not tell the person to say «고쳐 줘».`, ...answer };
    return looks < ENOUGH ? answer : { ...answer, enough: `You have looked ${looks} times and the person is waiting. Answer now: the screen, the likeliest cause in this code with its file, marked «짐작» where the code did not show it, and what you would check next.` };
  };
  if (repair && looks > (known ? FEW : ENOUGH)) return done({ error: 'Enough is known for a repair.' });
  if (looks > TOO_MANY) return done({ error: 'No more looking for this question.' });
  if (op === 'logs') {
    const at = text('at') ? Date.parse(text('at')) : (deps.now ?? Date.now)();
    if (!Number.isFinite(at)) return done({ error: 'at is not a time' });
    const chat = text('chat') || undefined;
    const found = (deps.logs ?? readLogs)(at - 60_000, at + 30_000, chat); // not-policy: the minute of the picture
    const rows = found.filter((row) => !ofAnother(row, chat));
    const diary = (deps.diary ?? diaryLines)(at - 600_000, at + 60_000); // not-policy: what led to it
    return done({ minute: new Date(at).toISOString(), count: rows.length, ...(diary.length ? { phoneDiary: diary } : {}), ...(found.length > rows.length ? { leftOut: `${found.length - rows.length} lines of other chats and rooms` } : {}), lines: rows.map((row) => `${row.ts} ${row.level} ${row.surface} ${row.category} ${row.event}${row.data ? ` ${row.data.slice(0, 220)}` : ''}`), // not-policy: one line
      ...(rows.length ? {} : { note: 'No line of the phone, the page or this chat in that minute. That is not proof that nothing happened: the phone sends its lines only when the person allowed it.' }) });
  }
  if (!existsSync(join(repo, MAP))) return done({ error: 'The source of Elanous is not on this computer. Say what the picture shows, say that the cause is a guess, and offer to report it.' });
  if (op === 'start') {
    const facts = text('path') ? phoneFacts(text('path')) : null;
    const head = (await git(repo, ['log', '-1', '--format=%h %cI'])).out.trim();
    const sha = String((facts?.app as { sha?: unknown } | undefined)?.sha ?? '');
    const since = /^[0-9a-f]{7,40}$/u.test(sha) ? (await git(repo, ['log', '--format=%h %cI %s', '-25', `${sha}..HEAD`, '--', 'apps/ios'])).out.trim().split('\n').filter(Boolean) : null; // not-policy: one answer
    return done({ code: head, map: readFileSync(join(repo, MAP), 'utf8'), ...(phoneWords(facts) ? { hisMarks: phoneWords(facts) } : {}), ...(facts ? { phone: facts } : { phone: 'not sent with this picture: the app build, the screen and the minute are read off the picture or asked' }),
      ...(since ? { phoneAppChangedSinceThatBuild: since } : {}) });
  }
  if (op === 'find') {
    const words = text('words') || text('query'), where = text('where').replace(/^\.?\/|\/$/gu, '');
    if (!words) return done({ error: 'words is empty' });
    if (where && (where.split('/').includes('..') || !PLACES.some((place) => where === place || where.startsWith(`${place}/`)))) return done({ error: `where is one of ${PLACES.join(', ')} or a folder in it` });
    const found = await git(repo, ['grep', '-n', '-I', '-F', '-i', '--no-color', '-e', words, '--', ...(where ? [`:(literal)${where}`] : PLACES)]);
    const all = found.out.split('\n').filter((line) => line && !keptPlace(`/${line.split(':', 1)[0]}`));
    // The code first, its tests after it.
    const test = (line: string): boolean => /\.test\.|[Tt]ests?\/|ux-sim\//u.test(line.split(':', 1)[0]!);
    const hits = [...all.filter((line) => !test(line)), ...all.filter(test)];
    // One file or few places: the lines around them come along, so that no second look is needed.
    const files = [...new Set(hits.map((line) => line.split(':', 1)[0]!))];
    if (hits.length && hits.length <= 8 && files.length <= 3) { // not-policy: one answer
      const around = await git(repo, ['grep', '-n', '-I', '-F', '-i', '--no-color', '-C', '8', '-e', words, '--', ...files.map((file) => `:(literal)${file}`)]);
      return done({ count: hits.length, around: around.out.slice(0, 14_000) }); // not-policy: one answer
    }
    return done({ count: hits.length, hits: hits.slice(0, HITS).map((line) => line.slice(0, 240)), ...(hits.length ? {} : { note: 'Nothing. On the screen the sentence may be put together from pieces, or its English line is the key: try a shorter piece.' }) }); // not-policy: one line
  }
  if (op !== 'read' && op !== 'history') return done({ error: 'op is start, find, read, history or logs' });
  const file = await fileInside(repo, text('file') || text('path'));
  if (!file) return done({ error: `Not a file of the source: give a path under ${PLACES.join(', ')}` });
  if (op === 'history') return done({ file, commits: (await git(repo, ['log', '-12', '--format=%h %cI %s', '--', `:(literal)${file}`])).out.trim().split('\n') }); // not-policy: one answer
  const lines = readFileSync(join(repo, file), 'utf8').split('\n'), from = Math.max(1, Math.floor(Number(args.from ?? args.startLine ?? args.offset) || 1));
  return done({ file, lines: lines.length, from, text: lines.slice(from - 1, from - 1 + LINES).map((line, i) => `${from + i}\t${line.slice(0, 400)}`).join('\n') }); // not-policy: one line
}
