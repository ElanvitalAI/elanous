import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../ux-sim/in-process-cli.js';
import {
  decideShellFirstRunGate,
  isSeatPaneEnv,
  resolveLaunchProvider,
  shellUnconfiguredOneLine,
} from './shell-first-run-gate.js';

function cleanEnv(home: string, extra: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    HOME: home,
    CODEX_HOME: join(home, '.codex'),
    CLAUDE_CONFIG_DIR: join(home, '.claude'),
    XDG_CONFIG_HOME: '',
    ELANOUS_LLM_PROVIDER: '',
    ELANOUS_LLM_MODEL: '',
    ELANOUS_PROVIDER: '',
    ELANOUS_MODEL: '',
    ELANOUS_ESCALATE_PROVIDER: '',
    LOCAL_LLM_URL: '',
    ELANOUS_ELS_PANE: '',
    ELANOUS_TRACK: '',
    ELANOUS_SEAT: '',
    LANG: 'en_US.UTF-8',
    LC_ALL: '',
    LC_MESSAGES: '',
    ...extra,
  };
}

describe('HAND-SHELL-NONINTERACTIVE · shell-first-run-gate unit rules', () => {
  test('explicit --provider or ELANOUS_PROVIDER/ELANOUS_LLM_PROVIDER skips first-run menu (menu = 0)', () => {
    expect(resolveLaunchProvider('openrouter', 'z-ai/glm-5.3', {})).toEqual({
      provider: 'openrouter',
      model: 'z-ai/glm-5.3',
    });
    expect(resolveLaunchProvider(undefined, undefined, { ELANOUS_PROVIDER: 'grok', ELANOUS_MODEL: 'grok-4.7' })).toEqual({
      provider: 'grok',
      model: 'grok-4.7',
    });
    expect(resolveLaunchProvider(undefined, undefined, { ELANOUS_LLM_PROVIDER: 'auto' })).toEqual({});

    expect(decideShellFirstRunGate({
      needsFirstRun: true,
      alreadyChats: false,
      explicitProvider: 'openrouter',
      explicitSession: false,
      env: {},
      isTTY: true,
      webFirst: true,
    })).toEqual({ action: 'skip', reason: 'explicit-provider' });
  });

  test('explicit session (--resume / --continue / --session) skips first-run menu (menu = 0)', () => {
    expect(decideShellFirstRunGate({
      needsFirstRun: true,
      alreadyChats: false,
      explicitProvider: undefined,
      explicitSession: true,
      env: {},
      isTTY: true,
      webFirst: true,
    })).toEqual({ action: 'skip', reason: 'explicit-session' });
  });

  test('seat pane (ELANOUS_ELS_PANE / ELANOUS_TRACK / ELANOUS_SEAT) without provider/session fails in 1 line', () => {
    for (const env of [
      { ELANOUS_ELS_PANE: 'p-hand-01' },
      { ELANOUS_TRACK: 'HAND-01' },
      { ELANOUS_SEAT: 'HAND-01' },
    ]) {
      expect(isSeatPaneEnv(env)).toBe(true);
      const decision = decideShellFirstRunGate({
        needsFirstRun: true,
        alreadyChats: false,
        explicitProvider: undefined,
        explicitSession: false,
        env,
        isTTY: true,
        webFirst: true,
        locale: 'en',
      });
      expect(decision.action).toBe('fail-one-line');
      if (decision.action === 'fail-one-line') {
        expect(decision.reason).toBe('seat-pane-unconfigured');
        expect(decision.exitCode).toBe(2);
        expect(decision.line.split('\n')).toHaveLength(1);
        expect(decision.line).toContain('--provider');
      }
    }
    expect(isSeatPaneEnv({})).toBe(false);
    expect(shellUnconfiguredOneLine('seat-pane-unconfigured', 'ko').split('\n')).toHaveLength(1);
    expect(shellUnconfiguredOneLine('non-tty-unconfigured', 'ko').split('\n')).toHaveLength(1);
  });

  test('non-TTY without provider/session never opens an interactive menu', () => {
    const noWeb = decideShellFirstRunGate({
      needsFirstRun: true,
      alreadyChats: false,
      explicitProvider: undefined,
      explicitSession: false,
      env: {},
      isTTY: false,
      webFirst: false,
      locale: 'en',
    });
    expect(noWeb).toEqual({
      action: 'fail-one-line',
      reason: 'non-tty-unconfigured',
      exitCode: 2,
      line: shellUnconfiguredOneLine('non-tty-unconfigured', 'en'),
    });

    const withWeb = decideShellFirstRunGate({
      needsFirstRun: true,
      alreadyChats: false,
      explicitProvider: undefined,
      explicitSession: false,
      env: {},
      isTTY: false,
      webFirst: true,
      locale: 'en',
    });
    expect(withWeb).toEqual({
      action: 'run-first-run',
      reason: 'non-tty-web-first',
      failExitCodeOnUnready: 2,
    });
  });

  test('interactive human TTY without seat pane or launch args keeps standard first-run flow', () => {
    expect(decideShellFirstRunGate({
      needsFirstRun: true,
      alreadyChats: false,
      explicitProvider: undefined,
      explicitSession: false,
      env: {},
      isTTY: true,
      webFirst: true,
    })).toEqual({ action: 'run-first-run', reason: 'interactive-first-run' });
  });
});

describe('HAND-SHELL-NONINTERACTIVE · real CLI in empty config universe (E4)', () => {
  test('done-when: explicit --provider in empty universe triggers 0 first-run menus and 0 web setup', async () => {
    const root = mkdtempSync(join(tmpdir(), 'hand-shell-noninteractive-provider-'));
    try {
      const home = join(root, 'home');
      const configDir = join(root, 'cfg');
      mkdirSync(home);
      mkdirSync(configDir);
      const result = await simCli(
        ['--provider=openrouter', '--model=z-ai/glm-5.3'],
        { mode: 'spawn', stateRoot: root, configRoot: configDir, env: cleanEnv(home), stdinText: '' },
      );
      const output = `${result.stdout}\n${result.stderr}`;
      expect(output).not.toContain('Choose setup');
      expect(output).not.toContain('First run: set up an LLM');
      expect(output).not.toContain('starting the daemon for web setup.');
      expect(output).not.toContain('pick a provider via eln setup llm');
      expect(result.exitCode).toBe(1);
      expect(result.stderr.trim().length).toBeGreaterThan(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('explicit --resume in empty universe triggers 0 first-run menus', async () => {
    const root = mkdtempSync(join(tmpdir(), 'hand-shell-noninteractive-resume-'));
    try {
      const home = join(root, 'home');
      const configDir = join(root, 'cfg');
      mkdirSync(home);
      mkdirSync(configDir);
      const result = await simCli(
        ['--resume', 'session-abc123'],
        { mode: 'spawn', allowPaths: [['session-abc123']], stateRoot: root, configRoot: configDir, env: cleanEnv(home), stdinText: '' },
      );
      const output = `${result.stdout}\n${result.stderr}`;
      expect(output).not.toContain('Choose setup');
      expect(output).not.toContain('First run: set up an LLM');
      expect(output).not.toContain('starting the daemon for web setup.');
      expect(output).not.toContain('pick a provider via eln setup llm');
      expect(result.exitCode).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('seat pane (ELANOUS_TRACK) in empty universe without provider/session fails fast in 1 line (rc=2, menu=0)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'hand-shell-noninteractive-seat-'));
    try {
      const home = join(root, 'home');
      const configDir = join(root, 'cfg');
      mkdirSync(home);
      mkdirSync(configDir);
      const result = await simCli(
        [],
        { mode: 'spawn', stateRoot: root, configRoot: configDir, env: cleanEnv(home, { ELANOUS_TRACK: 'HAND-01' }), stdinText: '' },
      );
      expect(result.exitCode).toBe(2);
      const errLines = result.stderr.trim().split('\n').filter(Boolean);
      expect(errLines).toHaveLength(1);
      expect(errLines[0]).toContain('seat pane has no configured LLM');
      expect(result.stdout).not.toContain('Choose setup');
      expect(result.stdout).not.toContain('starting the daemon for web setup.');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('non-TTY with webFirst=false in empty universe fails fast in 1 line (rc=2, menu=0)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'hand-shell-noninteractive-nontty-'));
    try {
      const home = join(root, 'home');
      const configDir = join(root, 'cfg');
      mkdirSync(home);
      mkdirSync(configDir);
      writeFileSync(join(configDir, 'config.json'), JSON.stringify({ onboarding: { completed: false, webFirst: false } }));
      const result = await simCli(
        [],
        { mode: 'spawn', stateRoot: root, configRoot: configDir, env: cleanEnv(home), stdinText: '' },
      );
      expect(result.exitCode).toBe(2);
      const errLines = result.stderr.trim().split('\n').filter(Boolean);
      expect(errLines).toHaveLength(1);
      expect(errLines[0]).toContain('non-TTY launch has no configured LLM');
      expect(result.stdout).not.toContain('Choose setup');
      expect(result.stdout).not.toContain('First run: set up an LLM');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
