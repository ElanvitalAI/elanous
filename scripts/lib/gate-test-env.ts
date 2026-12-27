import { tmpdir } from 'node:os';
import { sep } from 'node:path';

/** Shared deterministic environment for release and self gate test children. No process side effects. */
export const GATE_POD_ENV_BASELINE: Readonly<Record<string, string>> = Object.freeze({
  TZ: 'UTC',
  LANG: 'C.UTF-8',
  LC_ALL: 'C.UTF-8',
  ELANOUS_TEST_FAKE_LLM: '1',
});

function isInsideElanousDir(dir: string): boolean {
  const normalized = dir.replace(/\\/g, '/');
  return /\/\.elanous(?:-test)?(?:\/|$)/.test(normalized);
}

function safeGateTmpdir(source: NodeJS.ProcessEnv): string {
  const candidate = source.TMPDIR?.trim();
  if (candidate && !isInsideElanousDir(candidate)) return candidate;
  const hostTmp = tmpdir();
  if (!isInsideElanousDir(hostTmp)) return hostTmp;
  return `${sep}tmp`;
}

/** Preserve an explicit fake-LLM choice (including '0'); pin locale and timezone. */
export function gateTestBaseline(source: NodeJS.ProcessEnv): Record<string, string> {
  return {
    ...GATE_POD_ENV_BASELINE,
    ELANOUS_TEST_FAKE_LLM: source.ELANOUS_TEST_FAKE_LLM ?? GATE_POD_ENV_BASELINE.ELANOUS_TEST_FAKE_LLM,
  };
}

/**
 * Apply the deterministic gate baseline and normalize runner-specific env differences
 * (non-interactive git prompt, TMPDIR outside .elanous state roots).
 */
export function withGateTestEnv(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return {
    ...source,
    ...gateTestBaseline(source),
    TMPDIR: safeGateTmpdir(source),
    GIT_TERMINAL_PROMPT: source.GIT_TERMINAL_PROMPT ?? '0',
  };
}
