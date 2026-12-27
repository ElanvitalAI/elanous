import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { saveTokens } from '../../../oauth/store.js';
import { checkCodexResetTickets } from '../../../oauth/codex-account-store.js';
import type { SimWorldScenario } from '../types.js';

const SCENE = 'GOAL-FU-MAIN-CD0039F0C7916776C0B6-PROOF';
const RULE = { useAtPercent: 90, useBeforeExpiryHours: 6, checkEveryMin: 60 } as const;

type Credit = {
  id: string;
  status: string;
  granted_at: string | null;
  expires_at: string | null;
  redeem_started_at: string | null;
  redeemed_at: string | null;
  title: string | null;
  description: string | null;
};

const credit = (id: string, expires: string): Credit => ({
  id,
  status: 'available',
  granted_at: null,
  expires_at: expires,
  redeem_started_at: null,
  redeemed_at: null,
  title: null,
  description: null,
});

const realEnv = (): NodeJS.ProcessEnv => ({ ...process.env, ELANOUS_LLM_MODE: 'real' });

async function ownerLookProof(root: string): Promise<string | null> {
  const homes = { default: join(root, 'default-home'), team: join(root, 'team-home') };
  for (const home of Object.values(homes)) mkdirSync(home, { recursive: true });
  const storePath = join(root, 'auth.json');
  const counterPath = join(root, 'budget', 'codex-reset-auto-consume.json');
  saveTokens('openai-codex', { accessToken: 'a', refreshToken: 'r', expiresAt: null }, { mirrorCodex: false, codexHome: homes.default }, storePath);
  saveTokens('openai-codex:team', { accessToken: 'a', refreshToken: 'r', expiresAt: null }, { mirrorCodex: false, codexHome: homes.team }, storePath);

  const now = Date.parse('2026-10-08T00:00:00Z');
  const left: Record<string, number> = { team: 1, default: 1 };
  const week: Record<string, number> = { team: 91, default: 93 };
  const who = (path: string): 'team' | 'default' => path.startsWith(homes.team) ? 'team' : 'default';
  const list = (async (opts: { authFilePath: string }) => ({
    ok: true,
    value: {
      credits: left[who(opts.authFilePath)] ? [credit(who(opts.authFilePath), '2026-10-20T00:00:00Z')] : [],
      availableCount: 9,
      totalEarnedCount: 9,
    },
  })) as never;
  const consume = (async (opts: { authFilePath: string }) => {
    const account = who(opts.authFilePath);
    left[account]!--;
    week[account] = 0;
    return { ok: true, value: { code: 'reset', credit: credit('redeemed', '2026-10-20T00:00:00Z') }, redeemRequestId: 'proof-redeem' };
  }) as never;
  const deps = { storePath, list, consume, counterPath, rule: RULE, used: async (home: string) => week[who(home)], now, env: realEnv() };

  if (await checkCodexResetTickets({ ...deps, owner: false }) !== null) return 'A non-owner host performed a reset-ticket look.';
  const first = await checkCodexResetTickets({ ...deps, owner: true });
  const consumed = first?.filter(result => result.consumed).map(result => result.consumed ? [result.account, result.why, result.usedAfter, result.ticketsLeft] : []).sort();
  const expected = [['default', 'week-full', 0, 0], ['team', 'week-full', 0, 0]];
  if (JSON.stringify(consumed) !== JSON.stringify(expected)) return `Owner look did not consume one due ticket per account: ${JSON.stringify(consumed)}`;

  const filedPath = join(root, 'budget', 'codex-reset-tickets.jsonl');
  if (!existsSync(filedPath)) return 'Owner look did not file the reset-ticket answers.';
  const filed = readFileSync(filedPath, 'utf8').trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>);
  const filedAccounts = filed.map(row => [row.account, row.usedBefore, row.usedAfter, row.ticketsBefore, row.ticketsAfter]).sort();
  const expectedFiled = [['default', 93, 0, 1, 0], ['team', 91, 0, 1, 0]];
  if (JSON.stringify(filedAccounts) !== JSON.stringify(expectedFiled)) return `Filed reset-ticket answers were not read again: ${JSON.stringify(filedAccounts)}`;

  if (await checkCodexResetTickets({ ...deps, owner: true, now: now + 59 * 60_000 }) !== null) return 'The owner looked again before the one-hour cadence.';
  const hourly = await checkCodexResetTickets({ ...deps, owner: true, now: now + 60 * 60_000 });
  if (!hourly?.[0] || hourly[0].consumed) return `The hourly recheck did not return a non-consuming result: ${JSON.stringify(hourly)}`;

  left.team = 2;
  week.team = 95;
  const capped = await checkCodexResetTickets({ ...deps, owner: true, now: now + 121 * 60_000 });
  if (!capped?.some(result => !result.consumed && result.reason === 'daily-cap-reached')) return `The daily cap did not prevent a second spend: ${JSON.stringify(capped)}`;
  if (left.team !== 2) return 'The daily cap path spent a second team ticket.';

  rmSync(join(root, 'budget', 'codex-reset-checked.json'), { force: true });
  const sim = await checkCodexResetTickets({ storePath, counterPath, rule: RULE, owner: true, env: { ...realEnv(), ELANOUS_LLM_MODE: 'fake', ELANOUS_SIM_UNIVERSE: '1' } });
  if (sim !== null || existsSync(join(root, 'budget', 'codex-reset-checked.json'))) return 'The simulated universe performed or recorded an owner look.';
  return null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: SCENE,
  title: 'The owner host consumes each due reset ticket once per hour and files the fresh answer',
  async run(ctx) {
    const failure = await ownerLookProof(ctx.universeRoot);
    ctx.recorder.event('codex.reset-ticket-owner-look', { ok: failure === null, failure });
    return failure ? { ok: false, diff: failure } : { ok: true };
  },
}];