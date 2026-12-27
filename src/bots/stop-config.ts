import { patchUserConfig, readUserConfig } from '../nexus/config/user-config.js';

/** The shared config is not a second ledger. Read strictly: a corrupt config cannot start bots. */
export function readBotsStopped(): boolean {
  const cfg = readUserConfig({ strict: true });
  const chat = cfg.chat;
  if (chat === undefined) return false;
  if (!chat || typeof chat !== 'object' || Array.isArray(chat)) throw new Error('Invalid chat config');
  const value = (chat as Record<string, unknown>).botsStopped;
  if (value !== undefined && typeof value !== 'boolean') throw new Error('Invalid bots stopped state');
  return value === true;
}

/** Caller must be a person-authorized control, and stop running work before claiming success. */
export function writeBotsStopped(stopped: boolean): void {
  patchUserConfig(cfg => {
    const old = cfg.chat;
    if (old !== undefined && (!old || typeof old !== 'object' || Array.isArray(old))) throw new Error('Invalid chat config');
    cfg.chat = { ...(old as Record<string, unknown> | undefined), botsStopped: stopped };
  });
}
