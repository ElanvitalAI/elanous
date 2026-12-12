import { isAutonomousRunContext } from '../../agent/run-context.js';
import { resolveChannelBotToken } from '../../channel-bot-token.js';
import { debug } from '../../debug/log.js';
import { resolveCurrentInstance } from '../../instance/current.js';
import type { UserConfig } from '../../user-config/types.js';
import type { WorkflowRuntimeDaemon } from '../../workflow-runtime/daemon.js';
import { createNexusTelegramTriggerBot, type NexusTelegramTriggerBotHandle, type NexusTelegramTriggerBotOpts } from '../api/telegram-trigger-bot.js';

type TelegramAgentRunTurnFactory = typeof import('../../telegram-agent.js').makeTelegramAgentRunTurn;
type TelegramChannelResolver = typeof import('../../domains/telegram-channels.js').resolveTelegramChannels;
type TelegramInteractivePollerSelector = typeof import('../../domains/telegram-channels.js').interactivePollerTokens;

export interface NexusTelegramQaPollerWireDeps {
  makeTelegramAgentRunTurn: TelegramAgentRunTurnFactory;
  resolveTelegramChannels: TelegramChannelResolver;
  interactivePollerTokens: TelegramInteractivePollerSelector;
  createTriggerBot: (opts: NexusTelegramTriggerBotOpts) => NexusTelegramTriggerBotHandle | null;
  /** 토큰별 프로세스 사이 잠금(`src/telegram-poll-lock.ts`). 없으면 잠그지 않는다(종전 동작). */
  pollLock?: {
    tryAcquire: (token: string) => { ok: true; release: () => void } | { ok: false };
    acquire: (token: string) => Promise<{ ok: true; release: () => void } | { ok: false }>;
  };
  /** 잠금이 잡혀 있어 뒤로 미룬 폴러가 늦게 뜰 때 핸들을 넘긴다(종료 때 함께 멈추도록). */
  onLateStart?: (wired: NexusTelegramQaPollerWireHandle) => void;
}

export interface NexusTelegramQaPollerWireHandle {
  channel: ReturnType<TelegramChannelResolver>[number];
  handle: NexusTelegramTriggerBotHandle;
}

export function wireNexusTelegramQaPollers(
  cfg: UserConfig,
  workflowDaemon: Pick<WorkflowRuntimeDaemon, 'dispatchTelegram'>,
  deps: NexusTelegramQaPollerWireDeps,
): NexusTelegramQaPollerWireHandle[] {
  const handles: NexusTelegramQaPollerWireHandle[] = [];
  const mainToken = resolveChannelBotToken('telegram', cfg)?.token;
  const pollers = deps.interactivePollerTokens(deps.resolveTelegramChannels({ ...cfg.telegram, botToken: mainToken }));
  for (const channelConfig of pollers) {
    // CROWN-CARD-SINGLE-CHANNEL-CALLBACK (대표 12-12 08:2x «채널 2군데로 카드 · 버튼 무반영») — the scoped config's botToken makes every
    // channel look like «main» to resolveChannelBotToken (no tokenRef/env → botToken wins), so every poller attached the decision
    // cards: two bots sent each card to the owner and overwrote one shared card state (nonce) → taps on one bot = stale-nonce.
    // Only the main bot carries decision cards; another channel's scoped config turns them off.
    const isMain = channelConfig.botToken === mainToken;
    const raw = (cfg.raw ?? {}) as Record<string, unknown>;
    const channelScopedConfig = { ...cfg, telegram: { ...cfg.telegram, botToken: channelConfig.botToken },
      ...(isMain ? {} : { raw: { ...raw, decisions: { ...((raw.decisions as Record<string, unknown> | undefined) ?? {}), cards: false } } }) } as UserConfig;
    const start = (release?: () => void): NexusTelegramQaPollerWireHandle | null => {
      const handle = deps.createTriggerBot({
        token: channelConfig.botToken,
        allowedUsers: [...cfg.telegram.allowedUsers],
        dispatch: (event) => workflowDaemon.dispatchTelegram(event),
        userConfig: channelScopedConfig,
        runTurnImpl: deps.makeTelegramAgentRunTurn(channelScopedConfig),
      });
      if (!handle) { release?.(); return null; }
      if (!release) return { channel: channelConfig, handle };
      return {
        channel: channelConfig,
        handle: { ...handle, stop: async (opts) => { try { await handle.stop(opts); } finally { release(); } } },
      };
    };
    if (!deps.pollLock) {
      const wired = start();
      if (wired) handles.push(wired);
      continue;
    }
    const first = deps.pollLock.tryAcquire(channelConfig.botToken);
    if (first.ok) {
      const wired = start(first.release);
      if (wired) handles.push(wired);
      continue;
    }
    // 다른 프로세스가 이 토큰을 폴링 중이다(재시작 겹침일 수 있다) — 이 토큰만 뒤로 미룬다.
    debug.log('telegram.poll-lock', 'poller-deferred', { channel: channelConfig.name, botId: channelConfig.botToken.split(':')[0] });
    void deps.pollLock.acquire(channelConfig.botToken).then((late) => {
      if (!late.ok) {
        console.warn(`[telegram] 채널 '${channelConfig.name}' 폴러를 띄우지 않았다 — 같은 토큰을 다른 프로세스가 폴링 중 (elanous logs --category telegram.poll-lock)`);
        return;
      }
      const wired = start(late.release);
      if (wired) deps.onLateStart?.(wired);
    }).catch((err: unknown) => {
      debug.log('telegram.poll-lock', 'poller-deferred-failed', { channel: channelConfig.name, error: err instanceof Error ? err.message : String(err) });
    });
  }
  return handles;
}

export async function startNexusTelegramPollers(
  cfg: UserConfig,
  workflowDaemon: Pick<WorkflowRuntimeDaemon, 'dispatchTelegram'>,
  onStart: (handle: NexusTelegramTriggerBotHandle, isMain: boolean) => void,
): Promise<void> {
  // V2.2-4 (2026-05-12) — parallel Telegram wire. Uses the
  // resolved main token alongside the existing allowedUsers.
  // 2026-07-05 — unified inbound: pass `userConfig` so the ONE
  // nexus telegram bot answers Q&A (onMessage → runTurn) on top
  // of firing workflow triggers. A separate Q&A poller would 409
  // against this one (single getUpdates consumer per token).
  const telegramToken = resolveChannelBotToken('telegram', cfg)?.token;
  if (cfg.telegram.enabled && telegramToken && !isAutonomousRunContext()) {
    // T1 (2026-07-05) — give the Q&A bot the full agent tool surface;
    // A0 folds in the finance analyst orientation only when
    // cfg.finance.enabled (optional domain pack).
    //
    // ★ 멀티 채널(2026-07-09 대표 지시): resolveTelegramChannels 로 채널 목록을
    //   얻고, interactivePollerTokens 로 **봇 토큰당 폴러 1개**만 띄운다(토큰별
    //   dedup → 409 자기충돌 원천차단). 각 폴러엔 채널 토큰을 명시로
    //   넘겨 **올바른 토큰을 폴링**하게 한다(오늘 토큰 버그 정타).
    //   interactive:false(noti-only) 채널은 폴러 없이 발송 전용.
    const { makeTelegramAgentRunTurn } = await import('../../telegram-agent.js');
    const { resolveTelegramChannels, interactivePollerTokens } = await import('../../domains/telegram-channels.js');
    const { tryAcquireTelegramPollLock, acquireTelegramPollLock } = await import('../../telegram-poll-lock.js');
    const testApiBase = resolveCurrentInstance().kind === 'test'
      ? (await import('../../telegram-test-runner.js')).telegramTestApiBase(process.env.ELANOUS_TELEGRAM_API_BASE)
      : undefined;
    const adopt = ({ channel, handle }: NexusTelegramQaPollerWireHandle): void => {
      onStart(handle, channel.botToken === telegramToken);
      console.log(`[nexus] telegram 채널 '${channel.name}' Q&A 폴러 활성 (roles ${channel.roles.join('/')})`);
    };
    if (cfg.telegram.poller === 'standalone') {
      // 폴링은 `elanous telegram run` 이 맡는다 — 넥서스는 보내기만 한다. 배달 싱크는 «프로세스 안» 등록이라
      // 여기서도 폴링 없는 봇으로 세워 둔다(없으면 core 에서 시작한 턴이 텔레그램 구독자에게 못 간다).
      debug.log('nexus.telegram', 'poller-skipped', { reason: 'telegram.poller=standalone' });
      const sendOnly = wireNexusTelegramQaPollers(cfg, workflowDaemon, {
        makeTelegramAgentRunTurn,
        resolveTelegramChannels,
        interactivePollerTokens,
        createTriggerBot: (opts) => createNexusTelegramTriggerBot({ ...opts, poll: false, ...(testApiBase ? { apiBase: testApiBase } : {}) }),
      });
      for (const { channel, handle } of sendOnly) {
        onStart(handle, channel.botToken === telegramToken);
      }
      console.log(`[nexus] telegram Q&A 폴러를 띄우지 않는다 (telegram.poller=standalone — elanous telegram run 이 폴링) · 보내기 전용 싱크 ${sendOnly.length}개`);
    } else {
      const handles = wireNexusTelegramQaPollers(cfg, workflowDaemon, {
        makeTelegramAgentRunTurn,
        resolveTelegramChannels,
        interactivePollerTokens,
        createTriggerBot: testApiBase
          ? (opts) => createNexusTelegramTriggerBot({ ...opts, apiBase: testApiBase })
          : createNexusTelegramTriggerBot,
        pollLock: {
          tryAcquire: (token) => tryAcquireTelegramPollLock(token, 'nexus'),
          acquire: (token) => acquireTelegramPollLock(token, 'nexus'),
        },
        onLateStart: adopt,
      });
      for (const wired of handles) adopt(wired);
    }
  }
}
