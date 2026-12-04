// CHANNEL-SLACK — the Slack channel adapter (Socket Mode in, Web API out).
//
// The Slack sibling of DiscordBot / TelegramBot: it only moves messages. Who answers (session ·
// turn · HITL) is decided by the handlers it is given — slack-turn.ts for messages, slack-hitl.ts
// for buttons — the same split the other channels use.
//
//   · DM to the app            → ctx.isDm, reply in the DM (in the thread if the user wrote in one)
//   · @mention in a channel    → reply in that message's thread; the thread is the conversation
//   · plain reply in a thread the bot already answers (followThread) → continues without a new @mention
//   · duplicate deliveries (Slack retries · a mention that is also a channel message) are dropped by event id
//   · app_uninstalled / tokens_revoked / a dead token → stop and report once (onFatal)
//
// Replies stream into ONE message edited in place (chat.update, throttled — Slack allows ~1 edit/s per
// message); a reply longer than the inline cap keeps its head inline and the whole text goes as a file.

import { debug } from '../debug/log.js';
import type { ChannelStreamer } from '../channel/streamer.js';
import type { FileSink } from '../channel/file-sink.js';
import { createSlackWebApi, SlackApiError, type SlackWebApi } from './web-api.js';
import { SlackSocketMode, type SlackEnvelope } from './socket-mode.js';
import { SLACK_POLICY } from './slack-policy.js';

export interface SlackIncoming {
  teamId: string;
  channel: string;
  user: string;
  /** Text with the bot's own @mention removed. */
  text: string;
  ts: string;
  isDm: boolean;
  /** Where the reply goes: a thread ts, or undefined for the DM itself. */
  replyThreadTs?: string;
  /** Conversation identity inside the channel: the thread ts, or '' for a DM's main timeline. */
  conversation: string;
}

export interface SlackAction {
  actionId: string;
  value: string;
  userId: string;
  teamId: string;
  channel: string;
  messageTs: string;
  threadTs?: string;
  triggerId: string;
}

export interface SlackViewSubmission {
  callbackId: string;
  privateMetadata: string;
  userId: string;
  /** First text input value per block id. */
  values: Record<string, string>;
}

export type SlackMessageHandler = (ctx: SlackIncoming, streamer: SlackStreamer) => Promise<string | void>;

export interface SlackBotOpts {
  botToken: string;
  appToken: string;
  /** Slack user ids allowed to talk to the agent. 'anyone' is for the setup pairing only. */
  allowedUsers: readonly string[] | 'anyone';
  onMessage: SlackMessageHandler;
  /** Button taps. Return true when the action was handled. */
  onAction?: (action: SlackAction) => Promise<boolean>;
  onViewSubmission?: (view: SlackViewSubmission) => Promise<void>;
  /** A thread reply without an @mention continues only when this says the thread is ours. */
  followThread?: (teamId: string, channel: string, threadTs: string) => boolean;
  /** The app was uninstalled, its token revoked, or a token is invalid. The bot has stopped. */
  onFatal?: (code: string) => void;
  onConnected?: () => void;
  fetchImpl?: typeof fetch;
  apiBaseUrl?: string;
  wsImpl?: typeof WebSocket;
  backoffMs?: readonly number[];
  editIntervalMs?: number;
  inlineMaxChars?: number;
}

/** Markdown (what the agent writes) → Slack mrkdwn. Small on purpose: escapes, bold, links, headings. */
export function toSlackText(md: string): string {
  const parts = md.split(/(```[\s\S]*?```)/g);
  // Slack's own references (<@U…> · <#C…> · <!here>) survive the escaping (outside code blocks).
  return parts.map((part, i) => {
    if (i % 2 === 1) return part.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return part
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, '<$2|$1>')
      .replace(/^#{1,6}\s+(.+)$/gm, '*$1*')
      .replace(/\*\*([^*\n]+)\*\*/g, '*$1*')
      .replace(/&lt;([@#!][A-Za-z0-9^|_-]+)&gt;/g, '<$1>');
  }).join('');
}

/** One reply message, edited in place while the turn streams. */
export class SlackStreamer implements ChannelStreamer {
  private ts: string | undefined;
  private latest = '';
  private dirty = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastWrite = 0;
  private chain: Promise<void> = Promise.resolve();
  private finished = false;

  constructor(
    private readonly bot: SlackBot,
    readonly channel: string,
    readonly threadTs: string | undefined,
    private readonly intervalMs: number,
    private readonly inlineMax: number,
  ) {}

  /** The message ts once something was posted. */
  get messageTs(): string | undefined { return this.ts; }

  edit(partialText: string): Promise<void> {
    if (this.finished) return Promise.resolve();
    this.latest = partialText;
    this.dirty = true;
    if (!this.timer) {
      const wait = Math.max(0, this.lastWrite + this.intervalMs - Date.now());
      this.timer = setTimeout(() => { this.timer = null; this.flush(); }, wait);
      (this.timer as { unref?: () => void }).unref?.();
    }
    return Promise.resolve();
  }

  private flush(): void {
    if (!this.dirty || this.finished) return;
    this.dirty = false;
    const text = this.latest.length > this.inlineMax ? `${this.latest.slice(0, this.inlineMax)}…` : this.latest;
    this.lastWrite = Date.now();
    this.chain = this.chain.then(() => this.write(text)).catch((err: unknown) => this.observe('edit-failed', err));
  }

  private async write(text: string): Promise<void> {
    if (!text.trim()) return;
    if (this.ts) await this.bot.updateMessage(this.channel, this.ts, text);
    else this.ts = (await this.bot.postMessage(this.channel, text, this.threadTs ? { threadTs: this.threadTs } : {}))?.ts;
  }

  async finalize(text: string): Promise<void> {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    this.dirty = false;
    this.finished = true;
    const body = text.trim() ? text : '(no response)';
    const long = body.length > this.inlineMax;
    const inline = long ? `${body.slice(0, this.inlineMax - 120)}…\n\n_The full reply is attached as a file._` : body;
    this.chain = this.chain
      .then(() => this.write(inline))
      .then(async () => {
        if (long) await this.bot.uploadText({ channel: this.channel, ...(this.threadTs ? { threadTs: this.threadTs } : {}), filename: 'reply.md', content: body, title: 'Full reply' });
      })
      .catch((err: unknown) => this.observe('finalize-failed', err));
    await this.chain;
  }

  sendFile: FileSink['sendFile'] = (body, opts) => {
    const filename = opts.name ?? `tool-output.${opts.ext === 'diff' ? 'diff' : 'txt'}`;
    void this.bot.uploadText({ channel: this.channel, ...(this.threadTs ? { threadTs: this.threadTs } : {}), filename, content: body, ...(opts.caption ? { comment: opts.caption } : {}) })
      .catch((err: unknown) => this.observe('file-failed', err));
  };

  private observe(event: string, err: unknown): void {
    debug.log('slack.stream', event, { code: err instanceof SlackApiError ? err.code : 'unknown' }, { level: 'warn' });
  }
}

export class SlackBot {
  readonly api: SlackWebApi;
  private readonly socket: SlackSocketMode;
  private readonly seen: string[] = [];
  private readonly seenSet = new Set<string>();
  private readonly lanes = new Map<string, Promise<void>>();
  private stopped = false;
  botUserId = '';
  teamId = '';
  teamName = '';

  constructor(private readonly opts: SlackBotOpts) {
    if (!opts.botToken) throw new Error('slack: bot token required');
    this.api = createSlackWebApi({
      token: opts.botToken,
      ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
      ...(opts.apiBaseUrl ? { baseUrl: opts.apiBaseUrl } : {}),
    });
    this.socket = new SlackSocketMode({
      appToken: opts.appToken,
      onEnvelope: (env) => this.onEnvelope(env),
      onFatal: (code) => this.fatal(code),
      ...(opts.onConnected ? { onConnected: opts.onConnected } : {}),
      ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
      ...(opts.apiBaseUrl ? { apiBaseUrl: opts.apiBaseUrl } : {}),
      ...(opts.wsImpl ? { wsImpl: opts.wsImpl } : {}),
      ...(opts.backoffMs ? { backoffMs: opts.backoffMs } : {}),
    });
  }

  get connected(): boolean { return this.socket.connected; }

  /** auth.test (who am I · which workspace) then open the socket. Throws SlackApiError on a bad bot token. */
  async start(): Promise<{ botUserId: string; teamId: string; teamName: string }> {
    const me = await this.api.call<{ user_id?: string; team_id?: string; team?: string }>('auth.test');
    this.botUserId = typeof me.user_id === 'string' ? me.user_id : '';
    this.teamId = typeof me.team_id === 'string' ? me.team_id : '';
    this.teamName = typeof me.team === 'string' ? me.team : '';
    debug.log('slack.bot', 'identity', { teamId: this.teamId, botUserId: this.botUserId });
    await this.socket.start();
    return { botUserId: this.botUserId, teamId: this.teamId, teamName: this.teamName };
  }

  stop(): void {
    this.stopped = true;
    this.socket.stop();
  }

  private fatal(code: string): void {
    if (this.stopped) return;
    this.stop();
    debug.log('slack.bot', 'stopped', { code }, { level: 'error' });
    this.opts.onFatal?.(code);
  }

  // ── outbound ────────────────────────────────────────────────

  async postMessage(channel: string, text: string, opts: { threadTs?: string; blocks?: unknown[] } = {}): Promise<{ ts: string; channel: string } | undefined> {
    const res = await this.api.call<{ ts?: string; channel?: string }>('chat.postMessage', {
      channel,
      text: toSlackText(text),
      ...(opts.threadTs ? { thread_ts: opts.threadTs } : {}),
      ...(opts.blocks ? { blocks: opts.blocks } : {}),
      unfurl_links: false,
    });
    return typeof res.ts === 'string' ? { ts: res.ts, channel: typeof res.channel === 'string' ? res.channel : channel } : undefined;
  }

  async updateMessage(channel: string, ts: string, text: string, blocks?: unknown[]): Promise<void> {
    await this.api.call('chat.update', { channel, ts, text: toSlackText(text), ...(blocks ? { blocks } : {}) });
  }

  async uploadText(args: { channel: string; threadTs?: string; filename: string; content: string; title?: string; comment?: string }): Promise<void> {
    await this.api.uploadText(args);
  }

  /** The DM channel with a user (conversations.open · im:write). */
  async openDm(userId: string): Promise<string | undefined> {
    const res = await this.api.call<{ channel?: { id?: string } }>('conversations.open', { users: userId });
    return res.channel?.id;
  }

  async openView(triggerId: string, view: Record<string, unknown>): Promise<void> {
    await this.api.call('views.open', { trigger_id: triggerId, view });
  }

  streamerFor(channel: string, threadTs: string | undefined): SlackStreamer {
    return new SlackStreamer(this, channel, threadTs, this.opts.editIntervalMs ?? SLACK_POLICY.editIntervalMs, this.opts.inlineMaxChars ?? SLACK_POLICY.inlineMaxChars);
  }

  // ── inbound ─────────────────────────────────────────────────

  private firstSeen(id: string): boolean {
    if (!id) return true;
    if (this.seenSet.has(id)) return false;
    this.seen.push(id);
    this.seenSet.add(id);
    if (this.seen.length > SLACK_POLICY.dedupeIds) this.seenSet.delete(this.seen.shift()!);
    return true;
  }

  private allowed(user: string): boolean {
    return this.opts.allowedUsers === 'anyone' || this.opts.allowedUsers.includes(user);
  }

  async onEnvelope(env: SlackEnvelope): Promise<void> {
    if (this.stopped) return;
    if (env.type === 'events_api') return this.onEvent(env.payload);
    if (env.type === 'interactive') return this.onInteractive(env.payload);
  }

  private async onEvent(payload: Record<string, unknown>): Promise<void> {
    const event = (payload.event ?? {}) as Record<string, unknown>;
    const type = String(event.type ?? '');
    if (type === 'app_uninstalled' || type === 'tokens_revoked') { this.fatal(type); return; }
    const user = typeof event.user === 'string' ? event.user : '';
    const channel = typeof event.channel === 'string' ? event.channel : '';
    const ts = typeof event.ts === 'string' ? event.ts : '';
    const threadTs = typeof event.thread_ts === 'string' ? event.thread_ts : undefined;
    if (!user || !channel || !ts) return;
    if (event.bot_id || event.subtype || user === this.botUserId) return;
    const rawText = typeof event.text === 'string' ? event.text : '';
    const mention = this.botUserId ? `<@${this.botUserId}>` : '';
    let ctx: SlackIncoming;
    if (type === 'app_mention') {
      const root = threadTs ?? ts;
      ctx = { teamId: this.teamId || String(payload.team_id ?? ''), channel, user, text: stripMention(rawText, mention), ts, isDm: false, replyThreadTs: root, conversation: root };
    } else if (type === 'message') {
      if (event.channel_type === 'im') {
        ctx = { teamId: this.teamId || String(payload.team_id ?? ''), channel, user, text: stripMention(rawText, mention), ts, isDm: true, ...(threadTs ? { replyThreadTs: threadTs } : {}), conversation: threadTs ?? '' };
      } else {
        // A channel message: app_mention already covers the ones that @mention us; the rest continue only in our threads.
        if (!threadTs || (mention && rawText.includes(mention))) return;
        if (!this.opts.followThread?.(this.teamId || String(payload.team_id ?? ''), channel, threadTs)) return;
        ctx = { teamId: this.teamId || String(payload.team_id ?? ''), channel, user, text: rawText.trim(), ts, isDm: false, replyThreadTs: threadTs, conversation: threadTs };
      }
    } else {
      return;
    }
    // Slack retries carry the same event_id; the message ts dedupes the mention+message pair too.
    if (!this.firstSeen(typeof payload.event_id === 'string' ? payload.event_id : '') || !this.firstSeen(`${channel}:${ts}`)) {
      debug.log('slack.bot', 'duplicate', { type });
      return;
    }
    if (!this.allowed(user)) {
      debug.log('slack.bot', 'refused', { type, isDm: ctx.isDm }, { level: 'warn' });
      return;
    }
    debug.log('slack.bot', 'inbound', { type, isDm: ctx.isDm, threaded: Boolean(ctx.replyThreadTs), chars: ctx.text.length });
    void this.api.call('reactions.add', { channel, timestamp: ts, name: 'eyes' }).catch(() => undefined);
    // One turn at a time per conversation, in arrival order.
    const lane = `${channel}:${ctx.conversation}`;
    const prev = this.lanes.get(lane) ?? Promise.resolve();
    const run = prev.then(() => this.runTurn(ctx));
    const tail = run.finally(() => { if (this.lanes.get(lane) === tail) this.lanes.delete(lane); });
    this.lanes.set(lane, tail);
    await run;
  }

  private async runTurn(ctx: SlackIncoming): Promise<void> {
    const streamer = this.streamerFor(ctx.channel, ctx.replyThreadTs);
    let reply: string | void;
    try {
      reply = await this.opts.onMessage(ctx, streamer);
    } catch (err) {
      debug.log('slack.bot', 'turn-failed', { reason: err instanceof Error ? err.message.slice(0, 120) : 'unknown' }, { level: 'error' });
      reply = 'Something went wrong while answering. Please try again.';
    }
    if (typeof reply === 'string') await streamer.finalize(reply);
  }

  private async onInteractive(payload: Record<string, unknown>): Promise<void> {
    const user = ((payload.user ?? {}) as { id?: string }).id ?? '';
    if (!this.allowed(user)) { debug.log('slack.bot', 'action-refused', { type: String(payload.type) }, { level: 'warn' }); return; }
    if (payload.type === 'block_actions') {
      const container = (payload.container ?? {}) as { channel_id?: string; message_ts?: string; thread_ts?: string };
      const message = (payload.message ?? {}) as { ts?: string; thread_ts?: string };
      const channel = ((payload.channel ?? {}) as { id?: string }).id ?? container.channel_id ?? '';
      const actions = Array.isArray(payload.actions) ? payload.actions as Array<Record<string, unknown>> : [];
      for (const a of actions) {
        const action: SlackAction = {
          actionId: String(a.action_id ?? ''),
          value: String(a.value ?? ''),
          userId: user,
          teamId: ((payload.team ?? {}) as { id?: string }).id ?? this.teamId,
          channel,
          messageTs: message.ts ?? container.message_ts ?? '',
          ...((message.thread_ts ?? container.thread_ts) ? { threadTs: message.thread_ts ?? container.thread_ts } : {}),
          triggerId: String(payload.trigger_id ?? ''),
        };
        const handled = await this.opts.onAction?.(action) ?? false;
        debug.log('slack.bot', 'action', { handled, prefix: action.actionId.split(':')[0] });
      }
      return;
    }
    if (payload.type === 'view_submission') {
      const view = (payload.view ?? {}) as { callback_id?: string; private_metadata?: string; state?: { values?: Record<string, Record<string, { value?: string }>> } };
      const values: Record<string, string> = {};
      for (const [block, inputs] of Object.entries(view.state?.values ?? {})) {
        const first = Object.values(inputs)[0];
        if (typeof first?.value === 'string') values[block] = first.value;
      }
      await this.opts.onViewSubmission?.({ callbackId: view.callback_id ?? '', privateMetadata: view.private_metadata ?? '', userId: user, values });
    }
  }
}

function stripMention(text: string, mention: string): string {
  return (mention ? text.split(mention).join('') : text).replace(/^[ \t]+/, '').trim();
}
