// PAID-CAP-SEES-KEY-SPEND — 12-22 the OpenRouter key was changed for one that may not read the balance; the daily limit then measured
// nothing for two days, and a call that named its paid model never asked the limit anyway. Real pack · real fuel pass · real decision ·
// real sender; only the usage answers and the network are played.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { debug } from '../../../debug/log.js';
import { gp } from '../../../guardian-agent/def.js';
import { runFuelPhase, type FuelPhasePorts } from '../../../guardian-agent/fuel-phase-run.js';
import { paidBackBy, SPEND_UNREAD_INCIDENT } from '../../../kit/resource-facts/key-spend.js';
import { loadIncidentPolicy, readIncidents, tick, type IncidentIo } from '../../../kit/incident/index.js';
import { loadLlmAccountPack, resetLlmAccountPackCache } from '../../../kit/resource-facts/llm-accounts.js';
import { resetLlmDecisionCache } from '../../../kit/resource-facts/llm-decide.js';
import { setOverride } from '../../../kit/resource-facts/llm-override.js';
import { llmAccountsViewYaml } from '../../../kit/resource-facts/llm-pack.js';
import { dayKey } from '../../../loop-agent/journal.js';
import { withLlmCallContext } from '../../../session-runtime/llm-call-gateway.js';
import { fetchApiWithRetry } from '../../../session-runtime/retry-api.js';
import { createFakeFetchDevice } from '../../fake-fetch.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const PAID = 'https://openrouter.ai/api/v1/chat/completions';
const SUBSCRIPTION = 'https://chatgpt.com/backend-api/codex/responses';
const CLASS_RELAY = 'https://class-relay.sim/llm/openrouter/v1/chat/completions';
const ID = 'openrouter:default';
const TZ = 'Asia/Seoul';
const hhmm = (at: number) => new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }).format(at);

/** The days of this scene, moved by whole days so that they lie ahead of today. A guardian state that is older than `state_max_age_min` is read as
 *  unknown and its phase is not applied, so a scene on fixed days turns red once they are over. */
const DAY = 86_400_000, MOVED = Math.max(0, Math.ceil((Date.now() - Date.parse('2026-12-22T00:00:00Z')) / DAY)) * DAY;
const ahead = (at: string): string => new Date(Date.parse(at) + MOVED).toISOString();

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = mkdtempSync(join(tmpdir(), 'paid-cap-'));
  const env: Record<string, string> = { LLM_ACCOUNT_POLICY_PACK: join(root, 'pack.yaml'), LLM_ACCOUNT_POLICY_OVERLAY: join(root, 'overlay.yaml'), RESOURCE_FACTS_LEDGER: join(root, 'hq.jsonl'),
    ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit' };
  const saved = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
  writeFileSync(env.LLM_ACCOUNT_POLICY_PACK!, llmAccountsViewYaml(join(import.meta.dir, '../../../../graphs/policies/llm')));
  Object.assign(process.env, env); resetLlmAccountPackCache(); resetLlmDecisionCache();
  const hits: Record<string, number> = { [PAID]: 0, [SUBSCRIPTION]: 0, [CLASS_RELAY]: 0 };
  const device = createFakeFetchDevice(Object.keys(hits).map(url => ({ url, method: 'POST', response: () => { hits[url]!++; return new Response('ok', { status: 200 }); } })));
  const stopped: unknown[] = [];
  const off = debug.registerSink({ name: 'paid-cap', emit(rec) {
    const d = rec.data as { by?: string; model?: string; provider?: string } | undefined;
    if (rec.category === 'llm.call' && rec.event === 'paid-stopped-trace') stopped.push([d?.by, d?.model, d?.provider]);
  } });
  const seen: Record<string, unknown> = {};
  try {
    const budget = loadLlmAccountPack().pack!.providers.openrouter!.accounts.default!.dailyCreditBudget!;
    const sent: Record<string, string> = {}; const told: string[] = []; const said: string[] = [];
    const incident: IncidentIo = { stateRoot: root, policy: loadIncidentPolicy().policy!, notify: n => { told.push(n.to); } };
    /** One fuel pass: what the key says it spent in its own day (null = the reading failed) · `leftUsd` = the balance, when it can be read. */
    const pass = (at: string, keyUsd: number | null, leftUsd?: number): readonly string[] => {
      const now = new Date(at);
      const ports: FuelPhasePorts = { now, day: dayKey(now, TZ), sent, mark: (k, v) => { sent[k] = v; }, credits: (): Record<string, number> => (leftUsd !== undefined ? { [ID]: leftUsd } : {}), maintenance: () => false, raise: () => null, decided: () => null, journal: () => {}, announce: (_k, body) => { said.push(body); },
        paceStateDir: root, ledgerPath: process.env.RESOURCE_FACTS_LEDGER!, creditBurn: { incident, alert: () => true },
        usage: () => [leftUsd !== undefined ? { provider: 'openrouter', account: 'default', usedPercent: null, leftUsd, status: 'ok' } : keyUsd === null ? { provider: 'openrouter', account: 'default', usedPercent: null, status: 'error' }
          : { provider: 'openrouter', account: 'default', usedPercent: null, spentTodayUsd: keyUsd, status: 'unknown' }] };
      const r = runFuelPhase(ports); resetLlmDecisionCache();
      return r.plan!.spendUnread;
    };
    const send = (url: string, by: string, provider = 'openrouter') => withLlmCallContext({ requestedBy: by, selectionSource: 'explicit' },
      () => fetchApiWithRetry(url, { method: 'POST' }, { provider, errorPrefix: 'sim', maxAttempts: 3, callContext: { model: 'm-paid' } }).then(() => 'went', (e: Error) => e.message));

    pass(ahead('2026-12-23T22:00:00Z'), 1);                       // 07:00 in Seoul: a little spent
    seen.under = [await send(PAID, 'loop-agent:sim'), hits[PAID]];
    pass(ahead('2026-12-23T22:05:00Z'), budget + 1);              // the key's own count passed the limit
    seen.over = [await send(PAID, 'loop-agent:sim'), hits[PAID]];
    seen.others = [await send(SUBSCRIPTION, 'loop-agent:sim', 'codex'), await send(CLASS_RELAY, 'class-seat')];
    seen.daySaid = said.map(s => /늦어도 (.+?) 쯤/u.exec(s)?.[1] ?? s);
    pass(ahead('2026-12-24T00:05:00Z'), 0.5);                     // 09:05: the key's day began again, ours did not
    seen.secondHalf = [await send(PAID, 'tab:sim'), hits[PAID]];
    pass(ahead('2026-12-24T15:05:00Z'), 0.6);                     // 00:05 of our next day: back by itself
    seen.nextDay = [await send(PAID, 'loop-agent:sim'), hits[PAID]];
    const unread = ['15:10', '15:20', '15:30', '15:40', '15:50'].map(t => pass(ahead(`2026-12-24T${t}:00Z`), null));
    seen.unread = [unread.every(u => u.includes(`${ID}:credits`)), told.length, readIncidents(incident).filter(i => i.key === SPEND_UNREAD_INCIDENT && i.state !== 'resolved').length];
    // The guardian found it and owns it, so it is a row with a clock and no letter to itself (#57835). Left alone, the clock tells the coordinator, once.
    const row = readIncidents(incident).find(i => i.key === SPEND_UNREAD_INCIDENT)!;
    for (const min of [1, 2]) tick(incident, new Date(Date.parse(row.meta.deadlineAt) + min * 60_000));
    seen.climbed = [told.length, told[0] === row.meta.coordinator, row.meta.coordinator !== row.owner];
    seen.whileUnread = [await send(PAID, 'loop-agent:sim'), hits[PAID]]; // «not measured» is not «off»
    pass(ahead('2026-12-24T15:55:00Z'), 0.7);
    seen.readAgain = readIncidents(incident).filter(i => i.key === SPEND_UNREAD_INCIDENT).map(i => i.state);
    pass(ahead('2026-12-24T16:00:00Z'), budget + 2);
    seen.overAgain = [await send(PAID, 'loop-agent:sim'), hits[PAID]];
    // The day the key is changed: the balance showed over half the limit since midnight, then the new reading counts the same calls.
    process.env.RESOURCE_FACTS_LEDGER = join(root, 'switch.jsonl'); resetLlmDecisionCache();
    pass(ahead('2026-12-24T15:05:00Z'), null, 2 * budget); pass(ahead('2026-12-24T23:50:00Z'), null, 1.45 * budget);
    pass(ahead('2026-12-24T23:55:00Z'), 0.55 * budget);
    seen.switched = [await send(PAID, 'loop-agent:sim'), hits[PAID]];
    // Over the hourly pace, far under the day's limit: it stops, and lets go by itself once the average is back under the line.
    process.env.RESOURCE_FACTS_LEDGER = join(root, 'pace.jsonl'); resetLlmDecisionCache();
    for (const k of Object.keys(sent)) delete sent[k];
    said.length = 0;
    const T0 = Date.parse(ahead('2026-12-25T01:00:00Z')), PASS_MIN = 5;
    const hourly = budget / 24 * gp('fuel_pace_trend_multiple'), burst = hourly * 1.2;   // spent in the first 15 minutes, then nothing
    let stoppedAt: number | null = null, backAt: number | null = null;
    for (let min = 0; min <= 120; min += PASS_MIN) {
      pass(new Date(T0 + min * 60_000).toISOString(), burst * Math.min(1, min / 15));
      const before = hits[PAID]!, went = await send(PAID, 'loop-agent:pace') === 'went';
      if (went !== (hits[PAID]! > before)) return { ok: false, reason: 'a held call reached the network', diff: String(min) };
      if (!went && stoppedAt === null) { stoppedAt = min; seen.paceOthers = [await send(SUBSCRIPTION, 'loop-agent:sim', 'codex'), await send(CLASS_RELAY, 'class-seat')]; }
      if (went && stoppedAt !== null) backAt ??= min;
      if (!went && backAt !== null) backAt = Number.NaN;
    }
    // The average since the burst began falls under the line after burst ÷ hourly hours; the next pass after that lets go.
    seen.pace = [stoppedAt, backAt, Math.ceil(burst / hourly * 60 / PASS_MIN) * PASS_MIN];
    seen.paceBackBy = [/늦어도 (.+?) 쯤/u.exec(said[0] ?? '')?.[1], hhmm(T0 + (backAt ?? 0) * 60_000)];
    // Just after our midnight, the key's own day still over the limit: it ends when that day does, 09:00 here. A balance at its floor ends by no clock.
    const by = (level: 'L2' | 'L3') => paidBackBy({ id: ID, budget, dwellMs: 0, now: new Date(ahead('2026-12-24T15:05:00Z')), dayOf: at => dayKey(at, TZ), levels: { [`${ID}:credits`]: { level, since: '', remainingPercent: null } },
      credits: { [`${ID}:credits`]: { day: ahead('2026-12-25T00:00:00Z').slice(0, 10), startBalance: 0, balance: 0, spent: budget + 1, key: { utcDay: ahead('2026-12-24T00:00:00Z').slice(0, 10), usd: budget + 1, sinceMidnight: 0.1 } } } });
    seen.otherEnds = [hhmm(+by('L2')!), by('L3')];
    seen.paceSaid = said.map(s => s.includes('멈췄다') ? 'stopped' : s.includes('다시 간다') ? 'back' : s);
    const atPace = hits[PAID]!;
    // A person switched it off as well: the limit's end is not the end, so no time is told.
    process.env.RESOURCE_FACTS_LEDGER = join(root, 'person.jsonl'); resetLlmDecisionCache();
    for (const k of Object.keys(sent)) delete sent[k];
    said.length = 0;
    setOverride({ by: 'OP', scope: `${ID}:credits`, action: 'credits_deny', why: 'sim', now: new Date(ahead('2026-12-26T01:00:00Z')) }, process.env.RESOURCE_FACTS_LEDGER);
    pass(ahead('2026-12-26T01:05:00Z'), budget + 1);
    seen.personSaid = said.map(s => s.includes('언제일지는 모른다'));
    // A customer's PC: its own key, no guardian — another ledger with nothing judged in it.
    process.env.RESOURCE_FACTS_LEDGER = join(root, 'customer.jsonl'); resetLlmDecisionCache();
    seen.customer = [await send(PAID, 'customer'), hits[PAID]! - atPace];
    seen.stopped = stopped.filter(r => (r as string[])[0] !== 'loop-agent:pace');
    ctx.recorder.event('paid-cap-sees-key-spend', seen);

    const held = (v: unknown): boolean => /paid calls are off/u.test(String((v as unknown[])[0]));
    const is = (v: unknown, want: unknown): boolean => JSON.stringify(v) === JSON.stringify(want);
    const wrong = !is(seen.under, ['went', 1]) ? 'under the limit a paid call must go'
      : !held(seen.over) || (seen.over as number[])[1] !== 1 ? 'over the limit a paid call left'
      : !is(seen.others, ['went', 'went']) ? 'a subscription or the class relay was held too'
      : !held(seen.secondHalf) || (seen.secondHalf as number[])[1] !== 1 ? 'the limit was spent twice in one operator day'
      : !is(seen.nextDay, ['went', 2]) ? 'it did not come back by itself'
      : !is(seen.unread, [true, 0, 1]) ? 'an unread spend must be one row of its owner'
      : !is(seen.climbed, [1, true, true]) ? 'an unread spend that is left alone must be told to the coordinator exactly once'
      : !is(seen.whileUnread, ['went', 3]) ? 'an unread spend must stop nothing'
      : !is(seen.readAgain, ['resolved']) ? 'the notice did not close when the spend was read again'
      : !held(seen.overAgain) || (seen.overAgain as number[])[1] !== 3 ? 'after reading again the limit must hold'
      : !is(seen.switched, ['went', 4]) ? 'the same calls were counted twice when the key was changed'
      : !is(seen.pace, [15, (seen.pace as number[])[2], 75]) ? 'the hourly stop did not start or let go when the policy numbers say'
      : !is(seen.paceSaid, ['stopped', 'back']) ? 'the hourly stop must be told once and its end once'
      : !is(seen.daySaid, ['내일 00:00']) ? 'the stop of the day must say when it ends'
      : (seen.paceBackBy as string[])[0] !== (seen.paceBackBy as string[])[1] ? 'the hourly stop said another end than it had'
      : !is(seen.otherEnds, ['09:00', null]) ? "the key's own day or a floor gave a wrong end"
      : !is(seen.personSaid, [true]) ? 'it gave a time though a person had switched paid calls off'
      : !is(seen.paceOthers, ['went', 'went']) ? 'the hourly stop held a subscription or the class relay'
      : !is(seen.customer, ['went', 1]) ? "a customer's own key was held"
      : !is(seen.stopped, [['loop-agent:sim', 'm-paid', 'openrouter'], ['tab:sim', 'm-paid', 'openrouter'], ['loop-agent:sim', 'm-paid', 'openrouter']]) ? 'a stopped call left no row that names it' : null;
    return wrong ? { ok: false, reason: wrong, diff: JSON.stringify(seen) } : { ok: true };
  } finally {
    device.restore(); off();
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    resetLlmAccountPackCache(); resetLlmDecisionCache(); rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'PAID-CAP-SEES-KEY-SPEND', title: 'The daily paid limit counts what the key spent and stops the next paid call, whoever makes it', run },
];
