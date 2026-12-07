import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { runSignInEvents, stdinAnswers, type SignInEvent } from '../../../onboarding/subscription-sign-in-events.js';
import { loadSubscriptionSignInPolicy, runSubscriptionSignIn } from '../../../onboarding/subscription-sign-in.js';
import type { SimWorldScenario } from '../types.js';

const oauthUrl = 'https://accounts.google.com/o/oauth2/v2/auth?state=synthetic';
const oauthPrefix = oauthUrl.slice(0, -4);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-AGY-SIGNIN-PANE',
  title: 'Google sign-in recovers from a partial browser URL and returns without terminal input from the person',
  async run(ctx) {
    const agy = join(ctx.universeRoot, 'agy');
    const approved = join(ctx.universeRoot, 'approved');
    const prefixSeen = join(ctx.universeRoot, 'prefix-seen');
    writeFileSync(agy, `#!/bin/sh
if [ "$1" = -p ]; then
  if [ -f "$TEST_APPROVAL" ]; then
    printf 'Limit Remaining\\n'
  else
    "$BROWSER" 'https://accounts.google.com/o/oauth2/v2/auth?state=probe'
  fi
  exit
fi
[ -t 0 ] && [ -t 1 ] || exit 3
printf 'Select login method:\\n   2. Use a Google Cloud project\\n > 1. Google OAuth'
read -r selection
[ -z "$selection" ] || exit 4
printf '%s' 'Visit ${oauthPrefix}'
sleep 0.25
while [ ! -f "$TEST_PREFIX_SEEN" ]; do sleep 0.02; done
printf '%s' '${oauthUrl.slice(-4)}'
while [ ! -f "$TEST_APPROVAL" ]; do sleep 0.02; done
printf '\\rVisit %s\\r\\033[32mSigned in successfully\\033[0m' '${oauthUrl}'
read -r command
[ "$command" = /exit ]
`, { mode: 0o700 });
    const input = new PassThrough();
    const observed: SignInEvent[] = [];
    const env = {
      NODE_ENV: 'test' as const,
      PATH: `${ctx.universeRoot}:/usr/bin:/bin`,
      HOME: ctx.universeRoot,
      TEST_APPROVAL: approved,
      TEST_PREFIX_SEEN: prefixSeen,
    };
    const policy = loadSubscriptionSignInPolicy();
    try {
      await runSignInEvents(undefined, {
        env,
        usable: async () => false,
        answer: stdinAnswers(input),
        emit(event) {
          ctx.recorder.event('desktop.sign-in', event);
          if (event.t === 'choose') input.write(JSON.stringify({ id: event.id, answer: 'agy' }) + '\n');
          if (event.t === 'open-url' && event.url === oauthPrefix) writeFileSync(prefixSeen, '');
          if (event.t === 'open-url' && event.url === oauthUrl) writeFileSync(approved, '');
          if (event.t === 'open-url' || event.t === 'done') observed.push(event);
        },
        run: (_service, deps) => runSubscriptionSignIn(
          { codexModel: 'synthetic', refs: { claude: 'claude:sonnet', agy: 'agy:gemini' } },
          {
            ...deps,
            policy: { ...policy, order: ['agy'], timeouts: { ...policy.timeouts, login: 2000 } },
            verify: async () => ({ ok: true }),
            save: () => {},
          },
        ),
      });
    } finally {
      input.end();
    }
    const expected: SignInEvent[] = [
      { t: 'open-url', url: oauthPrefix },
      { t: 'open-url', url: oauthUrl },
      { t: 'done', ok: true, vendor: 'agy', model: 'agy:gemini' },
    ];
    return JSON.stringify(observed) === JSON.stringify(expected)
      ? { ok: true }
      : { ok: false, diff: `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(observed)}` };
  },
}];
