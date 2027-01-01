import type { LLMToolSpec } from '../../llm/tool-spec.js';
import { patchUserConfig, readUserConfig } from '../../nexus/config/user-config.js';
import { reloadUserConfig } from '../../user-config.js';

export const notificationQuietHoursTool: LLMToolSpec = {
  name: 'NotificationQuietHours',
  description: 'Read or change the outbound notification quiet hours in Korean time. Use only when the user asks about notification quiet hours; report the tool result accurately. Never supply credentials.',
  parameters: { type: 'object', additionalProperties: false, properties: {
    action: { type: 'string', enum: ['read', 'set'] },
    value: { type: 'string', description: 'For set: off or HH:MM-HH:MM in Korean time.' },
  }, required: ['action'] },
};

function valid(value: unknown): value is string {
  if (value === 'off') return true;
  if (typeof value !== 'string') return false;
  const m = /^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/.exec(value);
  if (!m) return false;
  const [, sh, sm, eh, em] = m;
  return Number(sh) < 24 && Number(eh) < 24 && Number(sm) < 60 && Number(em) < 60 && (sh !== eh || sm !== em);
}

export function notificationQuietHours(args: Record<string, unknown>): { output: string } {
  if (Object.keys(args).some(k => k !== 'action' && k !== 'value')) return { output: 'Invalid request; no setting was changed.' };
  if (args.action === 'set') {
    if (!valid(args.value)) return { output: 'Invalid quiet hours. Use off or HH:MM-HH:MM in Korean time; start and end must differ.' };
    const value = args.value;
    patchUserConfig(cfg => {
      // Reject a damaged current file even when a kept copy makes this a no-op.
      readUserConfig({ strict: true });
      if (cfg.outbound !== undefined && (!cfg.outbound || typeof cfg.outbound !== 'object' || Array.isArray(cfg.outbound))) throw new Error('Invalid outbound configuration');
      const outbound = (cfg.outbound ?? {}) as Record<string, unknown>;
      if (outbound.quietHours === value) return false;
      cfg.outbound = { ...outbound, quietHours: value };
    });
    reloadUserConfig();
    return { output: `Notification quiet hours set to ${value} (Korean time).` };
  }
  if (args.action !== 'read' || args.value !== undefined) return { output: 'Invalid request; no setting was changed.' };
  const outbound = readUserConfig({ strict: true }).outbound;
  if (outbound !== undefined && (!outbound || typeof outbound !== 'object' || Array.isArray(outbound))) return { output: 'Cannot read notification quiet hours: invalid configuration.' };
  const value = (outbound as Record<string, unknown> | undefined)?.quietHours;
  if (value === undefined) return { output: 'Notification quiet hours are not explicitly set; the environment or default applies.' };
  if (!valid(value)) return { output: 'Cannot read notification quiet hours: invalid configuration.' };
  return { output: `Notification quiet hours: ${value} (Korean time).` };
}
