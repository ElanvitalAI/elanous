// APP-BUILD-LOCAL-PATH — no member connection: build locally, say so up front, resolve capabilities, no dead end.
import { afterEach, expect, test } from 'bun:test';
import { spawnSync, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runLocalAppBuild, startLocalApp } from './local-build.js';
import type { CapabilityProbe } from './capability-resolution.js';

const ASK = '나는 번역 서비스를 만들고 싶어. 백엔드, 프론트 구성하고 만들어줘';
const KEY = 'sk-or-v1-localbuild-secret';
const dirs: string[] = [];
const pids: number[] = [];
afterEach(() => {
  for (const pid of pids.splice(0)) { try { process.kill(pid); } catch { /* gone */ } }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const cwd = () => { const dir = mkdtempSync(join(tmpdir(), 'eln-local-build-')); dirs.push(dir); return dir; };
const providerProbe = async (): Promise<CapabilityProbe> => ({ llmSecrets: [], secretNames: [], local: { tools: [] },
  provider: { name: 'openrouter', model: 'z-ai/glm-5.3', baseUrl: 'https://openrouter.ai/api/v1', hasKey: true, injectable: true } });
const allText = (root: string): string => readdirSync(root, { recursive: true }).map(String)
  .filter(path => statSync(join(root, path)).isFile()).map(path => readFileSync(join(root, path), 'utf8')).join('\n');

const FORBIDDEN_IN_MESSAGE: readonly RegExp[] = [
  /\/Users\//i, /\/tmp\//i, /\/var\//i, /eln-local-build-/,
  /backend\/entry\.ts/i, /frontend\/index\.html/i, /eln-app\.json/i, /ARCHITECTURE\.md/i,
  /\bkill\s+\d+/i, /\btailscale\b/i, /\beln\b/i, /\bbun\b/i,
  /\b315\d{2}\b/, /:\d{4,5}\b/, /\bpid\b/i, /\b48213\b/,
  /\btailnet\b/i, /\blocalhost\b/i, /127\.0\.0\.1/, /\bbackend\b/i, /\bhealth\b/i,
  /\bNODE_ENV\b/, /\bELN_[A-Z0-9_]+\b/, /\bTMPDIR\b/, /\bPORT\b/,
  /\bOPENROUTER_API_KEY\b/, /\bOPENAI_API_KEY\b/, /\bANTHROPIC_API_KEY\b/, /\bGEMINI_API_KEY\b/, /_API_KEY\b/,
];

function assertMessageClean(message: string, expectedUrl?: string): void {
  const urls = message.match(/https?:\/\/[^\s)]+/g) ?? [];
  if (expectedUrl) {
    expect(urls).toEqual([expectedUrl]);
    expect(message.includes(`[열어 보기](${expectedUrl})`) || message.includes(`[Open](${expectedUrl})`)).toBe(true);
  } else {
    expect(urls).toEqual([]);
  }
  const stripped = message.replace(/\[(열어 보기|Open)\]\(https?:\/\/[^\s)]+\)/g, '[$1]');
  for (const pattern of FORBIDDEN_IN_MESSAGE) {
    expect(stripped).not.toMatch(pattern);
  }
}

test('(i) no member + provider available → local workspace, LLM translation, no card, clean message + forTheBuilder', async () => {
  const root = cwd();
  const out = await runLocalAppBuild({ ask: ASK, cwd: root }, { addressDoor: async () => 'open', probe: providerProbe,
    start: async () => ({ started: true, port: 31511, localUrl: 'http://127.0.0.1:31511/', tailnetUrl: 'https://host.ts.net:31511/', stop: 'kill 1' }) });
  expect(out).toMatchObject({ status: 'local-build', mode: 'local', memberConnected: false, buildComplete: true, choices: [] });
  expect(out.workspace).toBe(join(root, 'translator'));
  expect(out.capabilities).toEqual([{ capability: 'translation', status: 'resolved', runMode: 'live',
    summary: '번역 = LLM (지금 eln 공급자 openrouter · z-ai/glm-5.3 · 키는 실행 때 env 로 주입)' }]);
  expect(out.files).toEqual(['ARCHITECTURE.md', 'backend/eln-llm.ts', 'backend/entry.test.ts', 'backend/entry.ts', 'eln-app.json', 'frontend/index.html']);
  assertMessageClean(out.message, 'https://host.ts.net:31511/');
  expect(out.message).toContain('- [열어 보기](https://host.ts.net:31511/)');
  expect(out.message).toContain('- 고치기: 바꿀 곳을 말해 주세요');
  expect(out.message).toContain('- 공개하기');
  expect(out.forTheBuilder.split('\n')[0]).toBe('Do not repeat any of this to the person.');
  expect(out.forTheBuilder).toContain(out.workspace);
  expect(out.forTheBuilder).toContain('kill 1');
  const manifest = JSON.parse(readFileSync(join(out.workspace, 'eln-app.json'), 'utf8'));
  expect(manifest.capabilities[0]).toMatchObject({ key: { kind: 'provider', provider: 'openrouter' }, keyEnv: 'ELN_LLM_API_KEY' });
});

test('(ii) no key anywhere → still built (mock), plain example-data notice in message, card in forTheBuilder', async () => {
  const root = cwd();
  const out = await runLocalAppBuild({ ask: '번역 서비스 만들어줘', cwd: root }, { addressDoor: async () => 'open',
    probe: async () => ({ llmSecrets: [], secretNames: [], local: { tools: [] } }),
    start: async () => ({ started: true, port: 31512, localUrl: 'http://127.0.0.1:31512/', stop: 'kill 2' }) });
  expect(out.status).toBe('local-build');
  expect(out.choices).toHaveLength(1);
  assertMessageClean(out.message, 'http://127.0.0.1:31512/');
  expect(out.message).toContain('이 컴퓨터에서만 열 수 있습니다.');
  expect(out.message).toContain('지금은 연습용 답을 보여 줍니다.');
  expect(out.forTheBuilder).toContain('1) LLM 번역 사용 (OpenRouter 키 연결) · 추천 — eln secret set OPENROUTER_API_KEY');
  expect(out.forTheBuilder).toContain('번역 = 모의 응답');
});

test('a second build never overwrites the first workspace', async () => {
  const root = cwd();
  const start = async () => ({ started: false, reason: 'test' });
  const first = await runLocalAppBuild({ ask: ASK, cwd: root }, { addressDoor: async () => 'open', probe: providerProbe, start });
  const second = await runLocalAppBuild({ ask: ASK, cwd: root }, { addressDoor: async () => 'open', probe: providerProbe, start });
  expect(second.workspace).toBe(`${first.workspace}-2`);
  expect(second.buildComplete).toBe(false);
  assertMessageClean(second.message);
  expect(second.message).toBe('아직 열 수 없습니다. 제가 고친 뒤 다시 알려 드리겠습니다.');
  expect(second.forTheBuilder).toContain(`not started: test · start again: eln app run-local ${second.workspace}`);
});

test('the generated app passes its own tests (mock adapter) and starts with the key only in its env', async () => {
  const root = cwd();
  const out = await runLocalAppBuild({ ask: ASK, cwd: root }, { addressDoor: async () => 'open', probe: providerProbe, start: async () => ({ started: false, reason: 'later' }) });
  const tests = spawnSync(process.execPath, ['test'], { cwd: out.workspace, encoding: 'utf8', env: { PATH: process.env.PATH ?? '' } });
  expect(`${tests.stdout}${tests.stderr}`).toContain(' 0 fail');
  expect(tests.status).toBe(0);
  // Start for real with a fake key: the app answers in live mode against a local fake provider.
  let seenAuth = '';
  const provider = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: request => {
    seenAuth = request.headers.get('authorization') ?? '';
    return Response.json({ choices: [{ message: { content: 'Hello' } }] });
  } });
  try {
    const run = await startLocalApp(out.workspace, {
      runEnv: async () => ({ env: { ELN_LLM_BASE_URL: `http://127.0.0.1:${provider.port}/v1`, ELN_LLM_MODEL: 'z-ai/glm-5.3', ELN_LLM_API_KEY: KEY }, missing: [] }),
      share: async () => ({ reason: 'tailnet skipped in test' }) });
    if (run.pid) pids.push(run.pid);
    expect(run).toMatchObject({ started: true, reason: 'tailnet skipped in test' });
    const response = await fetch(`${run.localUrl}api/translate`, { method: 'POST', body: JSON.stringify({ text: '안녕하세요', target: 'English' }) });
    expect(await response.json()).toEqual({ result: 'Hello', mode: 'live' });
    expect(seenAuth).toBe(`Bearer ${KEY}`);
    expect(allText(out.workspace)).not.toContain(KEY);
  } finally { provider.stop(true); }
});

/** A child that never answers health; `exitNow` simulates a lost bind (EADDRINUSE → exit). */
function fakeChild(pid: number, exitNow: boolean): ChildProcess {
  const child = Object.assign(new EventEmitter(), { pid, unref: () => {} }) as unknown as ChildProcess;
  if (exitNow) setTimeout(() => child.emit('exit', 1), 0);
  return child;
}

test('(4) a different service answering /health on the chosen port is never taken for the app nor shared', async () => {
  const root = cwd();
  const out = await runLocalAppBuild({ ask: ASK, cwd: root }, { addressDoor: async () => 'open', probe: providerProbe, start: async () => ({ started: false, reason: 'later' }) });
  let squatter: ReturnType<typeof Bun.serve> | undefined;
  let shared = 0;
  try {
    const run = await startLocalApp(out.workspace, {
      runEnv: async () => ({ env: {}, missing: [] }), healthTimeoutMs: 800,
      share: async () => { shared++; return { url: 'https://x' }; },
      // The «child» never binds; another service grabs its port first and answers 200 with someone else's pid.
      spawnApp: (_entry, options) => {
        squatter = Bun.serve({ hostname: '127.0.0.1', port: Number(options.env!.PORT), fetch: () => Response.json({ ok: true, pid: 1, nonce: 'other' }) });
        return fakeChild(999_999_001, false);
      },
    });
    expect(run.started).toBe(false);
    expect(run.reason).toContain('health check failed');
    expect(shared).toBe(0);
  } finally { squatter?.stop(true); }
});

test('(4) a child that loses the bind moves to the next port; only its own pid+nonce counts', async () => {
  const root = cwd();
  const out = await runLocalAppBuild({ ask: ASK, cwd: root }, { addressDoor: async () => 'open', probe: providerProbe, start: async () => ({ started: false, reason: 'later' }) });
  const ports: number[] = [];
  let attempt = 0;
  const run = await startLocalApp(out.workspace, {
    runEnv: async () => ({ env: { ELN_LLM_MOCK: '1' }, missing: [] }), share: async () => ({ reason: 'tailnet 공유 안 됨(tailscale-missing)' }),
    spawnApp: (entry, options) => {
      ports.push(Number(options.env!.PORT));
      if (attempt++ === 0) return fakeChild(999_999_002, true);
      const { spawn } = require('node:child_process') as typeof import('node:child_process');
      return spawn(process.execPath, [entry], options);
    },
  });
  if (run.pid) pids.push(run.pid);
  expect(ports.length).toBe(2);
  expect(ports[1]!).toBeGreaterThan(ports[0]!);
  expect(run).toMatchObject({ started: true, port: ports[1], reason: 'tailnet 공유 안 됨(tailscale-missing)' });
  const health = await (await fetch(`${run.localUrl}health`)).json() as { pid: number };
  expect(health.pid).toBe(run.pid!);
});

test('(5) concurrent builds and a pre-existing folder each get their own workspace', async () => {
  const root = cwd();
  mkdirSync(join(root, 'translator'));
  const start = async () => ({ started: false, reason: 'test' });
  const [a, b] = await Promise.all([
    runLocalAppBuild({ ask: ASK, cwd: root }, { addressDoor: async () => 'open', probe: providerProbe, start }),
    runLocalAppBuild({ ask: ASK, cwd: root }, { addressDoor: async () => 'open', probe: providerProbe, start }),
  ]);
  expect(new Set([a.workspace, b.workspace])).toEqual(new Set([join(root, 'translator-2'), join(root, 'translator-3')]));
  expect(readdirSync(join(root, 'translator'))).toEqual([]);
});

test('(6) the message stays clean while forTheBuilder reports mock key and tailnet reason', async () => {
  const root = cwd();
  const out = await runLocalAppBuild({ ask: ASK, cwd: root }, { addressDoor: async () => 'open', probe: async () => ({ secretNames: ['OPENROUTER_API_KEY'], local: { tools: [] },
    llmSecrets: [{ name: 'OPENROUTER_API_KEY', baseUrl: 'https://openrouter.ai/api/v1', model: 'z-ai/glm-5.3' }] }),
    start: async () => ({ started: true, port: 31520, localUrl: 'http://127.0.0.1:31520/', mockCapabilities: ['translation'],
      reason: 'tailnet 공유 안 됨(tailscale-down)', stop: 'kill 9' }) });
  expect(out.capabilities[0]).toMatchObject({ capability: 'translation', runMode: 'mock' });
  assertMessageClean(out.message, 'http://127.0.0.1:31520/');
  expect(out.message).toContain('이 컴퓨터에서만 열 수 있습니다.');
  expect(out.message).toContain('지금은 연습용 답을 보여 줍니다.');
  expect(out.forTheBuilder).toContain('실행 때 키(OPENROUTER_API_KEY)를 읽지 못해 지금은 모의 응답');
  expect(out.forTheBuilder).toContain('- mock capabilities: translation');
  expect(out.forTheBuilder).toContain('http://127.0.0.1:31520/ (this computer only · tailnet 공유 안 됨(tailscale-down)) · stop: kill 9');
});

// MADE-SAYS-WHAT-IS-THERE — 12-24 Windows: «홈페이지 만들어 줘» ran app_build, the chat said «만들었습니다», and the page was a title and a text box.
test('a request with no ready capability leaves a frame, and says so: not complete, what was found, what to do', async () => {
  const run = async (open: (url: string) => Promise<string>) => runLocalAppBuild({ ask: '홈페이지 만들어 줘', cwd: cwd() }, { addressDoor: async () => 'open', probe: providerProbe, open,
    start: async () => ({ started: true, port: 31513, localUrl: 'http://127.0.0.1:31513/', stop: 'kill 3' }) });
  let served = '';
  const bare = await runLocalAppBuild({ ask: '홈페이지 만들어 줘', cwd: cwd() }, { addressDoor: async () => 'open', probe: providerProbe, start: async (workspace) => {
    served = readFileSync(join(workspace, 'frontend', 'index.html'), 'utf8'); return { started: true, port: 31513, localUrl: 'http://127.0.0.1:31513/', stop: 'kill 3' };
  }, open: async () => served });
  expect(bare).toMatchObject({ buildComplete: false, page: { state: 'frame', blocks: 1 } });
  assertMessageClean(bare.message);
  expect(bare.message).toStartWith('아직 만들지 않았습니다. 빈 틀만 있고');
  expect(bare.message).toContain('내용을 채울까요?');
  expect(bare.message).not.toContain('로컬로 만들었습니다');
  expect(bare.forTheBuilder).toContain(bare.workspace);
  expect(bare.forTheBuilder).toContain('kill 3');
  // The page that answers is what counts. One that cannot be opened (its health was checked at start) is read from its file.
  expect(await run(async () => { throw new Error('refused'); })).toMatchObject({ buildComplete: false, page: { state: 'frame' } });
  // An app with a capability whose page answers nothing is not complete either.
  expect(await runLocalAppBuild({ ask: '번역 앱 만들어', cwd: cwd() }, { addressDoor: async () => 'open', probe: providerProbe, open: async () => '',
    start: async () => ({ started: true, port: 31513, localUrl: 'http://127.0.0.1:31513/', stop: 'kill 3' }) })).toMatchObject({ buildComplete: false, page: { state: 'empty' } });
  expect(await run(async () => `<body><h1>빵집</h1>${'<p>매일 아침 굽는 빵을 소개합니다. 매일 아침 굽는 빵을 소개합니다.</p>'.repeat(4)}</body>`)).toMatchObject({ buildComplete: true, page: { state: 'filled' } });
});

test('RESULT-SAYS-ONLY-WHAT-TO-DO: made, not started, frame, example data in Korean and English', async () => {
  for (const [ask, ko] of [['번역 앱 만들어 줘', true], ['Build a translation app', false]] as const) {
    const made = await runLocalAppBuild({ ask, cwd: cwd() }, { addressDoor: async () => 'open',
      probe: providerProbe,
      start: async () => ({ started: true, port: 31531, localUrl: 'http://127.0.0.1:31531/', stop: 'kill 48213' }),
    });
    assertMessageClean(made.message, 'http://127.0.0.1:31531/');
    expect(made.forTheBuilder.split('\n')[0]).toBe('Do not repeat any of this to the person.');
    expect(made.forTheBuilder).toContain(made.workspace);
    expect(made.forTheBuilder).toContain('kill 48213');
    expect(made.message).toContain(ko ? '이 컴퓨터에서만 열 수 있습니다.' : 'It runs only on this computer.');
    expect(made.message).toContain(ko ? '- [열어 보기](http://127.0.0.1:31531/)' : '- [Open](http://127.0.0.1:31531/)');
    expect(made.message).toContain(ko ? '- 고치기: 바꿀 곳을 말해 주세요' : '- Edit: tell me what to change');
    expect(made.message).toContain(ko ? '- 공개하기' : '- Publish');

    const notStarted = await runLocalAppBuild({ ask, cwd: cwd() }, { addressDoor: async () => 'open',
      probe: providerProbe,
      start: async () => ({ started: false, reason: 'health check failed on 127.0.0.1:31532 (pid 48213)' }),
    });
    assertMessageClean(notStarted.message);
    expect(notStarted.message).toBe(ko
      ? '아직 열 수 없습니다. 제가 고친 뒤 다시 알려 드리겠습니다.'
      : 'It cannot be opened yet. I will fix it and let you know again.');
    expect(notStarted.forTheBuilder).toContain('health check failed on 127.0.0.1:31532 (pid 48213)');
    expect(notStarted.forTheBuilder).toContain(notStarted.workspace);

    const exampleData = await runLocalAppBuild({ ask, cwd: cwd() }, { addressDoor: async () => 'open',
      probe: async () => ({ llmSecrets: [], secretNames: [], local: { tools: [] } }),
      start: async () => ({ started: true, port: 31533, localUrl: 'http://127.0.0.1:31533/', mockCapabilities: ['translation'], stop: 'kill 48214' }),
    });
    assertMessageClean(exampleData.message, 'http://127.0.0.1:31533/');
    expect(exampleData.message).toContain(ko ? '지금은 연습용 답을 보여 줍니다.' : 'For now, it answers with example data.');
    expect(exampleData.forTheBuilder).toContain('kill 48214');
  }

  for (const [ask, ko] of [['홈페이지 만들어 줘', true], ['Make me a homepage', false]] as const) {
    const frame = await runLocalAppBuild({ ask, cwd: cwd() }, { addressDoor: async () => 'open',
      probe: providerProbe,
      start: async () => ({ started: true, port: 31534, localUrl: 'http://127.0.0.1:31534/', stop: 'kill 48215' }),
    });
    assertMessageClean(frame.message);
    expect(frame.message).toContain(ko ? '빈 틀만' : 'only an empty frame');
    expect(frame.forTheBuilder).toContain(frame.workspace);
    expect(frame.forTheBuilder).toContain('kill 48215');
  }
});
