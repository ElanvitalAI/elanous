/**
 * EVENT-RULES — an event from inside: a job that ended, a timed one, an alarm of a server. It is a call in this computer, so there is no address and no
 * key. It writes the event for the rules that wait for it and starts nothing itself: a rule that needs a yes still asks.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { debug } from '../debug/log.js';
import type { WorldEntry } from '../guardian-agent/world.js';
import { nexusRootDir } from '../nexus/paths.js';
import { takenFrom } from './door.js';
import { EventRuleStore, hashOf, type RuleInside } from './store.js';

let go: (() => void) | undefined;
/** The process that does the rules says how to wake it; every other one only writes. */
export function onInsideEvent(wake: (() => void) | undefined): void { go = wake; }

/** The rule that began a job, and whether the person pressed at that rule that what comes of it goes to the phone. null: a job of the person. */
export function ruleOfJob(job: string, dir = join(nexusRootDir(), 'event-rules')): { readonly id: string; readonly name: string; readonly told: boolean } | null {
  if (!existsSync(join(dir, 'event-rules.sqlite'))) return null;
  let store: EventRuleStore | undefined;
  try { store = new EventRuleStore(dir); const rule = store.ruleOf(job); return rule ? { id: rule.id, name: rule.name, told: rule.target === 'phone' && rule.results === true } : null; }
  catch { debug.log('event-rules', 'job-not-read', {}, { level: 'warn' }); return null; }
  finally { store?.close(); }
}

export interface InsideEvent { /** One thing has one name: the same again is the same event. */ readonly once: string; /** What the person knows it by. */ readonly name: string; /** The job it is about. */ readonly job?: string }
/** How many rules it began. It never throws: what it is about goes on whatever happens here. */
export function insideHappened(what: RuleInside, event: InsideEvent, dir = join(nexusRootDir(), 'event-rules'), now?: () => number): number {
  if (!existsSync(join(dir, 'event-rules.sqlite'))) return 0;
  let store: EventRuleStore | undefined, begun = 0;
  try {
    store = new EventRuleStore(dir, now);
    for (const rule of store.rules()) {
      if (!rule.on || rule.trigger !== 'inside' || rule.inside !== what || (event.job && store.isOwn(rule.id, event.job))) continue;
      if (store.lately(rule.id) >= store.policy.per_minute) { store.refuse(rule); continue; }
      if (!store.take(rule, { once: `in:${hashOf(event.once)}`, named: true, at: store.now(), fields: takenFrom(rule, { name: event.name }, store.policy.field_chars) ?? {} }).again) begun++;
    }
    if (begun) go?.();
  } catch { debug.log('event-rules', 'inside-failed', { what }, { level: 'warn' }); }
  finally { store?.close(); }
  if (begun) debug.log('event-rules', 'inside', { what, rules: begun });
  return begun;
}

/** Servers that got into trouble since the last look: gone, too busy, or out of room. One that was in it already says nothing again. */
export function serverAlarms(prev: readonly WorldEntry[], next: readonly WorldEntry[]): { server: string; trouble: 'unreachable' | 'overloaded' | 'disk' }[] {
  const was = new Map(prev.filter(e => e.kind === 'host').map(e => [e.id, e] as const));
  return next.flatMap(e => {
    const before = e.kind === 'host' ? was.get(e.id) : undefined;
    if (!before) return [];
    return [...((e.status === 'unreachable' || e.status === 'overloaded') && before.status !== e.status ? [{ server: e.id, trouble: e.status } as const] : []),
      ...(e.facts.diskPressure === true && before.facts.diskPressure !== true ? [{ server: e.id, trouble: 'disk' } as const] : [])];
  });
}
/** The guardian looked at the servers: its look before and this one. */
export function serversLooked(before: readonly WorldEntry[], now: readonly WorldEntry[], at: string): void {
  for (const { server, trouble } of serverAlarms(before, now)) insideHappened('server_alarm', { once: `${server}:${trouble}:${at}`, name: `${server} · ${trouble}` });
}
