import { createHash } from 'node:crypto';
import { closeSync, mkdirSync, openSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { WEBCHAT_TICKET_CLOCK_MS, type WebChatTicket } from './webchat-ticket.js';

/**
 * Takes the number of a ticket once, on disk, so that a restart or a second process does not take it again.
 * One empty file for each number: making it fails when it is there. Only rightly signed tickets come this far.
 */
export function takeWebChatTicketOnce(dir: string, ticket: Pick<WebChatTicket, 'nonce' | 'exp'>, now: number): 'taken' | 'spent' | 'not-kept' {
  const name = `${ticket.exp}-${createHash('sha256').update(ticket.nonce).digest('hex')}`;
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (const old of readdirSync(dir)) {
      const end = /^(\d+)-[0-9a-f]{64}$/.exec(old)?.[1];
      if (end && Number(end) + 2 * WEBCHAT_TICKET_CLOCK_MS <= now) rmSync(join(dir, old), { force: true });
    }
  } catch { return 'not-kept'; }
  try {
    closeSync(openSync(join(dir, name), 'wx', 0o600));
    return 'taken';
  } catch (error) { return (error as NodeJS.ErrnoException).code === 'EEXIST' ? 'spent' : 'not-kept'; }
}
