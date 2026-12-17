import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createNotifyCapabilityRegistry } from '../graph-runner/capability-providers/notify.js';
import { requestConfirmation } from '../hitl/confirm.js';
import { openDeliveryDb, recentlyDelivered, recordDelivery } from '../nexus/outbound/delivery-ledger.js';
import type { SlackBot, SlackIncoming } from './slack-bot.js';
import type { SlackConfirmRuntime } from './slack-hitl.js';

export interface SlackNotifyDevice {
  ownerId: string;
  bot: Pick<SlackBot, 'openDm' | 'postMessage'>;
  confirm: Pick<SlackConfirmRuntime, 'channelFor'>;
}

// Share pending prompts and posts across overlapping events. Only successful results persist.
const pending = new Map<string, Promise<boolean>>();
function once(key: string, work: () => Promise<boolean>): Promise<boolean> {
  const existing = pending.get(key);
  if (existing) return existing;
  const result = work().finally(() => pending.delete(key));
  pending.set(key, result);
  return result;
}

export function slackNotifyRegistry(root: string, source: SlackIncoming, device: SlackNotifyDevice) {
  return createNotifyCapabilityRegistry(async (message, context) => {
    // Only reply to the originating conversation. YAML cannot redirect the grant.
    if ((context.nodeInput as { channel?: unknown })?.channel !== 'slack' || message.actions?.length) return false;
    const { teamId, channel, replyThreadTs } = source;
    const scope = createHash('sha256').update(JSON.stringify([device.ownerId, teamId, channel, context.graphId])).digest('hex');
    const dir = join(root, 'slack-notify');
    const grant = join(dir, scope);
    const approved = await once(grant, async () => {
      if (existsSync(grant)) return true;
      const dm = await device.bot.openDm(device.ownerId);
      if (!dm) return false;
      const result = await requestConfirmation({
        channels: [device.confirm.channelFor(dm, undefined)],
        prompt: `Allow workflow ${context.graphId} to send notifications to Slack channel ${channel} now and in future?`,
        runId: context.runId,
      });
      if (!result.answer) return false;
      mkdirSync(dir, { recursive: true });
      writeFileSync(grant, 'approved\n', { mode: 0o600 });
      return true;
    });
    if (!approved) return false;
    const key = JSON.stringify([scope, replyThreadTs, message.dedupKey ?? [context.runId, context.nodeId]]);
    return once(JSON.stringify([dir, key]), async () => {
      const db = openDeliveryDb(join(dir, 'deliveries.db'));
      try {
        if (recentlyDelivered(db, key)) return true;
        const sent = await device.bot.postMessage(channel, message.text, replyThreadTs ? { threadTs: replyThreadTs } : {});
        if (!sent) return false;
        recordDelivery(db, { messageId: randomUUID(), kind: 'slack', dedupKey: key, text: message.text,
          channels: [{ type: 'slack', ok: true }] });
        return true;
      } finally { db.close(); }
    });
  });
}
