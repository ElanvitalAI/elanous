import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const notice = 'classic TUI is retired — opening the Next TUI';
const remoteNotice = 'Remote attach moved to Elanous Side: open a remote tab with els (the classic TUI is retired).';
const root = resolve(import.meta.dir, '..');

function launch(args: string[], remote = false) {
  const state = mkdtempSync(join(tmpdir(), 'classic-entry-'));
  const script = `
    import { mock } from 'bun:test';
    process.argv = [process.execPath, 'elanous', '--test=' + ${JSON.stringify(state)}, ...${JSON.stringify(args)}];
    process.env.ELANOUS_CONFIG_DIR = ${JSON.stringify(state)};
    process.env.ELANOUS_STATE_DIR = ${JSON.stringify(state)};
    process.env.ELANOUS_SKIP_LOGIN_ENV = '1';
    ${remote ? "process.env.ELANOUS_REMOTE = 'ws://127.0.0.1:9/v1/acp'; process.env.ELANOUS_NO_AUTH = '1';" : "delete process.env.ELANOUS_REMOTE;"}
    Object.defineProperty(process.stdout, 'columns', { value: 80 });
    Object.defineProperty(process.stdout, 'rows', { value: 24 });
    const onboarding = await import(${JSON.stringify(join(root, 'src/onboarding.ts'))});
    mock.module(${JSON.stringify(join(root, 'src/onboarding.ts'))}, () => ({ ...onboarding, needsFirstRun: () => false }));
    const tty = await import(${JSON.stringify(join(root, 'src/terminal/tty-required.ts'))});
    mock.module(${JSON.stringify(join(root, 'src/terminal/tty-required.ts'))}, () => ({ ...tty, dashboardCanUseTty: () => true }));
    mock.module(${JSON.stringify(join(root, 'src/tui/entry.ts'))}, () => ({ showNextTui: async () => { console.log('TEST_NEXT_LAUNCHED'); } }));
    mock.module(${JSON.stringify(join(root, 'src/session/daemon-mirror.ts'))}, () => ({ activateDaemonMirrorIfReachable: async () => {} }));
    mock.module(${JSON.stringify(join(root, 'src/cli/nexus-daemon-hint.ts'))}, () => ({ isNexusDaemonLive: () => false, nexusDaemonLiveHint: () => '' }));
    mock.module(${JSON.stringify(join(root, 'src/domains/standalone-log-sink.ts'))}, () => ({ registerStandaloneLogSink: async () => {} }));
    mock.module(${JSON.stringify(join(root, 'src/capture/tui-self-report.ts'))}, () => ({ startTuiSelfReport: () => {}, takeTuiSelfRestartRequest: () => null }));
    process.exit = (code) => { throw new Error('TEST_EXIT:' + code); };
    const { runCli } = await import(${JSON.stringify(join(root, 'src/index.ts'))});
    try { await runCli(); } catch (error) { if (error.message !== 'TEST_EXIT:0') throw error; }
  `;
  try {
    const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: 'test', HOME: state, XDG_CONFIG_HOME: state, XDG_DATA_HOME: state };
    for (const key of Object.keys(env)) if (key.startsWith('ELANOUS_')) delete env[key];
    const result = Bun.spawnSync([process.execPath, '-e', script], { cwd: root, env, stdout: 'pipe', stderr: 'pipe', timeout: 30000 });
    return { code: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
  } finally { rmSync(state, { recursive: true, force: true }); }
}

for (const args of [[], ['--tui', 'next'], ['--tui', 'classic'], ['--tui=classic'], ['--legacy'], ['--tui', 'classic', '--legacy'], ['--legacy', '--tui', 'classic'], ['--tui', 'classic', '--']]) {
  test(`root ${args.join(' ') || 'default'} launches Next`, () => {
    const result = launch(args);
    expect(result.code, `stdout: ${result.stdout}\nstderr: ${result.stderr}`).toBe(0);
    expect(result.stdout).toContain('TEST_NEXT_LAUNCHED');
    expect(result.stdout.split('\n').filter((line) => line === notice)).toHaveLength(args.includes('classic') || args.includes('--tui=classic') || args.includes('--legacy') ? 1 : 0);
  }, 40000);
}

for (const args of [[], ['--tui', 'classic'], ['--legacy'], ['--tui', 'classic', '--legacy']]) {
  test(`remote ${args.join(' ') || 'default'} refuses before launching TUI`, () => {
    const result = launch(args, true);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(remoteNotice);
    expect(result.stdout).not.toContain('TEST_NEXT_LAUNCHED');
  }, 40000);
}
