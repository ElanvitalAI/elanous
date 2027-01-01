import { describe, expect, test } from 'bun:test';
import { paneStateFromScreen } from '../maturity/desktop-overview.js';
import { formatPaneStatus, paneStatus } from './pane-status.js';

// ELS-PANE-STATUS literals: screens as the els server's PTY renders them (eln working row · prompt · exited · no PTY).
const now = 1_000_000;

describe('els status <pane> — from the PTY the server owns', () => {
  test('eln running a tool: working · tool name and row time · input empty · last output 3s ago', () => {
    const screen = [
      'I will run the tests now.',
      '⠹ Running Bash(bun test src/els) (1m 05s • esc to interrupt)',
      '────────────────',
      '❯ ',
      'Turn running · Model openai-codex/gpt-5 · Queue 0',
    ].join('\n');
    const status = paneStatus({ pane: 'p-1', alive: true, exited: false, screen, lastOutputAt: now - 3_000, now });
    expect(status).toEqual({
      pane: 'p-1', state: 'working', reason: 'screen: ⠹ Running Bash(bun test src/els) (1m 05s • esc to interrupt)',
      inputEmpty: true, lastOutputAgoSec: 3, tool: { name: 'Bash', elapsed: '1m 05s' },
    });
    expect(formatPaneStatus(status)).toBe('p-1 working · Bash 1m 05s · input empty · last output 3s ago');
  });

  test('idle with a half-typed line: idle · input has text · no tool', () => {
    const screen = ['✻ Worked for 12s', '────────────────', '❯ fix the flaky test', 'idle · Model openai-codex/gpt-5'].join('\n');
    const status = paneStatus({ pane: 'p-2', alive: true, exited: false, screen, lastOutputAt: now - 90_000, now });
    expect(status).toMatchObject({ state: 'idle', inputEmpty: false, inputText: 'fix the flaky test', tool: null, lastOutputAgoSec: 90 });
    expect(formatPaneStatus(status)).toBe('p-2 idle · input has text · last output 90s ago');
  });

  test('a long prompt is marked truncated so a matching suffix cannot be submitted as an exact line', () => {
    const line = 'human draft '.repeat(60) + 'Check unread seat mail and act on it.';
    const status = paneStatus({ pane: 'p-long', alive: true, exited: false, screen: `❯ ${line}`, lastOutputAt: now, now });
    expect(status.inputEmpty).toBe(false);
    expect(status.inputText?.length).toBe(512);
    expect(status.inputTextTruncated).toBe(true);
  });

  test('a multi-line draft whose first row is on the prompt line is marked truncated; footer rows under the rule are not input', () => {
    const rule = '─'.repeat(20);
    const multi = paneStatus({ pane: 'p-multi', alive: true, exited: false, now, lastOutputAt: now,
      screen: [rule, '❯ Check unread seat mail and act on it.', '  and this human line', rule, '  ? for shortcuts'].join('\n') });
    expect(multi).toMatchObject({ state: 'idle', inputText: 'Check unread seat mail and act on it.', inputTextTruncated: true });
    const single = paneStatus({ pane: 'p-single', alive: true, exited: false, now, lastOutputAt: now,
      screen: [rule, '❯ Check unread seat mail and act on it.', rule, '  ? for shortcuts'].join('\n') });
    expect(single.inputText).toBe('Check unread seat mail and act on it.');
    expect(single.inputTextTruncated).toBeUndefined();
  });

  test('what it cannot tell is unknown with a reason — never a guess', () => {
    expect(paneStatus({ pane: 'p-3', alive: true, exited: false, screen: 'make: *** [all] Error 2', lastOutputAt: undefined, now }))
      .toMatchObject({ state: 'unknown', reason: 'no working row and no prompt recognised on screen', inputEmpty: 'unknown', lastOutputAgoSec: null });
    expect(paneStatus({ pane: 'p-4', alive: false, exited: false, screen: undefined, lastOutputAt: undefined, now }))
      .toMatchObject({ state: 'unknown', reason: 'no live PTY (restored after restart: cwd only)' });
    expect(paneStatus({ pane: 'p-5', alive: true, exited: false, screen: undefined, lastOutputAt: now, now }))
      .toMatchObject({ state: 'unknown', reason: 'the screen could not be rendered' });
    expect(paneStatus({ pane: 'p-6', alive: false, exited: true, screen: undefined, lastOutputAt: now - 5_000, now }))
      .toMatchObject({ state: 'exited', lastOutputAgoSec: 5 });
  });
});

// DESKTOP-STATUS-VOCAB (대표 12-06 12:5x screenshot) — the first-run screens that waited unseen in the desktop's cells.
describe('first-run screens wait for the person', () => {
  test('Claude Code folder trust / security menu → blocked · approval (never typed into)', () => {
    const screen = [
      'this folder first.',
      "Claude Code'll be able to read, edit, and execute files here.",
      'This is your home folder, so Yes lasts for this session only.',
      'Security guide',
      '',
      '❯ No, exit',
      '',
      'Enter to confirm · Esc to cancel',
    ].join('\n');
    expect(paneStatus({ pane: 'c', alive: true, exited: false, screen, lastOutputAt: now - 20_000, now, kind: 'claude' }))
      .toMatchObject({ state: 'blocked', waitsFor: 'approval' });
  });

  test('Elanous first-run «Choose setup … Choice [2]:» → blocked · question', () => {
    const screen = [
      '[elanous] Elanous is also running in the background — open the web app with `elanous nexus pwa show`',
      'Choose setup: 1) Terminal  2) Web (browser) (recommended)',
      'Choice [2]: ',
    ].join('\n');
    expect(paneStatus({ pane: 'e', alive: true, exited: false, screen, lastOutputAt: now - 20_000, now }))
      .toMatchObject({ state: 'blocked', waitsFor: 'question' });
  });

  test('the setup answered (Enter took the default) and back at the shell → not waiting any more', () => {
    const screen = [
      'Choose setup: 1) Terminal  2) Web (browser) (recommended)',
      'Choice [2]: ',
      '[elanous] Web app ready — http://127.0.0.1:7777',
      '~ ❯ ',
    ].join('\n');
    expect(paneStatus({ pane: 'e2', alive: true, exited: false, screen, lastOutputAt: now - 20_000, now }).state).not.toBe('blocked');
  });

  test('the Claude trust menu answered and the session started → not waiting any more', () => {
    // The menu scrolled up past the bottom rows the approval words are read in: the welcome box, the tips, the prompt.
    const screen = ['Security guide', '❯ Yes, proceed', 'Enter to confirm · Esc to cancel', '', '╭──────────────────────────╮', '│ ✻ Welcome to Claude Code │',
      '│   cwd: /Users/me/demo    │', '╰──────────────────────────╯', ' Tips for getting started:', ' 1. Ask Claude to create a new app', ' 2. Use Claude to help with file analysis',
      '╭──────────────────────────╮', '│ >                        │', '╰──────────────────────────╯', '  ? for shortcuts'].join('\n');
    expect(paneStatus({ pane: 'c2', alive: true, exited: false, screen, lastOutputAt: now - 20_000, now, kind: 'claude' }).state).not.toBe('blocked');
  });

  test('the trust menu answered with a short output after it (the footer is no longer the last line) → not waiting', () => {
    const screen = ['Security guide', '❯ Yes, proceed', 'Enter to confirm · Esc to cancel', 'Trusted. Starting…', '> '].join('\n');
    expect(paneStatus({ pane: 'c3', alive: true, exited: false, screen, lastOutputAt: now - 20_000, now, kind: 'claude' }).state).not.toBe('blocked');
  });

  test('a shell line that merely mentions a choice is not a block', () => {
    const screen = ['$ echo "Choice [2]: later"', 'Choice [2]: later', '$ '].join('\n');
    expect(paneStatus({ pane: 's', alive: true, exited: false, screen, lastOutputAt: now - 20_000, now }).state).not.toBe('blocked');
  });
});

test('shell echoes cannot raise a block, and a program can ask without an agent prompt', () => {
  const read = (screen: string) => paneStatus({ pane: 'shell', alive: true, exited: false, screen, lastOutputAt: now - 90_000, now });
  for (const prompt of ['$ ', 'user@host project % ', '~/project ❯ ']) {
    const echo = prompt + 'printf "%s" "Do you want to proceed?"';
    expect([read(echo + '\n' + prompt), read(echo + '\nWhich destination?\n')]).toMatchObject([
      { state: 'idle' },
      { state: 'blocked', waitsFor: 'question', reason: 'screen: Which destination?' },
    ]);
  }
});

test('Codex asking about its own update is a question of its own: nobody types into it, and it is no approval', () => {
  const read = (rows: string[]) => paneStatus({ pane: 'c', alive: true, exited: false, screen: rows.join('\n'), lastOutputAt: now - 90_000, now, kind: 'codex' });
  const menu = ['  Update available · 0.173.0 → 0.180.0', '  Release notes: https://github.com/openai/codex/releases/latest', '', '› 1. Update now (runs `brew upgrade --cask codex`)', '  2. Skip', '  3. Skip until next version', '', '  enter continue · esc skip'];
  // «approval» keeps every machine from typing; `asksUpdate` is the word for the person.
  expect(read(menu)).toMatchObject({ state: 'blocked', waitsFor: 'approval', asksUpdate: true });
  expect(paneStateFromScreen(read(menu), false).state).toBe('asks-update');
  // The same words in a talk, and a real approval, stay what they are.
  const run = ['  Would you like to run the following command?', '', '› 1. Yes', '  2. No', '', '  enter to confirm · esc to cancel'];
  expect(paneStateFromScreen(read(run), false).state).toBe('needs-approval');
  expect(read(['Update available is what the file says.', ...run]).asksUpdate).toBeUndefined();
  expect(read(['  Update available · 0.173.0 → 0.180.0', '', '› Ask Codex to do anything']).asksUpdate).toBeUndefined();
});
