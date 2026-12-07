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
printf '%s' '${url.slice(-4)}'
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
