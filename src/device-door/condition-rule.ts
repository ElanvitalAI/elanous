import { redactSecretText } from '../debug/secret-redaction.js';
import { sendPushToAll } from '../web-push/sender.js';
import { readCondition, rememberCondition } from './condition.js';
import type { DoorSources } from './door.js';
import type { MakeDoorRule } from './door-rules.js';

type ConditionSources = DoorSources & { readonly notifyCondition?: (text: string) => void };
const LOW = 20, RESET = 25; // not-policy: warn below 20%, reset at 25% to avoid threshold chatter

/** The line belongs to the host's push subscriptions, never to a guest device. */
export const condition: MakeDoorRule = (house) => {
  const warned = new Set<string>();
  return {
    ping(message, device) {
      if (!['ipad', 'phone', 'watch', 'appletv'].includes(device.kind)) return;
      const current = readCondition(message.condition);
      if (!current) return;
      rememberCondition(device.id, current);
      if (current.charging === true || (current.charge !== undefined && current.charge >= RESET)) warned.delete(device.id);
      if (device.kind === 'ipad' && current.charge !== undefined && current.charge < LOW && current.charging === false && !warned.has(device.id)) {
        warned.add(device.id);
        const text = `${redactSecretText(device.name)}: battery ${current.charge}%, not charging`;
        const notify = (house.sources as ConditionSources).notifyCondition;
        if (notify) notify(text);
        else void sendPushToAll({ title: text, url: '/app/home/' }).catch(() => {});
      }
    },
  };
};
