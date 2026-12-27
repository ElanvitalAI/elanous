// RAIL-SAYS-WHY-IT-WAITS: on 12-23 the 5-minute spacing ended at 14:00 by its own end time, the default of 60 minutes came back, and a GREEN
// build with the repair the fleet waited for sat until somebody looked. What holds the next install is said once, when it begins.
import { Database } from 'bun:sqlite';
import { noInstallUntil } from './rail-landing-policy.js';
import { triggerRegistryPath } from './trigger-ledger-read.js';

export interface Held { key: string; text: string; to?: string }
interface Trigger { stage: string; window: string | null; error: string | null; next: string | null }
const clock = (ms: number) => new Date(ms).toLocaleTimeString('en-GB', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit' });

/** Only asked while a GREEN build newer than the installed one waits. `null` = nothing holds it for `sayMin` or longer. */
export function railHeld(root: string, base: string, now: number, c: { due: number; spacingMin: number; sayMin: number; ask?: { id: string; actor: string; why: string } }): Held | null {
  const until = noInstallUntil(root, now);
  if (until) return { key: `${base}/no-start-${until}`, text: `rail-on-landing.yaml#no_start holds every install until ${clock(until)}` };
  if (c.ask) return { key: `${base}/ask-${c.ask.id}`, text: c.ask.why, to: c.ask.actor };
  const long = c.sayMin * 60_000;
  let t: Trigger | null = null;
  try {
    const db = new Database(triggerRegistryPath(root), { readonly: true });
    try {
      t = db.query(`SELECT r.stage, f.window, f.error, f.next_retry_at AS next FROM graph_trigger_registry r
        LEFT JOIN graph_trigger_fires f ON f.graph_id = r.graph_id AND f.status = 'retry-wait'
        WHERE r.graph_id = 'rail' ORDER BY f.window DESC LIMIT 1`).get() as Trigger | null;
    } finally { db.close(); }
  } catch { /* unreadable: the spacing below is still known */ }
  if (t && t.stage !== 'live') return { key: `${base}/stopped`, text: `the rail trigger is ${t.stage}. Only this starts it again: eln loop trigger revive rail` };
  // A request held back by HQ load is retried every minute, one that failed waits for its backoff. Both are one window.
  if (t?.window && t.next && (now - Date.parse(t.window) >= long || Date.parse(t.next) - now >= long))
    return { key: `${base}/request-${t.window}`, text: `the install request of ${clock(Date.parse(t.window))} did not run: ${(t.error ?? 'no reason recorded').slice(0, 300)}. It is tried again at ${clock(Date.parse(t.next))}` };
  if (c.due - now >= long) return { key: `${base}/spacing`, text: `rail-on-landing.yaml#spacing_min is ${c.spacingMin}, so the next one starts at ${clock(c.due)} at the earliest` };
  return null;
}
