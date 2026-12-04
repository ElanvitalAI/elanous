// CHANNEL-SLACK — a Slack conversation is an Elanous session.
//
// Conversation = (workspace, channel, thread). A DM's main timeline is one conversation; every thread
// (a DM thread or the thread under an @mention) is its own. The mapping lives in the generic channel
// bindings store (channel 'slack', account = workspace id) — the same store Telegram/Discord catch-up
// uses — so a restart keeps every thread on its session.
//
// The turn is the shared Elanous agent turn (makeElanousAgentRunTurn(cfg, 'slack') — strict file policy
// as for every remote messenger). Text streams into one Slack message; tool-call progress shows as a
// tail; oversized tool output spills as a file; a «may I?» mid-turn becomes Approve / Deny buttons.

import type { UserConfig } from '../user-config/types.js';
import type { runTurn } from '../session/chat.js';
import { createSession } from '../session/index.js';
import { openChannelBindingsStore, type ChannelBindingsStore } from '../channel/bindings-store.js';
import { debug } from '../debug/log.js';
import type { SlackIncoming, SlackMessageHandler, SlackStreamer } from './slack-bot.js';
import type { SlackConfirmRuntime } from './slack-hitl.js';

export interface SlackTurnDeps {
  userConfig: UserConfig;
  runTurnImpl: typeof runTurn;
  confirm?: SlackConfirmRuntime;
  bindings?: ChannelBindingsStore;
  /** Session factory — the real createSession by default. */
  newSession?: (title: string) => string;
}

export interface SlackTurnWire {
  onMessage: SlackMessageHandler;
  /** True when this thread already belongs to a session (a reply there continues without an @mention). */
  followThread: (teamId: string, channel: string, threadTs: string) => boolean;
  sessionFor: (teamId: string, channel: string, conversation: string) => string | null;
}

export function buildSlackTurn(deps: SlackTurnDeps): SlackTurnWire {
  const bindings = deps.bindings ?? openChannelBindingsStore();
  const cfg = deps.userConfig;
  const newSession = deps.newSession ?? ((title: string) => createSession({
    source: 'slack', origin: 'slack', provider: cfg.llm.provider, model: cfg.llm.model ?? '', title,
  }).id);
  const key = (teamId: string, channel: string, conversation: string) =>
    ({ channel: 'slack', channelAccount: teamId || 'default', chatId: channel, threadId: conversation });
  const sessionFor = (teamId: string, channel: string, conversation: string) => bindings.resolveSessionId(key(teamId, channel, conversation));
  const ensureSession = (ctx: SlackIncoming): string => {
    const bound = sessionFor(ctx.teamId, ctx.channel, ctx.conversation);
    if (bound) return bound;
    const id = newSession(`slack:${ctx.isDm ? 'dm' : 'thread'}:${ctx.user}`);
    bindings.set({ ...key(ctx.teamId, ctx.channel, ctx.conversation), sessionId: id, lastSeenMsgIdx: 0 });
    debug.log('slack.turn', 'session-bound', { isDm: ctx.isDm, threaded: ctx.conversation !== '' });
    return id;
  };

  const onMessage: SlackMessageHandler = async (ctx: SlackIncoming, streamer: SlackStreamer) => {
    if (!ctx.text.trim()) return 'Send me a message and I will get to work.';
    const sessionId = ensureSession(ctx);
    let accumulated = '';
    const tools: string[] = [];
    const progress = (): string => {
      const tail = tools.slice(-6).join('\n');
      if (!tail) return accumulated || '_Working…_';
      return `${accumulated}${accumulated ? '\n\n' : ''}${tail}`;
    };
    void streamer.edit('_Working…_');
    try {
      const result = await deps.runTurnImpl({
        userConfig: cfg,
        sessionId,
        userText: ctx.text,
        hitlFileSink: streamer,
        ...(deps.confirm ? { hitlConfirmChannel: deps.confirm.channelFor(ctx.channel, ctx.replyThreadTs) } : {}),
        onDelta: (delta: string) => { accumulated += delta; void streamer.edit(progress()); },
        onToolCall: (call: { name: string }) => { tools.push(`:gear: ${call.name} …`); void streamer.edit(progress()); },
        onToolResult: (call: { name: string }) => {
          const i = tools.findIndex((l) => l === `:gear: ${call.name} …`);
          if (i >= 0) tools[i] = `:white_check_mark: ${call.name}`;
          void streamer.edit(progress());
        },
      });
      debug.log('slack.turn', 'done', { chars: result.text?.length ?? 0 });
      return result.text || accumulated || '(no response)';
    } catch (err) {
      debug.log('slack.turn', 'failed', { reason: err instanceof Error ? err.message.slice(0, 120) : 'unknown' }, { level: 'error' });
      return 'The turn failed. Please try again in a moment.';
    }
  };

  return {
    onMessage,
    followThread: (teamId, channel, threadTs) => sessionFor(teamId, channel, threadTs) !== null,
    sessionFor,
  };
}
