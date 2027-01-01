import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams, type SpawnOptions } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PassThrough } from 'node:stream';
import { Command } from 'commander';
import { DaemonClient } from '../../../../apps/pwa/src/lib/daemon-client.js';
import { loadDaemonConfig } from '../../../../apps/pwa/src/lib/daemon-config.js';
import { SessionsStoreApi } from '../../../../apps/pwa/src/lib/sessions-store-api.js';
import { FirstRunSetup, firstRunPolicy } from '../../../../apps/desktop/src/first-run-setup.js';
import {
  createNativeHost, createWindowsFallbackHost, nativeFallbackPolicy, nativePaths, type Spawn, type WslHost,
} from '../../../../apps/desktop/src/first-run-win-native.js';
import { CodexAppServerAgent } from '../../../acp/codex-app-server-agent.js';
import { spawnCodexAppServer } from '../../../acp/codex-app-server-client.js';
import { registerAiConnectCommand } from '../../../cli/ai-connect-cli.js';
import { buildOnboardingReport, formatOnboardingReport } from '../../../cli/doctor-onboarding.js';
import { runNexus, type RunNexusHandle } from '../../../nexus/index.js';
import { globalAcpAgentManager } from '../../../acp/agent-manager.js';
import { setTestStateRoot } from '../../../nexus/paths.js';
import { checkSetupStatus, setupBootMode } from '../../../nexus/setup-status.js';
import { setElanousConfigDir } from '../../../elanous-config-dir.js';
import { userConfigPath } from '../../../user-config.js';
import { TEST_USER_HOME_ENV, TEST_USER_HOME_PID_ENV } from '../../../instance/resolve.js';
import { CODEX_API_BASE_URL } from '../../../oauth/codex.js';
import { assertAuthStoreIsSafeUnderTest, setOperatingAuthStorePathsForTest } from '../../../oauth/store.js';
import { prodInstanceRoot } from '../../../instance/resolve.js';
import { CODEX_DEFAULT_MODEL, codexOAuthAvailable } from '../../../llm.js';
import { SUBSCRIPTION_BRAIN_REF } from '../../../llm/acp-llm/backends.js';
import { runSignInEvents, stdinAnswers } from '../../../onboarding/subscription-sign-in-events.js';
import { runSubscriptionSignIn } from '../../../onboarding/subscription-sign-in.js';
import { LIMITED_MODE_ENV } from '../../../ui/windows-limited-mode.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

function processPipes() {
  return Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    exitCode: null as number | null, kill: () => true, unref: () => undefined,
  });
}

const BROWSER_URL = 'https://auth.openai.com/codex/device';
const REPLY = 'Hello from Codex.';
const WINDOWS = 'C:\\Windows';

async function chatHello(baseUrl: string) {
  const client = new DaemonClient({ ...loadDaemonConfig(), baseUrl: new URL(baseUrl).origin });
  const chat = client.connectAcp();
  try {
    const sessionId = await chat.ready;
    assert.ok(sessionId, 'desktop ACP created a chat session');
    const completion = await chat.send('session/prompt', {
      sessionId, prompt: [{ type: 'text', text: 'hello' }],
    });
    assert.deepEqual(completion, { stopReason: 'end_turn', _meta: { elanousAnswer: 'Hello from Codex.' } });
    const transcript = await new SessionsStoreApi(client).transcript(sessionId);
    assert.equal(transcript.meta.id, sessionId);
    const user = transcript.messages.find((message) => message.role === 'user');
    assert.equal(user?.content, 'hello');
    const card = transcript.messages.at(-1);
    assert.ok(card, 'daemon stored the completed assistant message');
    assert.equal(card.role, 'assistant');
    assert.equal(card.content, REPLY);
    return card;
  } finally {
    chat.close();
  }
}

// The desktop chat uses the signed-in Codex Responses provider. Keep the
// app-server child receipt for sign-in and stub only the model HTTP boundary.
function stubCodexResponses(baseUrl: string) {
  const originalFetch = globalThis.fetch;
  const daemonOrigin = new URL(baseUrl).origin;
  let codexUserAgent: string | null = null;
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.origin === daemonOrigin) return originalFetch(input, init);
    assert.equal(url.href, `${CODEX_API_BASE_URL}/responses`, 'unexpected upstream request');
    assert.equal(request.method, 'POST');
    // The Responses provider runs `codex --version`. This version comes from
    // the child fixture's stdout and distinguishes it from the built-in fallback.
    codexUserAgent = request.headers.get('user-agent');
    assert.match(codexUserAgent ?? '', /^codex_cli_rs\/9999\.0\.0 /);
    const body = await request.json() as { input: Array<{ role?: string; content?: Array<{ text?: string }> }> };
    assert.ok(body.input.some((item) => item.role === 'user' && item.content?.some((part) => part.text === 'hello')));
    const events = [
      { type: 'response.output_text.delta', delta: REPLY },
      { type: 'response.completed', response: { status: 'completed' } },
    ];
    return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
      headers: { 'content-type': 'text/event-stream' },
    });
  }, { preconnect: originalFetch.preconnect });
  return {
    userAgent: () => codexUserAgent,
    restore: () => { globalThis.fetch = originalFetch; },
  };
}

async function runNativeBrain(root: string, edges: boolean) {
  const local = join(root, 'Local');
  const nativePolicy = { ...nativeFallbackPolicy(), runtimeFile: 'state\\nexus\\runtime.json' };
  const paths = nativePaths(local, root, nativePolicy);
  const bin = join(root, 'npm bin');
  const wrapper = join(bin, 'codex.cmd');
  const script = join(bin, 'codex.mjs');
  const executable = process.platform === 'win32' ? wrapper : join(bin, 'codex');
  const receipt = join(bin, 'stdio.jsonl');
  const codexHome = join(root, '.codex');
  const login = join(codexHome, 'auth.json');
  const browserActions: Array<(approved: boolean) => void> = [];
  let daemonEnv: Record<string, string> | undefined;
  let daemon: RunNexusHandle | undefined;
  let starting: Promise<void> | undefined;
  let starts = 0;

  mkdirSync(bin);
  mkdirSync(codexHome);
  mkdirSync(dirname(paths.shim), { recursive: true });
  mkdirSync(paths.stateDir, { recursive: true });
  mkdirSync(dirname(paths.runtime), { recursive: true });
  writeFileSync(paths.shim, '@echo off\r\nrem elanous-wrapper\r\n"C:\\Elanous\\bun.exe" "%~dp0..\\current\\bin\\elanous.mjs" %*\r\n');
  writeFileSync(join(paths.stateDir, 'mode.json'), '{"mode":"native","codes":["virtualization"]}');
  const installCodex = () => {
    copyFileSync(new URL('./fixtures/win-native-brain/codex.mjs', import.meta.url), script);
    if (process.platform !== 'win32') {
      chmodSync(script, 0o755);
      copyFileSync(script, executable);
      chmodSync(executable, 0o755);
    }
    writeFileSync(wrapper, `@echo off\r\nset "SIM_CODEX_WRAPPER=%~f0"\r\n"${process.execPath}" "%~dp0codex.mjs" %*\r\n`);
  };
  if (!edges) installCodex();

  const env = {
    ...process.env,
    HOME: root,
    USERPROFILE: root,
    LOCALAPPDATA: local,
    PATH: [bin, dirname(process.execPath)].join(delimiter),
    SystemRoot: process.platform === 'win32' ? process.env.SystemRoot ?? WINDOWS : WINDOWS,
    CODEX_HOME: codexHome,
  } satisfies NodeJS.ProcessEnv;
  const createCodexAgent = (cwd: string, childEnv: Record<string, string>) => new CodexAppServerAgent({
    backendId: 'codex-app-server', cwd, env: childEnv, codexBinary: 'codex',
    _spawnFactory: (opts) => spawnCodexAppServer({
      ...opts, platform: 'win32', env: { ...opts.env, PATH: bin },
      ...(process.platform !== 'win32' ? {
        // Emulate cmd.exe invocation on the test host, with real child pipes.
        spawnImpl: ((command: string, args: readonly string[], options: SpawnOptions & { env: NodeJS.ProcessEnv }) => {
          assert.equal(command, 'C:\\Windows\\System32\\cmd.exe');
          assert.deepEqual(args, ['/d', '/v:off', '/s', '/c',
            `""${realpathSync(wrapper)}" "app-server" "-c" "features.code_mode_host=false""`]);
          return spawn(script, ['app-server', '-c', 'features.code_mode_host=false'], {
            ...options, env: { ...options.env, PATH: [bin, dirname(process.execPath)].join(delimiter) },
          });
        }) as unknown as typeof spawn,
      } : {}),
    }),
  });
  const report = () => buildOnboardingReport({
    platform: 'win32', home: root, env, exists: () => false,
    run: (command, args) => {
      if (command === 'where' && args[0] === 'codex' && existsSync(wrapper)) return { code: 0, stdout: wrapper };
      return { code: 1, stdout: '' };
    },
  });
  const spawnImpl = ((_command: string, argv: readonly string[], options: SpawnOptions) => {
    const child = processPipes();
    const finish = (code: number) => {
      child.exitCode = code;
      child.stdout.end();
      child.stderr.end();
      child.emit('close', code);
    };
    const args = argv.slice(1);
    if (args.join(' ') === 'nexus run') {
      daemonEnv = options.env as Record<string, string>;
      starts += 1;
      const check = checkSetupStatus({ pwaBuilt: true });
      const boot = setupBootMode(check);
      assert.equal(boot.mode, starts === 1 ? 'setup' : 'normal', JSON.stringify(check.required));
      process.env.ELANOUS_NEXUS_SETUP_MODE = boot.mode === 'setup' ? '1' : '0';
      process.env[LIMITED_MODE_ENV] = daemonEnv[LIMITED_MODE_ENV];
      starting = runNexus({
        detachForTesting: true, skipHttpServer: false, skipRuntimeApi: boot.mode === 'setup',
        toolCwd: root, noAuth: true, skipSupervisor: true, skipEnvMigration: true,
        skipPushcutChannel: true, skipPwaChannel: true, skipTelegramChannel: true, skipDiscordChannel: true,
        skipTerminalChannel: true, skipIntentPrediction: true,
        cleanGhostTailscaleServeFn: async () => undefined,
        pwaRegistrationDeps: { register() {}, unregister() {}, resolveLauncher: () => ({ kind: 'unknown' }) },
      }).then((handle) => { assert.ok(handle?.httpServer); daemon = handle; });
    } else if (args.join(' ') === 'nexus stop') {
      void Promise.resolve(daemon!.release()).then(() => { daemon = undefined; finish(0); }, (error) => child.emit('error', error));
    } else if (args.join(' ') === 'ai --json') {
      const program = new Command().exitOverride();
      registerAiConnectCommand(program, {
        out: (line) => { child.stdout.write(line + '\n'); },
        detect: () => ({
          platform: 'win32', env, home: root, exists: existsSync, vaultIds: async () => [], totalMemoryGb: () => 16,
          loginState: async (p) => {
            return p.id === 'codex' && codexOAuthAvailable() ? 'signed-in' : 'not-installed';
          },
          toolsHere: async () => report().tools,
        }),
      });
      void program.parseAsync(['node', 'eln', ...args]).then(() => finish(0), (error) => child.emit('error', error));
    } else {
      assert.deepEqual(args, ['onboarding', 'sign-in', '--events', 'chatgpt']);
      void runSignInEvents(args.at(-1), {
        env: { ...env },
        answer: stdinAnswers(child.stdin),
        emit: (event) => { child.stdout.write(JSON.stringify(event) + '\n'); },
        run: (_service, deps) => runSubscriptionSignIn(
          { vendor: 'codex', codexModel: CODEX_DEFAULT_MODEL, refs: SUBSCRIPTION_BRAIN_REF },
          {
            ...deps, platform: 'win32', binary: () => null, keyPresent: async () => false, grokSignedIn: () => false,
            codexSignedIn: codexOAuthAvailable,
            // Sign-in normally probes the HTTP provider. Verify the OAuth
            // fixture through the real win32 app-server launch seam.
            verify: async () => {
              const agent = createCodexAgent(root, env);
              try {
                if (!codexOAuthAvailable()) return { ok: false };
                const session = await agent.newSession();
                const result = await agent.prompt(session, [{ type: 'text', text: 'verify sign-in' }], () => {});
                return { ok: result.stopReason === 'end_turn' };
              } finally {
                await agent.stop();
              }
            },
            codexSignIn: async (print) => {
              const result = new Promise<boolean>((resolve) => { browserActions.push(resolve); });
              print(`1) Open in any browser: ${BROWSER_URL}`);
              if (!(await result)) return false;
              writeFileSync(login, JSON.stringify({
                auth_mode: 'chatgpt', last_refresh: new Date().toISOString(),
                tokens: { access_token: `fixture.${Buffer.from(JSON.stringify({ exp: Date.UTC(2100, 0, 1) / 1000 })).toString('base64url')}.fixture`, refresh_token: 'simulation-refresh' },
              }));
              return true;
            },
          },
        ),
      }).then((result) => finish(result?.ok ? 0 : 1), (error) => child.emit('error', error));
    }
    return child as unknown as ChildProcessWithoutNullStreams;
  }) as Spawn;
  const policy = firstRunPolicy();
  const native = createNativeHost({
    policy, native: nativePolicy, localAppData: local, home: root, env, spawnImpl, isAlive: (pid) => daemon !== undefined && pid === process.pid,
    sleep: async () => { await starting; },
  });
  const host = createWindowsFallbackHost({ native, wsl: {} as WslHost, readCheck: () => null });
  let browserOpened = Promise.withResolvers<string>();
  const opened: string[] = [];
  const setup = new FirstRunSetup({
    policy, platform: 'win32', uid: 0, aiList: true,
    detect: host.detect, resolveBin: host.resolveBin, runCli: host.runCli, runDaemonHost: host.runDaemonHost,
    health: host.health, runKit: host.runKit,
    spawnSignIn: (bin, args, onLine) => host.spawnSignIn(bin, args, onLine, policy.signIn.timeoutMs),
    openInPane: (url) => browserOpened.resolve(url),
    openApp: (url) => opened.push(url),
    isRegistered: () => true,
    readConsent: () => ({ keys: 'no' }), writeConsent: () => {},
    sleep: async () => {},
    httpGet: async () => { throw new Error('Unexpected installer download'); },
    saveInstaller: () => { throw new Error('Unexpected installer save'); },
    run: async () => { throw new Error('Unexpected host command'); },
  });
  const listReady = Promise.withResolvers<void>();
  setup.onChange((view) => { if (view.aiList) listReady.resolve(); });
  Object.assign(process.env, env, {
    NODE_ENV: 'test', TMPDIR: root, [TEST_USER_HOME_ENV]: root, [TEST_USER_HOME_PID_ENV]: String(process.pid), ELANOUS_SIM_UNIVERSE: '1', ELANOUS_LLM_MODE: 'real',
  });
  setElanousConfigDir(join(root, 'state'));
  setTestStateRoot(null);
  // The OS account belongs to the sandbox, not the simulated Windows user.
  // Model its operating store inside the universe and keep the guard active.
  const operatingStore = join(prodInstanceRoot(join(root, 'operating-home')), 'auth.json');
  setOperatingAuthStorePathsForTest([operatingStore]);
  assert.throws(() => assertAuthStoreIsSafeUnderTest(operatingStore), /operating auth store/);
  const running = setup.start();
  try {
    await Promise.race([listReady.promise, running.then(() => { throw new Error(setup.logText().join('\n')); })]);
    assert.equal(host.mode(), 'native');
    assert.equal(daemonEnv?.[LIMITED_MODE_ENV], 'virtualization');
    assert.equal(setup.snapshot().state, 'needs-brain');
    assert.notEqual(
      existsSync(userConfigPath()) && JSON.parse(readFileSync(userConfigPath(), 'utf8')).llm?.provider,
      'openai-codex',
      'Codex must not be configured before first-run sign-in',
    );
    assert.equal(setup.snapshot().aiList?.found, 0);
    if (edges) {
      const onboarding = report();
      const rows = onboarding.tools;
      const guide = formatOnboardingReport(onboarding).join('\n');
      const codex = rows.find((row) => row.tool === 'codex-cli');
      assert.equal(codex?.installed, false);
      assert.match(codex?.fix ?? codex?.human ?? '', /codex/i);
      assert.equal(rows.find((row) => row.tool === 'claude-code')?.installed, false);
      assert.equal(rows.find((row) => row.tool === 'antigravity-cli')?.installed, false);
      assert.match(guide, /Claude Code: not installed/i);
      assert.match(guide, /Antigravity CLI \(agy\): not installed/i);

      const list = setup.snapshot().aiList;
      assert.equal(list?.continueTo, 'no-ai');
      const missing = list?.rows.find((row) => row.id === 'codex');
      assert.deepEqual(missing?.actions, ['key']);
      assert.deepEqual(list?.rows.find((row) => row.id === 'chatgpt-elanous')?.actions, ['sign-in']);
      assert.equal(missing?.installUrl, undefined);
      assert.equal(missing?.connected, false);
      assert.equal(existsSync(wrapper), false);
      const cancelled = setup.answerAiSignIn('chatgpt-elanous');
      assert.equal(setup.snapshot().aiList?.busy, 'chatgpt-elanous');
      assert.equal(await Promise.race([browserOpened.promise, cancelled.then(() => null)]), BROWSER_URL);
      browserActions.shift()!(false);
      await cancelled;
      assert.equal(existsSync(login), false);
      assert.equal(setup.snapshot().state, 'needs-brain');
      assert.equal(setup.snapshot().aiList?.found, 0);
      assert.equal(setup.snapshot().aiList?.busy, undefined);
      // The app-server fixture is needed for the subsequent verification/turn, not OAuth.
      installCodex();
      await setup.retry('brain');
      assert.deepEqual(setup.snapshot().aiList?.rows.find((row) => row.id === 'codex')?.actions, ['key']);
      assert.deepEqual(setup.snapshot().aiList?.rows.find((row) => row.id === 'chatgpt-elanous')?.actions, ['sign-in']);
    }
    browserOpened = Promise.withResolvers<string>();
    const signIn = setup.answerAiSignIn('chatgpt-elanous');
    assert.equal(await Promise.race([browserOpened.promise, signIn.then(() => null)]), BROWSER_URL);
    browserActions.shift()!(true);
    await signIn;
    assert.equal(setup.snapshot().aiList?.rows.find((row) => row.id === 'codex-cli')?.connected, true);
    assert.equal(setup.snapshot().aiList?.rows.find((row) => row.id === 'codex')?.connected, false);
    const savedConfig = JSON.parse(readFileSync(userConfigPath(), 'utf8'));
    assert.equal(savedConfig.onboarding?.completed, true);
    assert.equal(savedConfig.llm?.provider, 'openai-codex');
    assert.equal(savedConfig.llm?.model, CODEX_DEFAULT_MODEL);
    setup.answerAiContinue();
    await running;
    assert.equal(opened.length, 1);
    assert.equal(starts, 2);
    assert.equal((await host.detect()).state, 'healthy');
    if (edges) {
      return { name: 'desktop.native-brain.retry', data: { cancelled: true, connected: true, missing: ['codex-cli', 'claude-code', 'antigravity-cli'] } };
    }
    assert.ok(daemonEnv);
    const trace = readFileSync(receipt, 'utf8');
    const [init, turn, ...extra] = trace.trim().split('\n').map((line) => JSON.parse(line));
    assert.deepEqual(extra, []);
    assert.ok(init.pid > 0 && init.pid !== process.pid, 'the Codex fixture ran in a child process');
    assert.deepEqual(init, {
      pid: init.pid,
      method: 'initialize',
      executable: realpathSync(process.platform === 'win32' ? wrapper : script),
      argv: ['app-server', '-c', 'features.code_mode_host=false'],
    });
    assert.deepEqual(turn, { pid: init.pid, method: 'turn/start', text: 'verify sign-in' });
    const responses = stubCodexResponses(opened[0]!);
    try {
      const card = await chatHello(opened[0]!);
      const codexUserAgent = responses.userAgent();
      assert.ok(codexUserAgent, 'daemon chat sent a Codex Responses request');
      return {
        name: 'desktop.native-brain.answer',
        data: { card, wrapper: 'codex.cmd', executable: init.executable, argv: init.argv, transport: 'stdio', codexUserAgent },
      };
    } finally {
      responses.restore();
    }
  } finally {
    for (const settle of browserActions) settle(false);
    setup.dispose();
    try {
      await running;
    } finally {
      try { await globalAcpAgentManager().dispose(); }
      finally {
        try { await daemon?.release(); }
        finally { setOperatingAuthStorePathsForTest(undefined); }
      }
    }
  }
}

async function runScene(ctx: SimWorldScenarioContext, edges: boolean): Promise<SimWorldScenarioOutcome> {
  // Preferred Codex resolution is cached for the daemon lifetime. Each seed
  // gets a fresh process so it can resolve its own fixture from PATH.
  const receipt = join(ctx.universeRoot, 'native-brain-result.json');
  const errorReceipt = join(ctx.universeRoot, 'native-brain-error.txt');
  rmSync(errorReceipt, { force: true });
  const worker = Bun.spawn([process.execPath, fileURLToPath(import.meta.url), ctx.universeRoot, edges ? 'edges' : 'chat'], {
    cwd: ctx.universeRoot,
    env: {
      NODE_ENV: 'test', HOME: ctx.universeRoot, USERPROFILE: ctx.universeRoot, TMPDIR: ctx.universeRoot,
      SystemRoot: process.env.SystemRoot,
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    worker.exited, new Response(worker.stdout).text(), new Response(worker.stderr).text(),
  ]);
  if (exitCode !== 0) {
    const detail = existsSync(errorReceipt) ? readFileSync(errorReceipt, 'utf8') : stderr || stdout || 'no worker output';
    assert.fail(`Native brain worker exited ${exitCode}: ${detail.replace(/\s*\n\s*/g, ' ')}\n${stderr}${stdout}`);
  }
  const { name, data } = JSON.parse(readFileSync(receipt, 'utf8')) as Awaited<ReturnType<typeof runNativeBrain>>;
  ctx.recorder.event(name, data);
  return { ok: true };
}

if (import.meta.main) {
  const [, , root, mode] = process.argv;
  assert.ok(root && (mode === 'edges' || mode === 'chat'));
  try {
    const result = await runNativeBrain(root, mode === 'edges');
    writeFileSync(join(root, 'native-brain-result.json'), JSON.stringify(result));
    process.exit(0);
  } catch (error) {
    writeFileSync(join(root, 'native-brain-error.txt'), error instanceof Error ? error.stack ?? error.message : String(error));
    throw error;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'WIN-NATIVE-BRAIN-SCENE', title: 'Windows setup mode to Codex login and first chat response', run: (ctx) => runScene(ctx, false) },
  { id: 'WIN-NATIVE-BRAIN-SCENE-EDGES', title: 'Windows missing tools and cancelled Codex login with retry', run: (ctx) => runScene(ctx, true) },
];
