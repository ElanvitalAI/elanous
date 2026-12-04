// CHANNEL-SLACK — Needs-you in Slack: Block Kit buttons on the two HITL paths that already exist.
//
//   1. Turn approvals (ConfirmChannel) — a tool asks «may I?» mid-turn → Approve / Deny buttons in the
//      conversation's thread → the answer resolves the same requestConfirmation race Telegram/Discord join.
//   2. Decision cards (DecisionCardService · CardTransport 'slack') — `elanous decisions raise` → a card in the
//      owner's DM with one button per option + «add a note» (a modal) → the tap goes through
//      DecisionCardService.tap, i.e. the same ledger method the CLI `decide` uses. Nothing is decided here.

import { debug } from '../debug/log.js';
import type { ConfirmChannel, ConfirmRequest, HitlAnswer } from '../hitl/confirm.js';
import { DECISION_DATA_PREFIX, DecisionCardService, type CardTransport, type CardView, type DecisionCardServiceOptions } from '../decisions/decision-cards.js';
import { SLACK_POLICY } from './slack-policy.js';
import { toSlackText, type SlackAction, type SlackBot, type SlackViewSubmission } from './slack-bot.js';

const CONFIRM_PREFIX = 'elanous-hitl-slack';
const MEMO_CALLBACK = 'elanous-decision-note';

type Bot = Pick<SlackBot, 'postMessage' | 'updateMessage' | 'openDm' | 'openView'>;

function section(text: string): Record<string, unknown> {
  return { type: 'section', text: { type: 'mrkdwn', text: toSlackText(text).slice(0, 2900) } };
}

function button(label: string, actionId: string, style?: 'primary' | 'danger'): Record<string, unknown> {
  return { type: 'button', text: { type: 'plain_text', text: Array.from(label).slice(0, 75).join('') }, action_id: actionId.slice(0, 255), value: actionId.slice(0, 2000), ...(style ? { style } : {}) };
}

// ── 1. turn approvals ─────────────────────────────────────────

interface PendingConfirm { channel: string; ts?: string; prompt: string; resolve: (a: HitlAnswer | null) => void }

export interface SlackConfirmRuntime {
  /** A ConfirmChannel that asks in this conversation (thread). One per turn. */
  channelFor(channel: string, threadTs: string | undefined): ConfirmChannel;
  /** Button tap. True when it was an approval button. */
  onAction(action: SlackAction): Promise<boolean>;
}

export function createSlackConfirmRuntime(getBot: () => Bot | null): SlackConfirmRuntime {
  const pending = new Map<string, PendingConfirm>();
  let seq = 0;
  return {
    channelFor(channel, threadTs) {
      let current: string | null = null;
      return {
        name: 'slack',
        async request(req: ConfirmRequest) {
          const bot = getBot();
          if (!bot) return null;
          const requestId = `${(req.requestId ?? 'hitl').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 60)}-${(++seq).toString(36)}`;
          const prompt = [req.header, req.prompt, req.detail].filter(Boolean).join('\n');
          let resolve!: (a: HitlAnswer | null) => void;
          const answer = new Promise<HitlAnswer | null>((r) => { resolve = r; });
          const entry: PendingConfirm = { channel, prompt, resolve };
          pending.set(requestId, entry);
          current = requestId;
          try {
            const posted = await bot.postMessage(channel, prompt, {
              ...(threadTs ? { threadTs } : {}),
              blocks: [section(prompt), { type: 'actions', elements: [
                button(req.yesLabel ?? 'Approve', `${CONFIRM_PREFIX}:${requestId}:yes`, 'primary'),
                button(req.noLabel ?? 'Deny', `${CONFIRM_PREFIX}:${requestId}:no`, 'danger'),
              ] }],
            });
            if (posted) entry.ts = posted.ts;
          } catch (err) {
            pending.delete(requestId);
            debug.log('slack.hitl', 'confirm-post-failed', { reason: err instanceof Error ? err.message.slice(0, 80) : 'unknown' }, { level: 'warn' });
            return null;
          }
          debug.log('slack.hitl', 'confirm-asked', { requestId });
          return answer;
        },
        async cancel(resolution) {
          const id = current;
          current = null;
          const entry = id ? pending.get(id) : undefined;
          if (!id || !entry) return;
          pending.delete(id);
          const outcome = resolution ? `${resolution.answer ? 'Approved' : 'Denied'} on ${resolution.winnerChannel}.` : 'No longer needed.';
          if (entry.ts) await getBot()?.updateMessage(entry.channel, entry.ts, `${entry.prompt}\n_${outcome}_`, [section(`${entry.prompt}\n_${outcome}_`)]).catch(() => undefined);
          entry.resolve(null);
        },
      };
    },
    async onAction(action) {
      if (!action.actionId.startsWith(`${CONFIRM_PREFIX}:`)) return false;
      const [, requestId = '', decision] = action.actionId.split(':');
      const entry = pending.get(requestId);
      if (!entry) {
        await getBot()?.updateMessage(action.channel, action.messageTs, 'This request has expired.', [section('This request has expired.')]).catch(() => undefined);
        return true;
      }
      pending.delete(requestId);
      const yes = decision === 'yes';
      const done = `${entry.prompt}\n_${yes ? 'Approved' : 'Denied'} by <@${action.userId}>._`;
      if (entry.ts) await getBot()?.updateMessage(entry.channel, entry.ts, done, [section(done)]).catch(() => undefined);
      debug.log('slack.hitl', 'confirm-answered', { requestId, yes });
      entry.resolve(yes);
      return true;
    },
  };
}

// ── 2. decision cards ─────────────────────────────────────────

/** A card view → Block Kit: the text, then one actions block per button row. */
export function slackCardBlocks(view: CardView): Array<Record<string, unknown>> {
  return [
    section(view.text),
    ...view.buttons.map((row) => ({
      type: 'actions',
      elements: row.map((b) => button(b.label, b.data, b.data.endsWith(':ok') ? 'danger' : !b.data.endsWith(':memo') && !b.data.endsWith(':-') ? 'primary' : undefined)),
    })),
  ];
}

export function slackDecisionTransport(bot: Bot, ownerId: string): CardTransport {
  let dm: string | null = null;
  return {
    platform: 'slack',
    ownerChats: async () => {
      dm ??= (await bot.openDm(ownerId)) ?? null;
      return dm ? [dm] : [];
    },
    send: async (chat, view) => {
      const sent = await bot.postMessage(chat, view.text, { blocks: slackCardBlocks(view) });
      return sent ? { chat: sent.channel, message: sent.ts } : null;
    },
    edit: async (ref, view) => { await bot.updateMessage(ref.chat, ref.message, view.text, slackCardBlocks(view)); },
    notify: async (chat, text) => { await bot.postMessage(chat, text); },
  };
}

export interface SlackDecisionWire {
  service: DecisionCardService;
  onAction: (action: SlackAction) => Promise<boolean>;
  onViewSubmission: (view: SlackViewSubmission) => Promise<boolean>;
  stop: () => void;
}

export function attachSlackDecisionCards(
  bot: Bot,
  ownerId: string,
  opts: Partial<Omit<DecisionCardServiceOptions, 'transport' | 'ownerIds'>> & { tickMs?: number } = {},
): SlackDecisionWire {
  const { tickMs, ...serviceOpts } = opts;
  const service = new DecisionCardService({ ...serviceOpts, transport: slackDecisionTransport(bot, ownerId), ownerIds: [ownerId] });
  const timer = tickMs === 0 ? null : setInterval(() => {
    void service.tick().catch((error: unknown) => {
      debug.log('slack.hitl', 'card-tick-failed', { reason: error instanceof Error ? error.message.slice(0, 80) : 'unknown' }, { level: 'warn' });
    });
  }, tickMs ?? SLACK_POLICY.decisionCardTickMs);
  (timer as { unref?: () => void } | null)?.unref?.();
  return {
    service,
    async onAction(action) {
      if (!action.actionId.startsWith(DECISION_DATA_PREFIX)) return false;
      const outcome = await service.tap(action.userId, action.actionId);
      debug.log('slack.hitl', 'card-tap', { kind: outcome.kind });
      if (outcome.kind === 'memo-requested') {
        const decisionId = /^dec:([^:]+):memo$/.exec(action.actionId)?.[1] ?? '';
        await bot.openView(action.triggerId, {
          type: 'modal', callback_id: MEMO_CALLBACK, private_metadata: decisionId,
          title: { type: 'plain_text', text: 'Add a note' }, submit: { type: 'plain_text', text: 'Save' },
          blocks: [{ type: 'input', block_id: 'note', label: { type: 'plain_text', text: 'Note' },
            element: { type: 'plain_text_input', action_id: 'note', multiline: true, max_length: 300 } }],
        }).catch((err: unknown) => debug.log('slack.hitl', 'memo-open-failed', { reason: err instanceof Error ? err.message.slice(0, 80) : 'unknown' }, { level: 'warn' }));
        return true;
      }
      if ('view' in outcome && action.messageTs) {
        await bot.updateMessage(action.channel, action.messageTs, outcome.view.text, slackCardBlocks(outcome.view)).catch(() => undefined);
      }
      return true;
    },
    async onViewSubmission(view) {
      if (view.callbackId !== MEMO_CALLBACK) return false;
      await service.setNote(view.userId, view.privateMetadata, view.values.note ?? '');
      return true;
    },
    stop: () => { if (timer) clearInterval(timer); },
  };
}
