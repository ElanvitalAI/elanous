// DESKTOP-ZERO-SETUP-DAEMON: `elanous onboarding sign-in --events` — the same sign-in as JSON questions; pages go to the app.
import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { eventDeps, runSignInEvents, sanitizeLine, stdinAnswers, watchUrlSink, writeOpenShims, type SignInEvent } from './subscription-sign-in-events.js';
import { loadSubscriptionSignInPolicy, runSubscriptionSignIn } from './subscription-sign-in.js';

test('a brain already set and no service asked → done at once, the sign-in never runs', async () => {
  const events: SignInEvent[] = [];
  let ran = false;
  await runSignInEvents(undefined, { emit: (e) => events.push(e), answer: async () => null, usable: async () => true, run: async () => { ran = true; return null; } });
  expect(events).toEqual([{ t: 'brain', usable: true }, { t: 'done', ok: true, reason: 'already-set' }]);
  expect(ran).toBe(false);
});

test('the sign-in result becomes the done event; PATH and BROWSER are restored afterwards', async () => {
  const env: NodeJS.ProcessEnv = { PATH: '/usr/bin' };
  const events: SignInEvent[] = [];
  let seenBrowser = '';
  await runSignInEvents(undefined, {
    env, emit: (e) => events.push(e), answer: async () => null, usable: async () => false,
    run: async () => {
      seenBrowser = env.BROWSER ?? '';
      return { ok: true, brain: { vendor: 'claude', provider: 'auto', model: 'claude:sonnet' }, states: [] };
    },
  });
  expect(seenBrowser.endsWith('/bin/browser')).toBe(true);
  expect(events.at(-1)).toEqual({ t: 'done', ok: true, vendor: 'claude', model: 'claude:sonnet' });
  expect(env).toEqual({ PATH: '/usr/bin' });
});

test('questions go out with ids and come back from stdin lines', async () => {
  const input = new PassThrough();
  const events: SignInEvent[] = [];
  const hooks = eventDeps({ emit: (e) => events.push(e), answer: stdinAnswers(input) }, {
    describe: (s) => `${s.vendor} state`, ready: (s) => s.signedIn === true,
    label: { codex: 'ChatGPT', claude: 'Claude', agy: 'Google', grok: 'Grok', glm: 'GLM', openrouter: 'OpenRouter' },
  });
  const yes = hooks.confirm!('Install it now?');
  input.write('{"id":"q1","answer":true}\n');
  expect(await yes).toBe(true);
  const pick = hooks.choose!([
    { vendor: 'codex', installed: true, signedIn: false },
    { vendor: 'agy', installed: false, signedIn: null },
    { vendor: 'claude', installed: true, signedIn: true, plan: 'subscription' },
  ], 'claude', false);
  input.write('{"id":"q2","answer":"claude"}\n');
  expect(await pick).toBe('claude');
  // Google (Antigravity) is offered in the desktop picker.
  const choose = events.find((e) => e.t === 'choose');
  expect(choose && choose.t === 'choose' ? choose.options.map((o) => o.vendor) : []).toEqual(['codex', 'agy', 'claude']);
  const key = hooks.askSecret!('Paste your key: ');
  input.write('{"id":"q3","answer":"sk-or-v1-secret"}\n');
  expect(await key).toBe('sk-or-v1-secret');
  // the pasted value is never emitted
  expect(JSON.stringify(events)).not.toContain('sk-or-v1-secret');
  input.end();
  expect(await hooks.confirm!('After stdin closed?')).toBe(false);
});

test('an unknown choice from the app is «stopped», not a vendor', async () => {
  const input = new PassThrough();
  const hooks = eventDeps({ emit: () => {}, answer: stdinAnswers(input) }, { describe: () => '', ready: () => false, label: { codex: 'a', claude: 'b', agy: 'c', grok: 'd', glm: 'e', openrouter: 'f' } });
  const pick = hooks.choose!([{ vendor: 'codex', installed: true, signedIn: false }], 'codex', true);
  input.write('{"id":"q1","answer":"rm -rf"}\n');
  expect(await pick).toBeNull();
});

test('the open shims send URLs to the sink instead of a browser', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shim-test-'));
  try {
    const sink = join(dir, 'urls');
    writeFileSync(sink, '');
    const shims = writeOpenShims(join(dir, 'bin'), sink, 'linux');
    execFileSync(join(shims.pathPrefix, 'xdg-open'), ['https://claude.ai/oauth/authorize?x=1']);
    execFileSync(shims.browser, ['http://localhost:1455/auth']);
    expect(readFileSync(sink, 'utf8')).toBe('https://claude.ai/oauth/authorize?x=1\nhttp://localhost:1455/auth\n');
    const seen: string[] = [];
    watchUrlSink(sink, (u) => seen.push(u), 10_000)();
    expect(seen).toEqual(['https://claude.ai/oauth/authorize?x=1', 'http://localhost:1455/auth']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a page opened while subscriptions are only being detected is not shown; after the pick it is', async () => {
  const env: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin' };
  const events: SignInEvent[] = [];
  const input = new PassThrough();
  await runSignInEvents(undefined, {
    env, emit: (e) => events.push(e), answer: stdinAnswers(input), usable: async () => false,
    run: async (_s, d) => {
      // detection: a status command opens a sign-in page by itself
      execFileSync('open', ['https://accounts.google.com/o/oauth2/auth?x=1'], { env });
      await new Promise((r) => setTimeout(r, 400));
      const picked = d.choose!([{ vendor: 'claude', installed: true, signedIn: false }], 'claude', true);
      input.write('{"id":"q1","answer":"claude"}\n');
      await picked;
      execFileSync('open', ['https://claude.ai/oauth/authorize?code=1'], { env });
      await new Promise((r) => setTimeout(r, 400));
      return { ok: false, reason: 'sign-in-failed', states: [] };
    },
  });
  expect(events.filter((e) => e.t === 'open-url')).toEqual([{ t: 'open-url', url: 'https://claude.ai/oauth/authorize?code=1' }]);
  expect(events.some((e) => e.t === 'line' && e.text.includes('https://accounts.google.com/o/oauth2/auth?…'))).toBe(true);
});

test('agy sign-in events open the OAuth page once then finish without person-typed /exit', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-events-'));
  const command = join(dir, 'agy');
  const url = 'https://accounts.google.com/o/oauth2/v2/auth?state=events';
  const events: SignInEvent[] = [];
  try {
    writeFileSync(command, `#!/bin/sh
printf '> 1. Google OAuth\\n'
IFS= read -r selection
[ -z "$selection" ] || exit 2
printf '%s\\n%s\\n' '${url}' '${url}'
printf 'Signed in successfully\\n'
IFS= read -r exit_command
[ "$exit_command" = /exit ]
`, { mode: 0o700 });
    await runSignInEvents('agy', {
      env: { ...process.env }, emit: (event) => events.push(event), answer: async () => null, usable: async () => false,
      run: async (_service, deps) => {
        const status = await deps.agyBrowserSignIn!(command, deps.env!, 2000, 25);
        return status === 0
          ? { ok: true, brain: { vendor: 'agy', provider: 'auto', model: 'agy:test' }, states: [] }
          : { ok: false, reason: 'sign-in-failed', states: [] };
      },
    });
    expect(events.filter((event) => event.t === 'open-url' || event.t === 'done')).toEqual([
      { t: 'open-url', url },
      { t: 'done', ok: true, vendor: 'agy', model: 'agy:test' },
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('lines are sanitized: OAuth queries and token-like runs never pass', () => {
  expect(sanitizeLine('Visit https://auth.openai.com/oauth/authorize?code_challenge=abc&state=s')).toBe('Visit https://auth.openai.com/oauth/authorize?…');
  expect(sanitizeLine('key sk-ant-api03-abcdefghij done')).toBe('key [redacted] done');
});

test('the sign-in runs as «browser in the app» (also inside WSL: no Windows browser, no device code) and the env is restored', async () => {
  const env: NodeJS.ProcessEnv = { PATH: '/usr/bin', WSL_DISTRO_NAME: 'Ubuntu' };
  let seen: { inApp?: string; wsl?: boolean; codexCli?: string | null } = {};
  await runSignInEvents(undefined, {
    env, emit: () => {}, answer: async () => null, usable: async () => false,
    run: async (_s, d) => { seen = { inApp: env.ELANOUS_BROWSER_IN_APP, wsl: d.wsl, codexCli: d.binary ? d.binary('codex') : 'unset' }; return { ok: false, reason: 'stopped', states: [] }; },
  });
  // ChatGPT goes through Elanous's own OAuth (the codex CLI's login opens macOS LaunchServices, not the pane).
  expect(seen).toEqual({ inApp: '1', wsl: false, codexCli: null });
  // «Connect AI Subscription…» (again): a brain already set does not end the run.
  let ran = false;
  const events: SignInEvent[] = [];
  await runSignInEvents(undefined, {
    again: true, env: { PATH: '/usr/bin' }, emit: (e) => events.push(e), answer: async () => null, usable: async () => true,
    run: async () => { ran = true; return { ok: true, brain: { vendor: 'codex', provider: 'openai-codex', model: 'gpt' }, states: [] }; },
  });
  expect(ran).toBe(true);
  expect(events.at(-1)).toEqual({ t: 'done', ok: true, vendor: 'codex', model: 'gpt' });
  expect(env).toEqual({ PATH: '/usr/bin', WSL_DISTRO_NAME: 'Ubuntu' });
});

test('agy sign-in --events opens OAuth once then finishes without person-typed /exit', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-sign-in-events-'));
  const url = 'https://accounts.google.com/o/oauth2/v2/auth?state=events';
  const marker = join(dir, 'opened');
  const command = join(dir, 'agy');
  const events: SignInEvent[] = [];
  try {
    writeFileSync(command, `#!/bin/sh
printf '> 1. Google OAuth\\n'
IFS= read -r selection
[ -z "$selection" ] || exit 2
printf '%s\\n' '${url}'
while [ ! -f "$TEST_OPENED" ]; do sleep 0.02; done
printf 'Signed in successfully\\n'
IFS= read -r closing
[ "$closing" = /exit ]
`, { mode: 0o700 });
    const env = { ...process.env, TEST_OPENED: marker };
    await runSignInEvents('agy', {
      env,
      emit: (event) => {
        events.push(event);
        if (event.t === 'open-url') writeFileSync(marker, '');
      },
      run: (_vendor, deps) => runSubscriptionSignIn({ vendor: 'agy', codexModel: 'o3', refs: { claude: '', agy: 'agy-test' } }, {
        ...deps,
        policy: { ...loadSubscriptionSignInPolicy(), order: ['agy'] },
        binary: () => command,
        capture: async () => ({ status: existsSync(marker) ? 0 : 1, stdout: existsSync(marker) ? 'Limit Remaining: 100' : '' }),
        verify: async () => ({ ok: true }),
        save: () => {},
      }),
    });
    expect(events.filter((event) => event.t === 'open-url')).toEqual([{ t: 'open-url', url }]);
    expect(events.at(-1)).toEqual({ t: 'done', ok: true, vendor: 'agy', model: 'agy-test' });
    expect(events.findIndex((event) => event.t === 'open-url')).toBeLessThan(events.findIndex((event) => event.t === 'done'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
