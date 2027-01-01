import { nearTick } from '../home/near.js';
import { changeHouseCount } from './house-count.js';
import { isTakeBackSentence, takeBack, type Stopped } from './take-back.js';
// The door for small devices (DEVICE-CLIENT): its own port on the local network, this wire and nothing else. It has no way to the owner's key,
// a terminal, files, the vault or settings, because no message asks for them. Closed until the person opens it (door-switch.ts).
import { guestDayAdmission, GUEST_DAY_REFUSAL } from './guest-day.js';
import { recordGuestRefusal } from './guest-refusals.js';
import { lostScreens, lostScreensForDoor } from './lost-screens.js';
import { screenPlace } from './screen-place.js';
import { createShowAnswer } from './show-answer.js';
import { readScreensPaused } from '../home/hue.js';
import { examplesFor } from './examples.js';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { handleWall } from './gallery.js';
import { handleBookLines } from './book-lines.js';
import { debug } from '../debug/log.js';
import { acceptDaemonChannel, type DaemonKeyPair, type EncryptedChannel } from '../relay/channel.js';
import { rightsFor, type Device, type DeviceList, type DeviceRights } from './device-list.js';
import { guestPatience } from './patience.js';
import { doorRules, type MakeDoorRule, type Reply } from './door-rules.js';
import { answerable, stampOf, whatItSees, type RawAsk, type RawWork } from './what-it-sees.js';
import { commitment, DEVICE_KINDS, digits, fromBase64, OWN_KINDS, readMessage, toBase64, WIRE_VERSION, type DeviceKind } from './wire.js';
import { createWishWait } from './wish-wait.js';
import { clearSpareSource, markSpareSource } from './spare.js';
import { openDrinksList, type OpenDrinksOptions } from './drinks-list.js';
import type { DevicePauseStore, DevicePauseState } from './pause.js';

export const DEVICE_DOOR_PORT = 31418;
const JOIN_MS = 5 * 60_000, FIRST_WORD_MS = 10_000, QUIET_MS = 60_000, LOOK_MS = 1_500; // not-policy: how the wire keeps time, version 1
const COME_BACK_MS = 24 * 60 * 60_000; // not-policy: named again long before
const OUTSIDE_MOST = 8; // not-policy: more than the relay lets in for one computer
const WAITING_MOST = 5, WRONG_MOST = 5, LINES_MOST = 40, SAYS_A_MINUTE = 10, FRAME_MOST = 64 * 1024, TEXT_MOST = 1_000; // not-policy: bounds of a home

/** Everything the door can reach of the person's Elanous. */
export interface DoorSources {
  work(all?: boolean): Promise<readonly RawWork[]>;
  asks(): Promise<readonly RawAsk[]>;
  /** Calls as soon as a question or an end is written, so that nobody waits for the next look. */
  onNews?(tell: () => void): () => void;
  /** The internet is away: known only after somebody's wish failed for it. */
  away?(): boolean;
  /** Probes whether the internet is currently away (used when resuming waiting wishes). */
  isAway?(): Promise<boolean>;
  /** Strangers speak here today: what a screen that only looks invites them to, instead of naming itself. */
  invite?(): readonly string[] | undefined;
  /** Tells the owner's phone about a screen that has stayed away. */
  lostScreen?(text: string): void;
  /** Connected devices, observed by the door even when the room is empty. */
  presence?(now: number, devices: readonly Device[]): void;
  /** Starts one sentence with the rights of a request from outside, as from the phone. Answers with the id of the work. */
  start(text: string, device: string, place?: string): Promise<string>;
  down?(id: string): Promise<boolean>;
  stop?(id: string): Promise<Stopped>;
  answer(ask: RawAsk, yes: boolean, device: string): Promise<'done' | 'gone' | 'changed'>;
}
/** One ticket the relay may admit (relay/device-tickets.ts). `once`: for joining. */
export interface OutsideTicket { readonly ticket: string; readonly until: number; readonly once: boolean }
export interface DeviceDoorOptions { readonly keys: DaemonKeyPair; readonly devices: DeviceList; readonly sources: DoorSources; readonly pause?: DevicePauseStore; readonly now?: () => number; readonly lookMs?: number; readonly joinMs?: number; /** The state folder, for the rules of the house. */ readonly root?: string; /** Of a trial; absent: door-rules-list.ts. */ readonly rules?: Readonly<Record<string, MakeDoorRule>>; readonly notifyLost?: (text: string) => void }

interface Line {
  readonly at: number; /** Through the relay: every message is bytes there, also the opening. */ readonly outside?: true; channel?: EncryptedChannel; pk?: Uint8Array; commit?: string; nonce?: Uint8Array;
  invitation?: string; /** For which kind of day the list on this screen was made. */ guests?: boolean; examplesTurn?: number; device?: string; join?: { readonly ref: string; readonly kind: DeviceKind; readonly name: string; readonly digits: string; readonly until: number; readonly guest?: true; wrong?: number }; heard: number; sent?: string; away?: boolean; turn: Promise<void>;
}
interface Socket { readonly data: Line; send(m: string | Uint8Array): unknown; close(code?: number): unknown }
const IN_APP = '엘라누스 앱에서 확인하세요';

/** Only a neighbour on the same network, or this computer. */
export const isNeighbour = (address: string): boolean => {
  const a = address.replace(/^::ffff:/u, '');
  return /^(?:127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.)/u.test(a) || a === '::1' || /^(?:fe[89ab]|f[cd])[0-9a-f]*:/iu.test(a);
};

export function createDeviceDoor(o: DeviceDoorOptions) {
  const now = o.now ?? Date.now, lines = new Set<Socket>(), says = new Map<string, number[]>(), starting = new Map<string, Promise<string>>();
  let pauseState: DevicePauseState = o.pause?.get() ?? { paused: false, line: 'Please wait.' };
  const admission = guestDayAdmission(o.root, now);
  let server: import('bun').Server<Line> | undefined, clock: ReturnType<typeof setInterval> | undefined, looking = false, again = false, deaf: (() => void) | undefined, wrong = 0;
  let name: ((tickets: readonly OutsideTicket[]) => void) | undefined, invites: OutsideTicket[] = [];
  const persistentLoss = !o.notifyLost && !!o.sources.lostScreen;
  const lostDoor = lostScreensForDoor({ now, devices: o.devices, guests: () => !!o.sources.invite?.(), notify: persistentLoss ? () => {} : o.notifyLost });
  const updateLost = (): void => lostDoor.update([...lines].flatMap((ws) => ws.data.device ? [ws.data.device] : []));
  const ended = new Map<string, { live: boolean; at?: number }>(), patience = guestPatience(), wishes = createWishWait(o.root);

  const note = (event: string, more: Record<string, unknown> = {}): void => { debug.log('device-door', event, more); };
  const tell = (ws: Socket, m: Record<string, unknown>): void => {
    const sealed = ws.data.channel?.seal(Buffer.from(JSON.stringify(m), 'utf8'));
    if (sealed?.ok) ws.send(sealed.value);
  };
  const awaySince = new Map<string, string>();
  const lost = lostScreens((text) => { if (persistentLoss) o.sources.lostScreen?.(text); }, (id, loss) => o.devices.connections.set(id, { at: new Date(loss.at).toISOString(), told: loss.told }));
  for (const device of o.devices.list()) { const state = o.devices.connections.get(device.id); if (state) { awaySince.set(device.id, state.at); if (!state.baseline) lost.restore(device.id, device.name, Date.parse(state.at), state.told); } }
  const gone = (ws: Socket): void => {
    if (!lines.delete(ws)) return;
    updateLost(); o.sources.presence?.(now(), here());
    const id = ws.data.device;
    if (id && ![...lines].some((line) => line.data.device === id)) {
      const at = now(); awaySince.set(id, new Date(at).toISOString());
      const device = o.devices.get(id); if (device) { o.devices.connections.set(id, { at: new Date(at).toISOString(), told: false }); lost.gone(id, device.name, at); }
    }
  };
  const shut = (ws: Socket, why: string): void => { gone(ws); note('line-closed', { why, ...(ws.data.device ? { device: ws.data.device } : {}) }); try { ws.close(1000); } catch { /* it is gone */ } };
  /** Tells the outside road which tickets are good from now on. */
  const nameTickets = (): void => { invites = invites.filter((t) => t.until > now()); name?.([...invites, ...o.devices.comeBack().map((ticket) => ({ ticket, until: now() + COME_BACK_MS, once: false }))]); };
  const start = (): void => { if (clock) return; clock = setInterval(tick, o.lookMs ?? LOOK_MS); clock.unref(); deaf = o.sources.onNews?.(() => queueMicrotask(() => void look())); if (wishes.hasPending()) queueMicrotask(() => void look()); }; // wait-reason: decision cards and runs of other programs announce nothing, so the door also looks
  const idle = (): void => { if (server || name) return; if (clock) clearInterval(clock); clock = undefined; deaf?.(); deaf = undefined; };
  const waiting = (): Socket[] => [...lines].filter((ws) => ws.data.join && ws.data.join.until > now());

  const pauseToken = (): string => `pause:${pauseState.line}`;
  const sendPause = (ws: Socket): void => { ws.data.sent = pauseToken(); tell(ws, { k: 'pause', text: pauseState.line }); };
  const here = (): Device[] => [...new Set([...lines].flatMap((ws) => ws.data.device ?? []))].flatMap((id) => o.devices.get(id) ?? []);
  const tellOne = (id: string, m: Record<string, unknown>): boolean => { if (!o.devices.get(id)?.may.includes('see')) return false; let found = false; for (const ws of lines) if (ws.data.device === id) { found = true; tell(ws, m); } return found; };
  // A new rule for an evening, a screen or a guest is a file of its own and one line in door-rules-list.ts. Nothing of it stands here.
  const rules = doorRules({ ...(o.root ? { root: o.root } : {}), sources: o.sources, now, here, tell: tellOne, tellAll: (m) => { for (const d of here()) tellOne(d.id, m); }, look: () => queueMicrotask(() => void look()) }, o.rules);

  /** A picture from the person's own chat. Taking it away needs no right: that message carries nothing. */
  const showing = createShowAnswer({ here, paused: () => pauseState.paused || (!!o.root && readScreensPaused(o.root)), tell: (id, m) => { let found = false; for (const ws of lines) if (ws.data.device === id && !ws.data.outside) { found = true; tell(ws, m); } return found; } });

  const examples = (ws: Socket, d: Device): string[] => examplesFor(o.sources.invite?.(), d.may.includes('say'), ws.data.examplesTurn ?? 0);
  const welcome = (ws: Socket, d: Device): void => { o.devices.connections.clear(d.id); lost.connected(d.id); o.sources.presence?.(now(), here()); ws.data.invitation = JSON.stringify([o.sources.invite?.() ?? null, d.place ?? 'everything']); tell(ws, { ...rules.welcome(d), ...(d.kind === 'ipad' ? { examples: examples(ws, d) } : {}), k: 'welcome', name: d.name, may: d.may, titles: d.titles, answers: d.answers, ...(d.shared ? { shared: true } : {}), place: d.place ?? 'everything', now: now() }); ws.data.sent = undefined;
    // A screen that was away may still show what it had before the guests came. It is cleared now, not after the next reading.
    ws.data.guests = guests(); if (!pauseState.paused && ws.data.guests && d.may.includes('see') && seenByOthers(d)) tell(ws, { k: 'work', list: [] }); if (pauseState.paused) sendPause(ws); else { tell(ws, { k: 'resume' }); void look(); } };

  function hello(ws: Socket, m: Record<string, unknown>): void {
    if (ws.data.device || ws.data.join) return;
    if (m.key !== undefined) {
      const d = o.devices.byKey(m.id, m.key);
      if (!d) { tell(ws, { k: 'ended', text: '이 기기의 연결이 끝났습니다. 다시 연결해 주세요.' }); return shut(ws, 'unknown-key'); }
      ws.data.device = d.id; showing.back(d.id); updateLost(); o.devices.seen(d.id); note('back', { device: d.id, kind: d.kind });
      return welcome(ws, d);
    }
    const nonce = fromBase64(m.n, 16), kind = DEVICE_KINDS.find((k) => k === m.kind), said = Buffer.from(nonce ? commitment(nonce, ws.data.pk!) : ''), bound = Buffer.from(ws.data.commit ?? '');
    if (!nonce || !kind || said.length !== bound.length || !timingSafeEqual(said, bound)) return shut(ws, 'bad-hello');
    const guest = !ws.data.outside && admission.guest();
    const closed = (guest && !admission.allowed() && GUEST_DAY_REFUSAL) || rules.knock(kind); if (closed) { tell(ws, { k: 'no', text: closed }); return shut(ws, 'kept-out'); }
    if (waiting().length >= WAITING_MOST) { tell(ws, { k: 'no', text: '지금 연결을 기다리는 기기가 많습니다. 잠시 뒤에 다시 해 주세요.' }); return shut(ws, 'too-many-waiting'); }
    const until = guest ? Math.min(now() + (o.joinMs ?? JOIN_MS), admission.take()) : now() + (o.joinMs ?? JOIN_MS), name = typeof m.name === 'string' ? m.name.replace(/[\p{C}\s]+/gu, ' ').trim().slice(0, 40) : '';
    if (ws.data.outside && invites.length) { invites = []; nameTickets(); } // used: naming it again would open it again
    ws.data.join = { ref: randomBytes(4).toString('hex'), kind, name, digits: digits(nonce, ws.data.nonce!, ws.data.pk!, o.keys.publicKey), until, ...(guest ? { guest: true as const } : {}) };
    note('asks-to-join', { kind }); tell(ws, { k: 'wait', until, ref: ws.data.join.ref });
  }

  async function act(ws: Socket, m: Record<string, unknown> & { k: string }): Promise<void> {
    if (m.k === 'ping') { const from = ws.data.device ? o.devices.get(ws.data.device) : null; if (from) rules.ping(m, from); return tell(ws, { k: 'pong', t: m.t, now: now() }); }
    if (m.k === 'bye') return shut(ws, 'bye');
    if (m.k === 'hello') return hello(ws, m);
    if (await handleWall(m, !ws.data.outside && ws.data.device ? o.devices.get(ws.data.device) : null, o.sources, (message) => tell(ws, message), now())) return;
    if (await handleBookLines(m, !ws.data.outside && ws.data.device ? o.devices.get(ws.data.device) : null, o.root, o.sources, (message) => tell(ws, message))) return;
    // The rights are read again for every act: a right taken away does not wait for the next line.
    const d = ws.data.device ? o.devices.get(ws.data.device) : null, id = typeof m.id === 'string' && m.id.length <= 64 && m.id ? m.id : null;
    const own = rules.act(m.k); if (!d || !id || !(own || ['say', 'rule', 'pick', 'down', 'stop'].includes(m.k))) return;
    const no = (why: string, text: string): void => { if (m.k === 'say' && o.root) recordGuestRefusal(o.root, d.id, id); note('refused', { device: d.id, act: m.k, why }); tell(ws, { k: 'no', id, why, text }); };
    const answered = (r: Reply): void => { if ('why' in r) return no(r.why, r.text); note('did', { device: d.id, act: m.k }); tell(ws, { k: 'ok', id, ...(r.i ? { i: r.i } : {}) }); void look(); };
    if (own) return d.may.includes(own.needs) ? answered((await rules.did(id, m.k, m, d))!) : no('right', IN_APP);
    if (m.k === 'stop' || (m.k === 'say' && typeof m.text === 'string' && isTakeBackSentence(m.text))) {
      if (ws.data.outside || !d.may.includes('say')) return no('right', IN_APP);
      if (m.k === 'stop' && typeof m.i !== 'string') return no('gone', '지금 취소할 일이 없습니다.');
      return answered(await takeBack(d, o.sources, m.k === 'stop' ? m.i as string : undefined));
    }
    if (m.k === 'say') {
      if (!d.may.includes('say')) return no('right', '이 기기에서는 일을 시킬 수 없습니다. 엘라누스 앱의 기기 설정에서 켤 수 있습니다.');
      if (m.to !== undefined) return no('to', '대화나 봇을 골라 말하기는 아직 엘라누스 앱에서만 됩니다.');
      const text = typeof m.text === 'string' ? m.text.trim() : '';
      if (!text || text.length > TEXT_MOST) return no('text', '한 문장으로 다시 말해 주세요.');
      if (pauseState.paused) return no('paused', pauseState.line);
      const before = d.says?.find(([say]) => say === id);
      if (before) return tell(ws, { k: 'ok', id, i: before[1] });
      const ruled = await rules.says(id, text, d); if (ruled) return answered(ruled); // before the next lines: nothing may wait between them and the start
      // The line was cut while its work was still being started, and the device says it again: the same work, not a second one.
      const key = `${d.id}/${id}`, same = starting.get(key);
      if (same) return tell(ws, { k: 'ok', id, i: await same });
      const last = (says.get(d.id) ?? []).filter((t) => now() - t < 60_000);
      if (last.length >= SAYS_A_MINUTE) return no('many', '조금 뒤에 다시 말해 주세요.');
      says.set(d.id, [...last, now()]);
      const start = o.sources.start(text, d.id, d.name).then((r) => { o.devices.said(d.id, id, r); wishes.record({ id: r, device: d.id, place: d.name, sayId: id, text, createdAt: now() }); return r; }).finally(() => starting.delete(key));
      starting.set(key, start); const run = await start; note('said', { device: d.id, run }); tell(ws, { k: 'ok', id, i: run });
      if (d.kind === 'ipad') { ws.data.examplesTurn = (ws.data.examplesTurn ?? 0) + 1; tell(ws, { k: 'examples', examples: examples(ws, o.devices.get(d.id) ?? d) }); }
      return void look();
    }
    if (m.k === 'pick') return no('later', IN_APP); // Elanous has no question with several answers that may be answered away from the app yet
    if (!d.may.includes('decide')) return no('right', IN_APP);
    if (m.k === 'down') {
      if (ws.data.outside) return no('right', IN_APP);
      if (typeof m.i !== 'string' || !(await o.sources.down?.(m.i))) return no('gone', '내릴 수 없는 일입니다.');
      tell(ws, { k: 'ok', id }); return void look();
    }
    const ownDecision = await rules.decision(id, m, d); if (ownDecision) return answered(ownDecision);
    const ask = (await o.sources.asks()).find((a) => a.key === m.i);
    if (!ask) return no('gone', '이미 끝난 결정입니다.');
    if (!answerable(ask, d)) return no('locked', IN_APP);
    if (m.stamp !== stampOf(ask)) return no('changed', '내용이 바뀌었습니다. 다시 보고 정해 주세요.');
    if ((m.a !== 'yes' && m.a !== 'no') || !ask.can.includes(m.a)) return no('answer', IN_APP);
    const done = await o.sources.answer(ask, m.a === 'yes', d.id);
    if (done === 'gone') return no('gone', '이미 끝난 결정입니다.');
    if (done === 'changed') return no('changed', '내용이 바뀌었습니다. 다시 보고 정해 주세요.');
    note('decided', { device: d.id, ask: ask.key, a: m.a }); rules.answered(ask.key); tell(ws, { k: 'ok', id });
    return void look();
  }

  const guests = (): boolean => !!o.sources.invite?.();
  /** The watch of the host is not emptied: it would tap him again for a question he knows. */
  const seenByOthers = (d: Pick<Device, 'shared' | 'kind'>): boolean => d.shared || !OWN_KINDS.includes(d.kind);
  /** The day changed, with guests or without: what stands on a screen was made for the other kind of day. It is taken off at once, before anything new is read. */
  function clearOld(): void {
    const now = guests();
    for (const ws of lines) {
      if (!ws.data.device || ws.data.guests === now) continue;
      const had = ws.data.guests !== undefined && ws.data.sent !== undefined; ws.data.guests = now;
      const d = had ? o.devices.get(ws.data.device) : null; if (d && seenByOthers(d)) { ws.data.sent = '[]'; tell(ws, { k: 'work', list: [] }); }
    }
  }
  /** Reads the work once and tells every line what is new for it. */
  async function look(): Promise<void> {
    if (looking) { again = true; return; }
    looking = true; again = false;
    try {
      updateLost(); showing.looked();
      if (pauseState.paused) { for (const ws of lines) if (ws.data.device && ws.data.sent !== pauseToken()) sendPause(ws); return; }
      o.sources.presence?.(now(), here());
      const hasLines = [...lines].some((ws) => ws.data.device);
      if (!hasLines && !wishes.hasPending()) return;
      clearOld(); const day = guests(), raw = await o.sources.work();
      const tracked = wishes.hasPending() ? await o.sources.work(true) : raw;
      if (pauseState.paused) return;
      await wishes.sync({
        work: tracked,
        now: now(),
        isAway: () => o.sources.isAway ? o.sources.isAway() : Promise.resolve(o.sources.away?.() ?? false),
        start: o.sources.start,
        onRetried: (device, sayId, runId) => { if (o.devices.get(device)) o.devices.said(device, sayId, runId); },
      });
      if (pauseState.paused) { for (const ws of lines) if (ws.data.device && ws.data.sent !== pauseToken()) sendPause(ws); return; }
      if (!hasLines) return;
      const asks = await o.sources.asks(), work = wishes.view(raw, now()).map((w) => {
        const live = w.status === 'planning' || w.status === 'running', was = ended.get(w.id), at = live ? undefined : was?.at ?? (was?.live ? now() : undefined);
        ended.set(w.id, { live, ...(at ? { at } : {}) });
        return at ? { ...w, at } : w;
      });
      for (const id of ended.keys()) if (!raw.some((w) => w.id === id)) ended.delete(id);
      const patient = await patience({ asks, work, connected: [...lines].flatMap((ws) => { const d = ws.data.device ? o.devices.get(ws.data.device) : null; return d ? [d] : []; }), devices: o.devices, sources: o.sources, now: now() });
      if (pauseState.paused) return;
      // The work, the questions and the day are read one after the other. When the day changed in between, this list belongs to neither: nobody sees it, and all is read again.
      if (guests() !== day) { clearOld(); again = true; return; }
      rules.looked({ work: patient.work, asks: patient.asks });
      for (const ws of lines) {
        const d = ws.data.device ? o.devices.get(ws.data.device) : null;
        if (!d) continue;
        const invitation = JSON.stringify([o.sources.invite?.() ?? null, d.place ?? 'everything']);
        if (ws.data.invitation !== invitation) { ws.data.invitation = invitation; tell(ws, { k: 'welcome', ...rules.welcome(d), ...(d.kind === 'ipad' ? { examples: examples(ws, d) } : {}), name: d.name, may: d.may, titles: d.titles, answers: d.answers, ...(d.shared ? { shared: true } : {}), place: d.place ?? 'everything', now: now() }); }
        const away = o.sources.away?.() ?? false;
        if (d.may.includes('see') && away !== (ws.data.away ?? false)) { ws.data.away = away; tell(ws, { k: 'net', away }); }
        const losses = persistentLoss && d.may.includes('decide') && o.sources.invite?.() !== undefined ? whatItSees([], lost.asks(), d) : [];
        const visible = [...(persistentLoss ? losses : lostDoor.work(d.may.includes('decide'))), ...whatItSees(patient.work, patient.asks, d)];
        const placed = screenPlace(visible, d);
        const ruled = rules.sees(d.place === 'words' && visible.some((w) => w.s === 'run' || w.s === 'wait' || w.s === 'ask') ? visible : placed, d); if (!ruled) continue; const list = [...ruled], busy = patient.work.some((w) => w.status === 'planning' || w.status === 'running'), text = JSON.stringify([list, busy]);
        if (text !== ws.data.sent || patient.remind.has(d.id)) { ws.data.sent = text; ws.data.guests = day; tell(ws, { k: 'work', list, busy }); }
      }
    } catch (error) { note('look-failed', { error: error instanceof Error ? error.name : 'unknown' }); } finally { looking = false; if (again && lines.size) void look(); }
  }
  function tick(): void {
    o.sources.presence?.(now(), here()); clearOld(); // also while a slow look is on its way
    if (lost.tick(now(), o.sources.invite?.() !== undefined)) void look();
    rules.ticked(); nearTick(o, now, [...lines].flatMap((ws) => !ws.data.outside && ws.data.device ? o.devices.get(ws.data.device) ?? [] : []), (id, text) => { let sent = false; for (const ws of lines) if (!ws.data.outside && ws.data.device === id) { tell(ws, { k: 'near', text }); sent = true; } return sent; }, () => void look());

    for (const ws of lines) {
      const { join, device, at, heard } = ws.data;
      if (join && join.until <= now()) { tell(ws, { k: 'ended', text: '시간이 지났습니다. 다시 연결해 주세요.' }); shut(ws, 'join-over'); }
      else if (!join && !device && now() - at > FIRST_WORD_MS) shut(ws, 'no-hello');
      else if (now() - heard > QUIET_MS) shut(ws, 'quiet');
      else if (device && !o.devices.get(device)) { tell(ws, { k: 'ended', text: '이 기기의 연결이 끝났습니다.' }); shut(ws, 'ended'); }
    }
    void look();
  }

  /** One message of a line after the other: the sealed frames are counted. */
  const take = (ws: Socket, raw: string | Uint8Array): void => {
    ws.data.turn = ws.data.turn.then(async () => {
      if (!lines.has(ws)) return;
      ws.data.heard = now();
      if (!ws.data.channel) {
        const words = typeof raw === 'string' ? raw : ws.data.outside ? Buffer.from(raw).toString('utf8') : '', m = readMessage(words), pk = m?.k === 'open' && m.v === WIRE_VERSION ? fromBase64(m.pk, 32) : null;
        const channel = pk ? await acceptDaemonChannel(o.keys, pk) : null;
        if (!pk || !channel?.ok) return shut(ws, 'bad-open');
        const nonce = randomBytes(16), open = JSON.stringify({ k: 'open', v: WIRE_VERSION, pk: toBase64(o.keys.publicKey), n: toBase64(nonce) });
        Object.assign(ws.data, { pk, nonce, commit: typeof m!.commit === 'string' ? m!.commit : '' });
        ws.send(ws.data.outside ? Buffer.from(open, 'utf8') : open);
        ws.data.channel = channel.value;
        return;
      }
      const plain = typeof raw === 'string' ? null : ws.data.channel.open(new Uint8Array(raw));
      if (!plain?.ok) return shut(ws, 'bad-frame');
      const m = readMessage(Buffer.from(plain.value).toString('utf8'));
      if (m) await act(ws, m);
    }).catch((error: unknown) => { note('act-failed', { error: error instanceof Error ? error.name : 'unknown' }); tell(ws, { k: 'no', why: 'failed', text: '지금은 하지 못했습니다. 다시 해 주세요.' }); });
  };

  return {
    /** A last-seen timestamp is not proof of when a connection ended. */
    connection(id: string): { connected: true } | { connected: false; awaySince: string } | { connected: null } {
      if ([...lines].some((ws) => ws.data.device === id)) return { connected: true };
      const at = awaySince.get(id);
      return { connected: false, awaySince: at ?? o.devices.connections.ensureAway(id, new Date(now()).toISOString()).at };
    },
    /** Opens the road through the relay, a yes of its own beside the local network. `tell` hears every change of the good tickets. */
    outside(tell: (tickets: readonly OutsideTicket[]) => void) {
      name = tell; start(); nameTickets();
      return {
        /** For one device that wants to join: worth one line, for as long as its digits live. A new one ends the one before. */
        invite(): OutsideTicket { const t = { ticket: `edt_${randomBytes(32).toString('base64url')}`, until: now() + (o.joinMs ?? JOIN_MS), once: true }; invites = [t]; nameTickets(); return t; },
        /** A line the relay admitted. It proves nothing here: digits or the device's own key still decide. */
        line(far: { send(bytes: Uint8Array): void; close(): void }): { take(bytes: Uint8Array): void; gone(): void } {
          const ws: Socket = { data: { at: now(), heard: now(), outside: true, turn: Promise.resolve() }, send: (m) => far.send(typeof m === 'string' ? Buffer.from(m, 'utf8') : m), close: () => far.close() };
          if (!name || lines.size >= LINES_MOST || [...lines].filter((x) => x.data.outside).length >= OUTSIDE_MOST) { far.close(); return { take() {}, gone() {} }; }
          lines.add(ws);
          return { take: (bytes) => { if (bytes.length <= FRAME_MOST) take(ws, bytes); else shut(ws, 'too-long'); }, gone: () => { gone(ws); void look(); } };
        },
        /** Names the tickets again: after the computer came back to the relay, and once a while. */
        nameAgain: nameTickets,
      };
    },
    listen(hostname: string, port = DEVICE_DOOR_PORT): number {
      if (server) throw new Error('the device door is open already');
      server = Bun.serve<Line>({
        hostname, port,
        fetch(req, s) {
          const address = s.requestIP(req)?.address ?? '';
          if (new URL(req.url).pathname !== '/device' || !isNeighbour(address) || lines.size >= LINES_MOST) return new Response(null, { status: 404 });
          return s.upgrade(req, { data: { at: now(), heard: now(), turn: Promise.resolve() } }) ? undefined : new Response(null, { status: 404 });
        },
        websocket: {
          maxPayloadLength: FRAME_MOST,
          open(ws) { lines.add(ws); },
          close(ws) { gone(ws); void look(); },
          message(ws, raw) { take(ws, raw); },
        },
      });
      start();
      if (o.root) markSpareSource(o.root, hostname, server.port!);
      note('open', { port: server.port });
      return server.port!;
    },
    /** A tap by the authenticated local owner. */
    guestCount(direction: 'in' | 'out'): void {
      if (!o.root || !server) throw new Error('The device door is not open.');
      changeHouseCount(o.root, direction === 'in' ? 1 : -1, now);
      void look();
    },
    /** The devices that show digits now. The digits themselves are not here: the person reads them from the device. */
    readiness: () => o.devices.list().map((d) => {
      const active = [...lines].filter((ws) => ws.data.device === d.id);
      return { id: d.id, name: d.name, connected: active.length > 0, heardAgoMs: active.length ? Math.max(0, now() - Math.max(...active.map((ws) => ws.data.heard))) : null };
    }),
    deviceList: () => { updateLost(); return lostDoor.list().map((d) => d.connected ? d : { ...d, awaySince: awaySince.get(d.id) ?? o.devices.connections.ensureAway(d.id, new Date(now()).toISOString()).at }); },
    /** Open drink questions projected from this door's sources, oldest first. */
    openDrinks: (options?: OpenDrinksOptions) => openDrinksList(o.sources, { devices: o.devices.list().map((d) => o.devices.get(d.id) ?? d), ...options }),

    waiting: () => waiting().map(({ data: { join } }) => ({ ref: join!.ref, kind: join!.kind, name: join!.name, until: join!.until })),
    /** For the owner's own page only (house-devices.ts). */ showing,
    guestDay: () => admission.guest(),
    /** Owner explicitly allows one new local pairing during guest day. */
    openGuestAdmission(): number | undefined {
      if (!server || !admission.guest() || waiting().some(ws => ws.data.join?.guest)) return undefined;
      return admission.open();
    },
    /** The person typed what the device shows, for the device `ref` of the list. Named, only that device can come in by these digits, and only that one
     *  stops after five wrong tries: the others go on waiting. Unnamed (an older page, the command line) with several waiting: compared with all, and all stop. */
    accept(typed: string, wish: { readonly name?: string } & Partial<DeviceRights> = {}, ref?: string): { readonly ok: true; readonly id: string } | { readonly ok: false; readonly why: 'wrong' | 'over' | 'full' | 'other'; readonly text: string } {
      const code = typed.replace(/\D/gu, ''), here = waiting(), hit = here.filter((ws) => ws.data.join!.digits === code), ws = hit[0];
      const meant = ref !== undefined ? here.find((one) => one.data.join!.ref === ref) : here.length === 1 ? here[0] : undefined;
      if (ref !== undefined && !meant) return { ok: false, why: 'over', text: '그 기기는 이제 기다리지 않습니다. 기기에서 다시 시작해 주세요.' };
      if (meant && hit.length < 2 && ws !== meant) {
        // The digits of a neighbour in the list: a slip of the finger in the list, not a wrong number. Nobody joins by it.
        if (ws) { note('wrong-digits', { kind: meant.data.join!.kind, other: true }); return { ok: false, why: 'other', text: '다른 기기의 숫자입니다. 목록에서 그 기기를 골라 주세요.' }; }
        const tries = meant.data.join!.wrong = (meant.data.join!.wrong ?? 0) + 1; note('wrong-digits', { kind: meant.data.join!.kind, wrong: tries });
        if (tries < WRONG_MOST) return { ok: false, why: 'wrong', text: '숫자가 맞지 않습니다. 기기 화면의 여섯 자리를 다시 봐 주세요.' };
        tell(meant, { k: 'ended', text: '숫자가 여러 번 맞지 않아 멈췄습니다. 다시 연결해 주세요.' }); shut(meant, 'wrong-digits');
        return { ok: false, why: 'over', text: '숫자가 여러 번 맞지 않아 멈췄습니다. 기기에서 다시 시작해 주세요.' };
      }
      // Two devices with the same digits: nobody can say which one is meant, so neither joins.
      if (hit.length !== 1 || !ws) {
        wrong += 1; note('wrong-digits', { wrong });
        if (wrong < WRONG_MOST && hit.length < 2) return { ok: false, why: 'wrong', text: '숫자가 맞지 않습니다. 기기 화면의 여섯 자리를 다시 봐 주세요.' };
        for (const one of here) { tell(one, { k: 'ended', text: '숫자가 여러 번 맞지 않아 멈췄습니다. 다시 연결해 주세요.' }); shut(one, 'wrong-digits'); }
        wrong = 0;
        return { ok: false, why: 'over', text: '숫자가 여러 번 맞지 않아 멈췄습니다. 기기에서 다시 시작해 주세요.' };
      }
      const join = ws.data.join!, name = wish.name?.trim().slice(0, 40) || join.name || '새 기기', made = o.devices.add(name, join.kind, rightsFor(join.kind, wish), ws.data.outside);
      if (!made) return { ok: false, why: 'full', text: '연결된 기기가 많습니다. 쓰지 않는 기기를 먼저 지워 주세요.' };
      if (ws.data.outside) nameTickets(); // before it has its key: it may be cut and come back at once
      wrong = 0; ws.data.join = undefined; ws.data.device = made.id; updateLost(); note('joined', { device: made.id, kind: join.kind });
      tell(ws, { k: 'joined', id: made.id, key: made.key, name }); welcome(ws, o.devices.get(made.id)!);
      return { ok: true, id: made.id };
    },
    /** The key is worth nothing from here on, and an open line closes at once. */
    end(id: string): boolean {
      const was = o.devices.end(id);
      for (const ws of [...lines]) if (ws.data.device === id) { tell(ws, { k: 'ended', text: '이 기기의 연결이 끝났습니다.' }); shut(ws, 'ended'); }
      awaySince.delete(id); o.devices.connections.clear(id); lost.ended(id); lostDoor?.ended(id); void look();
      if (was) { note('ended', { device: id }); nameTickets(); }
      return was;
    },
    look,
    /** Shows one calm line everywhere without reading or starting work. */
    pause(line?: string): DevicePauseState {
      pauseState = o.pause?.set({ paused: true, line: line ?? pauseState.line }) ?? { paused: true, line: line?.trim() || pauseState.line };
      for (const ws of lines) if (ws.data.device) sendPause(ws);
      note('paused', { line: pauseState.line });
      return pauseState;
    },
    /** Reveals the latest work snapshot, including work that ended while the door was calm. */
    resume(): DevicePauseState {
      pauseState = o.pause?.set({ paused: false, line: pauseState.line }) ?? { ...pauseState, paused: false };
      for (const ws of lines) if (ws.data.device) { ws.data.sent = undefined; tell(ws, { k: 'resume' }); }
      void look();
      note('resumed');
      return pauseState;
    },
    pauseState(): DevicePauseState { return pauseState; },
    /** Closes the port of the home network and its lines. The devices keep their keys: opening again lets them back in. */
    closeHome(): void { admission.reset(); for (const ws of [...lines]) if (!ws.data.outside) shut(ws, 'door-closed'); if (o.root) clearSpareSource(o.root); void server?.stop(true); server = undefined; idle(); note('closed', { road: 'home' }); },
    /** Closes the road through the relay: every ticket and every line of it. */
    closeOutside(): void { for (const ws of [...lines]) if (ws.data.outside) shut(ws, 'door-closed'); invites = []; name?.([]); name = undefined; idle(); note('closed', { road: 'outside' }); },
    close(): void { this.closeHome(); this.closeOutside(); },
    isOpen: (): boolean => server !== undefined,
  };
}
export type DeviceDoor = ReturnType<typeof createDeviceDoor>;
