/**
 * A pull request whose facts could not be read says so.
 * Observe: the collector's error for one PR · Decide: once per PR and cause (numbers and ids in the text do not make a new cause) ·
 * Hand over: one mail to the seat that is accountable for judging. The read itself is tried again by the next pass.
 */
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { debug } from '../../debug/log.js';
import { redactSecretText } from '../../debug/secret-redaction.js';
import { appendOnce } from '../../msg/append-once.js';
import { openMsgStore } from '../../msg/msg-store.js';
import { loadLiaisonMap } from '../liaison/index.js';
import { accountableOf } from '../liaison/rnr.js';

const DOMAIN = '판정';
/** The same fault with another process number, time, commit or file copy is one cause. */
const causeOf = (text: string): string => text.replace(/\b(?=[0-9a-f-]*\d)[0-9a-f][0-9a-f-]{6,}\b/giu, '#').replace(/\d+/gu, '#').replace(/\s+/gu, ' ').trim();

/** Never throws: a report that cannot be written must not stop the other pull requests. */
export function unreadPrReporter(stateRoot: string): (pr: number, cause: unknown) => void {
  return (pr, cause) => {
    const why = redactSecretText(cause instanceof Error ? cause.message : String(cause)).split(/\r?\n/u)[0]!.slice(0, 500);   // not-policy: one line of a mail
    debug.log('judge-butler', 'pr-facts-unread', { pr, why });
    try {
      const map = loadLiaisonMap(), owner = map && accountableOf(map.rnr, DOMAIN);
      if (!owner || !map?.actors.has(owner)) throw Error(`no accountable seat for ${DOMAIN} in the liaison map`);
      const key = `pr-facts-unread:${pr}:${createHash('sha256').update(causeOf(why)).digest('hex').slice(0, 16)}`;
      mkdirSync(join(stateRoot, 'msg'), { recursive: true });
      const store = openMsgStore(join(stateRoot, 'msg', 'messages.db'));
      try {
        appendOnce(store, key, () => ({ from: 'PR-FACTS', to: owner, intent: 'request', needsAck: true, refs: [key, `pr:${pr}`],
          body: `The facts of pull request #${pr} cannot be read, so the cells that name it are not judged: ${why}. Every pass tries again. This is said once for each cause.` }));
      } finally { store.close(); }
    } catch (error) { debug.log('judge-butler', 'pr-facts-unread-report-failed', { pr, error: String(error) }); }
  };
}
