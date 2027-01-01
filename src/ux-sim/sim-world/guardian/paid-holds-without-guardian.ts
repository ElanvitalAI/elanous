// PAID-HOLDS-WITHOUT-GUARDIAN — the hourly paid stop hangs on the guardian's phase; a guardian that stood still took it along. Real pack ·
// real fuel pass · real decision · real sender; only the usage answers, the clock and the network are played.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { gp } from '../../../guardian-agent/def.js';
import type { UsageAccount } from '../../../guardian-agent/fuel.js';
import { runFuelPhase } from '../../../guardian-agent/fuel-phase-run.js';
import { loadIncidentPolicy, type IncidentIo } from '../../../kit/incident/index.js';
import { loadLlmAccountPack, resetLlmAccountPackCache } from '../../../kit/resource-facts/llm-accounts.js';
import { resetLlmDecisionCache } from '../../../kit/resource-facts/llm-decide.js';
import { llmAccountsViewYaml } from '../../../kit/resource-facts/llm-pack.js';
import { resetStateWatchMemo, setConsumerWatchIo, STATE_STALE_OWNER } from '../../../kit/resource-facts/llm-state-watch.js';
import { paidSpendStop, resetPaidStopMemo } from '../../../kit/resource-facts/paid-stop.js';
import { dayKey } from '../../../loop-agent/journal.js';
import { fetchApiWithRetry } from '../../../session-runtime/retry-api.js';
import { llmUsageCachePath } from '../../../statusline/sources/llm-usage.js';
import { createFakeFetchDevice } from '../../fake-fetch.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const PAID = 'https://openrouter.ai/api/v1/chat/completions';
const SUBSCRIPTION = 'https://chatgpt.com/backend-api/codex/responses';
const MIN = 60_000;
const byKey = (usd: number | null): UsageAccount => ({ provider: 'openrouter', account: 'default', usedPercent: null, ...(usd === null ? { status: 'error' } : { spentTodayUsd: usd, status: 'unknown' }) } as UsageAccount);
const byBalance = (leftUsd: number): UsageAccount => ({ provider: 'openrouter', account: 'default', usedPercent: null, leftUsd, status: 'ok' } as UsageAccount);

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = mkdtempSync(join(tmpdir(), 'paid-silent-'));
  const env: Record<string, string> = { LLM_ACCOUNT_POLICY_PACK: join(root, 'pack.yaml'), LLM_ACCOUNT_POLICY_OVERLAY: join(root, 'overlay.yaml'), RESOURCE_FACTS_LEDGER: join(root, 'hq.jsonl'),
    ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit' };
  const saved = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
  writeFileSync(env.LLM_ACCOUNT_POLICY_PACK!, llmAccountsViewYaml(join(import.meta.dir, '../../../../graphs/policies/llm')));
  // The runner's own `--config-dir` wins over ELANOUS_STATE_DIR, and the seeds of one run share it.
  const runRoot = getElanousConfigDirOverride(); setElanousConfigDir(root);
  Object.assign(process.env, env); resetLlmAccountPackCache(); resetLlmDecisionCache(); resetPaidStopMemo(); resetStateWatchMemo();
  const hits: Record<string, number> = { [PAID]: 0, [SUBSCRIPTION]: 0 };
  const device = createFakeFetchDevice(Object.keys(hits).map(url => ({ url, method: 'POST', response: () => { hits[url]!++; return new Response('ok', { status: 200 }); } })));
  const told: string[] = [];
  const incident: IncidentIo = { stateRoot: root, policy: loadIncidentPolicy().policy!, notify: n => { told.push(n.to); } };
  setConsumerWatchIo(incident);
  const file = llmUsageCachePath(root), guardianDir = join(root, 'loop-agents', 'guardian');
  try {
    const pack = loadLlmAccountPack().pack!, budget = pack.providers.openrouter!.accounts.default!.dailyCreditBudget!, old = pack.levels.stateMaxAgeMin!;
    const hourly = budget / 24 * gp('fuel_pace_trend_multiple');
    const guardian = (at: number, row: UsageAccount): void => {
      const now = new Date(at), sent: Record<string, string> = {};
      runFuelPhase({ now, day: dayKey(now, 'Asia/Seoul'), sent, mark: (k, v) => { sent[k] = v; }, credits: () => ({}), maintenance: () => false, raise: () => null, decided: () => null, journal: () => {},
        paceStateDir: root, ledgerPath: process.env.RESOURCE_FACTS_LEDGER!, usage: () => [row] } as Parameters<typeof runFuelPhase>[0]);
      resetLlmDecisionCache();
    };
    const record = (at: number, row: UsageAccount): void => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify({ ts: at, accounts: [row] })); };
    let runs = 0;
    const ask = (at: number, session = `new-${++runs}`, url = PAID): string => { resetLlmDecisionCache(); const s = paidSpendStop(url, () => ({ by: 'sim', run: session }), new Date(at)); return !s ? 'goes' : /spending record/u.test(s.message) ? 'limit' : /no new paid run/u.test(s.message) ? 'unread' : 'guardian'; };
    const seen: Record<string, unknown> = {};

    const T0 = Date.parse('2026-12-25T01:00:00Z');
    guardian(T0, byKey(0)); guardian(T0 + 5 * MIN, byKey(hourly * 0.01));
    seen.lives = ask(T0 + 6 * MIN, 'began-before');
    // From here the guardian stands still. Little is spent: nothing is held.
    record(T0 + 61 * MIN, byKey(hourly * 0.5));
    seen.little = [ask(T0 + 62 * MIN), told.length];
    // The spending passes the hourly line: the next paid start is refused, a subscription is not.
    record(T0 + 66 * MIN, byKey(hourly * 2));
    seen.hourly = [ask(T0 + 67 * MIN), ask(T0 + 67 * MIN, undefined, SUBSCRIPTION)];
    // Nothing more is spent: the average falls under the line and it lets go by itself.
    record(T0 + 200 * MIN, byKey(hourly * 2));
    seen.back = ask(T0 + 201 * MIN);
    // The day's limit holds too, although the guardian's last count is frozen under it.
    record(T0 + 210 * MIN, byKey(budget + 1));
    seen.day = ask(T0 + 211 * MIN);
    // The record itself: too old · no answer from the key · damaged. A run that began before goes on, no new one begins, subscriptions go.
    const later = T0 + (212 + old) * MIN;
    seen.unread = [ask(later), ask(later, 'began-before'), ask(later, undefined, SUBSCRIPTION)];
    record(later, byKey(null)); seen.noAnswer = ask(later);
    writeFileSync(file, '{'); seen.damaged = ask(later);
    // The next day: the guardian left no reading of it, the key's own day began at 00:00 UTC.
    const next = Date.parse('2026-12-26T01:30:00Z');
    record(next, byKey(hourly * 2)); const fast = ask(next + MIN);
    record(next, byKey(hourly)); seen.nextDay = [fast, ask(next + MIN)];
    seen.told = [...new Set(told)].length === told.length ? told : ['twice', ...told];

    // The guardian comes back: its own judgement counts again.
    guardian(next + 5 * MIN, byKey(hourly)); seen.guardianBack = ask(next + 6 * MIN);
    // Its ledger cannot be read, by a process that never read it. Where no guardian ever ran (a customer's PC) that stops nothing.
    process.env.RESOURCE_FACTS_LEDGER = join(root, 'broken.jsonl'); writeFileSync(process.env.RESOURCE_FACTS_LEDGER, '{"event":"llm-state","at":1}\n'); resetPaidStopMemo();
    const customer = ask(next + 7 * MIN);
    mkdirSync(guardianDir, { recursive: true });
    seen.broken = [customer, ask(next + 7 * MIN), ask(next + 7 * MIN, undefined, SUBSCRIPTION)];

    // The real sender on the real clock, with a balance that can be read.
    process.env.RESOURCE_FACTS_LEDGER = join(root, 'sender.jsonl'); resetLlmDecisionCache(); resetPaidStopMemo();
    const now = Date.now(), silent = (old + 15) * MIN;
    guardian(now - silent - 10 * MIN, byBalance(budget * 2)); guardian(now - silent, byBalance(budget * 2));
    record(now, byBalance(budget * 2 - hourly * 3));
    const send = (url: string, provider: string) => fetchApiWithRetry(url, { method: 'POST' }, { provider, errorPrefix: 'sim', maxAttempts: 3, callContext: { model: 'm-paid' } }).then(() => 'went', (e: Error) => /paid calls are off/u.test(e.message) ? 'held' : e.message);
    seen.sender = [await send(PAID, 'openrouter'), hits[PAID], await send(SUBSCRIPTION, 'codex'), hits[SUBSCRIPTION]];
    ctx.recorder.event('paid-holds-without-guardian', seen);

    const want = { lives: 'goes', little: ['goes', 1], hourly: ['limit', 'goes'], back: 'goes', day: 'limit', unread: ['unread', 'goes', 'goes'], noAnswer: 'unread', damaged: 'unread',
      nextDay: ['limit', 'goes'], told: [STATE_STALE_OWNER], guardianBack: 'goes', broken: ['goes', 'unread', 'goes'], sender: ['held', 0, 'went', 1] };
    const wrong = Object.entries(want).filter(([k, v]) => JSON.stringify(seen[k]) !== JSON.stringify(v)).map(([k]) => k);
    return wrong.length ? { ok: false, reason: `not as it should be: ${wrong.join(', ')}`, diff: JSON.stringify(seen) } : { ok: true };
  } finally {
    device.restore(); if (runRoot === undefined) resetElanousConfigDir(); else setElanousConfigDir(runRoot); setConsumerWatchIo(null); resetStateWatchMemo(); resetPaidStopMemo();
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    resetLlmAccountPackCache(); resetLlmDecisionCache(); rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'PAID-HOLDS-WITHOUT-GUARDIAN', title: 'While the guardian stands still the paid limits are measured from the spending record, and without one no new paid run begins', run },
];
