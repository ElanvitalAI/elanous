import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { effectiveRootTuiEntry, extractRootTuiEntry } from './root-tui-entry.js';
import { simCli } from '../ux-sim/in-process-cli.js';

test('root TUI flag accepts either side of resume and other launch flags', () => {
  expect(extractRootTuiEntry(['--tui', 'next', '--resume', 'session']).args).toEqual(['--resume', 'session']);
  expect(extractRootTuiEntry(['--resume', 'session', '--tui', 'next'])).toEqual({
    args: ['--resume', 'session'], entry: 'next', explicit: true,
  });
  expect(extractRootTuiEntry(['--name', 'desk', '--tui=classic'])).toEqual({
    args: ['--name', 'desk'], entry: 'classic', explicit: true,
  });
});

test('root launch defaults to next; classic stays explicit', () => {
  expect(extractRootTuiEntry([])).toEqual({ args: [], entry: 'next', explicit: false });
  expect(extractRootTuiEntry(['--'])).toEqual({ args: ['--'], entry: 'next', explicit: false });
  expect(extractRootTuiEntry(['--tui', 'next'])).toEqual({ args: [], entry: 'next', explicit: true });
  expect(extractRootTuiEntry(['--tui=next'])).toEqual({ args: [], entry: 'next', explicit: true });
  expect(extractRootTuiEntry(['--tui', 'classic'])).toEqual({ args: [], entry: 'classic', explicit: true });
  expect(extractRootTuiEntry(['--resume', 'session'])).toEqual({
    args: ['--resume', 'session'], entry: 'next', explicit: false,
  });
  expect(extractRootTuiEntry(['--legacy'])).toEqual({ args: [], entry: 'classic', explicit: true });
  expect(extractRootTuiEntry(['--resume', 'session', '--legacy'])).toEqual({
    args: ['--resume', 'session'], entry: 'classic', explicit: true,
  });
});

test('subcommand TUI option remains with its subcommand', () => {
  expect(extractRootTuiEntry(['nexus', 'run', '--tui'])).toEqual({
    args: ['nexus', 'run', '--tui'], entry: 'classic', explicit: false,
  });
  expect(extractRootTuiEntry(['--', '--tui', 'next'])).toEqual({
    args: ['--', '--tui', 'next'], entry: 'classic', explicit: false,
  });
  expect(extractRootTuiEntry(['--tui', 'wrong']).error).toContain('expects classic or next');
});

test('bare root -r does not consume a following subcommand', () => {
  expect(extractRootTuiEntry(['-r', 'nexus', '--tui', 'classic'])).toEqual({
    args: ['-r', 'nexus', '--tui', 'classic'], entry: 'classic', explicit: false,
  });
  expect(extractRootTuiEntry(['-r', '--tui', 'next'])).toEqual({
    args: ['-r'], entry: 'next', explicit: true,
  });
});

test('configured remote cannot silently select classic', () => {
  expect(effectiveRootTuiEntry(extractRootTuiEntry([]), true)).toBe('next');
  expect(effectiveRootTuiEntry(extractRootTuiEntry([]), false)).toBe('next');
  expect(effectiveRootTuiEntry(extractRootTuiEntry(['--tui', 'next']), false)).toBe('next');
  expect(effectiveRootTuiEntry(extractRootTuiEntry(['--tui', 'next']), true)).toBe('next');
  expect(effectiveRootTuiEntry(extractRootTuiEntry(['--legacy']), true)).toBe('classic');
});

test('isolated remote root explains the unavailable TUI and alternatives before a non-TTY launch', async () => {
  const root = mkdtempSync(resolve(tmpdir(), 'elanous-remote-classic-notice-'));
  try {
    const result = await simCli([], {
      mode: 'spawn', stateRoot: root, allowPaths: [[]],
      env: {
        ELANOUS_REMOTE: 'ws://127.0.0.1:9/v1/acp',
        ELANOUS_NO_AUTH: '1',
        ELANOUS_SKIP_LOGIN_ENV: '1',
      },
    });
    const notice = 'Remote attach moved to Elanous Side: open a remote tab with els (the classic TUI is retired).';
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(notice);
    expect(result.stderr.split(notice)).toHaveLength(2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('conflicting root TUI selectors are rejected in either order', () => {
  expect(extractRootTuiEntry(['--legacy', '--tui', 'next']).error).toContain('choose only one');
  expect(extractRootTuiEntry(['--tui', 'next', '--legacy']).error).toContain('choose only one');
});
