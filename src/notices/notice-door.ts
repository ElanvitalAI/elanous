// ONE-DOOR-FOR-NOTICES — every part of Elanous says «this happened» and «this is over» here, by one name tag per thing. The table
// (graphs/policies/notices.yaml) decides whether the person is called, on which one device, and when it is taken back.
import { redactSecretText } from '../debug/secret-redaction.js';
import { debug } from '../debug/log.js';
import { sendPushTo, type PushPayload, type SendPushResult } from '../web-push/sender.js';
import { listSubscriptions, type PushSubscriptionRecord } from '../web-push/subscriptions.js';
import { iphoneMark } from './iphone.js';
import { isLookedAt, pageLooksAt, wasSeenAfter } from './looking.js';
import { NoticeLedger, type NoticeRow, type NoticeSettings } from './notice-ledger.js';
import { noticeKind, noticePolicy, noticePush, type QuietHours } from './notice-policy.js';
import { DecisionLedger } from '../decisions/decision-ledger.js';
import { asksOwner } from './decision-notices.js';
import { wordsNeedFinger } from '../graph-runner/needs-finger.js';

export interface Happened {
  /** One thing has one tag: the same tag again changes the notice, it never makes a second one. */
  readonly key: string;
  readonly kind: string;
  /** What must be open in front of the person for it to count as seen («chat:<id>», «room:<id>»). */
  readonly place: string;
  readonly url: string;
  /** The name of the work, never its text. */
  readonly name: string;
  readonly deadline?: number;
  /** Only for what can be taken back: the list may answer it. */
  readonly answer?: (yes: boolean) => void;
  /** The person set this one to come to their phone, also while they are at a computer. Without a phone it stays in the list. */
  readonly only?: 'phone';
  /** With `only`: this one phone, by the device its headquarters knows it by. The person asked for it there, so it is no part of «many». */
  readonly phone?: string;
  /** The waiting step of a graph run, for the buttons of a phone. After a restart it is gone and the phone can only open the question. */
  readonly ask?: NoticeAsk;
}
export interface NoticeAsk { readonly graphId: string; readonly runId: string; readonly nodeId: string; readonly since: string; readonly irreversible: boolean;
  /** The rule owner's own words, excluding event data. */
  readonly words?: string }

/** What an open page says about its device. */
export interface Beat {
  readonly page: string; readonly device: string; readonly kind: 'computer' | 'phone';
  readonly front: boolean; readonly idleMs: number; readonly places: readonly string[];
  /** The person pressed «get notices on this device» and the system allows it. */
  readonly can: boolean;
  readonly zone?: string;
}
export interface ShownNotice { readonly key: string; readonly kind: string; readonly name: string; readonly n: number; readonly url: string; readonly at: number; readonly waits: boolean; readonly over: boolean; readonly answers: boolean; readonly deadline?: number | null; readonly laterUntil?: number | null; readonly laterCount?: number }

interface Device { kind: 'computer' | 'phone'; can: boolean; at: number; touched: number; zone?: string; pages: Map<string, { front: boolean; at: number }> }

/** The question of a program that waits for its answer in this very process (src/nexus/api/program-asks.ts). */
export const PROGRAM_ASK_KEY = 'program-ask-';
const HOUR = 3_600_000; // not-policy: the unit of «soon_per_hour»
/** Notices of the door itself. They open the list and do not stand in it. */
const OWN: ReadonlySet<string> = new Set(['many', 'morning', 'morning_waits']);
const isPhone = (record: PushSubscriptionRecord): boolean => record.kind !== 'computer';
const DEVICES_MAX = 50; // not-policy: a bound on memory

/** A name goes on a computer's screen: no secret, no account or phone number, one short line. */
export function cleanName(name: string): string {
  const line = redactSecretText(name).replace(/\s+/g, ' ').replace(/\d[\d\- ]{5,}\d/g, '…').trim();
  return Array.from(line).slice(0, noticePolicy().limits.name_chars).join('');
}

/** Never spread runtime fields: action questions can contain the text supplied to the action. Rule-owned words, unlike event data, retain their original policy. */
function forApp(ask: NoticeAsk, app: boolean): NoticeAsk {
  const { graphId, runId, nodeId, since, irreversible, words } = ask;
  const step = { graphId, runId, nodeId, since, irreversible }, said = words && cleanName(words);
  return said && app && !irreversible && !('question' in ask) && !wordsNeedFinger(words) ? { ...step, words: said } : step;
}

/** Minutes since midnight where the person is. An unknown zone is the computer's own. */
function minutesIn(zone: string | undefined, now: number): number {
  const read = (timeZone?: string) => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', ...(timeZone ? { timeZone } : {}) }).format(now);
  let text: string;
  try { text = read(zone); } catch { text = read(); }
  return Number(text.slice(0, 2)) * 60 + Number(text.slice(3, 5));
}
/** The name of a time zone this computer knows, and nothing else. */
export function zoneName(value: unknown): string | null {
  if (typeof value !== 'string' || !/^[A-Za-z][A-Za-z0-9_+\-/]{1,59}$/.test(value)) return null;
  try { new Intl.DateTimeFormat('en-GB', { timeZone: value }); return value; } catch { return null; }
}
const clock = (text: string) => Number(text.slice(0, 2)) * 60 + Number(text.slice(3, 5));

/** Minutes until the quiet hours end; 0 when it is not quiet. */
export function quietMinutesLeft(quiet: QuietHours, zone: string | undefined, now: number): number {
  if (!quiet.on) return 0;
  const at = minutesIn(zone, now), from = clock(quiet.from), to = clock(quiet.to), day = 24 * 60;
  const inside = from <= to ? at >= from && at < to : at >= from || at < to;
  return inside ? (to - at + day) % day : 0;
}

export class NoticeDoor {
  private readonly devices = new Map<string, Device>();
  private readonly answers = new Map<string, (yes: boolean) => void>();
  private readonly asks = new Map<string, NoticeAsk>();
  private zone: string | undefined;
  private swept = 0;
  private glanceWaits: number | undefined;
  private refreshGlanceWaits(): void {
    try { this.glanceWaits = this.waiting(); } catch { this.glanceWaits = undefined; }
  }
  /** Cached count only; an unreadable source is not zero. */
  waitingForGlance(): number | undefined { return this.glanceWaits; }
  constructor(readonly ledger: NoticeLedger, private readonly deps: {
    now?: () => number; push?: (records: readonly PushSubscriptionRecord[], payload: PushPayload) => Promise<unknown>; subscriptions?: () => readonly PushSubscriptionRecord[];
    decisionLedger?: Pick<DecisionLedger, 'show'>;
  } = {}) {
    // A question asked before this start has nobody left to hear its answer.
    for (const row of ledger.open()) if (row.kind === 'approval' || row.key.startsWith(PROGRAM_ASK_KEY)) this.over(row.key, 'restarted');
    this.refreshGlanceWaits();
  }
  private now(): number { return (this.deps.now ?? Date.now)(); }
  awayNow(): number { return this.now(); }

  happened(what: Happened): void {
    const now = this.now(), kind = noticeKind(what.kind), before = this.ledger.get(what.key);
    if (what.answer) this.answers.set(what.key, what.answer); else this.answers.delete(what.key);
    if (what.ask) this.asks.set(what.key, what.ask); else this.asks.delete(what.key);
    if (before?.step === 'later' && before.over_at === null && before.kind === what.kind) {
      const deadline = what.deadline == null ? before.deadline : before.deadline == null ? what.deadline : Math.min(before.deadline, what.deadline);
      this.ledger.set(what.key, { n: before.n + 1, deadline, ...(deadline !== null && before.due !== null && deadline <= before.due ? { step: 'done', due: null } : {}) });
      return;
    }
    if (!before || before.over_at !== null || before.kind !== what.kind) this.ledger.resetLater(what.key);
    const same = before && before.over_at === null && before.kind === what.kind;
    const period = noticeKind(what.kind).period_ms;
    const held = same && period && before.called_at !== null && now - before.called_at < period ? before : undefined;
    this.ledger.put({ key: what.key, kind: what.kind, place: what.place, url: what.url, name: cleanName(what.name), deadline: what.deadline ?? null, at: now,
      n: same ? before.n + 1 : 1,
      over_at: null, over_why: null, cleared: 0, step: what.only ? 'to-phone' : 'settle', due: now + noticePolicy().road.settle_ms, device: what.only && what.phone ? what.phone : null, rang_at: held ? held.rang_at : null, phoned: held ? held.phoned : 0, opened_at: null,
      called_at: held ? held.called_at : null, apple_at: held ? held.apple_at : null, apple_why: held ? held.apple_why : null, answered_device: null, late_at: null, late_device: null });
    this.refreshGlanceWaits();
    debug.log('notices', 'happened', { key: what.key, kind: what.kind, level: kind.level });
  }

  over(key: string, why = 'answered', device?: string): void {
    this.answers.delete(key); this.asks.delete(key);
    const row = this.ledger.get(key);
    if (!row) return;
    if (row.over_at !== null) {
      if (device && row.late_at === null) {
        this.ledger.set(key, { late_at: this.now(), late_device: device });
        debug.log('notices', 'late-answer', { key, device });
      }
      return;
    }
    this.ledger.set(key, { over_at: this.now(), over_why: why, due: null, step: 'done', ...(device ? { answered_device: device } : {}) });
    this.afterOver(row, key, why, device);
  }

  private afterOver(row: NoticeRow, key: string, why: string, device?: string): void {
    this.refreshGlanceWaits();
    debug.log('notices', 'over', { key, why, ...(device ? { device } : {}) });
    // A phone in use may not be the device that answered. Always replace the
    // delivered question so an answer on another device cannot leave it stale.
    if (row.phoned && (noticeKind(row.kind).waits || (key === 'morning_waits' && why === 'answered')))
      void this.push(noticePush('decision_over', { url: row.url, tag: key, data: { silent: true, kind: row.kind } }), key);
    // The morning's «n questions» ends with the last of them.
    const morning = noticeKind(row.kind).waits ? this.ledger.get('morning_waits') : undefined;
    if (morning?.over_at === null && !this.ledger.open().some(one => noticeKind(one.kind).waits && one.at <= morning.at)) this.over('morning_waits');
  }

  /** false = nobody waits for this answer any more, or it must be answered where it is asked. */
  answer(key: string, yes: boolean, device?: string): boolean {
    const answer = this.answers.get(key);
    if (!answer) {
      if (device && this.ledger.get(key)?.over_at != null) this.over(key, 'answered-in-list', device);
      return false;
    }
    const row = this.ledger.claimAnswer(key, this.now(), yes, device);
    this.answers.delete(key); this.asks.delete(key);
    if (!row) {
      if (device && this.ledger.get(key)?.over_at != null) this.over(key, 'answered-in-list', device);
      return false;
    }
    this.afterOver(row, key, 'answered-in-list', device);
    answer(yes);
    return true;
  }

  keptAnswers() { return this.ledger.keptAnswers(this.now()); }

  opened(key: string): void {
    const row = this.ledger.get(key);
    if (!row) return;
    this.ledger.set(key, { opened_at: this.now() });
    if (!noticeKind(row.kind).waits) this.over(key, 'opened');
  }

  clear(): void {
    for (const row of this.ledger.recent(0)) if (!noticeKind(row.kind).waits) { this.over(row.key, 'cleared'); this.ledger.set(row.key, { cleared: 1 }); }
  }

  /** An open page speaks: who is where, and what this device should show now. */
  beat(beat: Beat): { waiting: number; show: ShownNotice[]; over: string[]; quiet: boolean } {
    const now = this.now(), policy = noticePolicy();
    const device = this.devices.get(beat.device) ?? { kind: beat.kind, can: beat.can, at: now, touched: 0, pages: new Map() };
    this.devices.delete(beat.device); this.devices.set(beat.device, device);
    if (this.devices.size > DEVICES_MAX) this.devices.delete(this.devices.keys().next().value!);
    Object.assign(device, { kind: beat.kind, can: beat.can, at: now, touched: Math.max(device.touched, now - beat.idleMs), ...(beat.zone ? { zone: beat.zone } : {}) });
    if (beat.zone) this.zone = beat.zone;
    device.pages.set(beat.page, { front: beat.front, at: now });
    for (const [page, seen] of device.pages) if (now - seen.at > policy.road.gone_ms) device.pages.delete(page);

    const there = beat.idleMs < policy.looking.hands_off_ms, looking = beat.front && there;
    if (looking && beat.kind === 'computer') this.ledger.markAwayView(now);
    pageLooksAt(beat.page, looking ? beat.places : [], now, there);
    const open = this.ledger.open();
    if (looking) for (const row of open) {
      if (beat.places.includes(row.place) && !noticeKind(row.kind).waits && (beat.kind === 'phone' || !this.onePhone(row))) this.over(row.key, 'seen');
      // A question of the night that was read, there or in the list, does not ring in the morning.
      else if ((row.step === 'held' || row.step === 'held-phone') && noticeKind(row.kind).waits && (beat.kind === 'phone' || !this.phoneOnly(row)) && (beat.places.includes(row.place) || beat.places.includes('notices'))) this.ledger.set(row.key, { step: 'done' });
    }

    const show: ShownNotice[] = [];
    if (beat.front || !this.isFront(device)) for (const row of open) {
      if (row.step !== 'claim' || row.device !== beat.device || this.ledger.get(row.key)?.step !== 'claim') continue;
      const follows = noticeKind(row.kind).level === 'now';
      this.ledger.set(row.key, { step: follows ? 'follow' : 'done', due: follows ? now + policy.road.follow_ms : null, rang_at: now });
      show.push(this.shown(row));
    }
    return { waiting: this.waiting(), show, over: this.ledger.over(now - HOUR).map(row => row.key),
      // Nothing is said aloud in the quiet hours, also not to somebody who is awake.
      quiet: quietMinutesLeft(this.settings().quiet, beat.zone ?? this.zone, now) > 0 };
  }

  /** What a phone shows right now, from an app that is no page. It takes no notices and does not count as the device in their hands. */
  looks(page: string, places: readonly string[]): void {
    pageLooksAt(page, places, this.now());
    for (const row of this.ledger.open()) if (places.includes(row.place) && !noticeKind(row.kind).waits) this.over(row.key, 'seen');
  }

  /** In which time zone the phone is (whose word counts: whose-zone.ts): its night is counted there, wherever this computer stands. false = no such zone. */
  phoneIn(zone: unknown): boolean {
    const name = zoneName(zone);
    if (name && this.settings().phoneZone !== name) this.ledger.saveSettings({ ...this.ledger.settings(), phoneZone: name });
    return name !== null;
  }
  /** Minutes until the night of the person's phone ends. A phone that never told its zone is where the last page was, else where this computer is. */
  phoneNight(): number { const { quiet, phoneZone } = this.settings(); return quietMinutesLeft(quiet, phoneZone ?? this.zone, this.now()); }
  /** Only the phone is called for this: who works at a computer then does not wake it. */
  private phoneOnly(row: NoticeRow): boolean { return !!noticeKind(row.kind).alone || row.step === 'to-phone' || row.step === 'held-phone'; }

  /** It waits for the one phone that asked. */
  private onePhone(row: NoticeRow): boolean { return row.device !== null && (row.step === 'to-phone' || row.step === 'held-phone'); }

  private shown(row: NoticeRow): ShownNotice {
    return { key: row.key, kind: row.kind, name: row.name, n: row.n, url: row.url, at: row.at, waits: noticeKind(row.kind).waits, over: row.over_at !== null, answers: this.answers.has(row.key) && row.over_at === null, deadline: row.deadline, laterUntil: row.step === 'later' ? row.due : null, laterCount: this.ledger.laterCount(row.key, row.at) };
  }
  later(key: string, until: number): boolean {
    const row = this.ledger.get(key), now = this.now();
    if (!row || !noticeKind(row.kind).waits || !Number.isSafeInteger(until)) return false;
    return this.ledger.later(key, now, until);
  }
  waiting(): number { return this.ledger.open().filter(row => noticeKind(row.kind).waits && row.step !== 'later').length; }
  /** Everything that waits for the person first, however old, then what ended. An answered question is gone. */
  list(): ShownNotice[] {
    const { keep_ms, list_max } = noticePolicy().limits;
    return this.ledger.recent(this.now() - keep_ms).map(row => this.shown(row)).filter(row => !(row.waits && row.over) && !OWN.has(row.kind))
      .sort((a, b) => Number(b.waits) - Number(a.waits) || b.at - a.at).slice(0, Math.max(list_max, this.ledger.open().filter(row => noticeKind(row.kind).waits).length));
  }
  /** The lines that stand in the phone's app: what came for the phone and was not opened, answered or put away yet. */
  lines(): ShownNotice[] {
    const since = this.now() - noticePolicy().limits.keep_ms;
    return this.ledger.open().filter(row => noticeKind(row.kind).line && row.at >= since).map(row => this.shown(row)).sort((a, b) => Number(b.waits) - Number(a.waits) || b.at - a.at).slice(0, noticePolicy().page.lines_max);
  }
  /** «Put all away» in the phone's app: every end that stands there or would come up next. A question still waits, and the list keeps all. */
  putAway(): void { for (const row of this.ledger.open()) if (noticeKind(row.kind).line && !noticeKind(row.kind).waits) this.over(row.key, 'put-away'); }
  settings(): NoticeSettings & { quiet: QuietHours } { return { quiet: noticePolicy().quiet, ...this.ledger.settings() }; }

  private isFront(device: Device): boolean { return [...device.pages.values()].some(page => page.front && this.now() - page.at <= noticePolicy().looking.stays_ms); }
  /** The device the person has their hands on. */
  private inUse(): [string, Device] | undefined {
    const now = this.now(), { looking, road } = noticePolicy();
    return [...this.devices].filter(([, d]) => now - d.at <= road.gone_ms && now - d.touched < looking.hands_off_ms).sort(([, a], [, b]) => b.touched - a.touched)[0];
  }

  /** One round: decide what is due. */
  async tick(): Promise<void> {
    const now = this.now(), policy = noticePolicy();
    const due = this.ledger.due(now);
    for (const row of due) {
      if (row.step === 'settle' && row.deadline !== null && row.deadline <= now && this.ledger.laterCount(row.key, row.at) > 0) {
        this.ledger.set(row.key, { step: 'done', due: null });
        continue;
      }
      if (row.step === 'later') {
        if (row.deadline !== null && row.deadline <= now) {
          if (this.ledger.claimLater(row.key, now, policy.road.claim_ms)) this.ledger.set(row.key, { step: 'done', due: null });
          continue;
        }
        if (this.ledger.claimLater(row.key, now, noticePolicy().road.claim_ms)) await this.call({ ...row, step: 'settle', phoned: 0 });
        continue;
      }
      if (row.step === 'phone') continue;
      // The chat is open in front of somebody: the phone that shows it says so again after the answer, and then it was seen.
      if (this.onePhone(row) && isLookedAt(row.place, now) && now < row.at + policy.looking.stays_ms) this.ledger.set(row.key, { due: row.at + policy.looking.stays_ms });
      else if (row.step === 'settle' && isLookedAt(row.place, now)) this.ledger.set(row.key, { step: 'look', due: row.at + policy.looking.stays_ms });
      else if (row.step === 'look' && wasSeenAfter(row.place, row.at)) this.follow(row); // the question is on the screen in front of them
      else if (row.step === 'follow') {
        if (this.inUse()) this.follow(row); else await this.away(row);
      } else if (row.step === 'claim') await this.away(row);
      else await this.call(row);
    }
    await this.phoneLate(due.filter(row => row.step === 'phone'));
    if (now - this.swept < 60_000) return; // not-policy: how often the night and the old rows are looked at
    this.swept = now;
    this.ledger.forget(now - policy.limits.keep_ms);
    this.ledger.forgetAnswers(now);
    const night = this.ledger.open().filter(row => row.step === 'held' || row.step === 'held-phone'), held = night.filter(row => !this.phoneOnly(row));
    for (const row of night) if (this.phoneOnly(row) && !this.asleep(row)) await this.call({ ...row, step: 'to-phone' });
    if (!held.length || this.phoneNight() > 0) return;
    for (const row of held) this.ledger.set(row.key, { step: 'done' });
    // One notice for the whole night. Questions go before what ended; who is at the computer has the bell in sight.
    const asked = this.inUse()?.[1].kind === 'computer' ? [] : held.filter(row => noticeKind(row.kind).waits), ended = held.filter(row => !noticeKind(row.kind).waits);
    if (asked.length && !(this.settings().phone && this.phones().length)) for (const row of asked) await this.phone(row); // they wait for a phone
    else if (asked.length) { await this.call(asked.length === 1 ? asked[0]! : this.own('morning_waits', asked.length)); return; }
    if (ended.length) await this.call(ended.length === 1 ? ended[0]! : this.own('morning', ended.length));
  }

  private follow(row: NoticeRow): void { this.ledger.set(row.key, noticeKind(row.kind).level === 'now' ? { step: 'follow', due: this.now() + noticePolicy().road.follow_ms } : { step: 'done', due: null }); }

  /** A notice of the door itself: it opens the list. */
  private own(kind: 'many' | 'morning' | 'morning_waits', n: number): NoticeRow {
    const row: NoticeRow = { key: kind, kind, place: 'notices', url: '/app/?notices=open', name: '', n, deadline: null, at: this.now(), over_at: null, over_why: null, cleared: 0, step: 'done', due: null, device: null, rang_at: null, phoned: 0, opened_at: null,
      called_at: null, apple_at: null, apple_why: null, answered_device: null, late_at: null, late_device: null };
    this.ledger.put(row);
    return row;
  }

  /** The quiet hours, with nobody at a device and nothing that ends before they do. Of what only the phone is called for, just the owner's own
   *  question may ring for its end: silence would lose it. All else waits for the morning. */
  private asleep(row: NoticeRow): boolean {
    const now = this.now(), quiet = this.phoneNight(), alone = this.phoneOnly(row);
    const ends = row.deadline !== null && row.deadline < now + quiet * 60_000;
    return quiet > 0 && (alone || !this.inUse()) && !(ends && (alone ? row.kind === 'owner_decision' && row.deadline! > now : true));
  }
  private hold(row: NoticeRow): void { if (noticeKind(row.kind).phone === false) { this.ledger.set(row.key, { step: 'done', due: null }); return; } this.ledger.set(row.key, { step: row.step === 'to-phone' ? 'held-phone' : 'held', due: null, ...(row.called_at === null ? { apple_why: 'quiet-hours' } : {}) }); debug.log('notices', 'quiet', { key: row.key }); }
  /** Nobody is at the computer any more. */
  private async away(row: NoticeRow): Promise<void> { if (this.asleep(row)) this.hold(row); else await this.phone(row); }

  private async call(row: NoticeRow): Promise<void> {
    const now = this.now(), policy = noticePolicy(), kind = noticeKind(row.kind), settings = this.settings(), used = this.inUse();
    if (this.asleep(row)) { this.hold(row); return; } // somebody at a device is awake whatever the clock says
    const soon = Object.entries(policy.kinds).filter(([, k]) => k.level === 'soon').map(([id]) => id);
    if (kind.level === 'soon' && kind.phone !== false && !OWN.has(row.kind) && !this.onePhone(row) && this.ledger.rang(soon, now - HOUR) >= policy.limits.soon_per_hour) {
      this.ledger.set(row.key, { step: 'done', due: null });
      const many = this.ledger.get('many');
      if (!many?.rang_at || now - many.rang_at > HOUR) await this.call(this.own('many', 1));
      return;
    }
    if (row.step === 'to-phone') { await this.toPhone(row); return; }
    // The device in their hands: a line in the app when it is in front, else the notice of the system. A phone away from the app gets a push.
    if (used && (used[1].kind === 'phone' || settings.computer) && (this.isFront(used[1]) || (used[1].kind === 'computer' && used[1].can))) {
      this.ledger.set(row.key, { step: 'claim', device: used[0], due: now + policy.road.claim_ms });
      debug.log('notices', 'given', { key: row.key, kind: used[1].kind });
      return;
    }
    await this.phone(row);
  }

  private async toPhone(row: NoticeRow): Promise<void> {
    if (this.settings().phone && this.phones().some(isPhone)) { await this.phone(row); return; }
    this.ledger.set(row.key, noticeKind(row.kind).waits ? { step: 'phone', due: this.now(), apple_why: 'no-phone' } : { step: 'done', due: null, apple_why: 'no-phone' });
    debug.log('notices', 'no-phone', { key: row.key });
  }

  /** How many phones of the person take notices of this computer. */
  phonesHere(): number { return this.settings().phone ? this.phones().filter(isPhone).length : 0; }

  /** Trust only the current decision ledger, not fields asserted by a notice producer. Fail closed on missing or unreadable decisions. */
  private urgentQuestion(row: NoticeRow, now: number): boolean {
    if (!noticeKind(row.kind).urgent || !/^decision-D-\d{8}-\d+$/.test(row.key)) return false;
    try {
      const entry = (this.deps.decisionLedger ?? new DecisionLedger()).show(row.key.slice('decision-'.length));
      const due = entry.dueAt === undefined ? NaN : Date.parse(entry.dueAt);
      const policy = noticePolicy().urgent_question;
      return entry.status === 'open' && asksOwner(entry) && policy.categories.includes(entry.category)
        && Number.isFinite(due) && due > now && due - now <= policy.window_ms;
    } catch { return false; }
  }

  private async phone(row: NoticeRow): Promise<void> {
    if (noticeKind(row.kind).phone === false) { this.ledger.set(row.key, { step: 'done', due: null }); return; }
    const now = this.now(), waits = noticeKind(row.kind).waits, phones = this.settings().phone ? this.phones() : [];
    // A question nobody could be sent stays for the phone that is switched on later.
    if (!phones.length) { this.ledger.set(row.key, waits ? { step: 'phone', due: now, apple_why: 'no-phone' } : { step: 'done', due: null, apple_why: 'no-phone' }); return; }
    if (row.phoned && row.step !== 'phone') { this.ledger.set(row.key, { step: 'done', due: null }); return; }
    // The same tag inside its period already rang: the list counts it, the phone does not ring again.
    const period = noticeKind(row.kind).period_ms;
    if (period && row.called_at !== null && now - row.called_at < period) { this.ledger.set(row.key, { step: 'done', due: null }); return; }
    // A computer's browser stands in for a phone: the question still goes to a real one.
    this.ledger.set(row.key, { called_at: now, rang_at: now, phoned: 1, ...(waits && !phones.some(isPhone) ? { step: 'phone', due: now } : { step: 'done', due: null }) });
    const { got, reason } = await this.push({ ...(this.onePhone(row) ? { only: row.device! } : {}), ...noticePush(row.kind, { url: row.url, tag: row.key, data: { kind: row.kind, ...(this.urgentQuestion(row, now) ? { urgent: true } : {}), ...(this.asks.has(row.key) ? { ask: forApp(this.asks.get(row.key)!, phones.every(one => iphoneMark(one.subscription?.endpoint ?? ''))) } : {}), ...(row.place.startsWith('chat:') ? { sessionId: row.place.slice(5) } : {}) } }, row.n) }, row.key);
    const current = this.ledger.get(row.key);
    if (!current || current.at !== row.at) return;
    const appleAt = this.now();
    // Keep the service's reply even if an answer won while the push was in flight.
    // A late delivery can otherwise overwrite the earlier withdrawal and leave a stale question.
    if (current.over_at !== null) {
      this.ledger.set(row.key, { apple_at: appleAt, apple_why: got === 'taken' ? 'taken' : got === 'quiet' ? 'quiet' : reason || 'refused' });
      if (got === 'taken' && waits) await this.push(noticePush('decision_over', { url: row.url, tag: row.key, data: { silent: true, kind: row.kind } }), row.key);
      return;
    }
    if (current.step === 'later') {
      if (got === 'taken' && waits) await this.push(noticePush('decision_over', { url: row.url, tag: row.key, data: { silent: true, kind: row.kind } }), row.key);
      return;
    }
    // What this computer keeps from the phone made no sound: it does not count among those of the hour.
    if (got === 'quiet') { this.ledger.set(row.key, { rang_at: row.rang_at, apple_at: appleAt, apple_why: 'quiet' }); return; }
    if (got !== 'failed') { this.ledger.set(row.key, { apple_at: appleAt, apple_why: 'taken' }); return; }
    const { follow_ms, again_ms, again_for_ms } = noticePolicy().road;
    if (waits) this.ledger.set(row.key, { rang_at: row.rang_at, phoned: row.phoned, apple_at: appleAt, apple_why: reason || 'refused', step: 'phone', due: now + follow_ms });
    else if (now - row.at < again_for_ms && this.ledger.get(row.key)?.over_at === null) this.ledger.set(row.key, { rang_at: row.rang_at, phoned: 0, apple_at: appleAt, apple_why: reason || 'refused', step: this.phoneOnly(row) ? 'to-phone' : 'settle', due: now + again_ms });
    else this.ledger.set(row.key, { apple_at: appleAt, apple_why: reason || 'refused' });
  }

  /** Questions still open when a phone is there at last: the most pressing first, no more in an hour than anything else. */
  private async phoneLate(rows: readonly NoticeRow[]): Promise<void> {
    const settings = this.settings(), phones = settings.phone ? this.phones() : [], real = phones.some(isPhone), used = this.inUse();
    if (!phones.length) return;
    const now = this.now(), policy = noticePolicy();
    const later = (used?.[1].kind === 'computer' && settings.computer) || (!used && this.phoneNight() > 0);
    const left = policy.limits.soon_per_hour - this.ledger.rang(Object.keys(policy.kinds), now - HOUR);
    const wanted = rows.filter(row => (noticeKind(row.kind).alone ? !this.asleep(row) : !later) && (real || !row.phoned)).sort((a, b) => (a.deadline ?? Infinity) - (b.deadline ?? Infinity) || b.at - a.at);
    for (const row of wanted.slice(0, Math.max(0, left))) if (this.ledger.get(row.key)?.over_at === null) await this.phone(row);
  }

  /** A browser of a computer is asked only when no phone is there: a closed computer would show it hours later. An iPhone with the app and
   *  Elanous on its home screen is one phone: the app is asked. */
  private phones(): readonly PushSubscriptionRecord[] {
    const records = (this.deps.subscriptions ?? listSubscriptions)(), phones = records.filter(isPhone);
    const app = phones.some(record => iphoneMark(record.subscription?.endpoint ?? ''));
    return !phones.length ? records : app ? phones.filter(record => !/^https:\/\/[^/]*\.push\.apple\.com\//.test(record.subscription.endpoint)) : phones;
  }
  /** taken = a device's own service has it (Apple does not say whether the phone showed it) · quiet = this computer keeps the kind from the phone · failed = no device took it. */
  private async push(payload: PushPayload, key: string): Promise<{ got: 'taken' | 'quiet' | 'failed'; reason?: string }> {
    if (!this.settings().phone) return { got: 'quiet' };
    try {
      const sent = await (this.deps.push ?? sendPushTo)(this.phones(), payload) as SendPushResult | undefined;
      if (!sent) return { got: 'taken' };
      const quiet = sent.quiet ?? 0, failed = sent.errors?.length ?? 0, got = sent.delivered === 0 ? 'failed' : sent.delivered === quiet ? 'quiet' : 'taken';
      debug.log('notices', 'sent', { key, kind: payload.kind, got, taken: sent.delivered - quiet, quiet, failed }, failed ? { level: 'warn' } : {});
      const reasons = (sent.errors ?? []).map(one => one.reason === 'BadDeviceToken' ? 'BadDeviceToken' : 'push-refused');
      return { got, ...(failed ? { reason: reasons.join('; ') } : {}) };
    }
    catch {
      debug.log('notices', 'push-failed', { key }, { level: 'warn' });
      return { got: 'failed', reason: 'push-failed' };
    }
  }

  /** Explain why a notice was silent or how it was answered, without exposing question text or claiming iOS Focus visibility. */
  why(key: string): string | null {
    const row = this.ledger.get(key);
    return row ? explainNotice(row) : null;
  }
}

const fmtIso = (ms: number): string => new Date(ms).toISOString();

/** Format the known delivery and answer timeline for one notice row. Never includes question name, title, or text. */
export function explainNotice(row: NoticeRow): string {
  let lead: string;
  if (row.step === 'held' || row.step === 'held-phone' || (row.called_at === null && row.apple_why === 'quiet-hours')) {
    lead = 'Quiet hours: held until morning (not called).';
  } else if (row.apple_why === 'no-phone') {
    lead = 'No phone: no phone is registered or phone notices are off (not called).';
  } else if (row.called_at === null) {
    lead = `Not called: no push attempt was made (step: ${row.step}${row.over_at !== null ? `, ${row.over_why ?? 'over'}` : ''}).`;
  } else if (row.apple_why === 'taken') {
    lead = 'Apple accepted the notification (acceptance does not confirm delivery to the screen; iOS Focus cannot be seen by us).';
  } else if (row.apple_why === 'quiet') {
    lead = 'Not sent to Apple: held by local quiet rule on this computer.';
  } else if (row.apple_at === null) {
    lead = 'Called: awaiting response from Apple.';
  } else {
    lead = `Refused by Apple: ${row.apple_why ?? 'unknown'}.`;
  }
  const appleLine = row.apple_at === null
    ? 'none'
    : row.apple_why === 'taken'
      ? `accepted at ${fmtIso(row.apple_at)}`
      : row.apple_why === 'quiet'
        ? `quiet at ${fmtIso(row.apple_at)}`
        : `refused (${row.apple_why ?? 'unknown'}) at ${fmtIso(row.apple_at)}`;
  const lines = [
    lead,
    `key: ${row.key} · kind: ${row.kind}`,
    `created: ${fmtIso(row.at)}`,
    `called: ${row.called_at !== null ? fmtIso(row.called_at) : 'never'}`,
    `apple: ${appleLine}`,
    `opened: ${row.opened_at !== null ? fmtIso(row.opened_at) : 'no'}`,
    `answered: ${row.over_at !== null ? `${row.over_why ?? 'over'} at ${fmtIso(row.over_at)}${row.answered_device ? ` on ${row.answered_device}` : ''}` : 'no'}`,
  ];
  if (row.late_at !== null) {
    lines.push(`late: ${fmtIso(row.late_at)}${row.late_device ? ` on ${row.late_device}` : ''} (ignored; already answered)`);
  }
  return lines.join('\n');
}

let door: NoticeDoor | undefined;
/** The door of this Elanous (one per process; only the daemon runs its rounds). */
export const noticeDoor = (): NoticeDoor => door ??= new NoticeDoor(new NoticeLedger());
export function _setNoticeDoorForTest(value: NoticeDoor | undefined): void { door = value; }

/** Calling a person never stops the work it is about: a door that cannot open leaves a line in the log. */
function quietly(run: () => void): void {
  try { run(); } catch (error) { debug.log('notices', 'door-failed', { reason: error instanceof Error ? error.message.slice(0, 120) : 'unknown' }, { level: 'error' }); }
}
export const noticeHappened = (what: Happened): void => quietly(() => noticeDoor().happened(what));
export const noticeOver = (key: string, why?: string, device?: string): void => quietly(() => noticeDoor().over(key, why, device));
export const phoneSaysZone = (zone: unknown): void => quietly(() => { noticeDoor().phoneIn(zone); });

export function startNoticeRounds(): () => void {
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    void noticeDoor().tick().catch((error: unknown) => { debug.log('notices', 'round-failed', { reason: error instanceof Error ? error.message.slice(0, 120) : 'unknown' }, { level: 'error' }); }).finally(() => { busy = false; });
  }, noticePolicy().road.tick_ms);
  timer.unref();
  return () => clearInterval(timer);
}
