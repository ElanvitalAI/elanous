/** Global provider override flags. Keep the decision in the LLM boundary while
 *  making the override explicit and inheritable by spawned child processes. */
export type LlmModeOverride = 'real' | 'fake';

export interface LlmModeFlagResult {
  mode: LlmModeOverride | undefined;
  argv: string[];
}

export function extractLlmModeFlag(argv: readonly string[]): LlmModeFlagResult {
  const remaining: string[] = [];
  let mode: LlmModeOverride | undefined;
  let afterDoubleDash = false;
  for (const arg of argv) {
    if (afterDoubleDash) { remaining.push(arg); continue; }
    if (arg === '--') { afterDoubleDash = true; remaining.push(arg); }
    else if (arg === '--real-llm') mode = 'real';
    else if (arg === '--fake-llm') mode = 'fake';
    else remaining.push(arg);
  }
  return { mode, argv: remaining };
}

/** Consume the global flag before Commander parses argv. When boot requires
 *  fake, neither a session provider nor an explicit real flag can bypass it.
 *  A named brain on `harness ask` is the exception: `--real-llm` plus
 *  `--child-llm-provider` keeps the real mode so the implementing child is
 *  given that brain. Without that pair the test folder stays on the fake brain. */
export function applyLlmModeFlagFromArgv(forceFake = false, allowExplicitRealCli = false): LlmModeOverride | undefined {
  const result = extractLlmModeFlag(process.argv);
  if (result.mode !== undefined) process.argv = result.argv;
  const inheritedRealChild = result.mode === undefined
    && process.env.ELANOUS_REAL_LLM_REQUESTED === '1'
    && process.env.ELANOUS_LLM_MODE === 'real'
    && Boolean(process.env.ELANOUS_LLM_PROVIDER?.trim() && process.env.ELANOUS_LLM_MODEL?.trim())
    && result.argv[2] === 'dev'
    && result.argv.slice(3, result.argv.indexOf('--') < 0 ? undefined : result.argv.indexOf('--')).includes('--implement');
  const namedAskBrain = result.mode === 'real' && harnessAskNamesABrain(result.argv);
  const explicitRealCli = allowExplicitRealCli && result.mode === 'real'
    && result.argv[2] !== 'harness' && result.argv[2] !== 'dev';
  const unnamedTestAsk = forceFake && result.argv[2] === 'harness'
    && (result.argv[3] === 'ask' || result.argv[3] === 'say') && !namedAskBrain;
  if ((result.mode === 'real' && !unnamedTestAsk) || inheritedRealChild) process.env.ELANOUS_REAL_LLM_REQUESTED = '1';
  else delete process.env.ELANOUS_REAL_LLM_REQUESTED;
  const mode = (forceFake && !namedAskBrain && !inheritedRealChild && !explicitRealCli) || process.env.ELANOUS_TEST_FAKE_LLM === '1'
    ? 'fake' : inheritedRealChild ? 'real' : result.mode;
  if (mode !== undefined) process.env.ELANOUS_LLM_MODE = mode;
  return mode;
}

/** Real brain was asked, but this process would still answer with the fake one.
 *  The launch says so and stops — it does not open an implement round. */
export function fakeBrainDespiteRealAsk(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.ELANOUS_REAL_LLM_REQUESTED !== '1') return undefined;
  if (env.ELANOUS_LLM_MODE === 'fake' || env.ELANOUS_TEST_FAKE_LLM === '1') {
    return 'harness ask asked for a real brain but this launch would answer with the fake brain';
  }
  return undefined;
}

/** `harness ask` (or `harness say`) that also names `--child-llm-provider <id>`. */
export function harnessAskNamesABrain(argv: readonly string[]): boolean {
  const end = argv.indexOf('--');
  const rest = argv.slice(2, end < 0 ? undefined : end);
  const harnessAt = 0;
  if (rest[harnessAt] !== 'harness') return false;
  const verb = rest[harnessAt + 1];
  if (verb !== 'ask' && verb !== 'say') return false;
  for (let i = harnessAt + 2; i < rest.length; i += 1) {
    const arg = rest[i]!;
    if (arg === '--child-llm-provider') {
      const name = rest[i + 1];
      return typeof name === 'string' && name.trim() !== '' && !name.startsWith('-');
    }
    if (arg.startsWith('--child-llm-provider=')) {
      return arg.slice('--child-llm-provider='.length).trim() !== '';
    }
  }
  return false;
}
