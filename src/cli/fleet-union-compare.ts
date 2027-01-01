import { appendFileSync, readFileSync } from 'node:fs';
import type { Command } from 'commander';
import { compareQuestion, parseCompareQuestion, type ComparePorts, type CompareQuestion } from '../kit/union-spec/compare.js';

type Account = ReturnType<typeof import('../oauth/codex-account-store.js').codexAccountsNow>[number];
type Declared = { readonly credits?: unknown; readonly capPercent?: number | null };
type Stream = NonNullable<import('../llm/types.js').LLMProvider['streamChat']>;
export interface SubscriptionDeps {
  /** The logins this computer has, as rotation sees them. Names and numbers only. */
  accounts(): Promise<readonly Account[]>;
  /** What the policy says of an account (llm/accounts.yaml). */
  declared(account: string): Promise<Declared | undefined>;
  credential(account: string): Promise<import('../oauth/store.js').ProviderAuthState | null>;
  stream(): Promise<Stream | undefined>;
}

const live: SubscriptionDeps = {
  accounts: async () => (await import('../oauth/codex-account-store.js')).codexAccountsNow(),
  declared: async account => (await import('../kit/resource-facts/llm-accounts.js')).loadLlmAccountPack().pack?.providers['openai-codex']?.accounts[account],
  async credential(account) {
    const [{ withCodexAccountOverride }, { loadFreshCodexAuthState }] = await Promise.all([import('../oauth/codex-account-override.js'), import('../oauth/codex.js')]);
    let key = '';
    const state = await withCodexAccountOverride(account, () => loadFreshCodexAuthState({ onSelectedAccount: chosen => { key = chosen; } }));
    return key === `openai-codex:${account}` ? state : null;   // rotation chose another login: that one was not asked for
  },
  stream: async () => (await import('../llm.js')).PROVIDERS['openai-codex']?.streamChat,
};

/** What this road cannot give a member: a tool, a computer, a brain of its own. A way that asks for it is not played as if it had it. */
const cannotGive = ({ spec }: CompareQuestion['way']): boolean =>
  !!spec.placement || !!spec.scope?.paths.length || Object.values(spec.bodies).some(body => !!body.only?.length || !!body.needs.tools?.length || !!body.needs.level
    || !!body.needs.brain || !!body.needs.heavy || (!!body.needs.os && body.needs.os !== 'any') || body.needs.verbs.some(verb => verb !== 'research'));

/** Named Codex subscriptions for both sides and, when available, a separate judge. It never pays: the policy must say that the account has no paid credits and where its line
 *  is, and before every answer the provider asks how much is used and stops at that line, also when nobody can say (oauth/codex-own-line.ts).
 *  The unnamed first login is never taken. */
export function subscriptionPorts(deps: SubscriptionDeps = live): ComparePorts {
  return { now: Date.now, random: Math.random, async reserve(question) {
    if (cannotGive(question.way)) return { refused: 'the way asks for tools, a computer or a brain that this comparison cannot give' };
    let account: string | undefined, least = Infinity;
    const eligible: { name: string; used: number }[] = [];
    for (const a of await deps.accounts()) {
      if (a.name === 'default' || a.mayPay || a.unhealthy || a.reached || a.capPercent <= 0 || (a.usedPercent ?? 0) >= a.capPercent) continue;
      const row = await deps.declared(a.name);
      if (row?.credits !== false || typeof row.capPercent !== 'number') continue;
      const used = a.usedPercent ?? a.capPercent;   // not known here: it goes last, and the provider asks before the first answer
      eligible.push({ name: a.name, used });
      if (used < least) { account = a.name; least = used; }
    }
    const stream = account ? await deps.stream() : undefined;
    if (!account || !stream) return { refused: 'no named Codex subscription without paid credits has room on this computer' };
    const name = account;
    const judgeName = eligible.filter(a => a.name !== name).sort((a, b) => a.used - b.used || a.name.localeCompare(b.name))[0]?.name ?? name;
    const ask = async (prompt: string, signal?: AbortSignal, selected = name): Promise<{ text: string; tokens?: number }> => {
      let text = '', answered = '', tokens: number | undefined;
      for await (const event of stream([{ role: 'user', content: prompt }], { ...(signal ? { signal } : {}), subscriptionOnly: true, requireNamedSubscription: true,
        subscriptionCredential: async () => { const state = await deps.credential(selected); return state ? { account: selected, state } : null; },
        onResolvedAccount: resolved => { if (resolved !== selected) throw new Error('another subscription would have answered'); answered = resolved; } })) {
        if (event.type === 'text') text += event.delta;
        if (event.type === 'usage' && !event.usage.estimated && typeof event.usage.inputTokens === 'number' && typeof event.usage.outputTokens === 'number') tokens = event.usage.inputTokens + event.usage.outputTokens;
      }
      if (answered !== selected) throw new Error('nobody can say which subscription answered');
      return { text, ...(tokens === undefined ? {} : { tokens }) };
    };
    return { release() {}, judge: async (prompt, signal) => (await ask(prompt, signal, judgeName)).text, async launch({ task }, signal) {
      const { text, tokens } = await ask(task.prompt, signal);
      return { ok: !!text.trim(), output: text, ran: { on: 'here', body: [`openai-codex:${name}`] }, ...(tokens === undefined ? {} : { tokens }) };
    } };
  } };
}

export function registerFleetUnionCompare(union: Command, print: (value: unknown) => void, ports: ComparePorts = subscriptionPorts()): void {
  union.command('compare')
    .description('Compare a Union way with one AI (subscription only); adds one row to <file>.six-ways-compare.jsonl')
    .requiredOption('--question <file>', 'Question, facts, way and judge points as YAML or JSON')
    .action(async (options: { question: string }) => {
      const question = parseCompareQuestion(readFileSync(options.question, 'utf8'));
      const row = await compareQuestion(question, ports);
      appendFileSync(`${options.question}.six-ways-compare.jsonl`, `${JSON.stringify(row)}\n`);
      print(row);
    });
}
