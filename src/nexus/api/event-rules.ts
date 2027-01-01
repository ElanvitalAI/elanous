// EVENT-RULES — the two doors of the automation rules on this computer: the way in for one event (`/v1/event-rules/in`, the sender proves itself with
// the value of one rule's address) and the owner's list (`/v1/event-rules`). The way in answers only over the private network or from this computer.
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readActions } from '../../actions/list.js';
import { join } from 'node:path';
import { debug } from '../../debug/log.js';
import { createEventDoor, takenFrom, type EventMessage } from '../../event-rules/door.js';
import { availableReadyRuleTemplates } from '../../event-rules/ready.js';
import { EVENT_RULE_GRAPH, createEventRules, fieldText, questionFor, tryRule, type EventRuleHands } from '../../event-rules/run.js';
import { onInsideEvent } from '../../event-rules/inside.js';
import { lookAtMail } from '../../event-rules/mail.js';
import { nextTime } from '../../event-rules/at-time.js';
import { gmailMailPort, type MailPort } from '../../connections/mail-port.js';
import { createGmailConnect } from '../../connections/gmail-connect.js';
import { proposeEventRule } from '../../event-rules/propose.js';
import { exportRules, PortableError, readRules } from '../../event-rules/portable.js';
import { EventRuleRefused, EventRuleStore, RULE_INSIDE, type EventRule, type EventRuleInput, type EventState, type RuleEvent } from '../../event-rules/store.js';
import { removeRun } from '../../exec-requests/runner.js';
import type { ExecRequest } from '../../exec-requests/store.js';
import { noticeDoor, noticeHappened, noticeOver } from '../../notices/notice-door.js';
import { hqOperatorPolicy } from './hq-operator-session.js';
import { EVENT_IN_PATH } from './rest-route-paths.js';
import { loadTailnetAccessPolicy } from './tailnet-auth.js';

const reply = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const OWNER_BYTES = 16_384; // not-policy: one filled-in form

/** Reads no further than `most` bytes. null: there was more. */
async function atMost(req: Request, most: number): Promise<string | null> {
  if (Number(req.headers.get('content-length') ?? 0) > most) return null;
  const parts: Uint8Array[] = []; let size = 0;
  if (req.body) for await (const part of req.body as unknown as AsyncIterable<Uint8Array>) { size += part.byteLength; if (size > most) return null; parts.push(part); }
  return Buffer.concat(parts).toString('utf8');
}

export interface EventRulesDeps { readonly mailConnect?: ReturnType<typeof createGmailConnect>; readonly mail?: MailPort; readonly dir: string; readonly root: string; readonly hands: EventRuleHands; /** What another device types before the path, or null when this computer is on no private network. */ /** This computer looks after servers. */ readonly servers?: () => boolean; /** How many phones take its notices. */ readonly phones?: () => number; /** The work one event began. */ readonly workOf?: (id: string) => ExecRequest | null; /** Deletes a finished piece of work and what it made here. false: it still goes on. */ readonly forgetWork?: (id: string) => boolean; readonly base?: () => Promise<string | null>; readonly now?: () => number; readonly zone?: () => string; readonly phoneZone?: () => string | null | undefined }

export function createEventRulesApi(deps: EventRulesDeps) {
  const zone = deps.zone ?? (() => { try { return noticeDoor().settings().phoneZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return Intl.DateTimeFormat().resolvedOptions().timeZone; } });
  const store = new EventRuleStore(deps.dir, deps.now), rules = createEventRules({ store, hands: deps.hands, root: deps.root, zone }), mailConnect = deps.mailConnect ?? createGmailConnect();
  let look: ReturnType<typeof setTimeout> | null = null, ended = false;
  const go = (first: 'pump' | 'wake' = 'pump'): void => {
    void rules[first]().catch(() => { debug.log('event-rules', 'round-failed', {}, { level: 'warn' }); }).finally(() => {
      if (ended || look || !rules.waits()) return;
      look = setTimeout(() => { look = null; go(); }, store.policy.look_ms); // wait-reason: a question waits for the person's answer, which another door writes beside the run; nothing is looked at while no question waits
      look.unref?.();
    });
  };
  const door = createEventDoor(store, () => go());
  let timeTimer: ReturnType<typeof setTimeout> | undefined;
  const checkTime = (): void => {
    if (ended) return;
    if (timeTimer) clearTimeout(timeTimer);
    const now = store.now();
    for (const rule of store.rules()) {
      if (!rule.on || rule.trigger !== 'time') continue;
      const schedule = rule.date ? { time: rule.time, date: rule.date } : { time: rule.time, days: rule.days };
      const from = Math.max(rule.createdAt - 1, now - rule.lateMinutes * 60_000 - 1); // not-policy: convert the rule's lateness from minutes to milliseconds
      const zone = deps.phoneZone?.() ?? rule.timezone;
      const dayMs = 86_400_000; // not-policy: one day after a one-off reminder
      if (rule.date) {
        const completed = rule.at ?? nextTime(schedule, zone, rule.createdAt - 1);
        if (completed !== null && now >= completed + dayMs) { store.end(rule.id); continue; }
      }
      const due = rule.at === undefined ? nextTime(schedule, zone, from) : rule.at > from ? rule.at : null;
      if (due !== null && due <= now) {
        // One moment rings once, whatever day it is where the phone is now; a reminder of a clock time rings once a day.
        const day = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(due);
        const result = store.take(rule, { once: rule.at === undefined ? `time:${day}` : `at:${rule.at}`, named: true, at: due, fields: {} });
        if (!result.again) go();
      }
    }
    const minute = 60_000; // not-policy: milliseconds in one clock minute
    timeTimer = setTimeout(checkTime, minute - (now % minute)); // wait-reason: check at each civil-minute boundary and after a suspended computer resumes
    timeTimer.unref?.();
  };
  checkTime();
  onInsideEvent(() => go());
  let mailTimer: ReturnType<typeof setTimeout> | undefined, mailTurn: Promise<void> | undefined;
  const checkMail = (): Promise<void> => {
    if (!deps.mail || ended) return Promise.resolve();
    return mailTurn ??= lookAtMail(store, deps.mail, () => go()).finally(() => { mailTurn = undefined; });
  };
  const scheduleMail = (): void => {
    mailTimer = setTimeout(() => { void checkMail().finally(() => { if (!ended) scheduleMail(); }); }, 5 * 60_000); // wait-reason: mail is checked every five minutes, without overlapping checks
    mailTimer.unref?.();
  };
  if (deps.mail) scheduleMail();

  /** The value of an address never comes into a log: it is read here, and this file writes no path and no header. */
  async function eventIn(req: Request, trusted: boolean): Promise<Response> {
    if (!trusted) return reply({ ok: false, result: 'not-found' }, 404);
    if (req.method !== 'POST') return reply({ ok: false, result: 'method-not-allowed' }, 405);
    const body = await atMost(req, store.policy.body_bytes);
    if (body === null) return reply({ ok: false, result: 'too-big' }, 413);
    const head = (name: string): string | undefined => req.headers.get(name) ?? undefined, inPath = new URL(req.url).pathname.slice(EVENT_IN_PATH.length + 1), signature = head('x-event-signature'), once = head('x-event-id');
    const message: EventMessage = signature !== undefined
      ? { rule: head('x-event-rule'), signature, timestamp: head('x-event-time'), nonce: head('x-event-nonce'), body }
      : { key: head('x-event-key') ?? (inPath || undefined), once, body };
    const answer = door.take(message);
    return reply(answer.body, answer.status);
  }

  /** A yes only begins the work. How the work itself stands is asked where it is done, so «done» is never said of work that runs or failed. */
  const workOf = (event: Pick<RuleEvent, 'state' | 'why'>): ExecRequest | null => { try { return event.state === 'done' && event.why.startsWith('work:') ? deps.workOf?.(event.why.slice(5)) ?? null : null; } catch { return null; } };
  const standing = (event: Pick<RuleEvent, 'state' | 'why'>, work = workOf(event)): EventState => !work || work.status === 'done' ? event.state : work.status === 'failed' ? 'failed' : 'running';
  const shown = (rule: EventRule) => { const last = store.lastOf(rule.id); const more = rule.more.restUntil !== undefined && rule.more.restUntil <= store.now() ? (rule.more.late !== undefined ? { late: rule.more.late } : {}) : rule.more; return { ...rule, more, ...(rule.trigger === 'mail' ? { mailUnavailableSince: store.mailSince(rule.id), mailDoubtedAt: store.mailDoubt(rule.id) } : {}), ...(rule.action === 'work' ? { examples: store.examples(rule.id) } : {}), last: last && { at: last.at, state: standing(last), ...((last.state === 'refused' || last.state === 'skipped' || last.why === 'action-gone') ? { why: last.why } : {}) } }; };
  const record = ({ run, ...event }: RuleEvent) => {
    const work = workOf(event);
    return { ...event, state: standing(event, work), repeatedAt: store.repeatedAt(event.id), retryable: store.retained({ ...event, run }) && store.valued({ ...event, run }) && ['late', 'unanswered', 'off', 'resting', 'failed'].includes(standing(event, work)), ...(event.state === 'asking' ? { run } : {}), text: fieldText(event.fields),
      ...(work ? { work: { asks: work.status === 'running' ? work.approvals : [], results: work.results.map(({ kind, title, url }) => ({ kind, title, url })), ...(work.session ? { session: work.session } : {}), ...(work.status === 'failed' ? { why: work.summary } : {}) } } : {}) };
  };
  const list = async () => reply({ zone: zone(), mail: !!deps.mail && await mailConnect.ready(), rules: store.rules().map(shown), records: store.records().map(record), limits: { perMinute: store.policy.per_minute, keepDays: store.policy.keep_days, fields: store.policy.fields_max, tell: store.policy.tell_max }, inside: RULE_INSIDE.filter((one) => one !== 'server_alarm' || deps.servers?.()), phones: deps.phones?.() ?? 0, ready: availableReadyRuleTemplates(), mailboxes: store.mailboxes() });
  /** Shown once. The value goes in a header; a sender that cannot set one uses the longer address. */
  const address = async (rule: EventRule, key: string) => {
    if (rule.trigger === 'inside' || rule.trigger === 'mail' || rule.trigger === 'time') return { rule: shown(rule), key: null, address: null }; // nobody outside may say it, so nobody gets a value
    const base = await (deps.base ?? (async () => null))().catch(() => null);
    return { rule: shown(rule), key, address: base && `${base}${EVENT_IN_PATH}` };
  };

  async function propose(req: Request): Promise<Response> {
    if (req.method !== 'POST') return reply({ error: 'method-not-allowed' }, 405);
    try {
      const text = await atMost(req, OWNER_BYTES), read: unknown = text ? JSON.parse(text) : null;
      const sentence = read && typeof read === 'object' && !Array.isArray(read) ? (read as { sentence?: unknown }).sentence : undefined;
      return reply(proposeEventRule(sentence, (candidate) => store.validate(candidate)));
    } catch (error) {
      if (error instanceof SyntaxError) return reply({ error: 'not-readable' }, 400);
      throw error;
    }
  }

  async function owner(req: Request): Promise<Response> {
    if (req.method === 'GET') return list();
    if (req.method !== 'POST') return reply({ error: 'method-not-allowed' }, 405);
    try {
      const text = await atMost(req, 2_100_000), read: unknown = text ? JSON.parse(text) : null; // not-policy: JSON-escaped portable file plus selection metadata
      if (!read || typeof read !== 'object' || Array.isArray(read)) return reply({ error: 'not-readable' }, 400);
      const { do: what, id: named, rule: input } = read as { do?: unknown; id?: unknown; rule?: unknown }, id = typeof named === 'string' ? named : '';
      if (what === 'mail-connect-start') { try { return reply({ url: await mailConnect.start(new URL(req.url).origin) }); } catch { return reply({ error: 'mail-connection-unavailable' }, 400); } }
      if (what === 'mail-connect-complete') { try { const callback = (read as { callback?: unknown }).callback; if (typeof callback !== 'string') throw new Error('invalid'); const id = await mailConnect.complete(callback); let name: string; try { name = await deps.mail!.name(id); } catch (error) { await mailConnect.forget(id); throw error; } const old = store.addMailbox(id, name); if (old) await mailConnect.forget(old).catch(() => undefined); return reply({ joined: name }); } catch { return reply({ error: 'mail-connection-unavailable' }, 400); } }
      if (what === 'propose') {
        const sentence = (read as { sentence?: unknown }).sentence;
        const proposal = proposeEventRule(sentence, (candidate) => store.validate(candidate));
        return reply(proposal);
      }
      if (what === 'export-settings') return new Response(exportRules(store.rules()), { headers: { 'content-type': 'application/json; charset=utf-8', 'content-disposition': 'attachment; filename="rules.json"', 'cache-control': 'no-store' } });
      if (what === 'preview-settings' || what === 'import-settings') {
        const request = read as { file?: unknown; selection?: unknown }, inputs = readRules(request.file, store);
        if (what === 'preview-settings') return reply({ rules: inputs.map((rule, index) => ({ index, name: rule.name, action: rule.action, duplicate: store.rules().some(existing => existing.name === rule.name) })), count: inputs.length, capabilities: { work: inputs.filter(rule => rule.action === 'work').length, notify: inputs.filter(rule => rule.action === 'notify').length, keep: inputs.filter(rule => rule.action === 'keep').length } });
        if (!Array.isArray(request.selection)) throw new PortableError('Selection must be a list');
        const seen = new Set<number>();
        const items = request.selection.map((item: unknown) => {
          if (!item || typeof item !== 'object' || Array.isArray(item)) throw new PortableError('Invalid selection');
          const choice = item as Record<string, unknown>;
          if (Object.keys(choice).some(key => key !== 'index' && key !== 'duplicate')) throw new PortableError('Unknown selection field');
          if (!Number.isSafeInteger(choice.index) || (choice.index as number) < 0 || (choice.index as number) >= inputs.length || seen.has(choice.index as number) || !['replace', 'both', 'skip'].includes(choice.duplicate as string)) throw new PortableError('Invalid selection or duplicate choice');
          seen.add(choice.index as number);
          return { input: inputs[choice.index as number]!, duplicate: choice.duplicate as 'replace' | 'both' | 'skip' };
        });
        const made = store.importRules(items);
        return reply({ imported: await Promise.all(made.map(one => address(one.rule, one.key))) });
      }
      if (what === 'open-notice') {
        const legacy = (read as { token?: unknown }).token;
        const token = (read as { press?: unknown }).press ?? legacy;
        const grant = typeof token === 'string' ? presses.get(token) : undefined;
        if (legacy !== undefined && typeof token === 'string') presses.delete(token);
        if (!grant || grant.rule !== id || grant.until <= Date.now()) {
          return legacy !== undefined ? reply({ open: null }) : reply({ error: 'not-found' }, 404);
        }
        presses.delete(token as string);
        const rule = store.rule(id);
        return reply({ open: rule?.action === 'notify' ? rule.more.open ?? null : null });
      }
      if (what === 'add') { const made = store.add((input && typeof input === 'object' ? input : {}) as EventRuleInput); return reply(await address(made.rule, made.key)); }
      if (what === 'went') return reply({ started: door.went(read as Record<string, unknown>, req.headers.get('x-event-id') ?? undefined) }); // the phone of this person says a place's name and the way; nothing else of it is read
      if (what === 'again') {
        const original = store.event(id);
        const result = store.repeat(id, !!original && standing(original) === 'failed');
        if (!result.again) go();
        return reply({ started: !result.again, event: record(result.event) });
      }
      if (what === 'forget') { // of a record, not of a rule: a result outlives the rule that asked for it
        const event = store.event(id), stood = event && standing(event);
        if (!event || !stood || event.why === 'forgotten') throw new EventRuleRefused('not-there');
        const work = event.why.startsWith('work:') ? event.why.slice(5) : null, going = ['waiting', 'running', 'asking'];
        if (going.includes(stood) || (work && !(deps.forgetWork?.(work) ?? false))) throw new EventRuleRefused('still-going');
        if (event.run) removeRun(deps.root, EVENT_RULE_GRAPH, event.run);
        store.forget(id, stood); noticeOver(`event-rule-${id}`); if (work) noticeOver(`exec-${work}`);
        return reply({ ok: true });
      }
      const rule = store.rule(id);
      if (!rule) throw new EventRuleRefused('not-there');
      if (what === 'try') {
        store.tried(id);
        const cases = tryRule(rule, store.policy.field_chars, store.now(), zone()), shape = door.lastShape(id);
        // Rebuild made-up data, never values from the last message. Conflicting paths retain the container.
        const body: Record<string, any> = {};
        for (const name of [...new Set([...rule.fields, ...rule.tell])].sort((a, b) => a.length - b.length)) {
          const parts = name.split('.'); let at: any = body;
          parts.forEach((part, i) => {
            if (i === parts.length - 1) { if (!(part in at)) at[part] = shape[name] === 'object' ? {} : shape[name] === 'array' ? [] : rule.tell.includes(name) ? '1042' : rule.lang === 'ko' ? '지어낸 값' : 'a made-up value'; }
            else { at[part] ??= /^\d+$/.test(parts[i + 1]!) ? [] : {}; if (typeof at[part] === 'object' && at[part] !== null) at = at[part]; }
          });
        }
        if (rule.trigger !== 'place' && rule.trigger !== 'inside') {
          const takes = takenFrom(rule, body, store.policy.field_chars) ?? {};
          cases[0] = { ...cases[0]!, takes: fieldText(takes), asks: rule.consent === 'ask' ? questionFor(rule, takes) : null };
        }
        const containers = rule.fields.filter((name) => shape[name] === 'object' || shape[name] === 'array');
        for (const name of containers) {
          const children = Object.keys(shape).filter((key) => key.startsWith(`${name}.`) && !key.slice(name.length + 1).includes('.')).map((key) => key.slice(name.length + 1));
          cases.push({ said: rule.lang === 'ko' ? `안에 여러 값이 있어요: ${children.join(', ')}` : `Contains multiple values: ${children.join(', ')}`, takes: '', asks: null, same: false, condition: 'holds' });
        }
        return reply({ rule: shown(store.rule(id)!), cases });
      }
      if (what === 'on' || what === 'off') { const now = store.switch(id, what === 'on'); go(); return reply({ rule: shown(now) }); }
      if (what === 'rest') return reply({ rule: shown(store.rest(id, (read as { until?: unknown }).until as number | undefined)) });
      if (what === 'unrest') return reply({ rule: shown(store.rest(id, null)) });
      if (what === 'results' || what === 'no-results') return reply({ rule: shown(store.tellResults(id, what === 'results')) });
      if (what === 'more') return reply({ rule: shown(store.more(id, (read as { more?: unknown }).more)) });
      if (what === 'tell') return reply({ rule: shown(store.tell(id, (read as { tell?: unknown }).tell)) });
      if (what === 'new-address') { if (rule.trigger === 'inside' || rule.trigger === 'mail' || rule.trigger === 'time') throw new EventRuleRefused('trigger'); const key = store.newKey(id); return reply(await address(store.rule(id)!, key)); }
      if (what === 'end') { store.end(id); go(); return reply({ ok: true }); }
      return reply({ error: 'unknown' }, 400);
    } catch (error) {
      if (error instanceof PortableError) return reply({ error: error.message }, 400);
      if (error instanceof EventRuleRefused) return reply({ error: error.why }, error.why === 'not-there' ? 404 : 400);
      if (error instanceof SyntaxError) return reply({ error: 'not-readable' }, 400);
      throw error;
    }
  }
  return { eventIn, owner, propose, checkMail,
    choiceCurrent: rules.choiceCurrent,
    wake: () => { checkTime(); go('wake'); }, stop(): void { ended = true; onInsideEvent(undefined); if (look) clearTimeout(look); if (mailTimer) clearTimeout(mailTimer); if (timeTimer) clearTimeout(timeTimer); look = null; rules.stop(); } };
}
export type EventRulesApi = ReturnType<typeof createEventRulesApi>;

const PAGE = '/app/automations/';
// Press tickets are opaque, expire, and are consumed before the destination is returned.
const presses = new Map<string, { rule: string; until: number }>();
const PRESS_LIMIT = 4096; // not-policy: bound memory used by unpressed notices; source: #64478
const OPEN_GRANT_MS = 7 * 24 * 60 * 60_000; // not-policy: a notice may be pressed for one week; source: #64478
function pressFor(rule: EventRule): string {
  const now = Date.now();
  for (const [key, grant] of presses) if (grant.until <= now) presses.delete(key);
  if (presses.size >= PRESS_LIMIT) presses.delete(presses.keys().next().value!);
  const token = randomBytes(24).toString('base64url'); // source: #64478 — opaque one-use press ticket
  presses.set(token, { rule: rule.id, until: now + OPEN_GRANT_MS });
  return `&open=1&press=${token}&token=${token}`;
}
/** What the actions reach on this computer. A locked screen shows the kind of the notice only; the words of an event stand on the page. */
export function handsHere(savedRoot: string, work: (sentence: string, data?: string) => string): EventRuleHands {
  const call = (kind: string, rule: EventRule, event: { id: string }, ask?: Parameters<EventRuleHands['asks']>[2]): void => noticeHappened({ key: `event-rule-${event.id}`, kind, place: `event-rule:${rule.id}`, url: `${PAGE}?rule=${encodeURIComponent(rule.id)}${(kind === 'event_rule_told' || kind === 'event_rule_news') && rule.more.open ? pressFor(rule) : ''}`, name: rule.actionId && readActions().actions.find((one) => one.id === rule.actionId)?.kind === 'send-out' ? '외부 서비스 전송' : rule.name, ...(rule.target === 'phone' ? { only: 'phone' } : {}), ...(ask ? { ask } : {}) });
  return {
    notify: (rule, event) => call(rule.target === 'phone' ? 'event_rule_told' : 'event_rule_news', rule, event),
    asks: (rule, event, { graphId, runId, nodeId, since, irreversible }) => call('event_rule_asks', rule, event, { graphId, runId, nodeId, since, irreversible }),
    failed: (rule, event) => call('event_rule_failed', rule, event),
    answered: (event) => noticeOver(`event-rule-${event.id}`),
    keep: async (rule, event) => { const { savedApi } = await import('./saved.js'); (await savedApi(savedRoot)).store.save({ title: rule.name, text: fieldText(event.fields) || rule.name, door: 'event-rule' }); },
    runAction: async (rule, event, given) => {
      const { runAction } = await import('../../actions/run.js');
      const answer = await runAction({ action: rule.actionId, with: given, once: event.id }, {
        inside: async (path, body) => {
          if (path !== '/v1/saved') return Response.json({ error: 'unavailable' }, { status: 503 });
          const { savedApi } = await import('./saved.js');
          return (await savedApi(savedRoot)).handle(new Request('http://localhost/v1/saved', { method: 'POST', body: JSON.stringify(body) }));
        },
        waits: () => noticeDoor().waiting(), runs: () => 0,
        asks: { ask: async () => { throw new Error('event action must not bypass confirmation'); }, askScript: async () => { throw new Error('an event starts no script'); }, wake() {}, stop() {} },
      }, { lang: rule.lang, harmlessEvent: true });
      return answer.body.error === 'unknown-action' ? 'gone' : answer.body.ok ? 'done' : 'failed';
    },
    runApprovedAction: async (rule, _event, action, given) => {
      if (!('work' in action.run)) throw new Error('action is not work');
      const { asData } = await import('../../event-rules/told.js');
      return work(action.run.work[rule.lang], asData(rule.lang, { ...(given.text ? { text: given.text } : {}), ...(given.link ? { link: given.link } : {}) }) || undefined);
    },
    work: async (sentence, data) => work(sentence, data),
  };
}

/** A headquarters: its guardian looks at the servers. No other computer has anybody who would say it. */
function looksAfterServers(): boolean {
  const path = process.env.ELANOUS_NEXUS_TAILNET_POLICY;
  try { return !!path && hqOperatorPolicy(loadTailnetAccessPolicy(path)) !== null; } catch { return false; }
}

let here: EventRulesApi | undefined;
let herePlace: EventRulesPlace | undefined;
export interface EventRulesPlace { /** The folder of this Elanous. */ readonly home: string; /** Where graph runs are kept and answered. */ readonly root: string; readonly work: (sentence: string, data?: string) => string; readonly workOf?: (id: string) => ExecRequest | null; /** Deletes a finished piece of work and what it made here. false: it still goes on. */ readonly forgetWork?: (id: string) => boolean }
export function eventRulesApi({ home, root, work, workOf, forgetWork }: EventRulesPlace): EventRulesApi {
  return here ??= createEventRulesApi({ dir: join(home, 'event-rules'), root, mail: gmailMailPort, hands: handsHere(home, work), workOf, forgetWork, servers: looksAfterServers, phones: () => { try { return noticeDoor().phonesHere(); } catch { return 0; } }, phoneZone: () => { try { return noticeDoor().settings().phoneZone; } catch { return null; } }, // a door that cannot open keeps the list readable
     base: async () => (await import('../../cli/design-cli.js')).tailnetBase() });
}
/** Lets go of this computer's rules: a scene changes the folder they lie in. */
export function endEventRulesApi(): void { here?.stop(); here = undefined; herePlace = undefined; }
/** The chat uses the same owner door as the app, never a second rule store. */
export function eventRulesForChat(): EventRulesApi | null { return here ?? (herePlace ? eventRulesApi(herePlace) : null); }
/** After a start of the computer: what waited goes on. A computer without a rule opens nothing. */
export function wakeEventRules(place: EventRulesPlace): void { herePlace = place; if (existsSync(join(place.home, 'event-rules', 'event-rules.sqlite'))) eventRulesApi(place).wake(); }
