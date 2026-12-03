// SUB-ONBOARDING-ZERO-FRICTION — the terminal side of `elanous onboarding sign-in [chatgpt|claude|google|grok|glm|openrouter]` and
// `elanous login <same>`. Interactive when stdin is a terminal (asks once before an install or a sign-in, shows «which of these do
// you have?» when nothing is found); otherwise it uses what is already signed in, or the answers file
// (`subscription`, `openrouter.model`, `glm.model`), and prints the exact next step when there is nothing.
// Also the command the Windows zero-setup kit runs inside WSL: `elanous onboarding sign-in`.
import * as readline from 'node:readline/promises';
import { SUBSCRIPTION_BRAIN_REF } from '../llm/acp-llm/backends.js';
import {
  loadSubscriptionSignInPolicy, NOTHING_FOUND_LINE, parseVendorName, runSubscriptionSignIn, subscriptionCheckLines,
  type SignInDeps, type SignInResult, type SubscriptionVendor,
} from './subscription-sign-in.js';

/** Answers-file fields this command reads (a run without a person). */
export function signInAnswers(answers: Record<string, unknown>): { subscription?: string; openrouterModel?: string; glmModel?: string } {
  const pick = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  const sub = (k: string): Record<string, unknown> => (answers[k] && typeof answers[k] === 'object' ? answers[k] as Record<string, unknown> : {});
  const out: { subscription?: string; openrouterModel?: string; glmModel?: string } = {};
  const s = pick(answers.subscription);
  const o = pick(sub('openrouter').model);
  const g = pick(sub('glm').model);
  if (s) out.subscription = s;
  if (o) out.openrouterModel = o;
  if (g) out.glmModel = g;
  return out;
}

/** `elanous onboarding --non-interactive` finished without a usable brain: the same «which of these do you have?» list and the
 *  commands, instead of a silent setup with no LLM. Empty when the saved config already has a brain. */
export async function nonInteractiveSubscriptionCheck(
  config: import('../user-config/types.js').UserConfig,
  deps: { usable?: (config: import('../user-config/types.js').UserConfig) => boolean | Promise<boolean>; states?: Parameters<typeof subscriptionCheckLines>[1] } = {},
): Promise<string[]> {
  const usable = deps.usable ?? (async (c) => {
    try { return (await import('../llm/usable-llm.js')).resolveUsableLlm({ config: c }).usable === true; } catch { return false; }
  });
  if (await usable(config)) return [];
  return [
    'No LLM is set up yet.',
    NOTHING_FOUND_LINE,
    ...subscriptionCheckLines(loadSubscriptionSignInPolicy(), deps.states ?? []),
    'Sign in with yours: `elanous onboarding sign-in <chatgpt|claude|google|grok|glm|openrouter>` (or put `"subscription": "<name>"` in the answers file).',
  ];
}

export async function runSignInCommand(service: string | undefined, deps: SignInDeps & { isTTY?: boolean; answers?: Record<string, unknown> } = {}): Promise<SignInResult | null> {
  const tty = deps.isTTY ?? (process.stdin.isTTY === true && process.stdout.isTTY === true);
  let answers: ReturnType<typeof signInAnswers> = {};
  if (!tty) {
    try { answers = signInAnswers(deps.answers ?? (await import('../expression/config/index.js')).loadAnswerFile() as Record<string, unknown>); }
    catch { /* no answers file — what is signed in decides */ }
  }
  const vendor = parseVendorName(service ?? answers.subscription);
  if (vendor === null) {
    console.error(`Unknown service "${service ?? answers.subscription}". Use one of: chatgpt, claude, google, grok, glm, openrouter.`);
    process.exitCode = 2;
    return null;
  }
  const { CODEX_DEFAULT_MODEL } = await import('../llm.js');
  const { GROK_MODEL } = await import('../config.js');
  const rl = tty && !deps.confirm ? readline.createInterface({ input: process.stdin, output: process.stdout }) : null;
  const confirm = deps.confirm ?? (rl ? async (q: string, defaultYes = true) => {
    const a = (await rl.question(`${q} ${defaultYes ? '[Y/n]' : '[y/N]'} `)).trim().toLowerCase();
    return a === '' ? defaultYes : a === 'y' || a === 'yes';
  } : undefined);
  const ask = deps.ask ?? (rl ? async (q: string) => rl.question(q) : undefined);
  const askSecret = deps.askSecret ?? (rl ? async (q: string) => {
    rl.pause();
    try { return await (await import('./secret-prompt.js')).createSecretPrompt()(q); } finally { rl.resume(); }
  } : undefined);
  const policy = deps.policy ?? loadSubscriptionSignInPolicy();
  const choose = deps.choose ?? (rl ? async (states: Parameters<NonNullable<SignInDeps['choose']>>[0], pre: SubscriptionVendor, nothingFound: boolean) => {
    const options = policy.order.filter((v) => { const s = states.find((x) => x.vendor === v); return !(s?.unsupported && !s.installed); });
    console.log(nothingFound ? NOTHING_FOUND_LINE : 'Which one should Elanous use?');
    for (const line of subscriptionCheckLines({ ...policy, order: options }, states)) console.log(line);
    console.log(`  ${options.length + 1}  None of these`);
    // Nothing found: no preselection (a paid key must never be the default); else the found one.
    const def = nothingFound ? -1 : Math.max(0, options.indexOf(pre));
    for (;;) {
      const a = (await rl.question(def >= 0 ? `Type a number [${def + 1}], or q to stop: ` : 'Type a number, or q to stop: ')).trim().toLowerCase();
      if (a === 'q') return null;
      const n = a === '' && def >= 0 ? def + 1 : Number(a);
      if (n === options.length + 1) return 'none' as const;
      if (Number.isInteger(n) && n >= 1 && n <= options.length) return options[n - 1]!;
    }
  } : undefined);
  const attached = deps.attached ?? (rl ? async (command: string, args: readonly string[], env: NodeJS.ProcessEnv, timeoutMs: number) => {
    rl.pause();
    try { return await (await import('./subscription-sign-in.js')).defaultAttached(command, args, env, timeoutMs); }
    finally { rl.resume(); }
  } : undefined);
  try {
    const result = await runSubscriptionSignIn(
      { ...(vendor ? { vendor } : {}), codexModel: CODEX_DEFAULT_MODEL, refs: SUBSCRIPTION_BRAIN_REF, grokModel: GROK_MODEL },
      {
        ...deps,
        ...(confirm ? { confirm } : {}), ...(choose ? { choose } : {}), ...(attached ? { attached } : {}),
        ...(ask ? { ask } : {}), ...(askSecret ? { askSecret } : {}),
        ...(answers.openrouterModel || answers.glmModel ? { preset: { ...deps.preset, ...(answers.openrouterModel ? { openrouterModel: answers.openrouterModel } : {}), ...(answers.glmModel ? { glmModel: answers.glmModel } : {}) } } : {}),
      },
    );
    if (!result.ok) process.exitCode = 1;
    // 대표 12-03 17:3x — the tools around the brain (installers, MCP servers) want the newest Node.js LTS: offer it once, here too.
    if (result.ok && confirm) {
      try {
        const { checkNodeLts, formatNodeLts, nodeInstallResultLine, runNodeInstall } = await import('../cli/doctor-node-lts.js');
        const node = await checkNodeLts();
        if (node.outdated && node.install) {
          for (const line of formatNodeLts(node)) console.log(line);
          if (await confirm('Install the Node.js LTS now? (it may ask for your password once)')) {
            rl?.pause();
            try { console.log(nodeInstallResultLine(node.install, await runNodeInstall(node.install))); } finally { rl?.resume(); }
          }
        }
      } catch { /* advisory — the brain is already set */ }
    }
    return result;
  } finally {
    rl?.close();
  }
}
