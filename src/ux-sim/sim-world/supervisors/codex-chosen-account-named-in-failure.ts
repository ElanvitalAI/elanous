// CODEX-CHOSEN-ACCOUNT-NAMED-IN-FAILURE — A chat or loop turn names the codex account that failed, so only that one is held
import { spyOn } from 'bun:test';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeQuotaSignal } from '../../../budget/codex-reset-credit-state.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import * as brainLive from '../../../kit/brain-door/live.js';
import { brainHeldHere, reportLlmProviderFailure } from '../../../kit/brain-door/llm-hook.js';
import { codexAccountRefusalOf } from '../../../kit/resource-facts/codex-account-refusal.js';
import { getProviderForConfig, PROVIDERS, streamLLM } from '../../../llm.js';
import { decideCodexRotation } from '../../../oauth/codex-account-rotation.js';
import { withCodexAccountOverride } from '../../../oauth/codex-account-override.js';
import { _resetCodexRotationPinForTesting, _setRotationConfigReaderForTesting, resolveCodexAccountForRun } from '../../../oauth/codex-account-store.js';
import { resetUserConfig, setUserConfigOverlay } from '../../../user-config.js';
import type { UserConfig } from '../../../user-config/types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

let simRunLock: Promise<unknown> = Promise.resolve();

const ENV_KEYS = [
  'NODE_ENV', 'ELANOUS_TEST_RUNNER', 'ELANOUS_CONFIG_PATH', 'ELANOUS_STATE_DIR', 'ELANOUS_STATE_DIR_SOURCE',
  'ELANOUS_LLM_MODE', 'ELANOUS_CODEX_ACCOUNT', 'CODEX_HOME', 'ELANOUS_REMOTE_CODEX_ACCESS_ONLY',
  'ELANOUS_REMOTE_CODEX_MIRROR_PATH', 'ELANOUS_RUN_ID', 'RESOURCE_FACTS_LEDGER', 'OPENAI_API_KEY',
] as const;

const makeJwt = (expSec: number, tag: string) =>
  `e30.${Buffer.from(JSON.stringify({ exp: expSec, sub: tag })).toString('base64url')}.${tag}`;

function sseOkResponse(text: string): Response {
  const body = [
    `data: ${JSON.stringify({ type: 'response.output_text.delta', delta: text })}\n\n`,
    `data: ${JSON.stringify({ type: 'response.completed', response: { id: `resp_${text}`, usage: { input_tokens: 1, output_tokens: 1 } } })}\n\n`,
  ].join('');
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CODEX-CHOSEN-ACCOUNT-NAMED-IN-FAILURE',
    title: 'A chat or loop turn names the codex account that failed, so only that one is held',
    async run(ctx) {
      const runOnce = async () => {
      const saved = Object.fromEntries(ENV_KEYS.map(k => [k, process.env[k]]));
      const savedFetch = globalThis.fetch;
      const root = join(ctx.universeRoot, 'codex-chosen-account');
      mkdirSync(root, { recursive: true });
      const homeDefault = join(root, 'home-default');
      const homeTeam = join(root, 'home-team');
      const homeThird = join(root, 'home-third');
      for (const h of [homeDefault, homeTeam, homeThird]) {
        mkdirSync(h, { recursive: true });
      }
      _setRotationConfigReaderForTesting(() => ({}));

      const expSec = Math.floor((Date.now() + 4 * 3600_000) / 1000);
      const expiresAt = expSec * 1000;
      const tokDefault = makeJwt(expSec, 'acct-default');
      const tokTeam = makeJwt(expSec, 'acct-team');
      const tokThird = makeJwt(expSec, 'acct-third');
      const accountByToken = new Map<string, string>([
        [tokDefault, 'default'],
        [tokTeam, 'team'],
        [tokThird, 'third'],
      ]);

      writeFileSync(join(root, 'auth.json'), JSON.stringify({
        version: 1,
        providers: {
          'openai-codex': { authMode: 'chatgpt', codexHome: homeDefault, tokens: { accessToken: tokDefault, refreshToken: 'r1', expiresAt, tokenType: 'Bearer' } },
          'openai-codex:team': { authMode: 'chatgpt', codexHome: homeTeam, tokens: { accessToken: tokTeam, refreshToken: 'r2', expiresAt, tokenType: 'Bearer' } },
          'openai-codex:third': { authMode: 'chatgpt', codexHome: homeThird, tokens: { accessToken: tokThird, refreshToken: 'r3', expiresAt, tokenType: 'Bearer' } },
        },
      }));
      writeFileSync(join(root, 'config.json'), JSON.stringify({ llm: { provider: 'openai-codex' } }));

      const makeDoor = (name: string) => {
        const ledgerPath = join(root, `${name}.jsonl`);
        const door = new brainLive.BrainDoor({
          ledgerPath,
          now: () => Date.now(),
          gradeSteps: () => [],
          append: fact => appendFileSync(ledgerPath, `${JSON.stringify(fact)}\n`),
          buildFacts: () => ({ usage: [], caps: {}, defaultCapPct: 95, pace: {}, routerUses: {}, routerRoutes: {} }),
        });
        return { door, ledgerPath };
      };

      let activeDoor = makeDoor('door-1');
      const doorSpy = spyOn(brainLive, 'liveBrainDoor').mockImplementation(() => activeDoor.door);
      const overlay = setUserConfigOverlay(cfg => ({
        ...cfg,
        llm: { ...cfg.llm, provider: 'openai-codex', fallbackChain: [], codexTokenOwnerHost: 'synthetic-owner' },
        hq: { ...cfg.hq, hostName: 'synthetic-owner' },
      }));

      const runAbort = new AbortController();
      try {
        for (const k of ENV_KEYS) delete process.env[k];
        setElanousConfigDir(root);
        Object.assign(process.env, {
          NODE_ENV: 'test',
          ELANOUS_TEST_RUNNER: '1',
          ELANOUS_CONFIG_PATH: join(root, 'config.json'),
          ELANOUS_STATE_DIR: root,
          ELANOUS_STATE_DIR_SOURCE: 'explicit',
          ELANOUS_LLM_MODE: 'real',
          CODEX_HOME: homeDefault,
          RESOURCE_FACTS_LEDGER: activeDoor.ledgerPath,
        });
        resetUserConfig();
        for (const h of [homeDefault, homeTeam, homeThird]) {
          writeQuotaSignal(undefined, 10, h);
        }

        // 1. Unnamed turn timeout holds only the chosen account ('default'), and the next unnamed turn goes on with another ('team').
        let fetchMode: 'timeout-default-ok-team' | 'concurrent-barrier' | 'timeout-all' | 'quota-429' | 'policy-wide' = 'timeout-default-ok-team';
        let arrivedConcurrent = 0;
        let releaseConcurrent!: () => void;
        const concurrentBarrier = new Promise<void>(resolve => { releaseConcurrent = resolve; });
        const observedAccounts: string[] = [];
        const abortHangingFetch = (init: RequestInit | undefined, resolve: (r: Response) => void, reject: (e: unknown) => void) => {
          runAbort.signal.addEventListener('abort', () => resolve(new Response('', { status: 400 })), { once: true });
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
        };

        globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          if (runAbort.signal.aborted) {
            return new Response('', { status: 400 });
          }
          const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
          if (!url.includes('/responses') && !url.includes('/chat/completions')) {
            return new Response('', { status: 404 });
          }
          const auth = new Headers(init?.headers).get('authorization') ?? '';
          const token = auth.replace(/^Bearer\s+/i, '');
          const acct = accountByToken.get(token) ?? 'unknown';
          observedAccounts.push(acct);

          if (fetchMode === 'timeout-default-ok-team') {
            if (observedAccounts.length === 1) {
              return await new Promise<Response>((resolve, reject) => {
                abortHangingFetch(init, resolve, reject);
              });
            }
            return sseOkResponse(`ok-from-${acct}`);
          }
          if (fetchMode === 'concurrent-barrier') {
            arrivedConcurrent++;
            if (arrivedConcurrent >= 2) releaseConcurrent();
            await concurrentBarrier;
            return await new Promise<Response>((resolve, reject) => {
              abortHangingFetch(init, resolve, reject);
            });
          }
          if (fetchMode === 'timeout-all') {
            return await new Promise<Response>((resolve, reject) => {
              abortHangingFetch(init, resolve, reject);
            });
          }
          if (fetchMode === 'quota-429') {
            return new Response(JSON.stringify({ error: { message: '429 usage_limit_reached: quota exhausted' } }), { status: 429 });
          }
          return new Response(JSON.stringify({ error: { message: 'blocked by policy' } }), { status: 403 });
        }) as typeof fetch;

        let turn1Err = '';
        const turn1Abort = new AbortController();
        try {
          // source: 내부 문서 `SIMKIT` (bounded timeout for fast deterministic sim)
          await streamLLM([{ role: 'user', content: 'unnamed turn 1' }], () => {}, {
            initialProvider: PROVIDERS['openai-codex'],
            model: 'gpt-5',
            streamTotalTimeoutMs: 1500,
            signal: turn1Abort.signal,
          });
        } catch (err) {
          turn1Err = err instanceof Error ? err.message : String(err);
        } finally {
          turn1Abort.abort();
        }

        const chosen1 = observedAccounts[0];
        const otherAccount = chosen1 === 'default' ? 'team' : 'default';
        const holdChosen1 = chosen1 ? brainHeldHere('openai-codex', chosen1) : null;
        const holdOtherAfterTurn1 = brainHeldHere('openai-codex', otherAccount);
        const holdAllAfterTurn1 = brainHeldHere('openai-codex', '*');
        ctx.recorder.event('unnamed-timeout', {
          turn1Err,
          chosen: chosen1,
          holdChosen1: Boolean(holdChosen1),
          holdOther: Boolean(holdOtherAfterTurn1),
          holdAll: Boolean(holdAllAfterTurn1),
        });
        if (!turn1Err || !chosen1 || chosen1 === 'unknown' || !holdChosen1 || holdOtherAfterTurn1 !== null || holdAllAfterTurn1 !== null) {
          return simWorldFailure('Unnamed turn timeout must hold only the chosen account', JSON.stringify({
            turn1Err, observedAccounts, holdChosen1, holdOtherAfterTurn1, holdAllAfterTurn1,
          }));
        }

        const turn2Out = await streamLLM([{ role: 'user', content: 'unnamed turn 2' }], () => {}, {
          initialProvider: PROVIDERS['openai-codex'],
          model: 'gpt-5',
        });
        const chosen2 = observedAccounts[1];
        ctx.recorder.event('unnamed-next-turn', { chosen: chosen2, turn2Out });
        if (!chosen2 || chosen2 === chosen1 || turn2Out !== `ok-from-${chosen2}`) {
          return simWorldFailure('Next unnamed turn must rotate to another healthy account', JSON.stringify({
            observedAccounts, turn2Out,
          }));
        }

        // 2. Two turns at once on two accounts: each failure carries its own account.
        activeDoor = makeDoor('door-2-concurrent');
        process.env.RESOURCE_FACTS_LEDGER = activeDoor.ledgerPath;
        fetchMode = 'concurrent-barrier';
        const concurrentAbort = new AbortController();
        const [resA, resB] = await Promise.allSettled([
          // source: 내부 문서 `SIMKIT` (bounded timeout for fast deterministic sim)
          withCodexAccountOverride('default', () => streamLLM([{ role: 'user', content: 'concurrent A' }], () => {}, {
            initialProvider: PROVIDERS['openai-codex'],
            model: 'gpt-5',
            streamTotalTimeoutMs: 1500,
            signal: concurrentAbort.signal,
          })),
          // source: 내부 문서 `SIMKIT` (bounded timeout for fast deterministic sim)
          withCodexAccountOverride('team', () => streamLLM([{ role: 'user', content: 'concurrent B' }], () => {}, {
            initialProvider: PROVIDERS['openai-codex'],
            model: 'gpt-5',
            streamTotalTimeoutMs: 1500,
            signal: concurrentAbort.signal,
          })),
        ]);
        concurrentAbort.abort();
        const rowsConcurrent = readFileSync(activeDoor.ledgerPath, 'utf8')
          .trim()
          .split('\n')
          .filter(Boolean)
          .map(line => JSON.parse(line) as { account?: string; fact?: string });
        const recordedAccounts = rowsConcurrent.filter(r => r.fact === 'fail').map(r => r.account).sort();
        const holdThirdConcurrent = brainHeldHere('openai-codex', 'third');
        const holdAllConcurrent = brainHeldHere('openai-codex', '*');
        ctx.recorder.event('concurrent-failures', {
          statusA: resA.status,
          statusB: resB.status,
          recordedAccounts,
          holdThird: Boolean(holdThirdConcurrent),
          holdAll: Boolean(holdAllConcurrent),
        });
        if (resA.status !== 'rejected' || resB.status !== 'rejected'
          || JSON.stringify(recordedAccounts) !== JSON.stringify(['default', 'team'])
          || holdThirdConcurrent !== null || holdAllConcurrent !== null) {
          return simWorldFailure('Two concurrent turns must each record their own account without holding others', JSON.stringify({
            recordedAccounts, holdThirdConcurrent, holdAllConcurrent,
          }));
        }

        // 3. A failure whose account is really unknown still holds all.
        activeDoor = makeDoor('door-3-unknown');
        process.env.RESOURCE_FACTS_LEDGER = activeDoor.ledgerPath;
        const savedAuthJson = readFileSync(join(root, 'auth.json'), 'utf8');
        writeFileSync(join(root, 'auth.json'), JSON.stringify({ version: 1, providers: {} }));
        fetchMode = 'timeout-all';
        let unknownErr = '';
        const unknownAbort = new AbortController();
        try {
          const unknownProvider = getProviderForConfig({
            llm: { provider: 'openai-codex', apiKey: 'synthetic-unknown-account-key' },
            hq: {},
          } as UserConfig);
          // source: 내부 문서 `SIMKIT` (bounded timeout for fast deterministic sim)
          await streamLLM([{ role: 'user', content: 'unknown account fail' }], () => {}, {
            provider: unknownProvider,
            model: 'gpt-5',
            streamTotalTimeoutMs: 1500,
            signal: unknownAbort.signal,
          });
        } catch (err) {
          unknownErr = err instanceof Error ? err.message : String(err);
        } finally {
          unknownAbort.abort();
          writeFileSync(join(root, 'auth.json'), savedAuthJson);
        }
        const holdAllUnknown = brainHeldHere('openai-codex', '*');
        const holdThirdUnknown = brainHeldHere('openai-codex', 'third');
        ctx.recorder.event('unknown-account-failure', {
          unknownErr,
          holdAll: Boolean(holdAllUnknown),
          holdThird: Boolean(holdThirdUnknown),
          ledger: existsSync(activeDoor.ledgerPath) ? readFileSync(activeDoor.ledgerPath, 'utf8').trim() : 'missing',
        });
        if (!unknownErr || !holdAllUnknown || !holdThirdUnknown) {
          return simWorldFailure('Failure with genuinely unknown account must hold all accounts', JSON.stringify({
            unknownErr, holdAllUnknown, holdThirdUnknown,
          }));
        }

        // 4. A used-up quota and a refusal by policy keep the wide hold.
        activeDoor = makeDoor('door-4-quota');
        process.env.RESOURCE_FACTS_LEDGER = activeDoor.ledgerPath;
        fetchMode = 'quota-429';
        try {
          await withCodexAccountOverride('team', () => streamLLM([{ role: 'user', content: 'quota fail' }], () => {}, {
            initialProvider: PROVIDERS['openai-codex'],
            model: 'gpt-5',
          }));
        } catch { /* expected */ }
        const holdAllQuota = brainHeldHere('openai-codex', '*');
        const holdThirdQuota = brainHeldHere('openai-codex', 'third');

        activeDoor = makeDoor('door-4-policy');
        process.env.RESOURCE_FACTS_LEDGER = activeDoor.ledgerPath;
        fetchMode = 'policy-wide';
        try {
          await withCodexAccountOverride('team', () => streamLLM([{ role: 'user', content: 'policy fail' }], () => {}, {
            initialProvider: PROVIDERS['openai-codex'],
            model: 'gpt-5',
          }));
        } catch { /* expected */ }
        const holdAllPolicy = brainHeldHere('openai-codex', '*');
        const holdThirdPolicy = brainHeldHere('openai-codex', 'third');

        ctx.recorder.event('wide-holds-preserved', {
          holdAllQuota: Boolean(holdAllQuota),
          holdThirdQuota: Boolean(holdThirdQuota),
          holdAllPolicy: Boolean(holdAllPolicy),
          holdThirdPolicy: Boolean(holdThirdPolicy),
        });
        if (!holdAllQuota || !holdThirdQuota || !holdAllPolicy || !holdThirdPolicy) {
          return simWorldFailure('Quota exhaustion and unattributed policy refusal must keep the wide hold', JSON.stringify({
            holdAllQuota, holdThirdQuota, holdAllPolicy, holdThirdPolicy,
          }));
        }

        // 4b. A wide hold says nothing about one account: the run keeps its pin and every account stays a candidate. An account's own hold does count.
        const choose = (run: string): string => {
          try { return resolveCodexAccountForRun({ ...process.env, ELANOUS_RUN_ID: run }, { storePath: join(root, 'auth.json') }).name; }
          catch (e) { return `refused: ${String(e).slice(0, 160)}`; }
        };
        _resetCodexRotationPinForTesting();
        const named = ['default', 'team', 'third', 'fourth'], homeFourth = join(root, 'home-fourth');   // a fourth account, for this step only
        const threeAccounts = readFileSync(join(root, 'auth.json'), 'utf8'), store = JSON.parse(threeAccounts);
        store.providers['openai-codex:fourth'] = { authMode: 'chatgpt', codexHome: homeFourth, tokens: { accessToken: makeJwt(expSec, 'acct-fourth'), refreshToken: 'r4', expiresAt, tokenType: 'Bearer' } };
        mkdirSync(homeFourth, { recursive: true });
        writeFileSync(join(root, 'auth.json'), JSON.stringify(store));
        for (const h of [homeDefault, homeTeam, homeThird, homeFourth]) writeQuotaSignal(undefined, 10, h);
        activeDoor = makeDoor('door-4b-free');
        const before = choose('run-pin');
        activeDoor = makeDoor('door-4b-wide');
        reportLlmProviderFailure('openai-codex', 'gpt-5', '429 usage_limit_reached: quota exhausted', 'llm.turn', 'team');
        const wideNow = Boolean(brainHeldHere('openai-codex', before)), underWide = [choose('run-pin'), choose('run-new')];
        activeDoor = makeDoor('door-4b-own');
        reportLlmProviderFailure('openai-codex', 'gpt-5', 'request timed out', 'llm.turn', before);
        const underOwn = [choose('run-pin'), choose('run-newer')];
        // Every account held by its own failure (a busy host): the run keeps its pin and a new run still gets one of them. One free again: that one.
        for (const name of named) reportLlmProviderFailure('openai-codex', 'gpt-5', 'request timed out', 'llm.turn', name);
        const heldNow = named.filter(name => brainHeldHere('openai-codex', name));
        const pin = underOwn[0], allHeld = [choose('run-pin'), choose('run-late')];
        activeDoor = makeDoor('door-4b-one-free');
        for (const name of named.filter(n => n !== 'third')) reportLlmProviderFailure('openai-codex', 'gpt-5', 'request timed out', 'llm.turn', name);
        const oneFree = [choose('run-pin'), choose('run-latest')];
        _resetCodexRotationPinForTesting();
        ctx.recorder.event('wide-hold-keeps-accounts', { before, wideNow, underWide, underOwn, heldNow, pinKept: allHeld[0] === pin, allHeld, oneFree });
        writeFileSync(join(root, 'auth.json'), threeAccounts);
        if (!named.includes(before) || !wideNow || underWide[0] !== before || !named.includes(underWide[1]!) || underOwn.some(a => a === before || !named.includes(a))
          || heldNow.length !== 4 || allHeld[0] !== pin || allHeld.some(a => !named.includes(a)) || oneFree.some(a => a !== 'third')) {
          return simWorldFailure(`A wide hold must leave every account in the choice, an own hold only while another one is free: ${JSON.stringify({ before, wideNow, underWide, underOwn, heldNow, pin, allHeld, oneFree })}`);
        }

        // 5. No quota line, paid road or ban becomes looser.
        activeDoor = makeDoor('door-5-no-looser');
        process.env.RESOURCE_FACTS_LEDGER = activeDoor.ledgerPath;
        reportLlmProviderFailure('openai-codex', 'gpt-5', '429 usage_limit_reached: quota exhausted', 'llm.turn', 'team');
        const quotaWideAfterReport = brainHeldHere('openai-codex', '*');
        const rotationExhaustedNoCredits = decideCodexRotation({
          current: { name: 'default', storeKey: 'openai-codex', home: homeDefault, source: 'default' },
          explicit: false,
          enabled: true,
          currentReached: true,
          currentUsedPercent: 100,
          resetCreditAvailability: 'unavailable',
          creditsAllowed: false,
          candidates: [
            { name: 'default', storeKey: 'openai-codex', home: homeDefault, reached: true, usedPercent: 100 },
            { name: 'team', storeKey: 'openai-codex:team', home: homeTeam, reached: true, usedPercent: 100, creditBalance: 5000, hasCredits: true },
          ],
        });
        // source: .rules/reviews/REG17-complete-context-1113.md (rotation inputs and credit reserve)
        const fullTeam = { name: 'team', storeKey: 'openai-codex:team', home: homeTeam, reached: true, usedPercent: 100, creditBalance: 2000, hasCredits: true };
        const heldThird = { name: 'third', storeKey: 'openai-codex:third', home: homeThird, reached: true, usedPercent: 100, unhealthy: true, creditBalance: 5000, hasCredits: true, resetCreditAvailability: 'available' as const };
        const rotationBoundary = {
          current: { name: 'default', storeKey: 'openai-codex', home: homeDefault, source: 'default' as const },
          explicit: false, enabled: true, currentReached: true, currentUsedPercent: 100,
          // source: .rules/reviews/REG17-complete-context-1113.md
          resetCreditAvailability: 'unavailable' as const, thresholdPercent: 80, creditsAllowed: false,
          candidates: [fullTeam, heldThird],
        };
        const belowLine = decideCodexRotation({ ...rotationBoundary, candidates: [{ ...fullTeam, reached: false, usedPercent: 79 }, heldThird] });
        const onLine = decideCodexRotation({ ...rotationBoundary, candidates: [{ ...fullTeam, reached: false, usedPercent: 80 }, heldThird] });
        const deniedPaid = decideCodexRotation(rotationBoundary);
        const reserve = { ...rotationBoundary, creditsAllowed: true, creditReserve: 2000, currentCreditBalance: 0, currentHasCredits: false };
        const atReserve = decideCodexRotation(reserve);
        const outsideAllowlist = decideCodexRotation({ ...reserve, creditAccounts: ['default'], candidates: [{ ...fullTeam, creditBalance: 2001 }, heldThird] });
        const allowedPaid = decideCodexRotation({ ...reserve, creditAccounts: ['team'], candidates: [{ ...fullTeam, creditBalance: 2001 }, heldThird] });
        if (belowLine.to?.name !== 'team' || onLine.reason !== 'no-candidate' || deniedPaid.reason !== 'no-candidate'
          || atReserve.reason !== 'no-candidate' || outsideAllowlist.reason !== 'no-candidate' || allowedPaid.to?.name !== 'team') {
          return simWorldFailure('A held account must not loosen quota or paid-route boundaries', JSON.stringify({
            belowLine, onLine, deniedPaid, atReserve, outsideAllowlist, allowedPaid,
          }));
        }
        const banWhy = codexAccountRefusalOf({
          id: 'openai-codex:team', provider: 'openai-codex', account: 'team',
          capPercent: null, uses: {}, pay: {}, creditFloor: null, dailyCreditBudget: null,
          creditBalance: null, creditSpentToday: null, level: 'L0', creditLevel: 'L0',
          skip: { value: true, winner: { value: true, layer: 'OP', why: 'banned by OP' }, claims: [] },
          credits: { value: false, winner: null, claims: [] },
          demote: { value: false, winner: null, claims: [] },
          tierDown: { value: false, winner: null, claims: [] },
          routable: false, subscriptionRoutable: false, rotateAtPercent: 0,
        }, { levelsKnown: true, mayBill: true, hqUnread: false });
        ctx.recorder.event('no-looser-guards', {
          quotaWide: Boolean(quotaWideAfterReport),
          rotationReason: rotationExhaustedNoCredits.reason,
          banWhy,
        });
        if (!quotaWideAfterReport || rotationExhaustedNoCredits.reason !== 'no-candidate' || banWhy !== 'banned by OP') {
          return simWorldFailure('Quota line, paid road, or ban became looser', JSON.stringify({
            quotaWideAfterReport, rotationExhaustedNoCredits, banWhy,
          }));
        }

        return { ok: true as const };
      } finally {
        runAbort.abort();
        globalThis.fetch = savedFetch;
        doorSpy.mockRestore();
        setUserConfigOverlay(overlay);
        _setRotationConfigReaderForTesting(null);
        _resetCodexRotationPinForTesting();
        resetElanousConfigDir();
        for (const k of ENV_KEYS) {
          if (saved[k] === undefined) delete process.env[k]; else Object.assign(process.env, { [k]: saved[k] });
        }
        resetUserConfig();
      }
      };
      const next = simRunLock.then(runOnce, runOnce);
      simRunLock = next.catch(() => {});
      return await next;
    },
  },
];
