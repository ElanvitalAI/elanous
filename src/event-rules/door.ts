/**
 * EVENT-RULES — the way in for one event. The sender proves itself with the value of ONE rule's address (or a signature made with it), and that rule is
 * all it can wake. The body is data: the fields the rule names are taken, the rest is dropped here, and nothing in it names an action.
 */
import { stateIdentity } from './more/state.js';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { debug } from '../debug/log.js';
import { redactSecretText } from '../debug/secret-redaction.js';
import { hashOf, line, placeOf, type EventRule, type EventRuleStore } from './store.js';

export interface EventMessage { readonly key?: string; readonly rule?: string; readonly signature?: string; readonly timestamp?: string; readonly nonce?: string; /** The sender's own name for this event. */ readonly once?: string; readonly body: string }
export interface EventAnswer { readonly status: 202 | 200 | 400 | 404 | 409 | 413 | 429; readonly body: { readonly ok: boolean; readonly result: 'taken' | 'again' | 'other' | 'not-found' | 'off' | 'too-big' | 'too-many' | 'not-readable' } }

const SIGNED_FOR_MS = 5 * 60_000; // not-policy: the same window as the signed hook of els
const NAMED = /^[\x21-\x7e]{1,200}$/;
/** What a sender signs: the rule, the time, a value used once and the body. The same form as the signed hook of els, so one sender's script serves both. */
export const signEvent = (key: string, rule: string, timestamp: string, nonce: string, body: string): string => `sha256=${createHmac('sha256', key).update(`${rule}.${timestamp}.${nonce}.${body}`).digest('hex')}`;
const say = (status: EventAnswer['status'], result: EventAnswer['body']['result']): EventAnswer => ({ status, body: { ok: status < 300, result } });

/** Only what the rule names, only plain values, one short line each. */
export function fieldsFor(rule: Pick<EventRule, 'fields' | 'tell'>, body: Readonly<Record<string, unknown>>, most: number): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of new Set([...rule.fields, ...rule.tell])) {
    let value: unknown = body;
    for (const part of name.split('.')) {
      if (part === '__proto__' || part === 'constructor' || value === null || typeof value !== 'object' || !Object.hasOwn(value, part)) { value = undefined; break; }
      value = (value as Record<string, unknown>)[part];
    }
    const text = typeof value === 'number' || typeof value === 'boolean' ? String(value) : line(value, most);
    if (text) out[name] = text;
  }
  return out;
}

const WENT = { ko: { arrived: '도착', left: '떠남' }, en: { arrived: 'Arrived', left: 'Left' } } as const;
/** What of an event is kept. A place keeps the rule's own words and none of the message, so where the phone was cannot come in with it.
 *  null: another place, or the other way. A phone that says neither means what its address stands for. */
export function takenFrom(rule: Pick<EventRule, 'trigger' | 'place' | 'way' | 'lang' | 'fields' | 'tell'>, body: Readonly<Record<string, unknown>>, most: number): Record<string, string> | null {
  if (rule.trigger === 'inside') { const name = line(redactSecretText(typeof body.name === 'string' ? body.name : ''), most); return name ? { [rule.lang === 'ko' ? '이름' : 'Name']: name } : {}; }
  if (rule.trigger !== 'place') return fieldsFor(rule, body, most);
  const same = (body.place === undefined || placeOf(body.place).toLowerCase() === rule.place.toLowerCase()) && (body.way === undefined || body.way === rule.way);
  return same ? { [WENT[rule.lang][rule.way]]: rule.place } : null;
}

export function createEventDoor(store: EventRuleStore, onTaken: () => void = () => undefined) {
  const minute = new Map<string, number[]>();
  // not-policy: retain only valid names and kinds for one hour, bounded by the event size and four path segments.
  const shapes = new Map<string, { at: number; names: Record<string, string> }>();
  const remember = (rule: EventRule, body: Record<string, unknown>): void => {
    const names: Record<string, string> = Object.create(null);
    for (const [id, last] of shapes) if (store.now() - last.at >= 60 * 60_000) shapes.delete(id); // not-policy: expire after one hour
    const walk = (value: unknown, path: string, depth: number): void => {
      if (path) names[path] = Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value;
      if (depth >= 4 || value === null || typeof value !== 'object') return; // not-policy: path depth limit
      for (const [key, child] of Object.entries(value)) {
        if (!/^(?:[A-Za-z_][A-Za-z0-9_]{0,39}|[0-9]{1,10})$/.test(key) || (!path && !/^[A-Za-z]/.test(key)) || key === 'constructor' || key === '__proto__') continue; // not-policy: bounded field segments
        walk(child, path ? `${path}.${key}` : key, depth + 1);
      }
    };
    walk(body, '', 0);
    shapes.set(rule.id, { at: store.now(), names });
  };
  const lastShape = (id: string): Record<string, string> => {
    const last = shapes.get(id);
    if (!last || store.now() - last.at >= 60 * 60_000) { shapes.delete(id); return {}; } // not-policy: one hour
    return last.names;
  };
  const signedBy = (m: EventMessage): EventRule | null => {
    const rule = m.rule ? store.rule(m.rule) : null, key = rule?.proof === 'signed' ? store.signingKey(rule.id) : null;
    if (!rule || rule.trigger === 'inside' || rule.trigger === 'mail' || rule.trigger === 'time' || !key || !/^\d{1,12}$/.test(m.timestamp ?? '') || !/^[A-Za-z0-9_-]{8,128}$/.test(m.nonce ?? '') || Math.abs(store.now() - Number(m.timestamp) * 1000) > SIGNED_FOR_MS) return null;
    const want = Buffer.from(signEvent(key, rule.id, m.timestamp!, m.nonce!, m.body)), given = Buffer.from(m.signature ?? '');
    return want.length === given.length && timingSafeEqual(want, given) ? rule : null;
  };
  /** One event for one rule that is already proven. */
  function into(rule: EventRule, body: Record<string, unknown>, own: string | undefined, raw: string): EventAnswer {
    const fields = takenFrom(rule, body, store.policy.field_chars), named = own !== undefined && NAMED.test(own), now = store.now();
    if (!fields) return say(200, 'other');
    if (rule.trigger !== 'place' && rule.trigger !== 'inside') remember(rule, body);
    // The sender may say when it happened. It can only make an event older, never newer.
    const said = typeof body.at === 'string' ? Date.parse(body.at) : NaN, at = Number.isFinite(said) && said < now ? said : now;
    // Of a place not even a hash of the message is kept: two numbers of a map are few enough to try them all.
    const { event, again } = store.take(rule, { once: named ? `id:${hashOf(rule.more.stateField ? JSON.stringify([own, stateIdentity(body, rule.more.stateField)]) : own)}` : `same:${hashOf(rule.trigger === 'place' ? '' : raw)}`, named, at, fields });
    debug.log('event-rules', again ? 'again' : 'taken', { rule: rule.id, event: event.id });
    if (again) return say(200, 'again');
    onTaken();
    return say(202, 'taken');
  }
  /** No more than the policy says in one minute; one line in the records says so. */
  function often(rule: EventRule): boolean {
    const now = store.now(), last = (minute.get(rule.id) ?? []).filter((t) => now - t < 60_000);
    if (last.length >= store.policy.per_minute) { store.refuse(rule); debug.log('event-rules', 'refused', { rule: rule.id, why: 'too-many' }); return true; }
    minute.set(rule.id, [...last, now]);
    return false;
  }
  return {
    lastShape,
    /** The person's own phone, known by its sign-in: every rule that is on for this place and way. It needs no address. */
    went(said: Readonly<Record<string, unknown>>, once?: string): number {
      const { place, way, at } = said; let begun = 0;
      for (const rule of store.rules()) if (rule.on && rule.trigger === 'place' && place !== undefined && way !== undefined && takenFrom(rule, { place, way }, 0) && !often(rule) && into(rule, { place, way, at }, once, '').status === 202) begun++;
      return begun;
    },
    take(m: EventMessage): EventAnswer {
      if (Buffer.byteLength(m.body) > store.policy.body_bytes) return say(413, 'too-big');
      const signed = m.signature !== undefined, rule = signed ? signedBy(m) : m.key ? store.byKey(m.key) : null;
      // An address that ended, one that never was and a wrong signature sound the same.
      if (!rule) { debug.log('event-rules', 'refused', { why: signed ? 'signature' : 'unknown-address' }); return say(404, 'not-found'); }
      if (often(rule)) return say(429, 'too-many');
      if (!rule.on) { store.refuse(rule, 'off'); debug.log('event-rules', 'refused', { rule: rule.id, why: 'off' }); return say(409, 'off'); }
      let body: Record<string, unknown> = {}; const unreadable = (): EventAnswer => { store.refuse(rule, 'unreadable'); debug.log('event-rules', 'refused', { rule: rule.id, why: 'unreadable' }); return say(400, 'not-readable'); };
      if (m.body.trim()) {
        try { const read: unknown = JSON.parse(m.body); if (!read || typeof read !== 'object' || Array.isArray(read)) return unreadable(); body = read as Record<string, unknown>; }
        catch { return unreadable(); }
      }
      const own = signed ? m.nonce : m.once ?? (rule.trigger !== 'place' && (typeof body.id === 'string' || typeof body.id === 'number') ? String(body.id) : undefined);
      return into(rule, body, own, m.body);
    },
  };
}
