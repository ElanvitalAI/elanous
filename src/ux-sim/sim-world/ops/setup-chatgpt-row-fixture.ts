// Synthetic Windows command interpreter. The production sign-in and spawn paths are not replaced.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadSubscriptionSignInPolicy, runSubscriptionSignIn, vendorBinary } from '../../../onboarding/subscription-sign-in.js';

export async function exerciseCodexCmd(root: string) {
  const bin = join(root, 'fake-cmd');
  mkdirSync(bin, { recursive: true });
  const auth = join(root, 'auth');
  const calls = join(root, 'calls');
  const cmd = join(bin, 'C:\\Windows\\System32\\cmd.exe');
  writeFileSync(cmd, `#!/bin/sh
printf '%s\n' "$5" >> "$FAKE_CALLS"
case "$5" in
  '""C:\\npm\\codex.cmd" login"'|'""C:\\npm\\codex.cmd" login --device-auth"') : > "$FAKE_AUTH" ;;
  '""C:\\npm\\codex.cmd" login status"') [ -f "$FAKE_AUTH" ] || exit 1; echo 'Logged in using ChatGPT' ;;
  *) exit 9 ;;
esac
`, { mode: 0o700 });
  const path = 'C:\\npm\\codex.cmd';
  // The desktop app shows the sign-in page itself, so this PC has a browser on every kind of test machine.
  const env = { PATH: `${bin}:/usr/bin:/bin`, SystemRoot: 'C:\\Windows', HOME: root, NODE_ENV: 'test', ELANOUS_BROWSER_IN_APP: '1', FAKE_AUTH: auth, FAKE_CALLS: calls } as unknown as NodeJS.ProcessEnv;
  const binary = vendorBinary('codex', { Path: 'C:\\npm', PATHEXT: '.CMD', HOME: root, NODE_ENV: 'test' } as unknown as NodeJS.ProcessEnv, 'win32', (p) => p === path);
  const lines: string[] = [];
  let saved = 0;
  const result = await runSubscriptionSignIn({ vendor: 'codex', codexModel: 'model-test', refs: { claude: 'test', agy: 'test' } }, {
    env, platform: 'win32', wsl: false, policy: { ...loadSubscriptionSignInPolicy(), order: ['codex'] },
    binary: () => binary, codexSignedIn: () => existsSync(auth), confirm: async () => true,
    verify: async () => ({ ok: true }), save: () => { saved++; }, print: (line) => lines.push(line),
  });
  return { binary, result, saved, lines, calls: existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : [] };
}
