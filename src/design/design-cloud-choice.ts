/**
 * The person's own word on this computer: may the design documents also be kept in the cloud space of this account?
 * Asked once per account and computer; until a yes nothing is sent. A switch in the settings changes it at any time.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { debug } from '../debug/log.js';

export type DesignCloudChoice = 'ask' | 'on' | 'off';
type Said = Record<string, { readonly on: boolean; readonly at: string }>;
const fileOf = (stateDir: string): string => join(stateDir, 'design-sync', 'choice.json');

function read(stateDir: string): Said {
  try {
    const said = JSON.parse(readFileSync(fileOf(stateDir), 'utf8')) as unknown;
    if (said && typeof said === 'object' && !Array.isArray(said)) return said as Said;
    throw new Error('not a choice');
  } catch (error) {
    // Unreadable is not a yes: the person is asked again.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') debug.log('design.sync', 'choice-unreadable', {}, { level: 'error' });
    return {};
  }
}

export function designCloudChoice(stateDir: string, account: string): DesignCloudChoice {
  const said = read(stateDir), one = Object.hasOwn(said, account) ? said[account] : undefined;
  return one?.on === true ? 'on' : one?.on === false ? 'off' : 'ask';
}

export function setDesignCloudChoice(stateDir: string, account: string, on: boolean, now: Date = new Date()): void {
  const path = fileOf(stateDir), next = `${path}.${randomUUID().slice(0, 8)}.tmp`;
  mkdirSync(join(stateDir, 'design-sync'), { recursive: true, mode: 0o700 });
  writeFileSync(next, `${JSON.stringify({ ...read(stateDir), [account]: { on, at: now.toISOString() } })}\n`, { mode: 0o600 });
  renameSync(next, path);
}
