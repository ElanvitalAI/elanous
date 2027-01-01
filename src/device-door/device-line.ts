// The device's end of the wire, for the apps written as a web page (LG, Samsung). Nothing of the server is imported here.
import { createPhoneChannel, type EncryptedChannel } from '../relay/channel.js';
import { comeBackTicket, commitment, digits, keyHash, fromBase64, readMessage, toBase64, WIRE_VERSION, type DeviceKind, type Right, type WorkItem } from './wire.js';

/** The road through the relay: its address, the computer's name there, and for the first time the ticket from the link. */
export interface OutsideRoad { readonly relay: string; readonly computer: string; readonly ticket?: string }
export interface KeptKey { readonly address: string; readonly id: string; readonly key: string; /** Elanous's own key, so that nobody else can answer in its place. */ readonly pk: string }
export type LineNews =
  | { readonly k: 'digits'; readonly digits: string; readonly until: number; readonly ref?: string } | { readonly k: 'keep'; readonly kept: KeptKey } | { readonly k: 'ended'; readonly text: string } | { readonly k: 'lost'; readonly again: number }
  | { readonly k: 'welcome'; readonly name: string; readonly may: readonly Right[]; readonly titles: boolean; readonly answers: boolean; readonly now: number; readonly place?: import('./screen-place.js').ScreenPlace; readonly demo?: boolean; /** An evening with guests: what they may ask for. */ readonly invite?: readonly string[]; readonly guests?: boolean }
  | { readonly k: 'work'; readonly list: readonly WorkItem[]; readonly busy?: boolean } | { readonly k: 'ok' | 'no'; readonly id?: string; readonly i?: string; readonly why?: string; readonly text?: string } | { readonly k: 'house'; readonly inside?: number; readonly waiting?: number }
  | { readonly k: 'pause'; readonly text: string } | { readonly k: 'resume' }
  /** Said only after the internet of the computer was found away, and once when it is back. */
  | { readonly k: 'net'; readonly away: boolean }
  /** A picture from the person's chat over everything; without one it is taken away. */
  | { readonly k: 'show'; readonly picture?: string };
type Ear = (kind: string, tell: () => void) => void;
/** A web page has these; a program without a screen has not. */
const world = globalThis as { addEventListener?: Ear; removeEventListener?: Ear; document?: { readonly hidden: boolean; addEventListener?: Ear; removeEventListener?: Ear } };
const random = (n: number): Uint8Array => globalThis.crypto.getRandomValues(new Uint8Array(n));

/** Joins, or comes back with the kept key, and stays on the line until `stop`. */
export function deviceLine(o: { readonly address: string; readonly kind: DeviceKind; readonly name: string; readonly kept?: KeptKey; readonly outside?: OutsideRoad; readonly news: (m: LineNews) => void; readonly pong?: (t: unknown, now: unknown) => void }) {
  let ws: WebSocket | undefined, channel: EncryptedChannel | undefined, over = false, kept = o.kept, tries = 0, away = 0, called = 0, timer: ReturnType<typeof setTimeout> | undefined, beat: ReturnType<typeof setInterval> | undefined, heard = 0, code = '';
  /** Sentences and answers that Elanous has not confirmed yet. */
  const open = new Map<string, ReturnType<typeof setTimeout>>();
  /** Nothing comes through any more. The socket itself would notice only after a minute. */
  const dead = (): void => { const old = ws; lost(); old?.close(); };
  const send = (m: Record<string, unknown>): boolean => { const sealed = channel?.seal(new TextEncoder().encode(JSON.stringify(m))); if (!sealed?.ok || ws?.readyState !== 1) return false; ws.send(sealed.value); return true; };
  const stop = (): void => { over = true; for (const t of open.values()) clearTimeout(t); clearTimeout(timer); clearInterval(beat); send({ k: 'bye' }); ws?.close(); };
  const soon = (): boolean => !away || Date.now() - away < 120_000; // not-policy: how long a person waits in front of a screen
  const lost = (): void => {
    clearInterval(beat); channel = undefined; ws = undefined; for (const t of open.values()) clearTimeout(t); open.clear();
    if (over) return;
    const now = Date.now(); away ||= now;
    // Somebody may stand in front of it: for two minutes it calls every two seconds or so, afterwards ever more rarely.
    const again = Math.round(soon() ? Math.max(500, 1500 - (now - called)) + Math.random() * 500 : Math.min(30_000, 1000 * 2 ** tries++)); // not-policy: back within five seconds, at most thirty
    o.news({ k: 'lost', again }); if (over) return; // the page gave up on hearing it
    timer = setTimeout(join, again); // wait-reason: the computer sleeps or the network is away
  };
  function join(): void {
    const mine = random(16), far = o.outside, here = ws = far ? new WebSocket(`${far.relay}/client?serverId=${far.computer}`, ['elanous-device-1', kept ? comeBackTicket(keyHash(kept.key)) : far.ticket ?? '']) : new WebSocket(`ws://${o.address}/device`);
    let sent: { pk: Uint8Array<ArrayBuffer>; secretSeed: Uint8Array } | undefined, turn = Promise.resolve();
    here.binaryType = 'arraybuffer'; heard = called = Date.now(); clearTimeout(timer);
    timer = setTimeout(() => { if (ws === here && !channel) dead(); }, soon() ? (o.outside ? 4_000 : 3_000) : 8_000); // wait-reason: a call into a dead network hangs for minutes; not-policy: a home answers in less than one second, the relay in two
    const begin = (): void => { turn = turn.then(async () => {
      // The key of this line comes from a seed, so that the same pair serves the opening words and the seal.
      const secretSeed = random(32), first = await createPhoneChannel(BASE, BASE, secretSeed);
      if (!first.ok) return here.close();
      sent = { pk: first.value.phonePublicKey, secretSeed }; say(here, JSON.stringify({ k: 'open', v: WIRE_VERSION, pk: toBase64(sent.pk), commit: commitment(mine, sent.pk) }), !!far);
    }); };
    if (!far) here.onopen = begin;
    here.onclose = () => { if (ws === here) lost(); };
    here.onmessage = (e: MessageEvent) => { turn = turn.then(async () => {
      if (ws !== here) return;
      heard = Date.now();
      // The relay speaks in text, the computer behind it only in bytes.
      if (far && typeof e.data === 'string') { if (readMessageType(e.data) === 'connected' && !sent) begin(); return; }
      if (!channel) {
        const m = readMessage(typeof e.data === 'string' ? e.data : far ? new TextDecoder().decode(e.data as ArrayBuffer) : ''), pk = fromBase64(m?.pk, 32), n = fromBase64(m?.n, 16);
        if (!sent || m?.k !== 'open' || !pk || !n || (kept && kept.pk !== toBase64(pk))) return here.close();
        const made = await createPhoneChannel(pk, pk, sent.secretSeed);
        if (!made.ok) return here.close();
        channel = made.value.channel; code = digits(mine, n, sent.pk, pk); const server = toBase64(pk); PK.set(here, server);
        send(kept ? { k: 'hello', id: kept.id, key: kept.key } : { k: 'hello', kind: o.kind, name: o.name, n: toBase64(mine) });
        beat = setInterval(() => { if (Date.now() - heard > 45_000) dead(); else send({ k: 'ping', t: Date.now() }); }, 20_000); // wait-reason: a dead line says nothing by itself
        return;
      }
      const plain = typeof e.data === 'string' ? null : channel.open(new Uint8Array(e.data as ArrayBuffer));
      if (!plain?.ok) return here.close();
      const m = readMessage(new TextDecoder().decode(plain.value));
      if (!m) return;
      if (m.k === 'pong') { o.pong?.(m.t, m.now); return; }
      if (m.k === 'wait') return o.news({ k: 'digits', digits: code, until: Number(m.until), ...(typeof m.ref === 'string' ? { ref: m.ref } : {}) });
      if (m.k === 'joined') { kept = { address: o.address, id: String(m.id), key: String(m.key), pk: PK.get(here)! }; return o.news({ k: 'keep', kept }); }
      if (m.k === 'ok' || m.k === 'no') { clearTimeout(open.get(String(m.id))); open.delete(String(m.id)); }
      if (m.k === 'welcome') tries = away = 0;
      if (m.k === 'ended') { over = true; clearInterval(beat); o.news({ k: 'ended', text: String(m.text ?? '') }); return here.close(); }
      o.news(m as unknown as LineNews);
    }); };
  }
  join();
  /** The network is back, or somebody looks at the screen again: asks the line it has, or calls at once. */
  const awake = (): void => {
    if (over || world.document?.hidden) return;
    if (away) away = Date.now();
    if (ws && channel) { const asked = Date.now(), here = ws; send({ k: 'ping', t: asked }); setTimeout(() => { if (ws === here && heard < asked) dead(); }, 3_000); return; } // wait-reason: a line that lives answers at once
    const hung = ws; ws = undefined; hung?.close(); clearTimeout(timer); join();
  };
  world.addEventListener?.('online', awake); world.document?.addEventListener?.('visibilitychange', awake);
  const sure = (id: string, m: Record<string, unknown>): string => { if (send({ ...m, id })) open.set(id, setTimeout(dead, 8_000)); return id; }; // wait-reason: the person has just pressed and waits; not-policy: longer than an answer takes at home
  const act = (m: Record<string, unknown>): string => { const id = Array.from(random(12), (x) => x.toString(16).padStart(2, '0')).join(''); return sure(id, m); };
  return { stop: () => { world.removeEventListener?.('online', awake); world.document?.removeEventListener?.('visibilitychange', awake); stop(); }, say: (text: string, id?: string): string => id ? sure(id, { k: 'say', text }) : act({ k: 'say', text }), setup: (): string => act({ k: 'setup' }), down: (i: string): string => act({ k: 'down', i }), stopWish: (i: string): string => act({ k: 'stop', i }), rule: (i: string, stamp: string, yes: boolean): string => act({ k: 'rule', i, stamp, a: yes ? 'yes' : 'no' }), send };
}
const say = (ws: WebSocket, words: string, bytes: boolean): void => { if (bytes) ws.send(new TextEncoder().encode(words)); else ws.send(words); };
const readMessageType = (text: string): unknown => { try { return (JSON.parse(text) as { type?: unknown }).type; } catch { return undefined; } };
/** A public point everybody knows, used only to work out our own public key from the seed. */
const BASE = Uint8Array.from([9, ...new Array<number>(31).fill(0)]);
const PK = new WeakMap<WebSocket, string>();
