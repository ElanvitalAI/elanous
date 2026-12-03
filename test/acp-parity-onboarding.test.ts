// ACP-PARITY-ONBOARDING (내부 문서 `ACP-PARITY` §2e rows 58-59) — a machine with only a Claude or
// Antigravity subscription gets a working brain from `elanous llm detect --probe --apply` (onboarding uses it),
// with no API key, and an API-key Claude login is named as such. Expectations are literals.
import { describe, expect, test } from 'bun:test';
import { runLlmDetect } from '../src/cli/llm-detect-cli';
import type { DetectedProvider } from '../src/llm/provider-detect';
import type { UserConfig } from '../src/user-config/types';

const claudeCli = (method: string): DetectedProvider => ({
  provider: 'claude-code', auth: 'agent-cli', source: 'claude-auth-status', available: true, rank: 50,
  agent: { cli: 'claude', loggedIn: true, storedLoggedIn: true, method, via: 'claude auth status' },
} as DetectedProvider);
const agyCli: DetectedProvider = {
  provider: 'antigravity', auth: 'agent-cli', source: 'agy-install', available: true, rank: 60,
  agent: { cli: 'agy', loggedIn: null, via: 'install-dir' },
} as DetectedProvider;

async function detect(rows: DetectedProvider[], config: Record<string, unknown> = { llm: { provider: 'auto' } }, answers = true) {
  const saved: UserConfig[] = [];
  const lines: string[] = [];
  const probed: string[] = [];
  const result = await runLlmDetect({ probe: true, apply: true }, {
    detect: async () => rows, config: () => config as unknown as UserConfig, save: (c) => saved.push(c), output: (l) => lines.push(l),
    // The real-turn check before a brain is saved (review #42234): a fake provider per ref.
    resolveBrain: async (ref) => ({ name: `acp:${ref}`, defaultModel: ref } as never),
    probeProvider: async (p) => { probed.push(p.defaultModel); return { success: answers, durationMs: 1, model: p.defaultModel }; },
  });
  return { result, saved, lines, probed };
}

describe('a subscription CLI becomes the brain when nothing else passed', () => {
  test('Claude signed in to a plan → llm.model = claude:sonnet, provider stays auto', async () => {
    const { result, saved, lines } = await detect([claudeCli('claude.ai')]);
    expect([result.selected, result.applied]).toEqual(['claude:sonnet', true]);
    expect(saved.map((c) => c.llm)).toEqual([{ provider: 'auto', model: 'claude:sonnet' }]);
    expect(lines).toContain('Applied llm.model=claude:sonnet (your subscription, no API key) — revert: elanous config set llm.model ""');
    expect(result.candidates[0]!.command).toBe('elanous --model claude:sonnet');
  });

  test('Antigravity installed but its sign-in unknown → not a brain (review #42234); signed in → agy after one real turn', async () => {
    const unknown = await detect([agyCli]);
    expect([unknown.result.applied, unknown.saved.length, unknown.probed]).toEqual([false, 0, []]);
    const signedIn = await detect([{ ...agyCli, agent: { cli: 'agy', loggedIn: true, via: 'install-dir' } } as DetectedProvider]);
    expect(signedIn.saved.map((c) => c.llm)).toEqual([{ provider: 'auto', model: 'agy:gemini-4-hydrogen-high' }]);
    expect(signedIn.probed).toEqual(['agy:gemini-4-hydrogen-high']);
  });

  test('a confirmed sign-in that does not answer one short message is not saved', async () => {
    const { result, saved, lines } = await detect([claudeCli('claude.ai')], { llm: { provider: 'auto' } }, false);
    expect([result.applied, saved.length]).toEqual([false, 0]);
    expect(lines).toContain('claude:sonnet did not answer one short message — not saved; run `elanous onboarding sign-in`');
  });

  test('an unseen Claude auth method is not a confirmed plan', async () => {
    const { saved } = await detect([claudeCli('something-new')]);
    expect(saved).toEqual([]);
  });

  test('Claude signed in with an API key is not a subscription: named, not applied', async () => {
    const { result, saved, lines } = await detect([claudeCli('api_key')]);
    expect([result.applied, saved.length]).toEqual([false, 0]);
    expect(lines.some((l) => l.includes('signed in with an API key, not a Claude subscription — run `claude` and use /login with your Claude account to use your plan'))).toBe(true);
  });

  test('an explicit choice already in config is never overwritten', async () => {
    const { saved } = await detect([claudeCli('claude.ai')], { llm: { provider: 'auto', model: 'agy:gemini-4-neon-high' } });
    expect(saved).toEqual([]);
  });
});
