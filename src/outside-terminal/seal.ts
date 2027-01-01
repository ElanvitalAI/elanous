// OUTSIDE-TERMINAL — the lock between the page on a stranger's computer and the person's own computer (docs: CONTRACT §3, §4, §6).
// S: a person opens their own terminal in a browser far away, through a relay that carries every byte.
// C: who carries can also read, change, keep and send again.
// Q: how do both ends know that only they two read and write, also when the line breaks in the middle of a command?
// A: fresh keys for every line, one fingerprint of everything that was said (the transcript), a finger and the computer's lasting key over it, and one
//    counted key for each direction. A line that comes back makes new keys and proves that it is the same open tab.
// Both ends run this one file: the browser and the computer. Only WebCrypto, Uint8Array and TextEncoder; nothing is imported and nothing is stored.

const LABEL = 'elanous-outside-terminal-1';
const PLAIN = 1, SEALED = 2;
export const FRAME_MOST = 256 * 1024; // not-policy: the bound of the contract; both ends must agree on it
/** Before the finger nobody is known, so nobody may send much. */
export const PLAIN_MOST = 8 * 1024; // not-policy: the bound of the contract
const HEAD = 9, TAG = 16;
/** Every sealed text is filled up to this step: a single letter of a password is as long as the next one. */
const STEP = 128; // not-policy: part of the format

export type Bytes = Uint8Array<ArrayBuffer>;
export type Said = { readonly t: string; readonly [more: string]: unknown };
/** The line ends. `why` is for the own log only; the other end hears nothing of it. */
export class SealError extends Error { constructor(readonly why: string) { super(why); this.name = 'SealError'; } }
const stop = (why: string): never => { throw new SealError(why); };

const web = globalThis.crypto.subtle, letters = new TextEncoder(), reader = new TextDecoder('utf-8', { fatal: true });
const CURVE = { name: 'ECDH', namedCurve: 'P-256' } as const, SIGN = { name: 'ECDSA', namedCurve: 'P-256' } as const, SIGNED = { name: 'ECDSA', hash: 'SHA-256' } as const;
const words = (text: string): Bytes => letters.encode(text) as Bytes;
const sha = async (bytes: Bytes): Promise<Bytes> => new Uint8Array(await web.digest('SHA-256', bytes));
const fresh = (size: number): Bytes => globalThis.crypto.getRandomValues(new Uint8Array(size));
function joined(...parts: readonly Bytes[]): Bytes {
  const all = new Uint8Array(parts.reduce((sum, one) => sum + one.length, 0));
  let at = 0;
  for (const one of parts) { all.set(one, at); at += one.length; }
  return all;
}
/** Each part with its length in front: no two lists of parts give the same bytes. */
const framed = (...parts: readonly Bytes[]): Bytes => joined(...parts.flatMap((one) => { const size = new Uint8Array(4); new DataView(size.buffer).setUint32(0, one.length); return [size, one]; }));
function same(a: Bytes, b: Bytes): boolean {
  let other = a.length ^ b.length;
  for (let n = 0; n < a.length; n++) other |= a[n]! ^ (b[n] ?? 0);
  return other === 0;
}

export const toText = (bytes: Bytes): string => { let text = ''; for (const one of bytes) text += String.fromCharCode(one); return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
/** `size`: how many bytes it must be. Anything that is not exactly this writing is refused. */
export function toBytes(text: unknown, size?: number): Bytes {
  if (typeof text !== 'string' || !/^[A-Za-z0-9_-]*$/.test(text)) return stop('letters');
  let raw: string;
  try { raw = atob(text.replace(/-/g, '+').replace(/_/g, '/')); } catch { return stop('letters'); }
  const bytes = Uint8Array.from(raw, (one) => one.charCodeAt(0));
  return (size !== undefined && bytes.length !== size) || toText(bytes) !== text ? stop('letters') : bytes;
}

/** A message before the seal. */
export function plain(message: Said): Bytes { return joined(Uint8Array.of(PLAIN), words(JSON.stringify(message))); }
export function readPlain(frame: Bytes): Said {
  if (frame.length < 2 || frame.length > PLAIN_MOST || frame[0] !== PLAIN) return stop('frame');
  return parsed(frame.subarray(1));
}
function parsed(bytes: Bytes): Said {
  let value: unknown;
  try { value = JSON.parse(reader.decode(bytes)); } catch { return stop('json'); }
  return value !== null && typeof value === 'object' && !Array.isArray(value) && typeof (value as Said).t === 'string' ? value as Said : stop('json');
}

/** What an open tab and the computer keep to come back: in memory only, and the key cannot be read out. The computer may hold two for a moment. */
export interface Kept { readonly id: string; keys: CryptoKey[]; line?: object; /** At the page: whose computer it is. */ readonly owner?: Bytes }
export const newSessionId = (): string => toText(fresh(16));

/** Closes and opens the messages of one line. Whatever does not fit ends it for good; there is no second try. */
export class Seal {
  private out = 0; private in = 0; private over = false; private heard = false;
  private closing: Promise<unknown> = Promise.resolve(); private opening: Promise<unknown> = Promise.resolve();
  constructor(private readonly mine: CryptoKey, private readonly theirs: CryptoKey, private readonly speaksFirst: boolean, private readonly first: (message: Said) => void | Promise<void>) {}
  get ended(): boolean { return this.over; }
  /** The messages leave in the order in which this was called. */
  closed(message: Said): Promise<Bytes> {
    return this.next('closing', async () => {
      // The page waits until the computer showed its lasting key: not one word goes to a computer that is not the person's.
      if (!this.speaksFirst && !this.heard) return stop('too-early');
      const text = words(JSON.stringify(message)), size = Math.ceil(text.length / STEP) * STEP;
      if (HEAD + size + TAG > FRAME_MOST) return stop('too-long');
      const full = new Uint8Array(size).fill(32); full.set(text);
      const count = counter(this.out++), closed = new Uint8Array(await web.encrypt(how(count), this.mine, full));
      return joined(Uint8Array.of(SEALED), count, closed);
    });
  }
  opened(frame: Bytes): Promise<Said> {
    return this.next('opening', async () => {
      if (frame.length < HEAD + TAG || frame.length > FRAME_MOST || frame[0] !== SEALED) return stop('frame');
      const count = counter(this.in);
      if (!same(count, frame.slice(1, HEAD))) return stop('counter');
      let text: Bytes;
      try { text = new Uint8Array(await web.decrypt(how(count), this.theirs, frame.slice(HEAD))); } catch { return stop('changed'); }
      this.in++;
      const message = parsed(text);
      if (!this.heard) { await this.first(message); this.heard = true; }
      return message;
    });
  }
  end(): void { this.over = true; }
  private next<T>(way: 'closing' | 'opening', step: () => Promise<T>): Promise<T> {
    const run = this[way].then(async () => {
      if (this.over) return stop('over');
      try { return await step(); } catch (error) { this.over = true; throw error; }
    });
    this[way] = run.catch(() => undefined);
    return run;
  }
}
const counter = (n: number): Bytes => { const bytes = new Uint8Array(8); new DataView(bytes.buffer).setBigUint64(0, BigInt(n)); return bytes; };
const how = (count: Bytes) => ({ name: 'AES-GCM', iv: joined(new Uint8Array(4), count), additionalData: count, tagLength: TAG * 8 });

export interface Where { readonly origin: string; readonly handle: string }
/** What the person chose before the finger. It is part of what the finger signs: nobody turns looking into typing afterwards. */
export type Wish = 'look' | 'type';
interface Heard { readonly where: Where; readonly hash: Bytes; readonly page: Bytes; readonly door: Bytes; readonly number: Bytes; readonly wish: Wish | ''; readonly back: string }
const transcriptOf = (all: Heard): Promise<Bytes> =>
  sha(framed(words(LABEL), words(all.where.origin), words(all.where.handle), all.hash, all.page, all.door, all.number, words(all.wish), words(all.back)));

const freshPair = async () => { const pair = await web.generateKey(CURVE, false, ['deriveBits']); return { secret: pair.privateKey, open: new Uint8Array(await web.exportKey('raw', pair.publicKey)) }; };
type Pair = Awaited<ReturnType<typeof freshPair>>;
async function agreed(own: Pair, other: Bytes): Promise<Bytes> {
  // A point that is not on the curve is refused by the import itself.
  try { return new Uint8Array(await web.deriveBits({ name: 'ECDH', public: await web.importKey('raw', other, CURVE, false, []) }, own.secret, 256)); } catch { return stop('key'); }
}
const marked = async (key: CryptoKey, what: string, transcript: Bytes): Promise<Bytes> => new Uint8Array(await web.sign('HMAC', key, joined(words(`${LABEL}/${what}`), transcript)));

interface Keys { readonly page: CryptoKey; readonly door: CryptoKey; readonly resume: CryptoKey }
/** `before`: the key of the open tab that comes back. Without it nobody gets the new keys, also not somebody who made both fresh keys. */
async function keysOf(secret: Bytes, transcript: Bytes, before?: CryptoKey): Promise<Keys> {
  const salt = before ? await marked(before, 'salt', transcript) : transcript, root = await web.importKey('raw', secret, 'HKDF', false, ['deriveKey']);
  const one = (what: string, made: object, uses: KeyUsage[]): Promise<CryptoKey> => web.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: words(`${LABEL}/${what}`) }, root, made as AesKeyGenParams, false, uses);
  const [page, door, resume] = await Promise.all([one('page', { name: 'AES-GCM', length: 256 }, ['encrypt', 'decrypt']), one('door', { name: 'AES-GCM', length: 256 }, ['encrypt', 'decrypt']),
    one('resume', { name: 'HMAC', hash: 'SHA-256', length: 256 }, ['sign', 'verify'])]);
  return { page: page!, door: door!, resume: resume! };
}

/** Each step of a line happens once and in its order. */
class Steps { private at = 0; take(step: number): void { if (this.at !== step) stop('order'); this.at = step + 1; } }

// ---- the page ----

/** `wish`: a first opening, or a new passkey on the phone (`look`). `kept`: this tab was open and its line broke. */
export function startPage(where: Where, how: { readonly wish: Wish } | { readonly kept: Kept }) {
  const steps = new Steps(), kept = 'kept' in how ? how.kept : undefined, wish = 'kept' in how ? '' : how.wish;
  let own: Pair, hash: Bytes, transcript: Bytes, secret: Bytes;
  /** The first message of the computer is its lasting key and its signature over this very line. Any other computer is refused here. */
  async function line(to: Kept, owner: Bytes, before?: CryptoKey): Promise<Seal> {
    const keys = await keysOf(secret, transcript, before), mine = to.line = {};
    return new Seal(keys.page, keys.door, false, async (said) => {
      if (said.t !== 'me') return stop('order');
      const computer = toBytes(said.computer), signature = toBytes(said.signature, 64);
      if (!same(await sha(computer), owner)) return stop('other-computer');
      let good = false;
      try { good = await web.verify(SIGNED, await web.importKey('spki', computer, SIGN, false, ['verify']), signature, transcript); } catch { /* no such key */ }
      if (!good) return stop('signature');
      if (to.line === mine) to.keys = [keys.resume];
    });
  }
  return {
    hello(): Said { steps.take(0); return { t: 'hello', v: 1, ...(kept ? { back: kept.id } : {}) }; },
    async onCommit(said: Said): Promise<Said> {
      steps.take(1);
      if (said.t !== 'commit') return stop('order');
      hash = toBytes(said.hash, 32); own = await freshPair();
      return { t: 'key', key: toText(own.open), wish };
    },
    /** The computer showed its fresh key. What comes back is the challenge for the finger. */
    async onOpen(said: Said): Promise<{ readonly transcript: Bytes }> {
      steps.take(2);
      if (said.t !== 'open') return stop('order');
      const door = toBytes(said.key, 65), number = toBytes(said.number, 32);
      if (!same(await sha(joined(door, number)), hash)) return stop('commit');
      transcript = await transcriptOf({ where, hash, page: own.open, door, number, wish, back: kept?.id ?? '' });
      secret = await agreed(own, door);
      return { transcript };
    },
    /** After the finger. `userHandle` is what the passkey itself says about whose computer it belongs to. `keep`: once the computer said the name of the session. */
    async onFinger(userHandle: ArrayBuffer | null | undefined): Promise<{ readonly seal: Seal; keep(id: unknown): Kept }> {
      steps.take(3);
      const owner = new Uint8Array(userHandle ?? new ArrayBuffer(0)).slice();
      if (kept || owner.length !== 32) return stop('other-computer');
      const mine: Kept = { id: '', keys: [] }, seal = await line(mine, owner);
      return { seal, keep: (id) => typeof id === 'string' && id && mine.keys.length ? { id, keys: mine.keys, owner } : stop('order') };
    },
    /** In place of the finger: this tab holds the key of the line that broke. */
    async back(): Promise<{ readonly seal: Seal; readonly message: Said }> {
      steps.take(3);
      const before = kept?.keys[0];
      if (!before || !kept?.owner) return stop('order');
      return { message: { t: 'back', proof: toText(await marked(before, 'proof', transcript)) }, seal: await line(kept, kept.owner, before) };
    },
    /** On the phone: a new passkey, made for the computer whose QR was read (`code`, and `owner` = the hash of its lasting key). */
    async making(made: { readonly id: Bytes; readonly key: Bytes }, code: Bytes, owner: Bytes): Promise<{ readonly seal: Seal; readonly proof: string }> {
      steps.take(3);
      if (kept || owner.length !== 32) return stop('order');
      return { proof: toText(await madeProof(code, transcript, made)), seal: await line({ id: '', keys: [] }, owner) };
    },
  };
}
/** Who read the QR of the computer made this key, on this very line. */
async function madeProof(code: Bytes, transcript: Bytes, made: { readonly id: Bytes; readonly key: Bytes }): Promise<Bytes> {
  if (code.length !== 32) return stop('proof');
  return new Uint8Array(await web.sign('HMAC', await web.importKey('raw', code, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']), framed(transcript, made.id, made.key)));
}

// ---- the person's computer ----

/** `sign`: the lasting key of this computer. `kept`: the session of that id when it may still come back, else undefined. */
export interface DoorSide extends Where { readonly computer: Bytes; sign(transcript: Bytes): Promise<Bytes>; kept?(id: string): Kept | undefined }
export interface Opened { readonly seal: Seal; readonly first: Bytes; readonly kept: Kept }
export function startDoor(side: DoorSide) {
  const steps = new Steps(), number = fresh(32);
  let own: Pair, hash: Bytes, transcript: Bytes, secret: Bytes, wish: Wish | '' = '', back = '';
  /** `first` is sent before anything else on the new line. */
  async function line(before: CryptoKey | undefined, heard: (resume: CryptoKey) => void): Promise<{ seal: Seal; first: Bytes; resume: CryptoKey }> {
    const keys = await keysOf(secret, transcript, before), seal = new Seal(keys.door, keys.page, true, () => heard(keys.resume));
    return { seal, resume: keys.resume, first: await seal.closed({ t: 'me', computer: toText(side.computer), signature: toText(await side.sign(transcript)) }) };
  }
  return {
    async onHello(said: Said): Promise<Said> {
      steps.take(0);
      if (said.t !== 'hello' || said.v !== 1 || (said.back !== undefined && (typeof said.back !== 'string' || !said.back || said.back.length > 64))) return stop('order');
      back = typeof said.back === 'string' ? said.back : '';
      own = await freshPair(); hash = await sha(joined(own.open, number));
      return { t: 'commit', hash: toText(hash) };
    },
    async onKey(said: Said): Promise<Said> {
      steps.take(1);
      if (said.t !== 'key') return stop('order');
      if (back ? said.wish !== '' : said.wish !== 'look' && said.wish !== 'type') return stop('wish');
      wish = said.wish as Wish | '';
      const page = toBytes(said.key, 65);
      secret = await agreed(own, page);
      transcript = await transcriptOf({ where: side, hash, page, door: own.open, number, wish, back });
      return { t: 'open', key: toText(own.open), number: toText(number) };
    },
    /** What the finger must have signed. */
    get transcript(): Bytes { return transcript; },
    /** What the person asked for. It counts only once the finger over this transcript was right; empty on a line that comes back. */
    get wish(): Wish | '' { return wish; },
    /** Only after the door found the finger right. */
    async onFinger(id: string): Promise<Opened> {
      steps.take(2);
      if (back) return stop('order');
      const { seal, first, resume } = await line(undefined, () => {});
      return { seal, first, kept: { id, keys: [resume] } };
    },
    /** A wrong proof ends this line and nothing else: whoever carries the bytes knows the id. */
    async onBack(said: Said): Promise<Opened> {
      steps.take(2);
      const kept = back && said.t === 'back' ? side.kept?.(back) : undefined, proof = toBytes(said.proof, 32);
      for (const before of kept?.keys ?? []) {
        if (!same(proof, await marked(before, 'proof', transcript))) continue;
        const mine = kept!.line = {}, { seal, first, resume } = await line(before, (now) => { if (kept!.line === mine) kept!.keys = [now]; });
        // The page holds the old key until it hears this line, so both count until the page speaks on it.
        if (kept!.line === mine) kept!.keys = [before, resume];
        return { seal, first, kept: kept! };
      }
      return stop('proof');
    },
    /** A phone made a passkey with the code of the QR. The door has looked at the passkey itself. */
    async onMade(made: { readonly id: Bytes; readonly key: Bytes }, proof: unknown, code: Bytes): Promise<Pick<Opened, 'seal' | 'first'>> {
      steps.take(2);
      if (back || !same(toBytes(proof, 32), await madeProof(code, transcript, made))) return stop('proof');
      const { seal, first } = await line(undefined, () => {});
      return { seal, first };
    },
  };
}

/** The challenge of a later finger: this line, this terminal (empty: the whole session), this number of the computer, and one purpose. `look` uncovers only, `type` gives the right to type. */
export const laterChallenge = (purpose: 'type' | 'look', transcript: Bytes, terminal: string, number: Bytes): Promise<Bytes> =>
  sha(framed(words(`${LABEL}/${purpose}`), transcript, words(terminal), number));
