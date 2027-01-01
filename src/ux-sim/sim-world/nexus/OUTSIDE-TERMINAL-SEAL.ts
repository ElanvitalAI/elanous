// OUTSIDE-TERMINAL-SEAL — the lock of the outside terminal against whoever carries its bytes. Both ends are the shipped file. Played: the carrier, which can keep,
// change, drop, repeat and swap everything, and the passkey, of which the lock uses only the bytes it signs and the name of the computer it holds.
import assert from 'node:assert/strict';
import { laterChallenge, newSessionId, PLAIN_MOST, plain, readPlain, Seal, SealError, startDoor, startPage, toBytes, toText, type Bytes, type Kept, type Said } from '../../../outside-terminal/seal.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const CELL = 'OUTSIDE-TERMINAL-SEAL', SIGN = { name: 'ECDSA', namedCurve: 'P-256' } as const, web = crypto.subtle;
const look = { wish: 'look' } as const, where = { origin: 'https://terminal.example.test', handle: 'anna' };
const sha = async (bytes: Bytes): Promise<Bytes> => new Uint8Array(await web.digest('SHA-256', bytes));
const fails = (why: string, run: Promise<unknown> | (() => unknown)) => assert.rejects(typeof run === 'function' ? (async () => run())() : run, (error) => error instanceof SealError && error.why === why, `wanted: ${why}`);

/** A computer with its lasting key and the sessions it still remembers. */
async function computerOf() {
  const pair = await web.generateKey(SIGN, false, ['sign', 'verify']), computer = new Uint8Array(await web.exportKey('spki', pair.publicKey)), kept = new Map<string, Kept>();
  const side = { ...where, computer, sign: async (words: Bytes): Promise<Bytes> => new Uint8Array(await web.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, words)), kept: (id: string) => kept.get(id) };
  return { side, kept, owner: await sha(computer) };
}
type Computer = Awaited<ReturnType<typeof computerOf>>;
/** Everything in the open goes as real frames. `on` is the carrier. */
type Carrier = (step: 'hello' | 'commit' | 'key' | 'open', message: Said) => Said;
async function shake(home: Computer, page: ReturnType<typeof startPage>, on: Carrier = (_step, message) => message) {
  const door = startDoor(home.side), over = (step: Parameters<Carrier>[0], message: Said): Said => readPlain(plain(on(step, readPlain(plain(message)))));
  const commit = await door.onHello(over('hello', page.hello())), key = await page.onCommit(over('commit', commit)), open = await door.onKey(over('key', key));
  return { door, ...await page.onOpen(over('open', open)) };
}
/** The person's finger: the door finds the signed bytes equal to its own transcript, or it refuses. */
const finger = (door: ReturnType<typeof startDoor>, signed: Bytes): void => assert.deepEqual(signed, door.transcript, 'the finger belongs to another line');
async function opened(home: Computer) {
  const page = startPage(where, look), { door, transcript } = await shake(home, page); finger(door, transcript);
  const id = newSessionId(), there = await door.onFinger(id), here = await page.onFinger(home.owner.buffer); home.kept.set(id, there.kept);
  await here.seal.opened(there.first); await here.seal.opened(await there.seal.closed({ t: 'time', session: id }));
  return { id, transcript, there, here: here.seal, tab: here.keep(id) };
}
async function back(home: Computer, tab: Kept) {
  const page = startPage(where, { kept: tab }), { door } = await shake(home, page), { message, seal } = await page.back();
  return { there: await door.onBack(readPlain(plain(message))), here: seal };
}
/** Both directions work. */
async function talks(here: Seal, there: Seal, word: string) {
  assert.equal((await there.opened(await here.closed({ t: 'keys', data: word }))).data, word);
  assert.equal((await here.opened(await there.closed({ t: 'output', data: word }))).data, word);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'Whoever carries the bytes of an outside terminal can neither read, change nor repeat them, and a broken line comes back without losing its lock',
  async run() {
    try {
      const home = await computerOf();

      // The honest way. A hundred messages at once stay in order; a letter, a word and a Korean word have the same length on the way, and no word is readable.
      const one = await opened(home), many = Array.from({ length: 100 }, (_, n) => `piece ${n}`);
      assert.deepEqual(await Promise.all((await Promise.all(many.map((data) => one.there.seal.closed({ t: 'output', data })))).map(async (frame) => (await one.here.opened(frame)).data)), many);
      const typed = await Promise.all(['a', 'password-1234', '비밀번호'].map((data) => one.here.closed({ t: 'keys', data })));
      assert.equal(new Set(typed.map((frame) => frame.length)).size, 1); for (const frame of typed) { assert.ok(!new TextDecoder().decode(frame).includes('keys')); await one.there.seal.opened(frame); }
      const seen: string[] = [], quiet = startPage(where, look); await shake(home, quiet, (_step, message) => { seen.push(JSON.stringify(message)); return message; });
      assert.ok(!seen.join().includes(toText(home.side.computer)) && !seen.join().includes(toText(home.owner)), 'a stranger learns whose computer it is');

      // A changed byte, a dropped, a repeated and an overtaken message: the line ends and stays ended.
      for (const [why, spoil] of [['changed', (a: Bytes) => { a[a.length - 1]! ^= 1; return a; }], ['changed', (a: Bytes) => { a[20]! ^= 128; return a; }], ['counter', (a: Bytes) => { a[8]! ^= 1; return a; }], ['frame', (a: Bytes) => a.slice(0, 12)], ['frame', (a: Bytes) => { a[0] = 1; return a; }]] as const) {
        const line = await opened(home); await fails(why, line.here.opened(spoil(await line.there.seal.closed({ t: 'output', data: 'x' })))); await fails('over', line.here.closed({ t: 'list' })); assert.ok(line.here.ended);
      }
      const lost = await opened(home), [, second] = [await lost.there.seal.closed({ t: 'output', data: '1' }), await lost.there.seal.closed({ t: 'output', data: '2' })]; await fails('counter', lost.here.opened(second!));
      const twice = await opened(home), command = await twice.here.closed({ t: 'keys', data: 'rm x\r' }); await twice.there.seal.opened(command); await fails('counter', twice.there.seal.opened(command));
      const mirror = await opened(home), own = [await mirror.here.closed({ t: 'a' }), await mirror.here.closed({ t: 'b' }), await mirror.here.closed({ t: 'c' })]; await fails('changed', mirror.here.opened(own[2]!)); // its own third message, sent back as the third of the computer

      // A whole recorded line, played to the computer again: another number, so the old finger fits nothing and the old messages open nothing.
      const record: Said[] = [], victim = startPage(where, look), recorded = await shake(home, victim, (_step, message) => { record.push(message); return message; }); finger(recorded.door, recorded.transcript);
      const heard = await recorded.door.onFinger('r'), reads = await victim.onFinger(home.owner.buffer); await reads.seal.opened(heard.first); const old = await reads.seal.closed({ t: 'keys', data: 'again\r' });
      const again = startDoor(home.side); await again.onHello(record[0]!); await again.onKey(record[2]!); assert.notDeepEqual(again.transcript, recorded.transcript);
      await fails('changed', (await again.onFinger('r2')).seal.opened(old)); // even if the door had taken the old finger

      // The carrier stands in the middle with keys of its own. The computer gets no finger that fits, and the page speaks to nobody else than the person's computer.
      const thief = await computerOf(), fooled = startPage(where, look), middle = await shake(thief, fooled), real = startDoor(home.side); await real.onHello({ t: 'hello', v: 1 }); await real.onKey({ t: 'key', wish: 'look', key: toText(new Uint8Array(await web.exportKey('raw', (await web.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits'])).publicKey))) });
      assert.throws(() => finger(real, middle.transcript)); const false1 = await middle.door.onFinger('f'), speaks = await fooled.onFinger(home.owner.buffer);
      const hasty = startPage(where, look); await shake(thief, hasty); await fails('too-early', (await hasty.onFinger(home.owner.buffer)).seal.closed({ t: 'list' })); await fails('other-computer', speaks.seal.opened(false1.first)); await fails('over', speaks.seal.closed({ t: 'list' }));
      // It has seen the lasting key of the computer, but cannot sign with it.
      const liar = { ...thief, side: { ...thief.side, computer: home.side.computer } }, tricked = startPage(where, look), trick = await shake(liar, tricked), said = await trick.door.onFinger('l'); await fails('signature', (await tricked.onFinger(home.owner.buffer)).seal.opened(said.first));
      // A true signature of the computer from another line is worth nothing here.
      const borrowed = { ...thief, side: { ...thief.side, computer: home.side.computer, sign: async () => home.side.sign(recorded.transcript) } }, third = startPage(where, look), wrong = await shake(borrowed, third), late = await wrong.door.onFinger('b'); await fails('signature', (await third.onFinger(home.owner.buffer)).seal.opened(late.first));
      await fails('commit', shake(home, startPage(where, look), (step, message) => step === 'open' ? { ...message, number: toText(new Uint8Array(32)) } : message));
      await fails('key', shake(home, startPage(where, look), (step, message) => step === 'key' ? { ...message, key: toText(new Uint8Array(65).fill(4)) } : message));
      const other = startPage({ ...where, handle: 'bert' }, look), elsewhere = await shake(home, other); assert.throws(() => finger(elsewhere.door, elsewhere.transcript), 'the name of the address is part of the line');
      const named = startPage(where, look), renamed = await shake(home, named, (step, message) => step === 'hello' ? { ...message, back: one.id } : step === 'key' ? { ...message, wish: '' } : message); assert.throws(() => finger(renamed.door, renamed.transcript), 'a first opening is not a coming back');
      // Looking stays looking: a wish that was changed on the way fits no finger, and any other word is refused.
      const wished = startPage(where, look), raised = await shake(home, wished, (step, message) => step === 'key' ? { ...message, wish: 'type' } : message); assert.equal(raised.door.wish, 'type'); assert.throws(() => finger(raised.door, raised.transcript), 'looking became typing');
      const typist = await shake(home, startPage(where, { wish: 'type' })); finger(typist.door, typist.transcript); assert.equal(typist.door.wish, 'type');
      for (const wish of ['', 'all', undefined, 1]) await fails('wish', shake(home, startPage(where, look), (step, message) => step === 'key' ? { ...message, wish } : message));
      await fails('wish', shake(home, startPage(where, { kept: one.tab }), (step, message) => step === 'key' ? { ...message, wish: 'type' } : message));
      for (const nobody of [undefined, null, new ArrayBuffer(0), new Uint8Array(31).buffer]) { const page = startPage(where, look); await shake(home, page); await fails('other-computer', page.onFinger(nobody)); }

      // The line breaks, at every place where it can break, and the same open tab comes back each time. Then the old key is gone.
      const { id, tab, there } = await opened(home), first = tab.keys[0]!; let now = await back(home, tab); await now.here.opened(now.there.first); assert.notEqual(tab.keys[0], first); await talks(now.here, now.there.seal, 'one');
      assert.equal(there.kept.keys.length, 1);
      now = await back(home, tab); // the first word of the computer never arrives
      now = await back(home, tab); // once more
      now = await back(home, tab); await now.here.opened(now.there.first); await now.here.closed({ t: 'look' }); // the page heard it, its answer never arrives
      now = await back(home, tab); await now.here.opened(now.there.first); await talks(now.here, now.there.seal, 'still here'); assert.equal(home.kept.get(id)!.keys.length, 1);
      const stale: Kept = { id, keys: [first], owner: home.owner }; await fails('proof', back(home, stale)); await fails('proof', back(home, { id, keys: one.tab.keys, owner: home.owner })); await fails('proof', back(home, { ...tab, id: newSessionId() }));
      await talks(now.here, now.there.seal, 'the wrong proofs ended nothing'); now = await back(home, tab); await now.here.opened(now.there.first); await talks(now.here, now.there.seal, 'and it still comes back');
      // Neither way of coming in takes what belongs to the other.
      const asBack = startPage(where, { kept: tab }), half = await shake(home, asBack); await fails('order', half.door.onFinger('x')); await fails('other-computer', asBack.onFinger(home.owner.buffer));
      const asNew = startPage(where, look), fresh = await shake(home, asNew); await fails('order', asNew.back()); await fails('proof', fresh.door.onBack({ t: 'back', proof: toText(new Uint8Array(32)) })); await fails('order', fresh.door.onFinger('x'));
      for (const key of [...tab.keys, ...home.kept.get(id)!.keys]) await assert.rejects(web.exportKey('raw', key), 'a key can be read out');

      // A new passkey needs the code of the QR, on this line and for this key; the phone sees whose computer it is.
      const code = crypto.getRandomValues(new Uint8Array(32)), made = { id: Uint8Array.of(1, 2), key: Uint8Array.of(3) };
      const make = async (computer: Computer, withCode: Bytes, told = made) => { const page = startPage(where, look), { door } = await shake(computer, page), { proof, seal } = await page.making(made, withCode, home.owner); return { page: seal, ...await door.onMade(told, proof, code) }; };
      const good = await make(home, code); await good.page.opened(good.first); assert.equal((await good.page.opened(await good.seal.closed({ t: 'made' }))).t, 'made');
      await fails('proof', make(home, new Uint8Array(32))); await fails('proof', make(home, code, { id: Uint8Array.of(1), key: Uint8Array.of(2, 3) })); const foreign = await make(thief, code); await fails('other-computer', foreign.page.opened(foreign.first));

      // The second finger is for one purpose, one terminal, one number and one line.
      const number = new Uint8Array(32), later = await Promise.all([laterChallenge('type', one.transcript, 't1', number), laterChallenge('look', one.transcript, 't1', number), laterChallenge('type', one.transcript, 't2', number), laterChallenge('type', recorded.transcript, 't1', number), laterChallenge('type', one.transcript, 't1', new Uint8Array(32).fill(1))]);
      assert.equal(new Set(later.map(toText)).size, 5);

      // What is no message is no message.
      for (const bad of [new Uint8Array(0), Uint8Array.of(1), Uint8Array.of(3, 123, 125), plain({ t: 'x' }).slice(0, -1), new Uint8Array([1, ...new TextEncoder().encode('[1]')]), new Uint8Array([1, 34, 255, 34]), new Uint8Array(PLAIN_MOST + 1).fill(1)]) assert.throws(() => readPlain(bad), SealError);
      for (const bad of ['a+b', 'a=', 'YR', 5, undefined, toText(new Uint8Array(31))]) assert.throws(() => toBytes(bad, 32), SealError);
      const steps = startDoor(home.side); await fails('order', steps.onKey({ t: 'key', key: '' })); await fails('order', startDoor(home.side).onHello({ t: 'hello', v: 2 })); const big = await opened(home); await fails('too-long', big.here.closed({ t: 'keys', data: 'x'.repeat(256 * 1024) }));
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error), CELL); }
  },
}];
