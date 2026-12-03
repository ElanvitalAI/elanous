// ACP-PARITY-DOCTOR (내부 문서 `ACP-PARITY` row 45) — doctor shows subscription-brain readiness from the
// vendor CLIs' own status (no model call): installed · signed in · plan vs API key · window left · exact next step.
// Expectations are literals; the CLI answers are shapes captured 12-03.
import { describe, expect, test } from 'bun:test';
import { formatSubscriptionBrains, probeSubscriptionBrains } from '../src/cli/doctor-subscription-brains';

const NOW = new Date('2026-12-03T04:00:00Z');
const AGY_USAGE = 'Gemini Models\tFive Hour Limit Remaining\t100%\t2026-12-03T08:02:10Z\nGemini Models\tWeekly Limit Remaining\t30%\t2026-12-04T23:22:10Z\n';
const CLAUDE_USAGE = 'Current week (all models): 46% used · resets Dec 9 at 11am (Asia/Seoul)\n';

function fakeRun(answers: Record<string, string | Error>) {
  const asked: string[] = [];
  return {
    asked,
    run: async (command: string, args: readonly string[]) => {
      const key = `${command} ${args.join(' ')}`;
      asked.push(key);
      const a = answers[key];
      if (a instanceof Error) throw a;
      return a ?? '';
    },
  };
}

describe('subscription brains in doctor', () => {
  test('both ready: plan sign-in, windows left, the model ref to use', async () => {
    const f = fakeRun({
      'claude auth status --json': JSON.stringify({ loggedIn: true, authMethod: 'claude.ai' }),
      'claude -p /usage': CLAUDE_USAGE,
      'agy -p /usage': AGY_USAGE,
    });
    const brains = await probeSubscriptionBrains({ installed: () => true, run: f.run, now: () => NOW, codexSignedIn: () => true,
      grokSignedIn: () => true, keyPresent: (v) => v === 'glm' });
    expect(formatSubscriptionBrains(brains)).toEqual([
      'Subscription brains (no API key):',
      '  codex · ready (subscription) · use: elanous --provider openai-codex',
      '  claude · ready (subscription) · all models week 54% left · use: elanous --model claude:sonnet',
      '  agy · ready (subscription) · Gemini Models 5h 100% left · Gemini Models week 30% left · use: elanous --model agy:gemini-4-hydrogen-high',
      '  grok · ready (subscription) · use: elanous --provider grok',
      '  glm · ready (GLM Coding Plan key) · use: elanous --provider glm',
      '  openrouter · no key — optional: run `elanous login openrouter` (pay-as-you-go key, then pick a model)',
    ]);
    expect(f.asked.sort()).toEqual(['agy -p /usage', 'claude -p /usage', 'claude auth status --json']);
  });

  test('not installed · signed out · API-key login each name the exact next step', async () => {
    const f = fakeRun({ 'claude auth status --json': JSON.stringify({ loggedIn: true, authMethod: 'api_key' }) });
    const brains = await probeSubscriptionBrains({ installed: (cli) => cli === 'claude', run: f.run, now: () => NOW, codexSignedIn: () => false,
      grokSignedIn: () => false, keyPresent: (v) => v === 'openrouter' });
    expect(formatSubscriptionBrains(brains)).toEqual([
      'Subscription brains (no API key):',
      '  codex · not signed in — optional: run `elanous login chatgpt`',
      '  claude · signed in with an API key, not a Claude subscription — run `elanous login claude` and sign in with your Claude account to use your plan',
      '  agy · not installed — optional: run `elanous login google` and sign in with Google (installs it)',
      '  grok · not signed in — optional: run `elanous login grok` and sign in with your X account (SuperGrok / X Premium+)',
      '  glm · no key — optional: run `elanous login glm` and paste your GLM Coding Plan key',
      '  openrouter · key found (pay-as-you-go, billed per use) · to use it: `elanous login openrouter` and pick a model',
    ]);
    // An API-key login is not a subscription: its usage is not read.
    expect(f.asked).toEqual(['claude auth status --json']);
    const out = await probeSubscriptionBrains({ installed: () => true, now: () => NOW, codexSignedIn: () => true,
      grokSignedIn: () => false, keyPresent: () => false,
      run: fakeRun({ 'claude auth status --json': JSON.stringify({ loggedIn: false }), 'agy -p /usage': new Error('not signed in') }).run });
    expect(formatSubscriptionBrains(out).slice(2, 4)).toEqual([
      '  claude · not signed in — run `elanous login claude` and sign in with your Claude account',
      '  agy · installed · sign-in not confirmed — if a turn fails, run `elanous login google` and sign in with Google',
    ]);
  });
});
