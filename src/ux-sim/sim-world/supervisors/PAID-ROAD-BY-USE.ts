// PAID-ROAD-BY-USE — the use of a call decides whether it may start to pay, and a paid turn is never silent.
// S: 12-28/29 on one host 233 calls nobody named went from a brain without a key to OpenRouter; the log said `paid: false`, no spend row.
// Q: who pays, who is refused, and who is told? A: the shipped router, policy pack, spend file and log; only the vendors' streams are synthetic.
// Observation: calls per brain · the caller's line · the spend row · the `paid-turn` log row. Decision: uses.yaml paid_road ⊕ `pays`.
// Recovery: the next subscription, else a refusal that says what to do.
import { spyOn } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { debug } from '../../../debug/log.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { liveBrainDoor } from '../../../kit/brain-door/live.js';
import * as brainHook from '../../../kit/brain-door/llm-hook.js';
import { AUTO_PAID_DIR } from '../../../kit/resource-facts/auto-paid.js';
import { resetLlmAccountPackCache } from '../../../kit/resource-facts/llm-accounts.js';
import { PROVIDERS, streamLLM, type LLMOpts, type LLMProvider } from '../../../llm.js';
import { _setAcpLlmInnerProviderForTest } from '../../../llm/acp-llm/route.js';
import { declareProcessKind, processKindNow } from '../../../llm/paid-use.js';
import { resetUserConfig } from '../../../user-config.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ENV = ['NODE_ENV', 'LLM_ACCOUNT_POLICY_PACK', 'LLM_ACCOUNT_POLICY_OVERLAY', 'ELANOUS_CONFIG_PATH', 'ELANOUS_STATE_DIR', 'ELANOUS_STATE_DIR_SOURCE', 'ELANOUS_SUBSTRATE', 'ELANOUS_POD_NAME', 'ELANOUS_PAID_FALLBACK', 'ELANOUS_LLM_MODE',
  'ELANOUS_TRACK', 'OPENROUTER_API_KEY', 'ZAI_API_KEY', 'XAI_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'CODEX_HOME'] as const;
const KEYLESS = 'openai', OTHER = 'acp:agy', PAID = 'openrouter', PRICE = 0.0123;

interface Case {
  readonly opts?: LLMOpts; readonly kind?: string; readonly track?: string; readonly ownChain?: readonly string[];
  /** The starter of this test process said «it may pay». */
  readonly flag?: boolean; readonly otherAnswers?: boolean;
  readonly pays: boolean;
}
const CASES: Readonly<Record<string, Case>> = {
  'no use named, another subscription answers': { flag: true, otherAnswers: true, pays: false },
  'no use named, no subscription left': { flag: true, pays: false },
  'a use that may pay': { flag: true, opts: { use: 'implement' }, pays: true },
  'a use that may pay asks the subscription first': { flag: true, opts: { use: 'implement' }, otherAnswers: true, pays: false },
  'the harness process': { flag: true, kind: 'harness:self-implement', pays: true },
  'the self-review process': { flag: true, kind: 'self-review', pays: false },
  'subscription only outranks the use': { flag: true, opts: { use: 'implement', subscriptionOnly: true }, pays: false },
  'the turn of a hand terminal': { flag: true, kind: 'tui', track: 'HAND-10', opts: { usageRole: 'main' }, pays: true },
  'a side call of a hand terminal': { flag: true, kind: 'tui', track: 'HAND-10', pays: false },
  'a person\'s terminal, nothing set': { flag: true, kind: 'tui', opts: { usageRole: 'main' }, pays: false },
  'a person\'s terminal, own setting': { flag: true, kind: 'tui', opts: { usageRole: 'main' }, ownChain: ['codex-rotate', 'openrouter'], pays: true },
  'a test process without its starter\'s word': { opts: { use: 'implement' }, pays: false },
};

async function run(root: string, name: string, c: Case) {
  const calls: string[] = [], lines: string[] = [], rows: Record<string, unknown>[] = [], undo: Array<() => void> = [];
  const hold = <T extends { mockRestore(): void }>(s: T): T => { undo.push(() => s.mockRestore()); return s; };
  const speaks = (who: string, answers: boolean) => async function* () {
    calls.push(who);
    if (!answers) throw Object.assign(new Error('429 usage_limit_reached: quota exhausted'), { status: 429 });
    yield { type: 'text' as const, delta: `answer of ${who}` };
    yield { type: 'usage' as const, usage: { provider: 'openai', inputTokens: 10, outputTokens: 5, reportedCostUsd: PRICE } };
  };
  const home = join(root, name.replace(/\W+/g, '-'));
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'config.json'), JSON.stringify({ llm: { provider: KEYLESS, ...(c.ownChain ? { fallbackChain: c.ownChain } : {}) } }));
  setElanousConfigDir(home);
  Object.assign(process.env, { NODE_ENV: 'test', ELANOUS_CONFIG_PATH: join(home, 'config.json'), ELANOUS_STATE_DIR: home, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_LLM_MODE: 'real', CODEX_HOME: join(home, '.codex') });
  if (c.flag) process.env.ELANOUS_PAID_FALLBACK = '1'; else delete process.env.ELANOUS_PAID_FALLBACK;
  if (c.track) process.env.ELANOUS_TRACK = c.track; else delete process.env.ELANOUS_TRACK;
  resetUserConfig(); resetLlmAccountPackCache();
  const before = processKindNow();
  declareProcessKind(null); if (c.kind) declareProcessKind(c.kind);
  undo.push(() => { declareProcessKind(null); if (before) declareProcessKind(before); });
  for (const [who, p] of Object.entries(PROVIDERS as Record<string, LLMProvider>)) {
    hold(spyOn(p, 'available')).mockReturnValue(who === PAID);
    if (who === PAID) hold(spyOn(p, 'streamChat')).mockImplementation(speaks(who, true) as never);
  }
  _setAcpLlmInnerProviderForTest('agy', { name: 'agy', defaultModel: 'fixture', available: () => true, streamChat: speaks(OTHER, !!c.otherAnswers) } as unknown as LLMProvider);
  _setAcpLlmInnerProviderForTest('claude', { name: 'claude', available: () => false } as unknown as LLMProvider);
  undo.push(() => { _setAcpLlmInnerProviderForTest('agy', null); _setAcpLlmInnerProviderForTest('claude', null); });
  hold(spyOn(liveBrainDoor(), 'holdNow')).mockReturnValue(null);
  hold(spyOn(brainHook, 'reportLlmProviderFailure')).mockImplementation(() => {});
  const log = debug.log.bind(debug);
  hold(spyOn(debug, 'log')).mockImplementation(((area: string, event: string, data?: Record<string, unknown>, o?: never) => {
    if (area === 'llm.router' && event === 'paid-turn') rows.push(data ?? {});
    return log(area, event, data as never, o);
  }) as never);
  try {
    const answer = await streamLLM([{ role: 'user', content: 'hello' }], () => {}, { ...c.opts, onPaidSwitch: line => { lines.push(line); } })
      .catch((e: Error) => e.message) /* the refusal, as text or as an error */;
    let spend: Record<string, unknown>[] = [];
    try { spend = readdirSync(join(home, AUTO_PAID_DIR)).flatMap(f => readFileSync(join(home, AUTO_PAID_DIR, f), 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>)); } catch { /* no row */ }
    return { calls, lines, rows, spend, answer };
  } finally { for (const u of undo.reverse()) u(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PAID-ROAD-BY-USE',
  title: 'The use of a call decides whether it may start to pay, and a paid turn is said, logged and booked',
  run: async () => {
    const saved = Object.fromEntries(ENV.map(k => [k, process.env[k]]));
    const root = mkdtempSync(join(tmpdir(), 'paid-road-'));
    try {
      for (const k of ENV) delete process.env[k];
      const red: string[] = [], out: Record<string, unknown> = {};
      for (const [name, c] of Object.entries(CASES)) {
        const got = out[name] = await run(root, name, c);
        const want = c.pays ? [OTHER, PAID] : [OTHER];
        if (JSON.stringify([...new Set(got.calls)]) !== JSON.stringify(want)) red.push(`${name}: asked ${got.calls.join(' → ') || 'nobody'}`);
        if (c.pays) {
          const model = PROVIDERS[PAID]!.defaultModel;
          if (got.lines.length !== 1 || !got.lines[0]!.includes(`유료 ${PAID}(${model})`)) red.push(`${name}: the caller read «${got.lines.join(' | ')}»`);
          for (const [where, r] of [['log', got.rows], ['spend file', got.spend]] as const)
            if (r.length !== 1 || r[0]!.from !== KEYLESS || r[0]!.provider !== PAID || r[0]!.usd !== PRICE || !r[0]!.model) red.push(`${name}: ${where} has ${JSON.stringify(r)}`);
        } else {
          if (got.lines.length || got.rows.length || got.spend.length) red.push(`${name}: says it paid`);
          if (c.otherAnswers ? got.answer !== `answer of ${OTHER}` : !(got.answer.startsWith('[LLM PROVIDER BLOCKED]') && got.answer.includes(PAID) && got.answer.includes('/model'))) red.push(`${name}: ended with «${got.answer.slice(0, 200)}»`);
        }
      }
      return red.length ? simWorldFailure(`${red.join('\n')}\n${JSON.stringify(out)}`) : { ok: true };
    } finally {
      resetElanousConfigDir();
      for (const k of ENV) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
      resetUserConfig(); resetLlmAccountPackCache();
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
