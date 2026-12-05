import { debug } from '../../debug/log.js';
import { probeChannelBotToken, resolveChannelBotToken, storeChannelBotToken, type ChannelBotPlatform } from '../../channel-bot-token.js';
import { getUserConfig, reloadUserConfig } from '../../user-config.js';
import { userConfigPath } from '../config/paths.js';

const PLATFORMS: ChannelBotPlatform[] = ['telegram', 'discord'];

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

/** GET /v1/setup/channel-bots — never return a credential or its metadata. */
export function handleChannelBotsGet(): Response {
  const cfg = getUserConfig(userConfigPath());
  return json({ platforms: PLATFORMS.map(platform => {
    const resolved = resolveChannelBotToken(platform, cfg);
    return {
      platform,
      configured: Boolean(resolved?.token),
      source: resolved?.source ?? null,
      allowedUsers: (cfg[platform]?.allowedUsers ?? []).map(String),
    };
  }) });
}

/** POST /v1/setup/channel-bot — validate every field before any write. */
export async function handleChannelBotSet(req: Request, fetchImpl: typeof fetch = fetch): Promise<Response> {
  let body: unknown;
  try { body = await req.json(); } catch { return json({ error: 'invalid-json' }, 400); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'invalid-body' }, 400);
  const input = body as Record<string, unknown>;
  if (input.platform !== 'telegram' && input.platform !== 'discord') return json({ error: 'invalid-platform' }, 400);
  const platform = input.platform;
  if ('token' in input && (typeof input.token !== 'string' || !input.token.trim())) return json({ error: 'invalid-token' }, 400);
  if ('allowedUsers' in input && (!Array.isArray(input.allowedUsers)
    || !input.allowedUsers.every(value => typeof value === 'string' && /^\d+$/.test(value)
      && (platform === 'discord' || (Number.isSafeInteger(Number(value)) && Number(value) > 0))))) {
    return json({ error: 'invalid-allowed-users' }, 400);
  }
  if (!('token' in input) && !('allowedUsers' in input)) return json({ error: 'empty-body' }, 400);
  if ('testDestination' in input && (typeof input.testDestination !== 'string'
    || !(platform === 'telegram' ? /^-?[1-9]\d{0,19}$/ : /^[1-9]\d{0,19}$/).test(input.testDestination))) {
    return json({ error: 'invalid-test-destination' }, 400);
  }
  if (Object.keys(input).some(key => !['platform', 'token', 'allowedUsers', 'testDestination'].includes(key))) return json({ error: 'unknown-fields' }, 400);
  const token = input.token as string | undefined;
  const allowedUsers = input.allowedUsers as string[] | undefined;
  const probed = token !== undefined;
  const result = token ? await probeChannelBotToken(platform, token, fetchImpl) : undefined;
  if (result && !result.ok) return json({ error: 'bot-token-rejected' }, 400);
  try {
    await storeChannelBotToken(platform, token ?? '', allowedUsers);
    reloadUserConfig(userConfigPath());
  } catch {
    return json({ error: 'channel-bot-store-failed' }, 500);
  }
  debug.log('pwa.settings', 'channel-bot-set', { platform, probed, allowedUsersCount: allowedUsers?.length ?? getUserConfig(userConfigPath())[platform].allowedUsers.length });
  let testDelivered: boolean | undefined;
  if (typeof input.testDestination === 'string') {
    const credential = token || resolveChannelBotToken(platform, getUserConfig(userConfigPath()))?.token;
    testDelivered = false;
    if (credential) {
      try {
        const response = await fetchImpl(platform === 'telegram'
          ? `https://api.telegram.org/bot${credential}/sendMessage`
          : `https://discord.com/api/v10/channels/${input.testDestination}/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(platform === 'discord' ? { Authorization: `Bot ${credential}` } : {}) },
          body: JSON.stringify(platform === 'telegram'
            ? { chat_id: input.testDestination, text: 'Elanous 연결 테스트' }
            : { content: 'Elanous 연결 테스트' }),
        });
        const body = await response.json() as { ok?: boolean; id?: unknown };
        testDelivered = response.ok && (platform === 'telegram' ? body.ok === true : typeof body.id === 'string');
      } catch { /* Never expose errors: Telegram URLs contain the token. */ }
    }
  }
  return json({ ok: true, ...(token && result?.botName && !result.botName.includes(token)
    ? { botName: result.botName } : {}), restartNeeded: true, ...(testDelivered === undefined ? {} : { testDelivered }) });
}
