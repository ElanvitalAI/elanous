import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agyBrowserSignIn } from './agy-browser-sign-in.js';
import { loadSubscriptionSignInPolicy } from './subscription-sign-in.js';

test('opens the full URL once after a split PTY write and redraw', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-browser-sign-in-'));
  const command = join(dir, 'agy');
  const url = 'https://accounts.google.com/o/oauth2/v2/auth?state=synthetic';
  const opened: string[] = [];
  try {
    writeFileSync(command, `#!/bin/sh
printf '> 1. Google'
sleep 0.02
printf ' OAuth'
read -r selection
[ -z "$selection" ] || exit 2
printf '\\r%s' '${url.slice(0, -4)}'
sleep 0.02
printf '%s\\n' '${url.slice(-4)}'
while [ ! -f "$TEST_OPENED" ]; do sleep 0.02; done
printf '\\r%s\\r%s\\rSigned in' '${url}' '${url}'
sleep 0.02
printf ' successfully'
read -r command
[ "$command" = /exit ]
`, { mode: 0o700 });
    const marker = join(dir, 'opened');
    const { ptyOutputSettleMs } = loadSubscriptionSignInPolicy().agy;
    const status = await agyBrowserSignIn(command, { ...process.env, TEST_OPENED: marker }, 2000, ptyOutputSettleMs, (value) => {
      opened.push(value);
      writeFileSync(marker, '');
    });
    expect(opened).toEqual([url]);
    expect(status).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('selects Accept when required consent defaults to No, disables optional data collection, and opens OAuth URL', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-browser-consent-'));
  const command = join(dir, 'agy');
  const url = 'https://accounts.google.com/o/oauth2/v2/auth?state=consent';
  const opened: string[] = [];
  const consents: string[] = [];
  try {
    writeFileSync(command, `#!/bin/sh
printf 'Terms of Service (required)\\nDo you accept the terms?\\n> No\\n  Accept\\n'
IFS= read -r req_choice
[ "$req_choice" = "$(printf '\\033[B')" ] || exit 3
printf 'Help improve Antigravity (optional data collection)\\n> Yes\\n  No\\n'
IFS= read -r opt_choice
[ "$opt_choice" = "$(printf '\\033[B')" ] || exit 4
printf '> 1. Google OAuth\\n'
IFS= read -r auth_choice
[ -z "$auth_choice" ] || exit 5
printf '%s\\n' '${url}'
while [ ! -f "$TEST_OPENED" ]; do sleep 0.02; done
printf 'Signed in successfully\\n'
IFS= read -r cmd
[ "$cmd" = /exit ]
`, { mode: 0o700 });
    const marker = join(dir, 'opened');
    const { ptyOutputSettleMs } = loadSubscriptionSignInPolicy().agy;
    const status = await agyBrowserSignIn(
      command,
      { ...process.env, TEST_OPENED: marker },
      2000,
      ptyOutputSettleMs,
      (value) => {
        opened.push(value);
        writeFileSync(marker, '');
      },
      (event) => consents.push(event.kind),
    );
    expect(consents).toEqual(['required-on', 'optional-data-collection-off']);
    expect(opened).toEqual([url]);
    expect(status).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('handles split press-enter required consent and optional data collection with No above Yes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-browser-consent-order-'));
  const command = join(dir, 'agy');
  const url = 'https://accounts.google.com/o/oauth2/v2/auth?state=split-order';
  const opened: string[] = [];
  const consents: string[] = [];
  try {
    writeFileSync(command, `#!/bin/sh
printf 'Terms of Service (required)\\nPress Enter to confirm\\n'
sleep 0.02
printf '> No\\n  Accept\\n'
IFS= read -r req_choice
[ "$req_choice" = "$(printf '\\033[B')" ] || exit 3
printf 'Help improve Antigravity (optional data collection)\\n  No\\n> Yes\\n'
IFS= read -r opt_choice
[ "$opt_choice" = "$(printf '\\033[A')" ] || exit 4
printf '> 1. Google OAuth\\n'
IFS= read -r auth_choice
[ -z "$auth_choice" ] || exit 5
printf '%s\\n' '${url}'
while [ ! -f "$TEST_OPENED" ]; do sleep 0.02; done
printf 'Signed in successfully\\n'
IFS= read -r cmd
[ "$cmd" = /exit ]
`, { mode: 0o700 });
    const marker = join(dir, 'opened');
    const { ptyOutputSettleMs } = loadSubscriptionSignInPolicy().agy;
    const status = await agyBrowserSignIn(
      command,
      { ...process.env, TEST_OPENED: marker },
      2000,
      ptyOutputSettleMs,
      (value) => {
        opened.push(value);
        writeFileSync(marker, '');
      },
      (event) => consents.push(event.kind),
    );
    expect(consents).toEqual(['required-on', 'optional-data-collection-off']);
    expect(opened).toEqual([url]);
    expect(status).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('waits for Accept after settle timeout when Press Enter and > No arrive first', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-browser-consent-delayed-'));
  const command = join(dir, 'agy');
  const url = 'https://accounts.google.com/o/oauth2/v2/auth?state=delayed-consent';
  const opened: string[] = [];
  const consents: string[] = [];
  try {
    writeFileSync(command, `#!/bin/sh
printf 'Terms of Service (required)\\nPress Enter to confirm\\n> No\\n'
sleep 0.08
printf '  Accept\\n'
IFS= read -r req_choice
[ "$req_choice" = "$(printf '\\033[B')" ] || exit 3
printf '> 1. Google OAuth\\n'
IFS= read -r auth_choice
[ -z "$auth_choice" ] || exit 5
printf '%s\\n' '${url}'
while [ ! -f "$TEST_OPENED" ]; do sleep 0.02; done
printf 'Signed in successfully\\n'
IFS= read -r cmd
[ "$cmd" = /exit ]
`, { mode: 0o700 });
    const marker = join(dir, 'opened');
    const status = await agyBrowserSignIn(
      command,
      { ...process.env, TEST_OPENED: marker },
      2000,
      25,
      (value) => {
        opened.push(value);
        writeFileSync(marker, '');
      },
      (event) => consents.push(event.kind),
    );
    expect(consents).toEqual(['required-on']);
    expect(opened).toEqual([url]);
    expect(status).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('opens the full OAuth URL when split across longer than ptyOutputSettleMs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-browser-slow-split-url-'));
  const command = join(dir, 'agy');
  const url = 'https://accounts.google.com/o/oauth2/v2/auth?state=slow-split';
  const opened: string[] = [];
  try {
    writeFileSync(command, `#!/bin/sh
printf '> 1. Google OAuth\\n'
IFS= read -r selection
[ -z "$selection" ] || exit 2
printf 'https://accounts.google.com/o/oauth2/'
sleep 0.08
printf 'v2/auth?state=slow-split\\n'
while [ ! -f "$TEST_OPENED" ]; do sleep 0.02; done
printf '\\nSigned in successfully\\n'
IFS= read -r cmd
[ "$cmd" = /exit ]
`, { mode: 0o700 });
    const marker = join(dir, 'opened');
    const status = await agyBrowserSignIn(command, { ...process.env, TEST_OPENED: marker }, 2000, 25, (value) => {
      opened.push(value);
      writeFileSync(marker, '');
    });
    expect(opened).toEqual([url]);
    expect(status).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('does not open a matching URL prefix when PTY output pauses over 250ms', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-browser-long-pause-'));
  const command = join(dir, 'agy');
  const url = 'https://accounts.google.com/o/oauth2/v2/auth?state=complete&code_challenge=xyz';
  const opened: string[] = [];
  try {
    writeFileSync(command, `#!/bin/sh
printf '%s' 'https://accounts.google.com/o/oauth2/v2/auth?state=complete'
sleep 0.45
printf '%s\\n' '&code_challenge=xyz'
sleep 0.1
`, { mode: 0o700 });
    const status = await agyBrowserSignIn(command, process.env, 2000, 25, (value) => opened.push(value));
    expect(status).toBe(0);
    expect(opened).toEqual([url]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('does not open an unterminated URL on timeout', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-browser-unterminated-'));
  const command = join(dir, 'agy');
  const opened: string[] = [];
  try {
    writeFileSync(command, `#!/bin/sh
printf '%s' 'https://accounts.google.com/o/oauth2/v2/auth?state=partial'
sleep 2
`, { mode: 0o700 });
    const status = await agyBrowserSignIn(command, process.env, 650, 25, (value) => opened.push(value));
    expect(status).toBeNull();
    expect(opened).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// 12-30, a clean Windows 11 with Antigravity 1.x: the first choice is called «Continue with Google», and a 160-column terminal cut its address.
test('today\'s first screen («Continue with Google») is answered, and the terminal is wide enough for the whole address', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-browser-continue-'));
  const command = join(dir, 'agy'); const marker = join(dir, 'opened');
  const url = `https://accounts.google.com/o/oauth2/auth?state=${'s'.repeat(600)}`;
  const opened: string[] = [];
  try {
    writeFileSync(command, `#!/bin/sh
printf ' > 1. Continue with Google\\n   2. Use enterprise SSO\\n'
IFS= read -r choice
[ -z "$choice" ] || exit 5
cols=$(stty size | cut -d' ' -f2)
printf '%s\\n' '${url}' | fold -w "$cols"
while [ ! -f "$TEST_OPENED" ]; do sleep 0.02; done
printf 'Signed in successfully\\n'
IFS= read -r cmd
[ "$cmd" = /exit ]
`, { mode: 0o700 });
    const { ptyOutputSettleMs } = loadSubscriptionSignInPolicy().agy;
    const status = await agyBrowserSignIn(command, { ...process.env, TEST_OPENED: marker }, 4000, ptyOutputSettleMs, (value) => { opened.push(value); writeFileSync(marker, ''); });
    expect(opened).toEqual([url]);
    expect(status).toBe(0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
