import { afterAll, beforeAll, beforeEach, expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acpApprovalGatedDispatch } from '../acp/core-turn-bridge.js';
import { codingAgentQuestion, saidYesTo } from '../acp/coding-agent-ask.js';
import { contractFromDocument } from '../kit/goal-contract/index.js';
import { askLaunchDoor } from '../self-dev/harness-ask-fleet.js';
import { goalIntakeRefusal } from '../self-implement/goal-contract-fields.js';
import { dispatchAppCode, repairGuide } from './app-code-tool.js';
import { dispatchAppFix, fixesOf, landedAs, tellFixes, type FixState } from './app-fix-tool.js';
import { readFixes } from './app-fix-ledger.js';

let repo = '', dir = '', goal = '', asked = 0;
const root = join(import.meta.dir, '../..');
const git = (...args: string[]): string => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), 'app-fix-'));
  git('init', '-q');
  for (const file of ['apps/ios/SCREENS.md', 'apps/ios/ElanousiOS/Sessions/ChatScreen.swift', 'apps/pwa/src/lib/acp-reopen.ts', 'apps/pwa/src/lib/acp-reopen.test.ts', 'src/auth/token.ts']) {
    mkdirSync(join(repo, file, '..'), { recursive: true }); writeFileSync(join(repo, file), 'x\n');
  }
  git('add', '-A', '-f'); git('commit', '-qm', 'one');
});
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'app-fix-home-')); asked = 0; goal = ''; });
afterAll(() => { rmSync(repo, { recursive: true, force: true }); });

const PAGE = 'apps/pwa/src/lib/acp-reopen.ts', PHONE = 'apps/ios/ElanousiOS/Sessions/ChatScreen.swift';
const args = (more: Record<string, unknown> = {}): Record<string, unknown> => ({ cause: '다시 이어질 때 같은 답이 한 번 더 붙어요', after: '같은 답은 한 번만 보여요', files: [PAGE], sure: true, ...more });
const deps = { repo: () => repo, get dir() { return dir; }, ask: async (file: string) => { asked++; goal = readFileSync(file, 'utf8'); return { runId: `run-${asked}` }; } };
const yes = (more: Record<string, unknown> = {}, chat = 'chat-a'): Promise<any> => saidYesTo.run('app_fix', () => dispatchAppFix(args(more), chat, deps)) as Promise<any>;

it('starts nothing on a road where nobody said yes', async () => {
  expect((await dispatchAppFix(args(), 'chat-a', deps) as any).error).toContain('Nothing was started');
  expect((await saidYesTo.run('SelfImplement', () => dispatchAppFix(args(), 'chat-a', deps)) as any).error).toContain('Nothing was started');
  expect([asked, readFixes(dir).length]).toEqual([0, 0]);
});

it('asks one question with the cause and the file, and says when it is a guess', () => {
  expect(codingAgentQuestion(args(), '', 'app_fix').ko).toBe('고칠까요? 다시 이어질 때 같은 답이 한 번 더 붙어요 · 고칠 곳: acp-reopen.ts');
  expect(codingAgentQuestion(args({ sure: false }), '', 'app_fix').ko).toStartWith('고칠까요? (짐작) ');
});

it('the chat asks once: no is no, a yes starts it, and what cannot be handed on is not asked about', async () => {
  const before = process.env.LAND_TRAIN_REPO;
  process.env.LAND_TRAIN_REPO = repo;
  try {
    const asks: string[] = [], ran: string[] = [];
    let allowed = false;
    const turn = (more: Record<string, unknown> = {}): any => ({ sessionId: 'chat-q', userText: '고쳐 줘', audience: 'operator', webClient: true, promptBlocks: [], isAborted: () => false,
      approveTool: async (ask: any) => { asks.push(ask.plain.ko); return allowed ? { allowed: true } : { allowed: false, reason: 'rejected' }; }, ...more });
    const run = (ctx: any, given = args()) => acpApprovalGatedDispatch(ctx, async (name) => { ran.push(`${name} ${saidYesTo.getStore()}`); return {}; }, new AbortController().signal)('app_fix', given, {} as any) as Promise<any>;
    await run(turn());
    expect([asks.length, ran.length]).toEqual([1, 0]);
    allowed = true;
    await run(turn());
    expect(asks[1]).toStartWith('고칠까요?');
    expect([asks.length, ran]).toEqual([2, ['app_fix app_fix']]);
    expect((await run(turn(), args({ files: ['nowhere.ts'] }))).error).toContain('not a file');
    expect((await run(turn({ audience: 'member' }))).code).toBe('coding-agent-refused');
    expect([asks.length, ran.length]).toEqual([2, 1]);
  } finally { if (before === undefined) delete process.env.LAND_TRAIN_REPO; else process.env.LAND_TRAIN_REPO = before; }
});

it('gives a number at once, and the goal passes the doors a seat’s goal passes', async () => {
  const phone = join(dir, 'phone-screen.json');
  writeFileSync(phone, JSON.stringify({ at: '2026-12-29T20:01:00+09:00', screen: 'WorkRoot.chat', chat: 'elanous-session-abc', log: ['private words'] }));
  expect(await yes({ path: phone })).toMatchObject({ number: 1, runId: 'run-1' });
  expect(goalIntakeRefusal(goal)).toBeNull();
  const contract = contractFromDocument(goal);
  expect('error' in contract ? contract.error : contract.incomplete).toBeUndefined();
  let unreadable = '';
  expect(askLaunchDoor(goal, root, 'HEAD', (why) => { unreadable = why; })).toBeNull();
  expect(unreadable).toBe('');
  expect(goal).toContain('WorkRoot.chat');
  expect(goal).toContain('ref: apps/pwa/src/lib/acp-reopen.test.ts, status: exists');
  for (const kept of ['chat-a', 'elanous-session-abc', 'private words', phone]) expect(goal).not.toContain(kept);
  // The same thing again in the same chat is not handed on twice.
  expect(await yes()).toMatchObject({ number: 1, state: 'already asked for' });
  expect((await yes({}, 'chat-b')).number).toBe(2);
});

it('a place of keys keeps its class in the contract; the phone app says that its build comes later', async () => {
  await yes({ files: ['src/auth/token.ts'] });
  const contract = contractFromDocument(goal);
  expect('error' in contract ? contract.error : contract.value.core[0]!.security4).toBe('authz');
  expect((await yes({ files: [PHONE] })).note).toContain('next build');
  expect(goal).toContain('ref: test/ios-app-fix-2-chat-screen.test.ts, status: new');
});

it('refuses what is no file of the source, and keeps no number when the fleet did not take it', async () => {
  expect((await yes({ files: ['../../etc/passwd'] })).error).toContain('not a file');
  expect((await yes({ files: [] })).error).toContain('app_code first');
  for (const cause of ['ChatLayout.tsx 의 옵저버가 겹쳐요', 'closedPlaceRefusal 이 경로를 못 뽑아요', '가'.repeat(161)]) expect((await yes({ cause })).error).toContain('plain sentence');
  expect((await yes({ cause: 'iPhone 과 TestFlight 앱에서 on/off 가 안 돼요' })).number).toBe(1);
  writeFileSync(join(dir, 'fixes.json'), '[]');
  const refused = await saidYesTo.run('app_fix', () => dispatchAppFix(args(), 'chat-a', { ...deps, dir, ask: async () => ({ refused: 'no server' }) })) as any;
  expect(refused.error).toContain('no server');
  expect(readFixes(dir)).toEqual([]);
});

it('says once that it waits and where, once that it began, then landed and installed, and never the same twice', async () => {
  await yes();
  const said: string[] = [], rang: number[] = [];
  let clock = Date.now();
  const at = (state: Partial<FixState>) => tellFixes(async () => ({ status: 'verified', pr: null, landed: false, installed: false, ...state }), (chat, text) => { said.push(`${chat}: ${text}`); }, dir, (fix) => { rang.push(fix.n); }, () => clock);
  await at({});
  expect(said).toEqual([]); // its place is not known yet
  await at({ line: 2 }); await at({ line: 1 });
  expect(said).toEqual(['chat-a: 고침 1번은 자리를 기다리는 중이에요. 지금 2번째예요. 시작하면 알려 드릴게요.']);
  await at({ status: 'placed' }); await at({ status: 'placed' }); await at({ line: 1 }); await at({ pr: 7, status: 'done' });
  expect(said).toHaveLength(2);
  expect(said[1]).toStartWith('chat-a: 고침 1번을 고치기 시작했어요');
  await at({ pr: 7, landed: true }); await at({ pr: 7, landed: true }); await at({ status: 'placed', pr: 7 });
  expect(said).toHaveLength(3);
  expect(said[2]).toStartWith('chat-a: 고침 1번이 코드에 들어갔어요');
  expect(rang).toEqual([]);
  await at({ pr: 7, landed: true, installed: true }); await at({ pr: 7, landed: true, installed: true });
  expect(said).toHaveLength(4);
  expect(said[3]).toContain('설치됐어요');
  expect(rang).toEqual([1]);
  expect((await fixesOf('chat-a', async () => null, dir) as any).fixes).toMatchObject([{ number: 1, status: 'unknown' }]);
  expect((await fixesOf('chat-b', async () => null, dir) as any).fixes).toEqual([]);
  // A fleet that never says a place: the chat still says that it waits.
  await yes({}, 'chat-c'); clock += 11 * 60_000; await at({});
  expect(said[4]).toBe('chat-c: 고침 2번은 자리를 기다리는 중이에요. 시작하면 알려 드릴게요.');
});

it('a repair in the phone app alone rings nobody: it comes with the next build', async () => {
  await yes({ files: [PHONE] });
  const rang: number[] = [];
  await tellFixes(async () => ({ status: 'done', pr: 7, landed: true, installed: false }), () => undefined, dir, (fix) => { rang.push(fix.n); });
  expect(rang).toEqual([]);
});

it('says it when nobody could repair it, and it may be asked for again', async () => {
  await yes();
  const said: string[] = [];
  await tellFixes(async () => ({ status: 'failed', pr: null, landed: false, installed: false }), (_, text) => { said.push(text); }, dir);
  expect(said[0]).toContain('아직 고치지 못했어요');
  expect((await yes()).number).toBe(2);
});

it('the reading tool points to the repair when the person asked for it, and not when he asks whether it is done', async () => {
  const look = (said: string) => dispatchAppCode({ op: 'read', file: PAGE }, { repo: () => repo }, undefined, said) as Promise<any>;
  for (const said of ['고쳐 줘', '그럼 고쳐줘', 'fix it please']) expect((await look(said)).next).toContain('app_fix');
  for (const said of ['이미 고쳐졌어?', '이거 왜 이래?', '']) expect((await look(said)).next).toBeUndefined();
  // The cause was told a message ago: a few looks, then only the way to the repair.
  const turn = new AbortController(), later = new AbortController();
  const chat = (signal: AbortSignal, said: string) => dispatchAppCode({ op: 'read', file: PAGE }, { repo: () => repo }, signal, said, 'chat-r') as Promise<any>;
  expect(repairGuide('고쳐 줘', 'chat-r')).toBeUndefined();
  await chat(turn.signal, '두 번 나와');
  expect(repairGuide('고쳐 줘', 'chat-r')).toContain('app_fix');
  // Whatever he writes right after, the AI is told how to read it, once; «고쳐 줘» works later too.
  await chat(turn.signal, '두 번 나와');
  for (const said of ['응', '내일 날씨 어때?']) {
    await chat(new AbortController().signal, '또 나와');
    const guide = repairGuide(said, 'chat-r');
    expect([guide?.includes('If it agrees to the repair'), guide?.includes('new question')]).toEqual([true, true]);
    expect(repairGuide(said, 'chat-r')).toBeUndefined();
  }
  expect(repairGuide('응', 'another-chat')).toBeUndefined();
  expect(repairGuide('고쳐 줘', 'chat-r')).toStartWith('The person now says to repair');
  let answer: any;
  for (let i = 0; i < 4; i++) answer = await chat(later.signal, '고쳐 줘');
  expect(answer.text).toBeDefined();
  answer = await chat(later.signal, '고쳐 줘');
  expect([answer.text, answer.next.includes('app_fix')]).toEqual([undefined, true]);
});

it('finds the repair in main also under the number of the pull request that replaced it', () => {
  const home = mkdtempSync(join(tmpdir(), 'app-fix-main-'));
  const run = (...a: string[]): string => execFileSync('git', ['-C', home, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' }).trim();
  const find = (match: string): string => run('log', '-1', '--format=%H %s', '--regexp-ignore-case', '--extended-regexp', `--grep=${match}`, 'HEAD');
  const commit = (subject: string, body = ''): void => { run('commit', '-q', '--allow-empty', '-m', subject, ...(body ? ['-m', body] : [])); };
  run('init', '-q'); commit('first (#1)'); commit('another (#70)', 'replaces #71');
  expect(landedAs(7, find)).toEqual({ pr: 7, merged: '' });
  commit('softer words (#9)', 'Replaces #7: without one test.\n\nPR: #9');
  const head = run('rev-parse', 'HEAD');
  expect(landedAs(7, find)).toEqual({ pr: 9, merged: head });
  expect(landedAs(9, find)).toEqual({ pr: 9, merged: head });
  expect(landedAs(null, find)).toEqual({ pr: null, merged: '' });
  rmSync(home, { recursive: true, force: true });
});
