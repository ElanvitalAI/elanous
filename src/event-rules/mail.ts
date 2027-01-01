import type { MailPort } from '../connections/mail-port.js';
import { line, type EventRuleStore } from './store.js';

/** One word of the subject. A Korean word may carry its particle: «택배가 도착» holds «택배». */
const inSubject = (subject: string, word: string): boolean => subject.toLowerCase().split(/[^\p{L}\p{N}_]+/u).some((one) => one === word || (/\p{Script=Hangul}/u.test(word) && one.startsWith(word)));

/** One search for each rule that is on: what its sender wrote since the last look, never before the rule was switched on. Neither heads nor bodies are logged or kept. */
export async function lookAtMail(store: EventRuleStore, mail: MailPort, wake: () => void): Promise<void> {
  for (const rule of store.rules()) {
    if (!rule.on || rule.trigger !== 'mail') continue;
    const began = store.now(), { on, from } = store.mailWindow(rule.id);
    let whole = true; // one mail that cannot be read holds back neither the others nor the next look at itself
    try {
      for (const header of await mail.from(rule.mailConnection, rule.mailSender, from)) {
        if (header.at < on || header.sender.trim().toLowerCase() !== rule.mailSender.toLowerCase() || !inSubject(header.subject, rule.mailSubject.toLowerCase())) continue;
        const message = header.id; // of one mailbox; its key may change
        if (store.hasMail(rule.id, message)) continue;
        if (!header.proven) { store.mailDoubted(rule.id, header.at); continue; }
        try {
          const body = await mail.body(rule.mailConnection, header.id);
          if (body === null) continue;
          const rows = body.split(/\r?\n/u).map((one) => one.trim()), fields: Record<string, string> = {};
          for (const [name, prefix] of Object.entries(rule.mailPatterns)) {
            const row = rows.find((one) => one.startsWith(prefix.trim())), value = row && line(row.slice(prefix.trim().length), store.policy.field_chars);
            if (value) fields[name] = value;
          }
          if (store.takeMail(rule, message, fields)) wake();
        } catch { whole = false; }
      }
    } catch { whole = false; }
    if (whole) store.mailLooked(rule.id, began); else store.mailFailed(rule.id);
  }
}
