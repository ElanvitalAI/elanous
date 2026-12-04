// CHANNEL-SLACK — where Slack's settings live.
//
// Tokens: the NEXUS secret store (the same store `eln secret` manages) under two fixed ids; config.json
// only holds secret references. Env fallback (ELANOUS_SLACK_APP_TOKEN / ELANOUS_SLACK_BOT_TOKEN) mirrors
// Telegram/Discord for headless hosts. Non-secret facts sit in the `slack` section of config.json:
//   { "slack": { "appTokenRef", "botTokenRef", "ownerId", "allowedUsers": [...], "teamId", "teamName" } }

import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { getSecretAsync, setSecretAsync } from '../nexus/config/secrets/index.js';
import { userConfigPath } from '../nexus/config/paths.js';
import { isSecretRef, makeSecretRef, secretIdFromRef } from '../nexus/config/types.js';
import { acquireLockAsync } from '../storage/file-lock.js';

export const SLACK_APP_TOKEN_SECRET_ID = 'slack_1__appToken';
export const SLACK_BOT_TOKEN_SECRET_ID = 'slack_1__botToken';

export interface SlackSettings {
  appToken: string;
  botToken: string;
  ownerId: string;
  allowedUsers: string[];
  teamId?: string;
  teamName?: string;
}

export type SlackSettingsResult = { ok: true; settings: SlackSettings } | { ok: false; reason: 'not-set-up' | 'no-owner' | 'token-missing' };

const SLACK_USER_ID = /^[UW][A-Z0-9]{2,20}$/;

function section(raw: Record<string, unknown> | undefined): Record<string, unknown> {
  const s = raw?.slack;
  return s && typeof s === 'object' && !Array.isArray(s) ? s as Record<string, unknown> : {};
}

async function readToken(ref: unknown, envName: string, readSecret: (id: string) => Promise<string | undefined>): Promise<string> {
  if (isSecretRef(ref)) {
    const id = secretIdFromRef(ref);
    const value = id ? await readSecret(id) : undefined;
    if (value) return value;
  }
  return process.env[envName]?.trim() ?? '';
}

/** Read Slack's settings from the parsed config (UserConfig.raw). Never throws for a missing setup. */
export async function readSlackSettings(
  raw: Record<string, unknown> | undefined,
  readSecret: (id: string) => Promise<string | undefined> = getSecretAsync,
): Promise<SlackSettingsResult> {
  const s = section(raw);
  const appToken = await readToken(s.appTokenRef, 'ELANOUS_SLACK_APP_TOKEN', readSecret);
  const botToken = await readToken(s.botTokenRef, 'ELANOUS_SLACK_BOT_TOKEN', readSecret);
  if (!appToken && !botToken && !s.ownerId) return { ok: false, reason: 'not-set-up' };
  if (!appToken || !botToken) return { ok: false, reason: 'token-missing' };
  const ownerId = typeof s.ownerId === 'string' && SLACK_USER_ID.test(s.ownerId) ? s.ownerId : '';
  if (!ownerId) return { ok: false, reason: 'no-owner' };
  const allowedUsers = Array.isArray(s.allowedUsers) ? s.allowedUsers.filter((u): u is string => typeof u === 'string' && SLACK_USER_ID.test(u)) : [];
  return {
    ok: true,
    settings: {
      appToken, botToken, ownerId, allowedUsers: [...new Set([ownerId, ...allowedUsers])],
      ...(typeof s.teamId === 'string' ? { teamId: s.teamId } : {}),
      ...(typeof s.teamName === 'string' ? { teamName: s.teamName } : {}),
    },
  };
}

/** Save tokens to the secret store first, then the references + owner under the config lock. Other keys survive. */
export async function storeSlackSettings(
  input: { appToken: string; botToken: string; ownerId: string; teamId: string; teamName: string },
  deps: { setSecret?: (id: string, value: string) => Promise<void>; configPath?: string } = {},
): Promise<void> {
  if (!SLACK_USER_ID.test(input.ownerId)) throw new Error('invalid-slack-user-id');
  const setSecret = deps.setSecret ?? setSecretAsync;
  await setSecret(SLACK_APP_TOKEN_SECRET_ID, input.appToken);
  await setSecret(SLACK_BOT_TOKEN_SECRET_ID, input.botToken);
  const path = deps.configPath ?? userConfigPath();
  const lock = await acquireLockAsync(`${path}.lock`);
  try {
    const cfg = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown> : {};
    const prev = section(cfg);
    const prevAllowed = Array.isArray(prev.allowedUsers) ? prev.allowedUsers.filter((u): u is string => typeof u === 'string') : [];
    // A different workspace starts a fresh allowlist; the same workspace keeps the people already let in.
    const keep = prev.teamId === input.teamId ? prevAllowed : [];
    cfg.slack = {
      ...prev,
      appTokenRef: makeSecretRef(SLACK_APP_TOKEN_SECRET_ID),
      botTokenRef: makeSecretRef(SLACK_BOT_TOKEN_SECRET_ID),
      ownerId: input.ownerId,
      allowedUsers: [...new Set([input.ownerId, ...keep])],
      teamId: input.teamId,
      teamName: input.teamName,
    };
    if (!lock.stillHeld()) throw new Error('config lock lost');
    const tmp = `${path}.${randomUUID()}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify(cfg, null, 2), { mode: 0o600, flag: 'wx' });
      renameSync(tmp, path);
    } finally {
      if (existsSync(tmp)) unlinkSync(tmp);
    }
  } finally {
    lock.release();
  }
}
