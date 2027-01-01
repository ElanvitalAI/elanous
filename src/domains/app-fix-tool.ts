// FIX-IT-FROM-THE-CHAT — after the chat's AI has found the cause of what the person showed (app_code), «고쳐 줘» becomes a goal of the
// fleet: one question with the cause and the file, a number at once, and one line in the same chat when it has landed and when it is
// installed. The picture, the chat's words and its id stay out of the goal: what goes in is the cause, the files and what the phone said
// about the screen (build, screen, minute).
// 세 얼굴: 관측 = `app.fix asked|refused|told` / 판단 근거 = the goal's file / 인계 = the line in the chat, also when it could not be repaired.
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LLMToolSpec } from '../llm/tool-spec.js';
import { spawnElanous } from '../instance/spawn-elanous.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { liveTrainRepo } from '../kit/host-paths/live.js';
import { redactSecretText } from '../debug/secret-redaction.js';
import { renderGoalContractSection } from '../self-implement/goal-contract-fields.js';
import { saidYesTo } from '../acp/coding-agent-ask.js';
import { security4Hits } from '../judge-butler/done-when.js';
import { debug } from '../debug/log.js';
import { fileInside, phoneFacts, repairHandedOn } from './app-code-tool.js';
import { appFixesDir, readFixes, type AppFix } from './app-fix-ledger.js';

export const APP_FIX_SPEC: LLMToolSpec = {
  name: 'app_fix',
  description: '사람이 엘라누스 화면의 문제를 보이고 «고쳐 줘», «고쳐», «그렇게 해 줘» 라고 하면 이 도구 하나로 고침을 맡긴다. 먼저 app_code 로 까닭과 파일을 확인하고 부른다. 직접 파일을 고치거나 SelfImplement·Bash 를 쓰지 않는다.\n'
    + '사람에게는 «고칠까요?» 한 번만 나온다: 미리 말로 또 묻지 말고 바로 부른다.\n'
    + 'cause 와 after 는 사람이 읽는 쉬운 말 한 문장씩(사람 이름·대화 내용·캡처 속 개인 정보는 넣지 않는다). 답에 온 번호를 사람에게 말하고, 착지·설치되면 이 대화에 한 줄 온다고 알린다. 어떻게 됐는지는 app_code op=fixes.',
  parameters: { type: 'object', properties: {
    cause: { type: 'string', description: '까닭 한 문장(160자 안), 쉬운 말. 파일·함수 이름은 how 에.' },
    after: { type: 'string', description: '고친 뒤 화면이 어떻게 되는가, 한 문장.' },
    files: { type: 'array', items: { type: 'string' }, description: '고칠 파일, 저장소 안 경로 1~5개. app_code 로 본 것만.' },
    how: { type: 'string', description: '코드에서 본 것: 어느 함수의 무엇이 왜 그런가(개발자용, 선택).' },
    sure: { type: 'boolean', description: '까닭을 코드에서 확인했으면 true, 짐작이면 false.' },
    path: { type: 'string', description: '함께 온 phone-screen.json 의 경로(있으면).' },
  }, required: ['cause', 'after', 'files', 'sure'] },
};

const ONLY_CHAT = 'A repair is asked for from the owner\'s own chat in the app, after a yes to one question. Nothing was started.';
const FILES_MOST = 5; // not-policy: a repair of one fault
const line = (value: unknown, most: number): string => redactSecretText(String(value ?? '')).replace(/[\s#|`]+/gu, ' ').trim().slice(0, most);

export interface AppFixDeps {
  readonly repo?: () => string; readonly dir?: string; readonly now?: () => Date;
  /** Hands the goal to the fleet: the run's number, or why not. */
  readonly ask?: (goalFile: string, repo: string, correlation: string) => Promise<{ runId: string } | { refused: string }>;
}

const home = (deps: { dir?: string }): string => deps.dir ?? appFixesDir(effectiveInstanceRoot());
function writeFixes(dir: string, fixes: readonly AppFix[]): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, 'fixes.json');
  writeFileSync(`${file}.tmp`, JSON.stringify(fixes, null, 1), { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}

/** What was asked for in this chat, for `app_code op=fixes`. */
export async function fixesOf(sessionId: string | undefined, look: (fix: AppFix) => Promise<FixState | null> = liveFixState, dir = home({})): Promise<unknown> {
  const fixes = readFixes(dir).filter((fix) => fix.sessionId === sessionId && fix.runId);
  return { fixes: await Promise.all(fixes.slice(-5).map(async (fix) => ({ number: fix.n, cause: fix.cause, files: fix.files, asked: fix.at, ...(await look(fix).catch(() => null) ?? { status: 'unknown' }) }))) }; // not-policy: one answer
}

/** The class of a path that needs care (graphs/policies/security4-paths.yaml), in the words of the goal contract. */
const CARE: Readonly<Record<string, string>> = { auth: 'authz', secret: 'secret', 'remote-exec': 'exec-approval', destroy: 'data-loss' };

/** The goal as the fleet reads it. */
export function fixGoal(input: { name: string; date: string; cause: string; after: string; how: string; sure: boolean; files: readonly string[]; proof: { ref: string; exists: boolean }; phone: Record<string, unknown> | null }): string {
  const { name, cause, after, how, files, proof } = input;
  const seen = Object.entries(input.phone ?? {}).filter(([key]) => ['at', 'app', 'device', 'screen', 'sheet', 'service', 'line', 'marked', 'kind', 'part'].includes(key));
  const quoted = (text: string): string => JSON.stringify(text);
  const phone = files.some((file) => file.startsWith('apps/ios/'));
  return `# GOAL · ${name} — ${input.date}

## 결론 한 줄

${after}

## 사실·증거 (${input.date} · main)

- The owner saw it on a screen of Elanous and asked for the repair in the chat.
- Cause (${input.sure ? 'read in the code' : 'a guess: check it first, and repair what is really the cause'}): ${cause}
${how ? `- In the code: ${how}\n` : ''}${seen.map(([key, value]) => `- ${key}: ${line(JSON.stringify(value), 300)}\n`).join('')}
Files:

${files.map((file) => `- \`${file}\``).join('\n')}

## 완료선 판정 계약

| 구분 | 주장 | 증명 |
|---|---|---|
| C1 | ${after} | test |
| E1 | What the screen did right before stays as it was | test |

## 하지 않는 것

- No question to the person, no permission, no place of keys and no limit on money is loosened or removed.
- Nothing of the person is deleted, sent or bought.
- No other screen is changed.
- No test pins what is not part of this repair: no hash or copy of a whole file or word list, or the next change of another word turns it red.
${phone ? '- The phone app is not built or sent here; it reaches the phone with its next build.\n' : ''}
${renderGoalContractSection(after)}

## CONTRACT
\`\`\`yaml
contract: goal-contract@1
goal: ${name}
sim: {device: desktop, status: exists}
core:
  - {id: C1, claim: ${quoted(after)}, security4: ${CARE[security4Hits(files)[0]?.split(':')[0] ?? ''] ?? 'none'}, proof: {kind: test, ref: ${proof.ref}, status: ${proof.exists ? 'exists' : 'new'}}}
edges:
  - {id: E1, case: "What the screen did right before stays as it was", expect: pinned, proof: {kind: test, ref: ${proof.ref}, status: ${proof.exists ? 'exists' : 'new'}}}
universe:
  - {id: U1, universe: test, event: "Run the named test file alone", proof: {kind: synthetic, ref: "bun test ${proof.ref}", status: new}}
\`\`\`
`;
}

/** The test that shows the repair: beside the file, or for the phone app (Swift is not built on the servers) one that reads its source. */
async function proofOf(repo: string, files: readonly string[], name: string): Promise<{ ref: string; exists: boolean }> {
  const code = files.find((file) => /\.tsx?$/u.test(file));
  if (!code) return { ref: `test/ios-${name.toLowerCase()}.test.ts`, exists: false };
  if (/\.test\.tsx?$/u.test(code)) return { ref: code, exists: true };
  for (const ending of ['.test.ts', '.test.tsx']) {
    const ref = code.replace(/\.tsx?$/u, ending);
    if (await fileInside(repo, ref)) return { ref, exists: true };
  }
  return { ref: code.replace(/\.(tsx?)$/u, '.test.$1'), exists: false };
}

/** One command of our own, outside the chat service, in its own state and with its own version. */
const ownCommand = (args: string[], cwd: string, most: number): Promise<{ code: number | null; out: string; err: string }> => new Promise((done) => {
  const child = spawnElanous(args, { cwd, timeout: most, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', err = '';
  child.stdout?.on('data', (part) => { out += String(part); });
  child.stderr?.on('data', (part) => { err += String(part); });
  child.on('error', (error) => done({ code: null, out, err: err || error.message }));
  child.on('close', (code) => done({ code, out, err }));
});

/** The same door a seat uses (`harness ask`): its checks of the goal, its line and its number. */
const askFleet: NonNullable<AppFixDeps['ask']> = async (goalFile, repo, correlation) => {
  const said = await ownCommand(['harness', 'ask', goalFile, '--substrate', 'fleet', '--seat', 'OP', '--correlation', correlation, '--json'], repo, 120_000); // not-policy: the door reads main and the servers' list
  const runId = /"runId":\s*"(run-[0-9a-f-]+)"/u.exec(said.out)?.[1];
  if (runId && said.code === 0) return { runId };
  return { refused: line(`${said.err}\n${said.out}`.split('\n').map((row) => row.trim()).filter(Boolean).pop() || 'no answer', 300) }; // not-policy: one line
};

/** The person reads the cause in the question: names of files and functions belong in `how`. */
const PLAIN_MOST = 160; // not-policy: one sentence on a phone
const CODE_WORDS = /\w+\/\w+\/|\.(?:tsx?|swift|json|css)\b|[a-z]{3,}[A-Z]\w|[a-z]_[a-z]|\(\)/u;
const forDevelopers = (text: string): boolean => text.length > PLAIN_MOST || CODE_WORDS.test(text.replace(/TestFlight|KakaoTalk|GitHub|LinkedIn|PowerPoint/gu, ''));

interface Fit { readonly repo: string; readonly dir: string; readonly cause: string; readonly after: string; readonly files: readonly string[] }
/** What a repair needs before the person is asked: a cause, real files, and that it is not being made already. */
export async function checkFix(args: Record<string, unknown>, sessionId: string | undefined, deps: AppFixDeps = {}): Promise<Fit | { error: string } | { number: number; state: string; say: string }> {
  const no = (error: string): { error: string } => { debug.log('app.fix', 'refused', { why: error.slice(0, 80) }); return { error }; }; // not-policy: a log line
  if (!sessionId) return no(ONLY_CHAT);
  const repo = (deps.repo ?? liveTrainRepo)();
  if (!existsSync(join(repo, 'apps/ios/SCREENS.md'))) return no('The source of Elanous is not on this computer. Offer to report the fault instead.');
  const cause = line(args.cause, 300), after = line(args.after, 300); // not-policy: one sentence
  const asked = Array.isArray(args.files) ? args.files.map(String) : [];
  if (!cause || !after || !asked.length || asked.length > FILES_MOST) return no(`cause, after and 1 to ${FILES_MOST} files are needed: find them with app_code first.`);
  if (forDevelopers(cause) || forDevelopers(after)) return no(`The person reads cause and after on the phone: one short plain sentence each (at most ${PLAIN_MOST} letters), without names of files or functions. Put those in how and call again.`);
  const files: string[] = [];
  for (const file of asked) {
    const known = await fileInside(repo, file);
    if (!known) return no(`«${line(file, 120)}» is not a file of the source: find it with app_code first.`); // not-policy: a path
    files.push(known);
  }
  const dir = home(deps);
  const same = readFixes(dir).find((fix) => fix.sessionId === sessionId && fix.runId && !['installed', 'failed'].includes(fix.told ?? '') && [...fix.files].sort().join() === [...files].sort().join());
  if (same) return { number: same.n, state: 'already asked for', say: `이미 고치는 중이에요 (고침 ${same.n}번).` };
  return { repo, dir, cause, after, files };
}

export async function dispatchAppFix(args: Record<string, unknown>, sessionId: string | undefined, deps: AppFixDeps = {}): Promise<unknown> {
  if (saidYesTo.getStore() !== 'app_fix') return { error: ONLY_CHAT };
  const fit = await checkFix(args, sessionId, deps);
  if (!('files' in fit)) return fit;
  const { repo, dir, cause, after, files } = fit;
  const now = (deps.now ?? (() => new Date()))(), date = now.toISOString().slice(0, 10), before = readFixes(dir); // not-policy: the day of an ISO time
  const n = Math.max(0, ...before.map((fix) => fix.n)) + 1;
  // The number is taken at once: two chats may ask in the same moment.
  writeFixes(dir, [...before, { n, sessionId: sessionId!, runId: '', cause, files, at: now.toISOString() }]);
  const name = `APP-FIX-${n}-${files[0]!.split('/').pop()!.replace(/\.\w+$/u, '').replace(/([a-z])([A-Z])/gu, '$1-$2').replace(/[^A-Za-z0-9]+/gu, '-').toUpperCase()}`;
  const phone = typeof args.path === 'string' ? phoneFacts(args.path) : null;
  const file = join(dir, `GOAL-${name.toLowerCase()}-${date}.md`);
  writeFileSync(file, fixGoal({ name, date, cause, after, how: line(args.how, 1200), sure: args.sure === true, files, proof: await proofOf(repo, files, name), phone }), { mode: 0o600 }); // not-policy: a few sentences
  const sent = await (deps.ask ?? askFleet)(file, repo, `app-fix-${n}`);
  if ('refused' in sent) {
    writeFixes(dir, readFixes(dir).filter((fix) => fix.n !== n));
    debug.log('app.fix', 'refused', { n, why: sent.refused });
    return { error: `The repair could not be handed on: ${sent.refused}. Nothing was started. Tell the person in one plain sentence, without these inner words: 지금은 고침을 맡기지 못했어요, 잠시 뒤에 다시 «고쳐 줘» 라고 해 주세요. Do not explain the cause again.` };
  }
  writeFixes(dir, readFixes(dir).map((fix) => fix.n === n ? { ...fix, runId: sent.runId } : fix));
  repairHandedOn(sessionId!);
  debug.log('app.fix', 'asked', { n, runId: sent.runId, files: files.length });
  return { number: n, runId: sent.runId, say: `고침 ${n}번으로 맡겼어요. 고쳐지면 이 대화에 한 줄 남길게요.`,
    ...(files.some((one) => one.startsWith('apps/ios/')) ? { note: 'This is in the phone app itself: it reaches the phone with its next build, not with an install at the computer. Say so.' } : {}) };
}

export interface FixState { readonly status: string; readonly pr: number | null; /** landed in main */ readonly landed: boolean; /** in what the computer runs now */ readonly installed: boolean; /** its place in the line while it waits */ readonly line?: number }

const PLACE_KNOWN_MS = 10 * 60_000; // not-policy: two rounds of this look
/** One line in the chat for each repair that has moved on since the last look: it waits, it began, it landed, it is installed. `installed` is called once, when it is. */
export async function tellFixes(look: (fix: AppFix) => Promise<FixState | null>, say: (sessionId: string, text: string) => void, dir = home({}),
  installed: (fix: AppFix) => void = () => undefined, now: () => number = Date.now): Promise<number> {
  let told = 0;
  for (const fix of readFixes(dir).filter((one) => one.runId && one.told !== 'installed' && one.told !== 'failed')) {
    const state = await look(fix).catch((error: unknown) => { debug.log('app.fix', 'news-failed', { n: fix.n, reason: line(error instanceof Error ? error.message : error, 200) }); return null; }); // not-policy: a log line
    if (!state) continue;
    const phone = fix.files.some((file) => file.startsWith('apps/ios/')), only = fix.files.every((file) => file.startsWith('apps/ios/'));
    const next: AppFix['told'] = state.landed ? (state.installed || only ? 'installed' : 'landed') : ['failed', 'carded'].includes(state.status) && !state.pr ? 'failed'
      : fix.told === 'landed' ? undefined
      : state.status === 'placed' ? 'running'
      // Its place is known after the fleet's next round; without one it is said after a while all the same.
      : !fix.told && ['routed', 'written', 'verified'].includes(state.status) && (state.line || now() - Date.parse(fix.at) > PLACE_KNOWN_MS) ? 'waiting' : undefined;
    if (!next || next === fix.told) continue;
    // Written first: a line said twice is worse than a line said late.
    writeFixes(dir, readFixes(dir).map((one) => one.n === fix.n ? { ...one, told: next, ...(state.pr ? { pr: state.pr } : {}) } : one));
    say(fix.sessionId, next === 'failed' ? `고침 ${fix.n}번은 아직 고치지 못했어요. 다시 맡기려면 «고쳐 줘» 라고 해 주세요. (${fix.cause})`
      : next === 'waiting' ? `고침 ${fix.n}번은 자리를 기다리는 중이에요.${state.line ? ` 지금 ${state.line}번째예요.` : ''} 시작하면 알려 드릴게요.`
      : next === 'running' ? `고침 ${fix.n}번을 고치기 시작했어요. (${fix.cause})`
      : next === 'landed' ? `고침 ${fix.n}번이 코드에 들어갔어요. 컴퓨터에 설치되면 다시 알려 드릴게요. (${fix.cause})`
      : phone ? `고침 ${fix.n}번이 코드에 들어갔어요. 휴대폰에는 다음 앱 업데이트로 와요. (${fix.cause})`
      : `고침 ${fix.n}번이 설치됐어요. 화면을 다시 열면 보여요. (${fix.cause})`);
    if (next === 'installed' && state.installed) installed(fix);
    debug.log('app.fix', 'told', { n: fix.n, what: next });
    told++;
  }
  return told;
}

/** The commit in main that brought the repair: the fleet's own pull request, or the one whose text says «replaces #N» (a review often sends the
 *  work on under another number). `find` gives «hash subject» of the newest commit whose message matches, or nothing. */
export function landedAs(pr: number | null, find: (match: string) => string): { pr: number | null; merged: string } {
  if (pr === null) return { pr, merged: '' };
  const own = find(`\\(#${pr}\\)$`), other = own ? '' : find(`(^|[^a-z])replaces #${pr}([^0-9]|$)`);
  const number = /\(#(\d+)\)$/u.exec(other)?.[1];
  return { pr: number ? Number(number) : pr, merged: (own || other).split(' ')[0]! };
}

/** What became of a repair, from the fleet's ledger, main and the installed version; nothing is fetched. The ledger is large and is read
 *  outside the chat service, by the command a seat uses. */
export async function liveFixState(fix: AppFix): Promise<FixState | null> {
  const [{ installedRepairCommit }, { readCurrentInstalledCommit }, { runGitCommand }] = await Promise.all([import('../cli/rail-ledger-cli.js'), import('../pty-shell/stale-install-check.js'), import('../git-fs/runner.js')]);
  const said = (await ownCommand(['fleet', 'goals', '--run', fix.runId, '--json'], liveTrainRepo(), 60_000)).out; // not-policy: one reading of the ledger
  const at = said.indexOf('{');
  if (at < 0) throw new Error('the ledger command gave no answer');
  const row = JSON.parse(said.slice(at)) as { status?: unknown; pr?: unknown; line?: unknown };
  const repo = liveTrainRepo();
  const { pr, merged } = landedAs(typeof row.pr === 'number' ? row.pr : null, (match) => runGitCommand(repo, ['log', '-1', '--format=%H %s', '--regexp-ignore-case', '--extended-regexp', `--grep=${match}`, `--since=${fix.at}`, 'HEAD']).stdout.trim());
  return { status: String(row.status), pr, ...(typeof row.line === 'number' ? { line: row.line } : {}), landed: !!merged, installed: !!merged && installedRepairCommit(repo, merged, readCurrentInstalledCommit() ?? null) };
}
