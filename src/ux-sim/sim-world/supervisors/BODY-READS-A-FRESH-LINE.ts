// BODY-READS-A-FRESH-LINE — a body that calls Codex itself stops at its account's line. Real provider and signal files; only the network is a stand-in.
// Seen 12-24: on a fixed server the kept record was 100 minutes old, read as «not known», and nothing looked again while the body ran.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { quotaSignalDir, readQuotaSignalSnapshot, writeQuotaSignal } from '../../../budget/codex-reset-credit-state.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { resetLlmAccountPackCache } from '../../../kit/resource-facts/llm-accounts.js';
import { llmAccountsViewYaml } from '../../../kit/resource-facts/llm-pack.js';
import { getProviderForConfig } from '../../../llm.js';
import { saveTokens } from '../../../oauth/store.js';
import type { UserConfig } from '../../../user-config/types.js';
import { withFakeFetchDevice } from '../../fake-fetch.js';
import type { SimWorldScenario } from '../types.js';

const KEYS = ['LLM_ACCOUNT_POLICY_PACK', 'LLM_ACCOUNT_POLICY_OVERLAY', 'XDG_CONFIG_HOME', 'CODEX_HOME', 'ELANOUS_CODEX_ACCOUNT', 'ELANOUS_RUN_ID', 'ELANOUS_LLM_MODE', 'ELANOUS_SUPPRESS_XDG_WARNING'] as const;
type Page = number | 'down';
interface Case {
  /** used percent that each answer reports · null = an answer without it */
  readonly answers: readonly (number | null)[];
  /** what the usage page says the first time it is asked, and after that */
  readonly page: Page; readonly pageAfter?: Page;
  readonly kept?: { readonly used: number; readonly minutesOld: number };
  readonly bodies?: number;
  /** the answers name only the second window, at 0 % */
  readonly secondOnly?: boolean;
}

/** One server. Each body asks for answers until it is stopped or the answers run out. */
export async function onServer(root: string, c: Case) {
  mkdirSync(root, { recursive: true });
  const saved = Object.fromEntries(KEYS.map(k => [k, process.env[k]])), dir = getElanousConfigDirOverride(), account = 'third', home = join(root, account);
  try {
    writeFileSync(join(root, 'pack.yaml'), llmAccountsViewYaml());
    Object.assign(process.env, {
      LLM_ACCOUNT_POLICY_PACK: join(root, 'pack.yaml'), LLM_ACCOUNT_POLICY_OVERLAY: join(root, 'none.yaml'), XDG_CONFIG_HOME: join(root, 'xdg'),
      CODEX_HOME: home, ELANOUS_CODEX_ACCOUNT: account, ELANOUS_LLM_MODE: 'real', ELANOUS_SUPPRESS_XDG_WARNING: '1',
    });
    delete process.env.ELANOUS_RUN_ID; resetLlmAccountPackCache(); setElanousConfigDir(root); mkdirSync(home);
    saveTokens(`openai-codex:${account}`, { accessToken: 'synthetic', refreshToken: 'synthetic', expiresAt: Date.now() + 3_600_000, tokenType: 'Bearer' },
      { authMode: 'chatgpt', mirrorCodex: false, codexHome: home }, join(root, 'auth.json'));
    if (c.kept) {
      writeQuotaSignal(undefined, c.kept.used, home);
      const f = join(quotaSignalDir(), readdirSync(quotaSignalDir()).find(n => n.startsWith('codex-quota-signal'))!);
      writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(f, 'utf8')), observedAt: new Date(Date.now() - c.kept.minutesOld * 60_000).toISOString() }));
    }
    let sent = 0, asked = 0, page = c.page;
    const left = [...c.answers], stops: string[] = [];
    await withFakeFetchDevice([
      { url: 'https://chatgpt.com/backend-api/wham/usage', method: 'GET', response: () => {
        asked++; const p = page; page = c.pageAfter ?? page;
        return p === 'down' ? new Response('', { status: 503 })
          : new Response(JSON.stringify({ rate_limit: { primary_window: { used_percent: p, reset_at: 4_000_000_000 }, secondary_window: null } }), { status: 200 });
      } },
      { url: 'https://chatgpt.com/backend-api/codex/responses', method: 'POST', response: () => {
        sent++; const u = left.shift() ?? null;
        return new Response('data: {"type":"response.completed","response":{"usage":{"input_tokens":1,"output_tokens":1}}}\n\n', { status: 200, headers: {
          'content-type': 'text/event-stream',
          ...(c.secondOnly ? { 'x-codex-secondary-used-percent': '0' } : u === null ? {} : { 'x-codex-primary-used-percent': String(u), 'x-codex-primary-reset-at': '4000000000', 'x-codex-secondary-used-percent': '0' }),
        } });
      } },
    ], async () => {
      for (let b = 0; b < (c.bodies ?? 1); b++) {
        const provider = getProviderForConfig({ llm: { provider: 'openai-codex', model: 'sim-model' } } as unknown as UserConfig);
        try {
          do { for await (const _ of provider.streamChat!([{ role: 'user', content: 'go on' }], {})) { /* the answer */ } } while (left.length);
          stops.push('finished');
        } catch (e) { const error = e as Error; stops.push([error.name, error.message.split(':')[0]].join(' ')); }
      }
    });
    return { sent, asked, stops, kept: readQuotaSignalSnapshot(Date.now(), home).usedPercent ?? null };
  } finally {
    for (const k of KEYS) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    resetLlmAccountPackCache(); if (dir) setElanousConfigDir(dir); else resetElanousConfigDir();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BODY-READS-A-FRESH-LINE',
  title: 'A body that calls Codex itself stops at 95 %, asks when its record is old, and stops alone when nobody can say',
  async run({ universeRoot, recorder }) {
    const at = (n: string, c: Case) => onServer(join(universeRoot, n), c);
    const seen = {
      line: await at('line', { answers: [93, 94, 95, 96], page: 93 }),
      oldRecord: await at('old', { answers: [10, 11], page: 9, kept: { used: 7, minutesOld: 101 } }),
      oldRecordFull: await at('old-full', { answers: [96], page: 96, kept: { used: 7, minutesOld: 101 } }),
      nobodySays: await at('nobody', { answers: [10, 11], page: 'down', pageAfter: 9, bodies: 2 }),
      silentAnswers: await at('silent', { answers: [null, null], page: 40 }),
      secondOnly: await at('second-only', { answers: [null, null], page: 94, secondOnly: true }),
    };
    recorder.event('codex.own-line', seen);
    const want = {
      line: { sent: 3, asked: 1, stops: ['SpendPolicyStopError account-at-line'], kept: 95 },
      oldRecord: { sent: 2, asked: 1, stops: ['finished'], kept: 11 },
      oldRecordFull: { sent: 0, asked: 1, stops: ['SpendPolicyStopError account-at-line'], kept: 96 },
      nobodySays: { sent: 2, asked: 2, stops: ['SpendPolicyStopError codex-line-unknown', 'finished'], kept: 11 },
      silentAnswers: { sent: 2, asked: 1, stops: ['finished'], kept: 40 },
      secondOnly: { sent: 2, asked: 1, stops: ['finished'], kept: 94 },
    };
    if (JSON.stringify(seen) === JSON.stringify(want)) return { ok: true };
    const failures: string[] = [];
    if (seen.oldRecord.sent !== want.oldRecord.sent || JSON.stringify(seen.oldRecord.stops) !== JSON.stringify(want.oldRecord.stops))
      failures.push(`C1 request count and stop reasons with an old usage record: expected ${want.oldRecord.sent} requests and ${JSON.stringify(want.oldRecord.stops)}, observed ${seen.oldRecord.sent} requests and ${JSON.stringify(seen.oldRecord.stops)}`);
    if (seen.oldRecord.sent === want.oldRecord.sent && JSON.stringify(seen.oldRecord.stops) === JSON.stringify(want.oldRecord.stops) && seen.oldRecord.kept !== want.oldRecord.kept) {
      failures.push(`E1 stored usage after responses with an old record: expected ${want.oldRecord.kept}, observed ${seen.oldRecord.kept}`);
      failures.push(`U1 stored usage after responses with an old record: expected ${want.oldRecord.kept}, observed ${seen.oldRecord.kept}`);
    }
    const broken = (Object.keys(want) as (keyof typeof want)[]).filter(k => JSON.stringify(seen[k]) !== JSON.stringify(want[k]));
    const words = (x: { sent: number; asked: number; stops: readonly string[]; kept: number | null }): string => `${x.sent} requests sent, usage asked ${x.asked} times, ended by ${x.stops.join(' and ')}, usage kept ${x.kept}`;
    return { ok: false, reason: 'A body went on past its line, or stopped more than itself',
      diff: [...failures, ...broken.map(k => `whole result: expected ${words(want[k])}, observed ${words(seen[k])}`)].join('\n') };
  },
}];
