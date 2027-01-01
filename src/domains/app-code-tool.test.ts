import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dispatchAppCode, fileInside, phoneFacts, phoneWords } from './app-code-tool.js';

let repo = '', built = '';
const git = (...args: string[]): string => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
const put = (file: string, text: string): void => { mkdirSync(join(repo, file, '..'), { recursive: true }); writeFileSync(join(repo, file), text); };
const ask = (args: Record<string, unknown>): Promise<any> => dispatchAppCode(args, { repo: () => repo }) as Promise<any>;

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), 'app-code-'));
  git('init', '-q');
  put('apps/ios/SCREENS.md', '| WorkRoot.terminal | Terminal/TerminalKeeper.swift |\n');
  put('apps/ios/ElanousiOS/Sessions/Line.swift', 'let words = "다시 잇는 중"\n');
  put('apps/ios/ElanousiOS/tests/LineTests.swift', 'expect("다시 잇는 중")\n');
  put('src/auth/token.ts', Array.from({ length: 500 }, (_, i) => `line ${i + 1}`).join('\n'));
  put('src/.env', 'KEY=1\n');
  put('docs/private/plan.md', '다시 잇는 중\n');
  git('add', '-A', '-f'); git('commit', '-qm', 'the build of the phone');
  built = git('rev-parse', 'HEAD');
  put('apps/ios/ElanousiOS/Sessions/Line.swift', 'let words = "다시 잇는 중"\n// waits longer\n');
  git('commit', '-qam', 'a slow line is not given up');
  writeFileSync(join(repo, 'src/untracked.ts'), 'mine');
  symlinkSync('/etc/hosts', join(repo, 'src/out.ts')); git('add', 'src/out.ts');
});
afterAll(() => rmSync(repo, { recursive: true, force: true }));

describe('app_code', () => {
  it('starts with the map, the code of today and what changed after the build of the phone', async () => {
    const file = join(repo, '..', `${repo.split('/').pop()}-phone-screen.json`);
    writeFileSync(file, JSON.stringify({ v: 1, app: { build: '9', sha: built }, screen: 'WorkRoot.terminal', secret: 'words of the chat' }));
    const answer = await ask({ op: 'start', path: file });
    rmSync(file);
    expect(answer.map).toContain('TerminalKeeper.swift');
    expect(answer.phone).toEqual({ app: { build: '9', sha: built }, screen: 'WorkRoot.terminal' });
    expect(answer.phoneAppChangedSinceThatBuild).toHaveLength(1);
    expect(answer.phoneAppChangedSinceThatBuild[0]).toContain('a slow line is not given up');
  });

  it('finds the words of a screen, the code before its tests, only in the source folders', async () => {
    const answer = await ask({ op: 'find', words: '다시 잇는 중' });
    expect(answer.count).toBe(2);
    expect(answer.around).toContain('Line.swift-2-// waits longer'); // what stands around it comes along
    for (let i = 0; i < 9; i++) put(`src/many/${i}.${i ? 'ts' : 'test.ts'}`, 'often here');
    git('add', 'src/many');
    const many = await ask({ op: 'find', words: 'often here' });
    expect(many.hits).toHaveLength(9);
    expect(many.hits[8]).toStartWith('src/many/0.test.ts');
    expect((await ask({ op: 'find', words: 'KEY', where: 'src' })).count).toBe(0);
    expect((await ask({ op: 'find', words: 'x', where: '../' })).error).toContain('where is one of');
  });

  it('reads a tracked source file from a line, and nothing else', async () => {
    const answer = await ask({ op: 'read', file: 'src/auth/token.ts', from: 300 });
    expect(answer.text.split('\n')[0]).toBe('300\tline 300');
    expect(answer.lines).toBe(500);
    for (const file of ['src/.env', 'src/untracked.ts', 'src/out.ts', 'src/../docs/private/plan.md', '/etc/hosts', 'docs/private/plan.md', 'src/*']) expect(await fileInside(repo, file)).toBeNull();
  });

  it('a long hunt ends for that turn alone: another chat still finds, and so does the next message', async () => {
    const turn = (): ((args: Record<string, unknown>) => Promise<any>) => { const { signal } = new AbortController(); return (args) => dispatchAppCode(args, { repo: () => repo }, signal) as Promise<any>; };
    const read = { op: 'read', file: 'src/auth/token.ts' }, chatA = turn(), chatB = turn();
    let answer: any;
    for (let i = 0; i < 18; i++) answer = await chatA(read);
    expect(answer.text).toContain('line 1');
    expect(answer.enough).toContain('Answer now');
    for (let i = 0; i < 13; i++) answer = await chatA(read);
    expect(answer.text).toBeUndefined();
    expect((await chatA({ op: 'start' })).enough).toContain('Answer now'); // taking the map again does not start the count anew
    expect((await chatB(read)).enough).toBeUndefined();
    const next = await turn()(read); // the person's next message in chat A, without «start»
    expect(next.text).toContain('line 1');
    expect(next.enough).toBeUndefined();
  });

  it('his drawing on a capture is said to be his pointing; a capture without one says nothing new', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'marks-')), path = join(dir, 'phone-screen.json');
    writeFileSync(path, JSON.stringify({ v: 1, screen: 'WorkRoot.chat', marked: true, kind: 'screen', pictures: [{ file: 'screen.png', marked: false, kind: 'page' }, { file: 'screen-2.png', marked: true, kind: 'paper' }], unknown: 'x' }));
    const answer = await ask({ op: 'start', path });
    expect(answer.phone).toMatchObject({ marked: true, kind: 'screen' });
    expect(answer.phone.unknown).toBeUndefined();
    for (const words of ['screen-2.png', 'his pointing', 'empty sheet', 'whole long page', '2 pictures']) expect(answer.hisMarks).toContain(words);
    expect(phoneWords({ marked: true })).toContain('the picture');
    expect(phoneWords({ screen: 'WorkRoot.chat', kind: 'screen' })).toBeUndefined();
    rmSync(dir, { recursive: true, force: true });
  });

  it('says why a file changed', async () => {
    expect((await ask({ op: 'history', file: 'apps/ios/ElanousiOS/Sessions/Line.swift' })).commits).toHaveLength(2);
  });

  it('gives the lines of the minute of the picture for that chat', async () => {
    const asked: unknown[] = [];
    const answer = await dispatchAppCode({ op: 'logs', at: '2026-12-29T22:23:05+09:00', chat: 'c1' }, { logs: (since, until, chat) => { asked.push(since, until, chat); return [{ id: 1, ts: 't', ts_ms: 1, level: 'info', instance: 'prod', surface: 'pwa', category: 'webterm.acp.state', event: 'CLOSED', session_id: 'c1', trace_id: null, data: null }]; } }) as any;
    const at = Date.parse('2026-12-29T22:23:05+09:00');
    expect(asked).toEqual([at - 60_000, at + 30_000, 'c1']);
    expect(answer.lines).toEqual(['t info pwa webterm.acp.state CLOSED']);
  });

  it('lines that name another chat or a room are left out, by their column and by what they say', async () => {
    const row = (id: number, session_id: string | null, data: string | null) => ({ id, ts: 't', ts_ms: 1, level: 'info', instance: 'prod', surface: 'pwa', category: 'c', event: `e${id}`, session_id, trace_id: null, data });
    const logs = () => [row(1, 'c1', '{"a":1}'), row(2, null, null), row(3, 'c2', '{"title":"words of c2"}'), row(4, null, '{"sessionId":"c2","x":"words"}'), row(5, null, '{"room":"r9","text":"words"}'), row(6, null, '{"sessionId":"c1"}'), row(7, null, '{"of":"elanous-session-zz9"}')];
    const answer = await dispatchAppCode({ op: 'logs', chat: 'c1' }, { logs }) as any;
    expect(answer.lines.map((line: string) => line.split(' ')[4])).toEqual(['e1', 'e2', 'e6']);
    expect(answer.leftOut).toStartWith('4 lines');
    expect((await dispatchAppCode({ op: 'logs' }, { logs }) as any).lines.map((line: string) => line.split(' ')[4])).toEqual(['e2']);
  });

  it('a computer without the source is told to say so; only a phone-screen.json is read as facts', async () => {
    expect((await dispatchAppCode({ op: 'start' }, { repo: () => '/nowhere' }) as any).error).toContain('not on this computer');
    expect(phoneFacts('/etc/hosts')).toBeNull();
    expect(phoneFacts('/tmp/att-1-config.json')).toBeNull();
  });

  it('every file the map names is there', () => {
    const root = join(import.meta.dir, '../..'), map = readFileSync(join(root, 'apps/ios/SCREENS.md'), 'utf8');
    const app = map.split('## In the app')[1]!.split('## In the page')[0]!, page = map.split('## In the page')[1]!.split('## In the service')[0]!;
    const missing: string[] = [];
    const look = (part: string, base: string, ending: RegExp): void => {
      for (const [, name] of part.matchAll(/`([^`]+)`/g)) if (ending.test(name!)) try { readFileSync(join(root, name!.startsWith('src/') ? name! : `${base}/${name}`)); } catch { missing.push(name!); }
    };
    look(app, 'apps/ios/ElanousiOS/ElanousiOS', /\.swift$/); look(page, 'apps/pwa/src', /\.(tsx?|css)$/);
    expect(missing).toEqual([]);
  });
});
