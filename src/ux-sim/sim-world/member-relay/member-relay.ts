// Done-when: PWA and Telegram member turns enter the daemon and request a saved
// sign-in. Neither an independent cookie nor a password reaches the companion relay.
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DaemonSessionHistory } from '../../../boot/daemon-runtime.js';
import { toolSurface } from '../../../boot/daemon-tools/index.js';
import { companionDir } from '../../../browser-companion/discovery.js';
import { parseCompanionPolicy } from '../../../browser-companion/protocol.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { createWebChatHandoffLedger, routeBareWebChatHostRequest, routeRequest } from '../../../nexus/api/http-server.js';
import { createMemberStore } from '../../../nexus/members/member-store.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { createSession } from '../../../session/index.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { botFromConfig, type TelegramBot } from '../../../telegram.js';
import { consumeTelegramMemberCode, issueTelegramMemberCode } from '../../../telegram-member-scrap.js';
import { setCompanionToolDeps } from '../../../tool-runtime/companion-browser-runtimes.js';
import { buildUserConfig } from '../../../user-config.js';
import type { SimWorldScenario } from '../types.js';
import facts from './member-relay.facts.yaml';

export const simWorldScenarios = [memberRelayScenario()];

export function memberRelayScenario(resumed = false): SimWorldScenario {
  return {
    id: 'ELANOUS-BROWSER-EXT-ACCOUNT-3',
    title: 'Member chat reaches the daemon and relays only sign-in controls',
    run,
  };

  async function run(ctx: Parameters<SimWorldScenario['run']>[0]) {
    const root = ctx.universeRoot;
    const cookie = crypto.randomUUID();
    const password = crypto.randomUUID();
    const token = crypto.randomUUID();
    const reply = 'Saved sign-in requested.';
    const tool = 'companion_browser_fill_credential';
    const pwaText = 'Please use the saved sign-in for my shared PWA tab.';
    const telegramText = 'Please use the saved sign-in for my shared Telegram tab.';
    const submissions = [pwaText, telegramText].map((when, index) => ({
      when, calls: [
        { name: 'ToolSearch', args: { query: `select:${tool}` } },
        { name: tool, args: { tabId: index + 1, submit: true, cookie, password } },
      ],
    }));
    const env = {
      ELANOUS_STATE_DIR: root,
      ELANOUS_STATE_DIR_SOURCE: 'explicit',
      ELANOUS_NEXUS_DIR: root,
      ELANOUS_SESSION_ROOT: join(root, 'sessions'),
      ELANOUS_WEBCHAT_HANDOFF_HMAC_KEY: crypto.randomUUID(),
      ELANOUS_TEST_FAKE_LLM: '1',
      ELANOUS_LLM_MODE: 'fake',
      ELANOUS_TEST_FAKE_LLM_TOOL_CALL: JSON.stringify(submissions),
      ELANOUS_TEST_FAKE_LLM_RESPONSE: reply,
    };
    const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
    Object.assign(process.env, env);
    const discovery = companionDir(root);
    mkdirSync(discovery, { recursive: true });
    const policy = parseCompanionPolicy();
    writeFileSync(join(discovery, policy.hub.discoveryFile), JSON.stringify({
      port: policy.hub.port, token: crypto.randomUUID(),
    }));
    const relayBodies: string[] = [];
    setCompanionToolDeps({
      home: () => root,
      fetchImpl: async (url, init) => {
        if (new URL(url).pathname !== '/v1/companion/fill') return new Response(null, { status: 404 });
        relayBodies.push(String(init.body));
        return Response.json({ ok: true, filled: ['username', 'password'], submitted: true });
      },
    });
    const store = createMemberStore({ path: join(root, 'members', 'members.sqlite') });
    const fail = (diff: string) => ({ ok: false as const, diff });
    try {
      const member = store.register({ sub: 'member-relay', email: facts.member_email, emailVerified: true, name: 'Relay member' },
        { consents: { privacy: 'v1', terms: 'v1' } });
      const origin = new URL(facts.pwa_origin);
      const handle = origin.hostname.split('.')[0]!;
      const handoff = createWebChatHandoffLedger({});
      const metaApi = {
        history: new DaemonSessionHistory({ diskDir: env.ELANOUS_SESSION_ROOT }),
        bearerToken: token,
        toolSurface: toolSurface('chat'),
        toolCwd: root,
      };
      const state = createNexusState({ nexusVersion: 'test', phase: 'test' });
      const eventBus = new NexusEventBus();
      state.bus = eventBus;
      const serverOpts = { state, eventBus, registry: new TabRegistry(state), metaApi };
      const devProxy = createDevProxyRuntimeRef();
      const forwardApi = async (request: Request) =>
        (await routeRequest(request, serverOpts,
          {} as Parameters<typeof routeRequest>[2], null, devProxy)) ?? new Response(null, { status: 404 });
      const pwaIngress = (request: Request) => routeBareWebChatHostRequest(request, {
        pinnedHandles: new Set([handle]),
        pinOwners: new Map([[handle, member.id]]),
        webChatHandoff: handoff,
        forwardApi,
      });
      const exchangeUrl = new URL('/app/chat/handoff', origin);
      exchangeUrl.searchParams.set('handoff-token', handoff.issue(member.id, handle) ?? '');
      const exchange = await pwaIngress(new Request(exchangeUrl));
      const sessionCookie = exchange?.headers.getSetCookie()[0]?.split(';')[0];
      if (exchange?.status !== 303 || !sessionCookie) return fail('PWA handoff did not issue a member cookie');
      const sessionId = crypto.randomUUID();
      const prompt = await pwaIngress(new Request(new URL('/v1/prompt/stream', origin), {
        method: 'POST',
        headers: { origin: origin.origin, cookie: `${sessionCookie}; independent=${cookie}`, 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId, userText: pwaText }),
      }));
      const stream = await prompt?.text();
      if (prompt?.status !== 200 || !stream?.includes(reply)) return fail('PWA did not complete a daemon turn');
      if (relayBodies.length !== 1) return fail(`PWA relayed ${relayBodies.length} sign-in requests, expected one`);

      const { telegram_user_id: userId, telegram_bot_id: botId } = facts;
      const identity = { botId, userId, chatId: userId };
      if (!consumeTelegramMemberCode(root, identity, issueTelegramMemberCode(root, member.id))) {
        return fail('Telegram member enrollment failed');
      }
      const config = buildUserConfig(join(root, 'user-config.json'));
      const sent: string[] = [];
      let poll = 0;
      const resumedSession = resumed ? createSession({}, env.ELANOUS_SESSION_ROOT) : null;
      const ordinaryTurns: string[] = [];
      const relaySessions: string[] = [];
      const expectedMemberSession = 'telegram-member-' + createHash('sha256')
        .update(JSON.stringify([member.id, botId, userId])).digest('hex');
      const daemonStatuses: number[] = [];
      let bot: TelegramBot;
      bot = botFromConfig({
        userConfig: { ...config, telegram: { ...config.telegram, enabled: true, allowedUsers: [userId] } },
        daemonBridge: {
          resolveDaemonSessionForChat: () => resumedSession?.id ?? null,
          advanceCursorAfterTurn: async () => {},
          setDaemonSessionForChat: () => {},
        },
        runTurnImpl: async ({ sessionId }) => {
          ordinaryTurns.push(sessionId);
          if (!resumedSession) throw new Error('Unexpected ordinary Telegram turn');
          return { text: reply, meta: resumedSession, usedTokens: 0, droppedMessages: 0,
            provider: resumedSession.provider, model: resumedSession.model, memoryIds: [] };
        },
        memberChatRelayDeps: {
          baseUrl: () => facts.daemon_origin,
          token: () => token,
          fetchImpl: (async (url, init) => {
            relaySessions.push(JSON.parse(String(init?.body)).sessionId);
            const response = await forwardApi(new Request(url, init));
            daemonStatuses.push(response.status);
            return response;
          }) as typeof fetch,
        },
        telegramBotOpts: {
          token: `${botId}:${crypto.randomUUID()}`,
          nowImpl: Date.now,
          scrapRouteOptions: { instanceRoot: root, extractors: {} },
          perChatGapMs: 0,
          readContextNow: () => ({ at: new Date().toISOString(), topic: null, facts: [], events: [], guide: [] }),
        },
        fetchImpl: (async (url, init) => {
          const method = new URL(String(url)).pathname.split('/').at(-1);
          if (method === 'getUpdates') {
            if (poll++ === 0) return Response.json({ ok: true, result: [{
              update_id: 1,
              message: { message_id: 1, from: { id: userId }, chat: { id: userId, type: 'private' }, text: telegramText },
            }] });
            bot.stop();
            return Response.json({ ok: true, result: [] });
          }
          if (method === 'sendMessage' || method === 'editMessageText') sent.push(JSON.parse(String(init?.body)).text);
          return Response.json({ ok: true, result: { message_id: 2 } });
        }) as typeof fetch,
      });
      await bot.start();
      const expectedTurns = resumedSession ? [resumedSession.id] : [];
      const expectedRelays = resumedSession ? [] : [expectedMemberSession];
      if (JSON.stringify(ordinaryTurns) !== JSON.stringify(expectedTurns)
        || JSON.stringify(relaySessions) !== JSON.stringify(expectedRelays)
        || !sent.some(text => text.includes(reply))) {
        return fail(`Telegram routed to turns [${ordinaryTurns}] and relays [${relaySessions}]. Statuses: ${daemonStatuses}`);
      }

      if (relayBodies.some(payload => [cookie, password, sessionCookie].some(secret => payload.includes(secret)))) {
        return fail('A credential literal crossed the sign-in relay');
      }
      const expected = [{ tabId: 1, submit: true }];
      if (!resumedSession) expected.push({ tabId: 2, submit: true });
      if (JSON.stringify(relayBodies.map(body => JSON.parse(body))) !== JSON.stringify(expected)) {
        return fail(`Expected ${expected.length} projected sign-in payloads, saw ${relayBodies.map(body => Object.keys(JSON.parse(body)).join('/')).join(', ')}`);
      }
      ctx.recorder.event('member-relay', { surfaces: ['pwa', 'telegram'], relayCount: relayBodies.length, credentialsExposed: false });
      return { ok: true } as const;
    } finally {
      store.close();
      setCompanionToolDeps(null);
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  }
}
