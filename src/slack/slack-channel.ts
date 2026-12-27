// CHANNEL-SLACK — one call that brings the Slack channel up: bot (Socket Mode) + conversation turns +
// turn approvals + decision cards. The nexus daemon and the CHANNEL-SLACK-TURN scene both start Slack
// through here, so what the scene proves is what runs.
//
// Three faces:
//   · observe — `elanous logs --grep slack.` (slack.socket · slack.bot · slack.turn · slack.hitl · slack.stream)
//   · decide  — who may talk: the owner + allowlist from setup; a dead token / uninstall stops the channel
//   · repair  — socket drops reconnect with backoff; a fatal stop says what to do (run setup again)

import { resolve } from 'node:path';
import type { UserConfig } from '../user-config/types.js';
import type { runTurn } from '../session/chat.js';
import type { ChannelBindingsStore } from '../channel/bindings-store.js';
import type { DecisionCardServiceOptions } from '../decisions/decision-cards.js';
import { debug } from '../debug/log.js';
import { slackNotifyRegistry, type SlackNotifyDevice } from './slack-notify.js';
import { SlackBot, type SlackIncoming } from './slack-bot.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { dispatchDeclaredGraphExternalEvent, type GraphExternalTriggerEvent } from '../graph-runner/graph-events.js';
import { listTriggers, openTriggerRegistry } from '../loops/trigger-registry.js';

export function slackGraphEvent(message: SlackIncoming, at = new Date().toISOString()): GraphExternalTriggerEvent {
  const eventId = `slack:${message.teamId}:${message.channel}:${message.ts}`;
  return { eventId, dedupeKey: eventId, type: 'surface.slack.message', at, payload: { ...message } };
}

export async function dispatchSlackGraphEvent(message: SlackIncoming, root = effectiveInstanceRoot(), device?: SlackNotifyDevice): Promise<void> {
  if (!message.text.trim()) return;
  const db = openTriggerRegistry(root);
  let files: string[];
  try { files = listTriggers(db).filter(row => row.stage === 'live').map(row => row.file); }
  finally { db.close(); }
  const event = slackGraphEvent(message);
  const capabilityProviders = device && slackNotifyRegistry(root, message, device);
  for (const file of files) {
    try {
      await dispatchDeclaredGraphExternalEvent(resolve(import.meta.dir, '../..', file), event, {
        registryRoot: root, stateRoot: root,
        ...(capabilityProviders ? { graphRunOptions: { deps: { capabilityProviders } } } : {}),
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'unknown';
      debug.log('slack.trigger', 'dispatch-failed', { file, reason }, { level: 'warn' });
      // Do not expose paths or arbitrary graph contents from an exception to the channel.
      // In particular, the runner checks the human door before creating a run, so
      // there will be no later run status or connector approval question to see.
      if (device) {
        const hint = reason.startsWith("This step needs a person's approval on every path:")
          ? 'Add a person approval step before every outside-sending step, then try again.'
          : 'Check the weave and its trigger configuration, then try again.';
        try {
          await device.bot.postMessage(message.channel, `The weave could not start. ${hint}`,
            message.replyThreadTs ? { threadTs: message.replyThreadTs } : {});
        } catch (reportError) {
          debug.log('slack.trigger', 'failure-report-failed', { reason: reportError instanceof Error ? reportError.message : 'unknown' }, { level: 'warn' });
        }
      }
    }
  }
}
import { buildSlackTurn, type SlackTurnWire } from './slack-turn.js';
import { attachSlackDecisionCards, createSlackConfirmRuntime, type SlackDecisionWire } from './slack-hitl.js';

export interface StartSlackChannelOpts {
  botToken: string;
  appToken: string;
  userConfig: UserConfig;
  /** The Slack user who owns this Elanous (decision cards go to their DM). */
  ownerId: string;
  /** Who may talk to the agent; the owner is always included. */
  allowedUsers?: readonly string[];
  runTurnImpl?: typeof runTurn;
  bindings?: ChannelBindingsStore;
  newSession?: (title: string) => string;
  decisions?: Partial<Omit<DecisionCardServiceOptions, 'transport' | 'ownerIds'>> & { tickMs?: number };
  onFatal?: (code: string) => void;
  apiBaseUrl?: string;
  fetchImpl?: typeof fetch;
  wsImpl?: typeof WebSocket;
  backoffMs?: readonly number[];
  editIntervalMs?: number;
}

export interface SlackChannel {
  bot: SlackBot;
  turn: SlackTurnWire;
  decisions: SlackDecisionWire;
  identity: { botUserId: string; teamId: string; teamName: string };
  stop(): void;
}

/** What the owner sees when Slack stopped for good. */
export function slackFatalHint(code: string): string {
  if (code === 'app_uninstalled' || code === 'tokens_revoked') return 'The Elanous Slack app was removed from the workspace. Reinstall it, then run `eln nexus channel-bot setup slack`.';
  return `Slack refused the saved token (${code}). Run \`eln nexus channel-bot setup slack\` and paste fresh tokens.`;
}

export async function startSlackChannel(o: StartSlackChannelOpts): Promise<SlackChannel> {
  const runTurnImpl = o.runTurnImpl ?? (await import('../agent/monad-agent-turn.js')).makeElanousAgentRunTurn(o.userConfig, 'slack');
  const allowed = [...new Set([o.ownerId, ...(o.allowedUsers ?? [])].filter(Boolean))];
  const ref: { bot: SlackBot | null } = { bot: null };
  const confirm = createSlackConfirmRuntime(() => ref.bot);
  const turn = buildSlackTurn({
    userConfig: o.userConfig, runTurnImpl, confirm,
    ...(o.bindings ? { bindings: o.bindings } : {}),
    ...(o.newSession ? { newSession: o.newSession } : {}),
  });
  let decisions: SlackDecisionWire | null = null;
  const bot = new SlackBot({
    botToken: o.botToken,
    appToken: o.appToken,
    allowedUsers: allowed,
    onMessage: async (message, streamer) => {
      void dispatchSlackGraphEvent(message, effectiveInstanceRoot(), { bot, confirm, ownerId: o.ownerId }).catch(error => {
        debug.log('slack.trigger', 'registry-failed', { reason: error instanceof Error ? error.message : 'unknown' }, { level: 'warn' });
      });
      return turn.onMessage(message, streamer);
    },
    followThread: turn.followThread,
    onAction: async (action) => (await confirm.onAction(action)) || (await decisions?.onAction(action) ?? false),
    onViewSubmission: async (view) => { await decisions?.onViewSubmission(view); },
    onFatal: (code) => {
      decisions?.stop();
      debug.log('slack.channel', 'stopped', { code, hint: slackFatalHint(code) }, { level: 'error' });
      o.onFatal?.(code);
    },
    ...(o.apiBaseUrl ? { apiBaseUrl: o.apiBaseUrl } : {}),
    ...(o.fetchImpl ? { fetchImpl: o.fetchImpl } : {}),
    ...(o.wsImpl ? { wsImpl: o.wsImpl } : {}),
    ...(o.backoffMs ? { backoffMs: o.backoffMs } : {}),
    ...(o.editIntervalMs !== undefined ? { editIntervalMs: o.editIntervalMs } : {}),
  });
  ref.bot = bot;
  decisions = attachSlackDecisionCards(bot, o.ownerId, o.decisions ?? {});
  let identity: SlackChannel['identity'];
  try {
    identity = await bot.start();
  } catch (err) {
    decisions.stop();
    bot.stop();
    throw err;
  }
  debug.log('slack.channel', 'started', { teamId: identity.teamId, allowed: allowed.length });
  return {
    bot, turn, decisions, identity,
    stop: () => { decisions?.stop(); bot.stop(); },
  };
}
