// The door for small devices, through real sockets on this computer and the device's real end of the wire. Whoever sits in between, a second
// device at the same moment, a key that was ended, a switched off door and another network are played for real, not imitated by a flag.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acceptDaemonChannel, createPhoneChannel, generateDaemonKeyPair, type EncryptedChannel } from '../relay/channel.js';
import { createDeviceList, rightsFor } from './device-list.js';
import { pageLine } from '../../scripts/device-door/page-line.js';
import { createPhoneChannel as pageSeal } from './page-seal.js';
import { deviceLine, type KeptKey, type LineNews } from './device-line.js';
import { guestsOff, guestsOn, guestsStatus } from './guest-day.js';
import { createStayAwake, type StayAwakeBackend } from './stay-awake.js';
import { createDeviceDoor, isNeighbour, type DoorSources, type OutsideTicket } from './door.js';
import { createTrial } from '../../scripts/device-door/trial.js';
import { createDoorSwitch, type Network } from './door-switch.js';
import { createElanousSources } from './elanous-sources.js';
import { createWishWait } from './wish-wait.js';
import { INTERNET_AWAY, NO_ANSWER } from '../exec-requests/ask-model.js';
import type { RawAsk, RawWork } from './what-it-sees.js';
import { commitment, digits, fromBase64, readMessage, toBase64, type DeviceKind, type WorkItem } from './wire.js';

const undo: (() => void)[] = [];
afterEach(() => { for (const f of undo.splice(0).reverse()) f(); });
const folder = (): string => { const d = mkdtempSync(join(tmpdir(), 'device-door-')); undo.push(() => rmSync(d, { recursive: true, force: true })); return d; };
async function until<T>(f: () => T | undefined | null | false, what: string): Promise<T> {
  for (let n = 0; n < 300; n++) { const v = f(); if (v) return v; await Bun.sleep(10); }
  throw new Error(`not within 3 s: ${what}`);
}
test('a malformed device list is an error, not an empty list', () => {
  const dir = folder(), path = join(dir, 'devices.json'), devices = createDeviceList(dir);
  for (const broken of ['{}', '{"devices":[{}]}']) {
    writeFileSync(path, broken, { mode: 0o600 });
    expect(() => devices.list()).toThrow('the list of devices cannot be read');
  }
  writeFileSync(path, '{"devices":[]}', { mode: 0o600 });
  expect(devices.list()).toEqual([]);
});

const ASK: RawAsk = { key: 'g:poster/r1', title: '이 문구로 할까요?', reversible: true, can: ['yes', 'no'], as: 'ok@1' };
const WORK: RawWork = { id: 'w1', text: '김하나 님께 보낼 견적 정리해 줘', status: 'running', start: 1000, summary: '', seats: [{ name: 'CFO', title: '견적 모으기', status: 'done' }, { name: 'COO', title: '표 만들기', status: 'running' }] };

async function house(more: { asks?: RawAsk[]; joinMs?: number; now?: () => number } = {}) {
  const dir = folder(), work: RawWork[] = [WORK], asks = more.asks ?? [ASK], started: string[] = [], answered: [string, boolean, string][] = [];
  const sources: DoorSources = { work: async () => work, asks: async () => asks,
    start: async (text) => { started.push(text); const id = `n${started.length}`; work.push({ id, text, status: 'planning', start: 2000 + started.length, summary: '', seats: [] }); return id; },
    answer: async (ask, yes, device) => { answered.push([ask.key, yes, device]); asks.splice(asks.indexOf(ask), 1); return 'done'; } };
  const keys = await generateDaemonKeyPair(), devices = createDeviceList(dir, more.now), door = createDeviceDoor({ keys, devices, sources, root: dir, lookMs: 25, ...(more.joinMs ? { joinMs: more.joinMs } : {}), ...(more.now ? { now: more.now } : {}) });
  const port = door.listen('127.0.0.1', 0); undo.push(() => door.close());
  return { dir, sources, work, asks, started, answered, keys, devices, door, port, address: `127.0.0.1:${port}` };
}
function device(address: string, kind: DeviceKind = 'lg', kept?: KeptKey) {
  const news: LineNews[] = [], line = deviceLine({ address, kind, name: '거실', ...(kept ? { kept } : {}), news: (m) => news.push(m) }); undo.push(line.stop);
  const last = <K extends LineNews['k']>(k: K) => news.filter((m): m is Extract<LineNews, { k: K }> => m.k === k).at(-1);
  return { line, news, last, digits: () => until(() => last('digits'), 'digits').then((m) => m.digits), list: (): readonly WorkItem[] => last('work')?.list ?? [], answer: (id: string) => until(() => news.find((m) => (m.k === 'ok' || m.k === 'no') && m.id === id) as Extract<LineNews, { k: 'ok' | 'no' }> | undefined, 'an answer') };
}
type House = Awaited<ReturnType<typeof house>>;
async function joined(h: House, wish: Parameters<House['door']['accept']>[1] = {}, kind: DeviceKind = 'lg') {
  const d = device(h.address, kind), got = h.door.accept(await d.digits(), wish); if (!got.ok) throw new Error(got.why);
  const kept = (await until(() => d.last('keep'), 'the key')).kept; await until(() => d.last('welcome'), 'welcome');
  return { ...d, id: got.id, kept };
}

test('the internet away: said once to who may look, and once when it is back; a failed wish carries its plain reason', async () => {
  const h = await house(); let away = false; h.sources.away = () => away;
  const d = await joined(h); await until(() => d.last('work'), 'work'); expect(d.last('net')).toBeUndefined();
  away = true; h.work.push({ id: 'n', text: '비밀 약속', status: 'failed', start: 3000, summary: '비밀 약속 때문에', why: '인터넷이 잠깐 끊겼어요.', seats: [] });
  await until(() => d.last('net')?.away === true && d.list().some((w) => w.i === 'n'), 'away'); expect(d.list().find((w) => w.i === 'n')).toMatchObject({ s: 'failed', why: '인터넷이 잠깐 끊겼어요.' }); expect(JSON.stringify(d.list())).not.toContain('비밀');
  away = false; await until(() => d.last('net')?.away === false, 'back'); expect(d.news.filter((m) => m.k === 'net')).toHaveLength(2);
});

describe('joining', () => {
  test('guest day rejects unknown devices without waiting and welcomes a keyed device', async () => {
    const h = await house(), known = await joined(h); known.line.stop();
    guestsOn(h.dir, 'Guests');
    const stranger = device(h.address);
    const refusal = await until(() => stranger.news.find((m): m is Extract<LineNews, { k: 'ok' | 'no' }> => m.k === 'no'), 'guest-day refusal');
    expect(refusal?.text).toBe('지금은 새 기기를 받지 않습니다');
    expect(h.door.waiting()).toEqual([]);
    const back = device(h.address, 'lg', known.kept);
    await until(() => back.last('welcome'), 'keyed welcome');
    expect(back.last('digits')).toBeUndefined();
  });
  test('guest-day approval admits only one concurrent newcomer until the exact expiry', async () => {
    let now = 1_000_000; // not-policy: fake clock origin
    const h = await house({ now: () => now }); guestsOn(h.dir, 'Guests');
    expect(h.door.openGuestAdmission()).toBe(1_120_000);
    const a = device(h.address), b = device(h.address);
    await until(() => [a, b].every(d => d.news.some(m => m.k === 'digits' || m.k === 'no')), 'two simultaneous knocks');
    const winners = [a, b].filter(d => d.news.some(m => m.k === 'digits'));
    const losers = [a, b].filter(d => d.news.some(m => m.k === 'no'));
    expect(winners).toHaveLength(1); expect(losers).toHaveLength(1); expect(h.door.waiting()).toHaveLength(1);
    expect(h.door.openGuestAdmission()).toBeUndefined();
    const code = await winners[0]!.digits(); expect(h.door.accept(code).ok).toBe(true);
    expect(h.door.openGuestAdmission()).toBe(1_120_000);
    now += 120_000; // not-policy: exactly the contract expiry
    const expired = device(h.address); const no = await until(() => expired.news.find((m): m is Extract<LineNews, { k: 'ok' | 'no' }> => m.k === 'no'), 'expired refusal');
    expect(no.text).toBe('지금은 새 기기를 받지 않습니다'); expect(h.door.waiting()).toEqual([]);
    expect(h.door.openGuestAdmission()).toBe(1_240_000);
    const cut = device(h.address); await cut.digits(); cut.line.stop();
    await until(() => h.door.waiting().length === 0, 'cut pairing removed');
    const afterCut = device(h.address); const refused = await until(() => afterCut.news.find((m): m is Extract<LineNews, { k: 'ok' | 'no' }> => m.k === 'no'), 'after cut refusal');
    expect(refused.text).toBe('지금은 새 기기를 받지 않습니다');
  });
  test('a phone joins with personal-device rights and may be granted decision rights', async () => {
    const h = await house(), d = await joined(h, {}, 'phone');
    expect(h.devices.list()).toMatchObject([{ kind: 'phone', may: ['see', 'say'], shared: false, titles: true, answers: true }]);
    expect(h.devices.set(d.id, { may: ['see', 'say', 'decide'] })).toBe(true);
    expect(h.devices.list()[0]?.may).toEqual(['see', 'say', 'decide']);
  });
  test('the digits of the device let it in, and later its own key does', async () => {
    const h = await house(), d = await joined(h, { name: '사무실 스탠바이미' });
    expect(d.last('welcome')).toMatchObject({ name: '사무실 스탠바이미', may: ['see'], titles: false, answers: false });
    d.line.stop(); await until(() => h.door.waiting().length === 0, 'closed');
    const again = device(h.address, 'lg', d.kept); await until(() => again.last('welcome'), 'back');
    expect(again.last('digits')).toBeUndefined();
  });
  test('Elanous keeps no key and no digits, in a file for the owner only', async () => {
    const h = await house(), d = device(h.address), code = await d.digits();
    expect(JSON.stringify(h.door.waiting())).not.toContain(code);
    h.door.accept(code); const { kept } = await until(() => d.last('keep'), 'the key'), file = join(h.dir, 'devices.json'), text = readFileSync(file, 'utf8');
    expect(text).not.toContain(kept.key); expect(text).not.toContain(code);
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o077).toBe(0);
    expect(JSON.stringify(h.devices.list())).not.toContain('hash');
  });
  test('someone in between, who passes everything on, is found out by the digits', async () => {
    const h = await house(), evil = await generateDaemonKeyPair(), seen: string[] = [];
    // Two honest lines, one to each side, and the words of one carried over to the other.
    const relay = Bun.serve<{ up?: WebSocket; toDevice?: EncryptedChannel; toHouse?: EncryptedChannel; turn: Promise<void> }>({ port: 0, hostname: '127.0.0.1',
      fetch: (q, s) => s.upgrade(q, { data: { turn: Promise.resolve() } }) ? undefined : new Response('', { status: 400 }),
      websocket: { message(ws, raw) { ws.data.turn = ws.data.turn.then(async () => {
        const v = ws.data;
        if (!v.toDevice) {
          const m = readMessage(String(raw))!, theirs = fromBase64(m.pk, 32)!, seed = new Uint8Array(32).fill(7), base = Uint8Array.from([9, ...new Array<number>(31).fill(0)]), mine = new Uint8Array(16).fill(5);
          const own = await createPhoneChannel(base, base, seed); if (!own.ok) throw new Error(own.reason);
          const up = v.up = new WebSocket(`ws://${h.address}/device`); up.binaryType = 'arraybuffer'; await new Promise((r) => { up.onopen = r; });
          const opened = new Promise<Record<string, unknown>>((r) => { up.onmessage = (e) => r(readMessage(String(e.data))!); });
          up.send(JSON.stringify({ k: 'open', v: 1, pk: toBase64(own.value.phonePublicKey), commit: commitment(mine, own.value.phonePublicKey) }));
          const answer = await opened, pk = fromBase64(answer.pk, 32)!, high = await createPhoneChannel(pk, pk, seed), low = await acceptDaemonChannel(evil, theirs);
          if (!high.ok || !low.ok) throw new Error('no channel');
          v.toHouse = high.value.channel; v.toDevice = low.value;
          up.onmessage = (e) => { const p = v.toHouse!.open(new Uint8Array(e.data as ArrayBuffer)); if (p.ok) { seen.push(Buffer.from(p.value).toString()); const s = v.toDevice!.seal(p.value); if (s.ok) ws.send(s.value); } };
          ws.send(JSON.stringify({ k: 'open', v: 1, pk: toBase64(evil.publicKey), n: answer.n }));
          return;
        }
        const p = v.toDevice.open(new Uint8Array(raw as Buffer)); if (!p.ok) throw new Error(p.reason);
        const m = readMessage(Buffer.from(p.value).toString())!; if (m.k === 'hello') m.n = toBase64(new Uint8Array(16).fill(5));
        const s = v.toHouse!.seal(Buffer.from(JSON.stringify(m))); if (s.ok) v.up!.send(s.value);
      }); } } });
    undo.push(() => void relay.stop(true));
    const d = device(`127.0.0.1:${relay.port}`), code = await d.digits();
    expect(h.door.waiting()).toHaveLength(1); // the house sees a device waiting, exactly as if all were well
    expect(h.door.accept(code)).toMatchObject({ ok: false, why: 'wrong' });
    expect(d.last('keep')).toBeUndefined(); expect(h.devices.list()).toHaveLength(0); expect(seen.join()).not.toContain('edv_');
  });
  test('the network is back: in again within five seconds by itself, at once when the device is told or looked at', async () => {
    const h = await house(); let dead = false; const cut = new Set<() => void>();
    // Between the device and the house stands a road that can swallow everything, as Wi-Fi does that is gone: calls hang, nobody says no.
    const road = Bun.listen<{ up?: import('bun').Socket; early: Uint8Array[]; lost: boolean }>({ hostname: '127.0.0.1', port: 0, socket: {
      open(s) { s.data = { early: [], lost: dead }; if (dead) return; cut.add(() => { s.data.lost = true; });
        void Bun.connect({ hostname: '127.0.0.1', port: h.port, socket: { open(up) { s.data.up = up; for (const b of s.data.early.splice(0)) up.write(b); }, data(_, b) { if (!s.data.lost) s.write(b); }, close() { if (!s.data.lost) s.end(); } } }); },
      data(s, b) { if (s.data.lost) return; if (s.data.up) s.data.up.write(b); else s.data.early.push(new Uint8Array(b)); }, close(s) { s.data.up?.end(); } } }); undo.push(() => road.stop(true));
    const d = device(`127.0.0.1:${road.port}`); expect(h.door.accept(await d.digits()).ok).toBe(true); await until(() => d.last('welcome'), 'welcome');
    const count = (k: string): number => d.news.filter((m) => m.k === k).length, welcomes = (): number => count('welcome');
    // What was on its way when the road broke may still arrive after the first question and make the line look alive: it is asked again until the device knows.
    const away = async (ms: number): Promise<void> => { const had = count('lost'), till = Date.now() + ms; dead = true; for (const f of cut) f(); cut.clear(); do { globalThis.dispatchEvent(new Event('online')); await Bun.sleep(3_200); } while (count('lost') === had); await Bun.sleep(Math.max(0, till - Date.now())); };
    const back = async (tell: boolean): Promise<number> => { const had = welcomes(), at = Date.now(); dead = false; if (tell) globalThis.dispatchEvent(new Event('online')); while (welcomes() === had && Date.now() - at < 12_000) await Bun.sleep(10); return Date.now() - at; };
    await away(11_000); expect(d.last('lost')).toBeDefined(); expect(await back(false)).toBeLessThan(5_000);
    await away(4_000); expect(await back(true)).toBeLessThan(1_000);
  }, 40_000);
  test('a device that knows Elanous talks to nobody else', async () => {
    const h = await house(), d = await joined(h); d.line.stop();
    const other = await house(), lost = device(other.address, 'lg', d.kept);
    await until(() => lost.last('lost'), 'it hangs up'); expect(lost.last('welcome')).toBeUndefined();
  });
  test('two devices open at the same moment: each comes in by its own digits', async () => {
    const h = await house(), a = device(h.address, 'lg'), b = device(h.address, 'ipad'), [one, two] = await Promise.all([a.digits(), b.digits()]);
    expect(one).not.toBe(two); expect(h.door.waiting()).toHaveLength(2);
    expect(h.door.accept(two, { name: '아이패드' }).ok).toBe(true); await until(() => b.last('keep'), 'the second');
    expect(a.last('keep')).toBeUndefined(); expect(h.devices.list().map((x) => x.kind)).toEqual(['ipad']);
    expect(h.door.accept(two).ok).toBe(false); // the digits are used up
    expect(h.door.accept(one).ok).toBe(true); await until(() => a.last('keep'), 'the first');
  });
  test('each waiting screen receives its own reference without changing its digits', async () => {
    const h = await house(), a = device(h.address, 'lg'), b = device(h.address, 'lg'), c = device(h.address, 'lg');
    const messages = await Promise.all([a, b, c].map((d) => until(() => d.last('digits'), 'digits and reference')));
    expect(new Set(messages.map((m) => m.ref)).size).toBe(3);
    expect(messages.every((m) => /^[0-9a-f]{8}$/.test(m.ref ?? ''))).toBe(true);
    expect(h.door.waiting().map((w) => w.ref).sort()).toEqual(messages.map((m) => m.ref!).sort());
    expect(h.door.accept(messages[1]!.digits, {}, messages[1]!.ref).ok).toBe(true);
    await until(() => b.last('welcome'), 'second welcomed');
    expect(a.last('welcome')).toBeUndefined(); expect(c.last('welcome')).toBeUndefined();
  });
  test('five wrong tries end the waiting, and time does too', async () => {
    const h = await house(), d = device(h.address), code = await d.digits(), wrong = String((Number(code) + 1) % 1_000_000).padStart(6, '0');
    for (let n = 0; n < 4; n++) expect(h.door.accept(wrong)).toMatchObject({ why: 'wrong' });
    expect(h.door.accept(wrong)).toMatchObject({ why: 'over' }); await until(() => d.last('ended'), 'told'); expect(h.door.accept(code).ok).toBe(false);
    const late = await house({ joinMs: 60 }), e = device(late.address), old = await e.digits(); await until(() => e.last('ended'), 'over'); expect(late.door.accept(old).ok).toBe(false);
  });
  test('five wrong tries for one device stop that one; the others go on waiting and come in', async () => {
    const h = await house(), tv = device(h.address, 'lg'), watch = device(h.address, 'watch'), [one, two] = await Promise.all([tv.digits(), watch.digits()]);
    const ref = (kind: DeviceKind): string => h.door.waiting().find((w) => w.kind === kind)!.ref, at = ref('lg'), wrist = ref('watch'), wrong = ['000001', '000002', '000003'].find((n) => n !== one && n !== two)!;
    // The digits of the neighbour are a slip in the list: nobody joins, nobody is counted.
    for (let n = 0; n < 6; n++) expect(h.door.accept(two, {}, at)).toMatchObject({ ok: false, why: 'other' });
    for (let n = 0; n < 4; n++) expect(h.door.accept(wrong, {}, at)).toMatchObject({ why: 'wrong' });
    expect(h.door.accept(wrong, {}, at)).toMatchObject({ why: 'over' }); await until(() => tv.last('ended'), 'the television is told');
    expect(h.door.accept(one, {}, at)).toMatchObject({ ok: false, why: 'over' }); expect(h.devices.list()).toHaveLength(0);
    expect(watch.last('ended')).toBeUndefined(); expect(h.door.accept(two, {}, wrist).ok).toBe(true); await until(() => watch.last('welcome'), 'the watch is in');
    const next = device(h.address, 'lg'), fresh = await next.digits(); expect(fresh).not.toBe(one); expect(h.door.accept(fresh, {}, ref('lg')).ok).toBe(true); // the television starts again with new digits
  });
  test('unnamed, with several waiting: five wrong tries still stop them all', async () => {
    const h = await house(), a = device(h.address, 'lg'), b = device(h.address, 'watch'), had = await Promise.all([a.digits(), b.digits()]), wrong = ['000001', '000002', '000003'].find((n) => !had.includes(n))!;
    for (let n = 0; n < 5; n++) h.door.accept(wrong); await until(() => a.last('ended') && b.last('ended'), 'both told'); expect(h.devices.list()).toHaveLength(0);
  });
  test('a hello that does not fit its promise, or no wire at all, is hung up on', async () => {
    const h = await house(), closed = async (first: string, then?: (ws: WebSocket) => void) => { const ws = new WebSocket(`ws://${h.address}/device`); let over = false; ws.onclose = () => { over = true; }; ws.onopen = () => ws.send(first); if (then) ws.onmessage = () => then(ws); await until(() => over, 'hung up'); };
    await closed('hello'); await closed(JSON.stringify({ k: 'open', v: 1, pk: 'AAAA' }));
    await closed(JSON.stringify({ k: 'open', v: 1, pk: toBase64(h.keys.publicKey), commit: 'x' }), (ws) => ws.send(new Uint8Array(40)));
    expect((await fetch(`http://${h.address}/v1/sessions`)).status).toBe(404); expect((await fetch(`http://${h.address}/device`)).status).toBe(404); expect(h.door.waiting()).toHaveLength(0);
  });
  test('only neighbours are heard', () => {
    for (const a of ['192.168.0.7', '10.1.2.3', '172.20.0.2', '::ffff:192.168.0.7', '127.0.0.1', '::1', 'fe80::1', 'fd12::1']) expect(isNeighbour(a)).toBe(true);
    for (const a of ['8.8.8.8', '172.32.0.1', '192.169.0.1', '2001:db8::1', '', '100.64.0.1']) expect(isNeighbour(a)).toBe(false);
  });
});

describe('see', () => {
  test('a shared screen shows that there is work, not what it is about', async () => {
    const h = await house(), d = await joined(h), list = await until(() => d.list().length > 0 && d.list(), 'the work'), text = JSON.stringify(list);
    expect(list.filter((x) => !x.parent && x.s === 'run')).toHaveLength(1); expect(list.filter((x) => x.parent === 'w1').map((x) => x.s)).toEqual(['done', 'run']);
    for (const word of ['김하나', '견적', '문구']) expect(text).not.toContain(word);
    expect(list.find((x) => x.s === 'ask')).toMatchObject({ locked: true });
  });
  test('titles come when the person allows them, the result only with its own yes, and a change is seen at once', async () => {
    const h = await house(), d = await joined(h, { titles: true }); await until(() => JSON.stringify(d.list()).includes('견적'), 'titles');
    h.work[0] = { ...WORK, status: 'done', summary: '합계 12만 원', seats: [{ name: 'CFO', title: '견적 모으기', status: 'done', made: '세 곳 12만 원' }] }; await until(() => d.list().some((x) => x.i === 'w1' && x.s === 'done'), 'done'); expect(JSON.stringify(d.list())).not.toContain('12만');
    h.devices.set(d.id, { answers: true }); await until(() => JSON.stringify(d.list()).includes('12만'), 'the result');
    h.devices.set(d.id, { titles: false }); await until(() => !JSON.stringify(d.list()).includes('견적') && !JSON.stringify(d.list()).includes('12만'), 'hidden again');
  });
  test('a key inside a title never reaches the screen', async () => {
    const h = await house(); h.work[0] = { ...WORK, text: 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJ 로 고쳐 줘' };
    const d = await joined(h, { titles: true }); await until(() => d.list().some((x) => x.i === 'w1'), 'the work'); expect(JSON.stringify(d.list())).not.toContain('abcdefghijklmnop');
  });
});

describe('say', () => {
  test('one sentence starts one work, also when it is sent twice and after coming back', async () => {
    const h = await house(), d = await joined(h, { may: ['see', 'say'] }); d.line.say('가게 문구 하나 지어 줘', 's-1'); expect(await d.answer('s-1')).toMatchObject({ k: 'ok', i: 'n1' });
    d.line.say('가게 문구 하나 지어 줘', 's-1'); d.line.stop(); const back = device(h.address, 'lg', d.kept); await until(() => back.last('welcome'), 'back'); back.line.say('가게 문구 하나 지어 줘', 's-1');
    expect(await back.answer('s-1')).toMatchObject({ k: 'ok', i: 'n1' }); expect(h.started).toEqual(['가게 문구 하나 지어 줘']);
    // Said here, so it may be read here, though this screen shows no titles.
    await until(() => back.list().find((x) => x.i === 'n1')?.say === '가게 문구 하나 지어 줘', 'its own words'); expect(JSON.stringify(back.list())).not.toContain('김하나');
  });
  test('a line cut while the work is still being started: said again under the same number, it stays one work', async () => {
    const h = await house(), d = await joined(h, { may: ['see', 'say'] }), start = h.sources.start; let go = (): void => {}; const held = new Promise<void>((r) => { go = r; });
    h.sources.start = async (text, from) => { const run = await start(text, from); await held; return run; };
    d.line.say('초대장 문구 지어 줘', 's-2'); await until(() => h.started.length === 1, 'the start'); d.line.stop();
    const back = device(h.address, 'lg', d.kept); await until(() => back.last('welcome'), 'back'); back.line.say('초대장 문구 지어 줘', 's-2'); await Bun.sleep(100); go();
    expect(await back.answer('s-2')).toMatchObject({ k: 'ok', i: 'n1' }); expect(h.started).toHaveLength(1);
  });
  test('without the right, for a chosen bot, too often: refused in words, nothing starts', async () => {
    const h = await house(), look = await joined(h); expect(await look.answer(look.line.say('문 열어 줘'))).toMatchObject({ k: 'no', why: 'right' });
    const d = await joined(h, { may: ['see', 'say'] }); d.line.send({ k: 'say', id: 'b', text: '안녕', to: 'bot:7' }); expect(await d.answer('b')).toMatchObject({ k: 'no', why: 'to' }); expect(h.started).toHaveLength(0);
    for (let n = 0; n < 10; n++) await d.answer(d.line.say(`하나 ${n}`)); expect(await d.answer(d.line.say('열하나'))).toMatchObject({ k: 'no', why: 'many' }); expect(h.started).toHaveLength(10);
  });
});

describe('decide', () => {
  const all = { may: ['see', 'say', 'decide'] as const, titles: true };
  test('yes to a reversible question, once', async () => {
    const h = await house(), d = await joined(h, all), q = await until(() => d.list().find((x) => x.s === 'ask'), 'the question'); expect(q.can).toEqual(['yes', 'no']);
    expect(await d.answer(d.line.rule(q.i, q.stamp!, true))).toMatchObject({ k: 'ok' }); expect(h.answered).toEqual([[ASK.key, true, d.id]]); expect(await d.answer(d.line.rule(q.i, q.stamp!, true))).toMatchObject({ k: 'no', why: 'gone' }); expect(h.answered).toHaveLength(1);
  });
  test('what cannot be taken back is decided in the app, whatever the device sends', async () => {
    const h = await house({ asks: [{ ...ASK, reversible: false }] }), d = await joined(h, all), q = await until(() => d.list().find((x) => x.s === 'ask'), 'the question'); expect(q).toMatchObject({ locked: true }); expect(q.can).toBeUndefined();
    expect(await d.answer(d.line.rule(q.i, q.stamp!, true))).toMatchObject({ k: 'no', why: 'locked', text: '엘라누스 앱에서 확인하세요' }); expect(h.answered).toHaveLength(0);
  });
  test('a question that changed under the finger, or one whose title is hidden, is not answered', async () => {
    const h = await house(), d = await joined(h, all), q = await until(() => d.list().find((x) => x.s === 'ask'), 'the question'); h.asks[0] = { ...ASK, title: '이 문구로 백 장 인쇄할까요?' };
    expect(await d.answer(d.line.rule(q.i, q.stamp!, true))).toMatchObject({ k: 'no', why: 'changed' }); h.asks[0] = ASK; h.devices.set(d.id, { titles: false }); expect(await d.answer(d.line.rule(q.i, q.stamp!, true))).toMatchObject({ k: 'no', why: 'locked' });
    h.devices.set(d.id, { titles: true, may: ['see', 'say'] }); expect(await d.answer(d.line.rule(q.i, q.stamp!, true))).toMatchObject({ k: 'no', why: 'right' }); expect(h.answered).toHaveLength(0);
  });
});

test('what is asked about is read before the yes: hidden text locks the question, another text ends an old yes', async () => {
  const h = await house({ asks: [{ ...ASK, draft: '오늘 문을 엽니다' }] }), d = await joined(h, { may: ['see', 'decide'], titles: true }), q = await until(() => d.list().find((x) => x.s === 'ask'), 'the question');
  expect(q).toMatchObject({ locked: true }); expect(JSON.stringify(d.list())).not.toContain('문을 엽니다'); expect(await d.answer(d.line.rule(q.i, q.stamp!, true))).toMatchObject({ k: 'no', why: 'locked' });
  h.devices.set(d.id, { answers: true }); await until(() => d.list().some((x) => x.why === '오늘 문을 엽니다' && x.can), 'the text');
  h.asks[0] = { ...ASK, draft: '내일 문을 엽니다' }; expect(await d.answer(d.line.rule(q.i, q.stamp!, true))).toMatchObject({ k: 'no', why: 'changed' }); expect(h.answered).toHaveLength(0);
});
test('the moment of the end is told when the door saw it, and never made up', async () => {
  const h = await house(), old = { ...WORK, id: 'w0', status: 'done' as const, seats: [] }; h.work.push(old); const d = await joined(h); await until(() => d.list().length > 1, 'the work');
  h.work[0] = { ...WORK, status: 'done' }; const done = await until(() => d.list().find((x) => x.i === 'w1' && x.s === 'done'), 'done');
  expect(Math.abs(Date.now() - done.at!)).toBeLessThan(3_000); expect(d.list().find((x) => x.i === 'w0')!.at).toBeUndefined();
});

describe('through the relay', () => {
  /** Only what the relay does with a line: admit a named ticket, pass bytes. The real relay has its own scenes (relay/device-tickets.test.ts). */
  async function road(h: House) {
    let named: readonly OutsideTicket[] = []; const out = h.door.outside((t) => { named = t; }), used = new Set<string>(), open = new Set<{ close(code: number): void }>();
    const relay = Bun.serve<{ end?: ReturnType<typeof out.line>; ticket: string }>({ port: 0, hostname: '127.0.0.1',
      fetch: (q, s) => s.upgrade(q, { data: { ticket: q.headers.get('sec-websocket-protocol')!.split(',')[1]!.trim() } }) ? undefined : new Response('', { status: 400 }),
      websocket: { open(ws) { const t = named.find((x) => x.ticket === ws.data.ticket); if (!t || used.has(t.ticket)) return ws.close(4401); if (t.once) used.add(t.ticket); open.add(ws); ws.send('{"type":"connected","clientId":1}'); ws.data.end = out.line({ send: (b) => { ws.send(b); }, close: () => { ws.close(1000); } }); },
        message(ws, raw) { ws.data.end?.take(new Uint8Array(raw as Buffer)); }, close(ws) { open.delete(ws); ws.data.end?.gone(); } } });
    undo.push(() => { void relay.stop(true); });
    const glasses = (ticket?: string, kept?: KeptKey) => { const news: LineNews[] = [], line = deviceLine({ address: '', kind: 'glasses', name: '안경', outside: { relay: `ws://127.0.0.1:${relay.port}`, computer: 'a'.repeat(64), ...(ticket ? { ticket } : {}) }, ...(kept ? { kept } : {}), news: (m) => news.push(m) }); undo.push(line.stop);
      return { news, line, last: <K extends LineNews['k']>(k: K) => news.filter((m): m is Extract<LineNews, { k: K }> => m.k === k).at(-1) }; };
    return { out, glasses, named: () => named, cut: () => { for (const ws of open) ws.close(1012); } };
  }
  test('joins by its six digits, is cut, comes back by itself with its key, and is worth nothing once ended', async () => {
    const h = await house(), r = await road(h), t = r.out.invite(), g = r.glasses(t.ticket), { digits: code } = await until(() => g.last('digits'), 'digits'), got = h.door.accept(code, { may: ['see', 'decide'] }); if (!got.ok) throw new Error(got.why);
    const { kept } = await until(() => g.last('keep'), 'the key'); await until(() => g.last('work'), 'the work'); expect(JSON.stringify(h.devices.list())).toContain('"outside":true');
    const before = g.news.length; r.cut(); await until(() => g.news.slice(before).some((m) => m.k === 'welcome'), 'back by itself');
    g.line.stop(); const back = r.glasses(undefined, kept), q = await until(() => back.last('work')?.list.find((x) => x.s === 'ask'), 'the question'); back.line.rule(q.i, q.stamp!, true); await until(() => back.last('ok'), 'yes'); expect(h.answered).toEqual([[ASK.key, true, got.id]]);
    h.door.end(got.id); await until(() => back.last('ended'), 'told'); expect(r.named().some((x) => !x.once)).toBe(false);
  });
  test('the ticket alone opens nothing: wrong digits stay outside, and closing takes every ticket and line', async () => {
    const h = await house(), r = await road(h), g = r.glasses(r.out.invite().ticket), { digits: code } = await until(() => g.last('digits'), 'digits');
    expect(h.door.accept(code === '000000' ? '000001' : '000000').ok).toBe(false); expect(g.last('work')).toBeUndefined();
    h.door.close(); expect(r.named()).toEqual([]); await until(() => g.last('lost'), 'closed'); expect(h.devices.list()).toHaveLength(0);
  });
  test('a device of the local network gets no ticket for the outside', async () => { const h = await house(), r = await road(h); await joined(h); expect(r.named()).toEqual([]); });
});

describe('ending', () => {
  test('ended in the app: the open line closes at once and the key is worth nothing', async () => {
    const h = await house(), d = await joined(h); expect(h.door.end(d.id)).toBe(true); await until(() => d.last('ended'), 'told');
    const again = device(h.address, 'lg', d.kept); await until(() => again.last('ended'), 'refused'); expect(again.last('welcome')).toBeUndefined(); expect(h.devices.list()).toHaveLength(0);
  });
  test('three months without a word, and it joins again', async () => {
    let t = Date.now(); const h = await house({ now: () => t }), d = await joined(h); d.line.stop(); t += 91 * 86_400_000; expect(h.devices.list()).toHaveLength(0);
    const again = device(h.address, 'lg', d.kept); await until(() => again.last('ended'), 'refused');
  });
  test('a key that works from outside is forgotten after a week without a word, one of the home network is not', async () => {
    let t = Date.now(); const dir = folder(), list = createDeviceList(dir, () => t), far = list.add('안경', 'glasses', rightsFor('glasses'), true)!, near = list.add('시계', 'watch', rightsFor('watch'))!;
    expect(list.get(far.id)!.may).toEqual(['see', 'say']); t += 6 * 86_400_000; list.seen(far.id); t += 6 * 86_400_000; expect(list.byKey(far.id, far.key)).not.toBeNull(); t += 2 * 86_400_000;
    expect(list.byKey(far.id, far.key)).toBeNull(); expect(list.comeBack()).toEqual([]); expect(list.byKey(near.id, near.key)).not.toBeNull();
  });
  test('switching off closes the port and every line at once', async () => {
    const h = await house(), a = await joined(h), b = device(h.address, 'ipad'); await b.digits(); h.door.close();
    await until(() => a.last('lost') && b.last('lost'), 'both lines'); expect(await fetch(`http://${h.address}/device`).then(() => 'open', () => 'shut')).toBe('shut');
  });
});

describe('the switch', () => {
  const play = (offered = true) => {
    let here: Network | null = { id: 'home', address: '192.168.0.5' }; const did: string[] = []; let open = false;
    const s = createDoorSwitch({ dir: folder(), network: () => here, offered: () => offered, door: { listen: (a) => { open = true; did.push(`open ${a}`); return 1; }, close: () => { open = false; did.push('shut'); }, isOpen: () => open } });
    return { s, did, go: (n: Network | null) => { here = n; return s.follow(); } };
  };
  test('off until pressed, off again when pressed again', async () => {
    const p = play(); expect(await p.s.follow()).toEqual({ state: 'off' }); expect(p.did).toEqual([]); expect(await p.s.on()).toEqual({ state: 'on', address: '192.168.0.5' }); expect(await p.s.off()).toEqual({ state: 'off' }); expect(p.did).toEqual(['open 192.168.0.5', 'shut']);
  });
  test('on another network it is shut until the person says yes there; back home it opens by itself', async () => {
    const p = play(); await p.s.on(); expect(await p.go({ id: 'cafe', address: '192.168.0.5' })).toEqual({ state: 'other-network' }); expect(p.did.at(-1)).toBe('shut'); expect(await p.go({ id: 'home', address: '192.168.0.9' })).toEqual({ state: 'on', address: '192.168.0.9' });
    expect(await p.go(null)).toEqual({ state: 'no-network' }); expect(p.did.at(-1)).toBe('shut'); await p.go({ id: 'cafe', address: '10.0.0.2' }); expect(await p.s.on()).toEqual({ state: 'on', address: '10.0.0.2' });
  });
  test('a headquarters or a company server is not offered it, also not by an old file', async () => { const p = play(false); expect(await p.s.on()).toEqual({ state: 'not-offered' }); expect(await p.s.follow()).toEqual({ state: 'not-offered' }); expect(p.did).toEqual([]); });
});

test('the whole chain on a real Elanous of its own: said on the device, worked on, one question answered there, the other only in the app', async () => {
  const t = await createTrial(folder(), 25), port = t.door.listen('127.0.0.1', 0); undo.push(() => t.door.close());
  const card = t.ledger.raise({ title: '로고는 파란색으로 할까요?', category: 'scope', scqa: { s: '두 가지가 있다', c: '하나만 쓴다' }, options: [{ key: 'a', label: '파란색', consequence: '파란색' }, { key: 'b', label: '초록색', consequence: '초록색' }], recommendation: { option: 'a', why: '잘 보인다' }, raisedBy: { agent: 'CMO' }, crossCheckSkipped: '시험' });
  const d = device(`127.0.0.1:${port}`, 'ipad'); expect(t.door.accept(await d.digits(), { may: ['see', 'say', 'decide'] }).ok).toBe(true); await until(() => d.last('welcome'), 'welcome');
  const said = await d.answer(d.line.say('초대장 문구 써 줘')); expect(said.k).toBe('ok'); expect(t.runner.get(said.i!)).toMatchObject({ text: '초대장 문구 써 줘', from: 'device' });
  const asks = await until(() => { const q = d.list().filter((x) => x.s === 'ask'); return q.length === 3 && q; }, 'three questions'), of = (word: string) => asks.find((x) => x.ask!.includes(word))!;
  expect(of('초안')).toMatchObject({ name: '초안 쓰기', can: ['yes', 'no'], parent: said.i, why: '함께해 주셔서 고맙습니다' }); expect(of('보낼까요')).toMatchObject({ locked: true, parent: said.i }); expect(of('파란색')).toMatchObject({ can: ['yes'], why: '추천: 파란색' });
  expect(await d.answer(d.line.rule(of('초안').i, of('초안').stamp!, true))).toMatchObject({ k: 'ok' });
  await until(() => d.list().some((x) => x.i === `${said.i}/0` && x.s === 'done' && x.result?.text === '함께해 주셔서 고맙습니다'), 'the worker goes on and ends');
  expect(await d.answer(d.line.rule(of('보낼까요').i, of('보낼까요').stamp!, true))).toMatchObject({ k: 'no', why: 'locked' }); expect(t.runner.get(said.i!)!.approvals).toHaveLength(1);
  expect(await d.answer(d.line.rule(of('파란색').i, of('파란색').stamp!, true))).toMatchObject({ k: 'ok' }); expect(t.ledger.show(card.id)).toMatchObject({ status: 'decided', choice: 'a' });
});

test('a failed approval read is not mistaken for an empty question list', async () => {
  const dir = folder(), t = await createTrial(dir, 25);
  const sources = createElanousSources({ runner: t.runner, ledger: t.ledger, root: dir, configDir: dir, approvals: async () => new Response('unavailable', { status: 503 }) });
  await expect(sources.asks()).rejects.toThrow('graph approvals unavailable: 503');
});

test('a question is on the device at once, also while the list of all runs still rests, and says which worker asks', async () => {
  const dir = folder(), t = await createTrial(dir, 25); undo.push(() => t.door.close());
  const sources = createElanousSources({ runner: t.runner, ledger: t.ledger, root: dir, configDir: dir, approvals: async () => Response.json({ items: [] }) }), said = await sources.start('초대장 문구 써 줘', 'd1');
  await until(() => t.runner.get(said)?.approvals.length === 2, 'both wait'); const asks = await sources.asks(), draft = asks.find((x) => x.title.includes('초안'))!;
  expect(asks).toHaveLength(2); expect(draft).toMatchObject({ work: said, name: '초안 쓰기', draft: '함께해 주셔서 고맙습니다', reversible: true }); expect(asks.find((x) => x.title.includes('보낼까요'))).toMatchObject({ name: '보내기', reversible: false });
  expect(await sources.answer(draft, true, 'd1')).toBe('done'); expect((await sources.asks()).map((x) => x.name)).toEqual(['보내기']);
});

test('a question reaches the device within a second of being written, without the clock of the door, once for each device and without words where none are allowed', async () => {
  const dir = folder(), t = await createTrial(dir, 3_600_000); undo.push(() => t.door.close()); // the clock never helps here
  const address = `127.0.0.1:${t.door.listen('127.0.0.1', 0)}`, seen = (kind: 'glasses' | 'appletv') => { const got: { at: number; list: readonly { i: string; s: string; name: string; ask?: string; parent?: string }[] }[] = [], news: LineNews[] = []; const line = deviceLine({ address, kind, name: kind, news: (m) => { news.push(m); if (m.k === 'work') got.push({ at: Date.now(), list: m.list }); } }); undo.push(line.stop); return { line, got, news }; };
  const mine = seen('glasses'), wall = seen('appletv');
  for (const d of [mine, wall]) { const m = await until(() => d.news.find((x) => x.k === 'digits'), 'digits'); expect(m.k === 'digits' && t.door.accept(m.digits, d === mine ? { may: ['see', 'say', 'decide'], titles: true, answers: true } : { may: ['see'] }).ok).toBe(true); await until(() => d.news.some((x) => x.k === 'work'), 'the first list'); }
  const id = t.runner.submit('초대장 문구 써 줘').id, asked = await until(() => { const w = t.runner.store.get(id)!; return w.approvals.length === 2 ? w : undefined; }, 'both ask');
  const written = Math.max(...asked.approvals.map((a) => Date.parse((JSON.parse(readFileSync(join(dir, 'graph-runs', a.graphId, `${a.runId}.json`), 'utf8')) as { pending: { since: string } }).pending.since)));
  for (const d of [mine, wall]) { const first = await until(() => d.got.find((g) => g.list.filter((x) => x.s === 'ask').length === 2), 'both questions'); expect(first.at - written).toBeLessThan(1_000); console.log(`written to seen: ${first.at - written} ms`); }
  const asks = mine.got.at(-1)!.list.filter((x) => x.s === 'ask'); expect(asks.map((x) => x.name).sort()).toEqual(['보내기', '초안 쓰기']); expect(asks.every((x) => x.ask?.endsWith('?') && x.parent === id)).toBe(true);
  expect(JSON.stringify(wall.got)).not.toMatch(/초안|보내|초대장/u);
  await Bun.sleep(300); const n = mine.got.length; await Bun.sleep(300); expect(mine.got.length).toBe(n); // looking writes, and what it writes is no news
});

test('the page of a TV or of glasses seals the same bytes, joins the real door, and carries nothing of the server', async () => {
  const x = JSON.parse(readFileSync(join(import.meta.dir, 'wire-example.json'), 'utf8')) as Record<string, string>, b = (k: string, n: number) => fromBase64(x[k], n)!;
  const page = await pageSeal(b('elanousPk', 32), b('elanousPk', 32), b('deviceSeed', 32)), real = await acceptDaemonChannel({ publicKey: b('elanousPk', 32), secretKey: b('elanousSk', 32) }, b('devicePk', 32)); if (!page.ok || !real.ok) throw new Error('no channel');
  expect(toBase64(page.value.phonePublicKey)).toBe(x.devicePk!); const up = page.value.channel.seal(Buffer.from(x.firstUp!)); expect(up.ok && toBase64(up.value)).toBe(x.firstUpSealed!);
  const down = fromBase64(x.firstDownSealed!, Buffer.from(x.firstDownSealed!, 'base64').length)!, bent = down.slice(); bent[20]! ^= 1; expect(page.value.channel.open(bent).ok).toBe(false);
  const read = page.value.channel.open(down); expect(read.ok && Buffer.from(read.value).toString()).toBe(x.firstDown!); expect(page.value.channel.open(down).ok).toBe(false);
  expect((await pageSeal(new Uint8Array(32), new Uint8Array(32), b('deviceSeed', 32))).ok).toBe(false);
  const text = await pageLine(), { deviceLine: fromPage } = new Function(`${text};return ELANOUS_LINE`)() as { deviceLine: typeof deviceLine }; expect(text.length).toBeLessThan(80_000);
  const h = await house(), news: LineNews[] = [], line = fromPage({ address: h.address, kind: 'samsung', name: '모니터', news: (m) => news.push(m) }); undo.push(line.stop);
  const told = await until(() => news.find((m) => m.k === 'digits'), 'digits'); expect(told.k === 'digits' && h.door.accept(told.digits).ok).toBe(true); await until(() => news.some((m) => m.k === 'work'), 'the work');
});

test('the example that the Swift end is checked against is true', async () => {
  const x = JSON.parse(readFileSync(join(import.meta.dir, 'wire-example.json'), 'utf8')) as Record<string, string>, b = (k: string, n: number) => fromBase64(x[k], n)!;
  const phone = await createPhoneChannel(b('elanousPk', 32), b('elanousPk', 32), b('deviceSeed', 32)), house = await acceptDaemonChannel({ publicKey: b('elanousPk', 32), secretKey: b('elanousSk', 32) }, b('devicePk', 32)); if (!phone.ok || !house.ok) throw new Error('no channel');
  expect(toBase64(phone.value.phonePublicKey)).toBe(x.devicePk!); expect(commitment(b('nd', 16), b('devicePk', 32))).toBe(x.commit!); expect(digits(b('nd', 16), b('ns', 16), b('devicePk', 32), b('elanousPk', 32))).toBe(x.digits!);
  const up = phone.value.channel.seal(Buffer.from(x.firstUp!)), down = house.value.seal(Buffer.from(x.firstDown!)); if (!up.ok || !down.ok) throw new Error('no seal');
  expect(toBase64(up.value)).toBe(x.firstUpSealed!); expect(toBase64(down.value)).toBe(x.firstDownSealed!);
});

test('stay-awake holds at most one inhibitor on macOS/Windows, ignores failed acquire, and guestsStatus reports it', () => {
  const holders: { id: number; platform: 'darwin' | 'win32'; pid: number; onLost: () => void }[] = [];
  let next = 0, failAcquire = false;
  const backend: StayAwakeBackend = {
    acquire(platform, pid, onLost) {
      if (failAcquire) return null;
      const entry = { id: ++next, platform, pid, onLost };
      holders.push(entry);
      return () => { const idx = holders.indexOf(entry); if (idx >= 0) holders.splice(idx, 1); };
    },
  };
  const mac = createStayAwake({ platform: 'darwin', pid: 4242, backend });
  mac.sync(true); mac.sync(true);
  expect(holders).toHaveLength(1); expect(mac.isHolding()).toBe(true);
  mac.sync(false); mac.sync(false);
  expect(holders).toHaveLength(0); expect(mac.isHolding()).toBe(false);
  failAcquire = true; mac.sync(true);
  expect(mac.isHolding()).toBe(false); expect(holders).toHaveLength(0);
  failAcquire = false; mac.sync(true); expect(holders).toHaveLength(1);
  holders[0]!.onLost();
  expect(mac.isHolding()).toBe(false);

  const linux = createStayAwake({ platform: 'linux', pid: 4242, backend });
  linux.sync(true); expect(linux.isHolding()).toBe(false);

  const dir = folder();
  expect(guestsStatus(dir)).toBe('Guests are not here.');
  guestsOn(dir, 'Open house');
  expect(guestsStatus(dir, { onBattery: () => false })).toContain('잠들지 않게 하고 있습니다');
  expect(guestsStatus(dir, { onBattery: () => false })).not.toContain('the lid and the battery still decide');
  expect(guestsStatus(dir, { onBattery: () => true })).toContain('the lid and the battery still decide');
  guestsOff(dir);
  expect(guestsStatus(dir)).toBe('Guests are not here.');
});

describe('waiting wishes when the internet is away', () => {
  test('an empty room reports presence while retrying a waiting wish once', async () => {
    const dir = folder();
    createWishWait(dir).record({ id: 'old', device: 'tablet', sayId: 'say', text: 'tea', createdAt: 1 });
    const work: RawWork[] = [{ id: 'old', text: 'tea', status: 'failed', why: INTERNET_AWAY, start: 1, summary: '', seats: [] }];
    const presence: string[][] = [], starts: string[] = [];
    const sources: DoorSources = {
      work: async () => work,
      asks: async () => [],
      isAway: async () => false,
      presence: (_now, devices) => { presence.push(devices.map((d) => d.id)); },
      start: async (text) => { starts.push(text); return 'new'; },
      answer: async () => 'done',
    };
    const door = createDeviceDoor({ keys: await generateDaemonKeyPair(), devices: createDeviceList(dir), sources, root: dir, now: () => 2 });
    await door.look();
    await door.look();
    expect(presence).toEqual([[], []]);
    expect(starts).toEqual(['tea']);
    door.close();
  });
  test('C1/C2/C3/C4: retries once when internet returns, skips other failures, times out at 10m, and survives restart', async () => {
    const dir = folder();
    let t = Date.parse('2026-12-30T10:00:00.000Z');
    let away = true;
    const work: RawWork[] = [];
    const starts: string[] = [];
    const makeSources = (): DoorSources => ({
      work: async (all) => all ? work : work.slice(-12),
      asks: async () => [],
      away: () => away,
      isAway: async () => away,
      start: async (text) => {
        starts.push(text);
        const id = `w${starts.length}`;
        if (text === 'other-fail') {
          work.push({ id, text, status: 'failed', start: t, summary: NO_ANSWER, why: NO_ANSWER, seats: [] });
        } else if (away) {
          work.push({ id, text, status: 'failed', start: t, summary: INTERNET_AWAY, why: INTERNET_AWAY, seats: [] });
        } else {
          work.push({ id, text, status: 'done', start: t, summary: 'done!', seats: [] });
        }
        return id;
      },
      answer: async () => 'done',
    });

    const keys = await generateDaemonKeyPair();
    const devices1 = createDeviceList(dir, () => t);
    const door1 = createDeviceDoor({ keys, devices: devices1, sources: makeSources(), root: dir, lookMs: 15, now: () => t });
    const addr1 = `127.0.0.1:${door1.listen('127.0.0.1', 0)}`;
    const d1 = device(addr1, 'ipad');
    const dig = await d1.digits();
    expect(door1.accept(dig, { may: ['see', 'say'], titles: true, answers: true }).ok).toBe(true);
    const kept1 = (await until(() => d1.last('keep'), 'kept key')).kept;
    await until(() => d1.last('welcome'), 'welcome');

    // C1 + C4: wish fails with INTERNET_AWAY, waits, survives restart without duplicate
    const s1 = d1.line.say('tea please');
    await until(() => d1.news.some((m) => m.k === 'ok' && m.id === s1), 'wish 1 accepted');
    await until(() => d1.list().some((w) => w.i === 'w1' && w.s === 'wait'), 'wish 1 waiting');
    expect(starts).toEqual(['tea please']);

    // C2: other failure is not retried
    d1.line.say('other-fail');
    await until(() => d1.list().some((w) => w.i === 'w2' && w.s === 'failed' && w.why === NO_ANSWER), 'other-fail shown as failed');
    for (let i = 0; i < 12; i++) work.push({ id: `filler-${i}`, text: 'other work', status: 'done', start: t, summary: 'done', seats: [] });

    // Restart Elanous while wish 1 is waiting
    d1.line.stop();
    door1.close();

    t += 2 * 60_000;
    const devices2 = createDeviceList(dir, () => t);
    const door2 = createDeviceDoor({ keys, devices: devices2, sources: makeSources(), root: dir, lookMs: 15, now: () => t });
    undo.push(() => door2.close());
    const addr2 = `127.0.0.1:${door2.listen('127.0.0.1', 0)}`;
    await Bun.sleep(60);
    expect(starts).toEqual(['tea please', 'other-fail']); // not retried while still offline

    // Internet returns: wish 1 retries once even before device reconnects, and finishes as done
    away = false;
    await until(() => starts.filter((x) => x === 'tea please').length === 2, 'wish 1 retried once');
    await Bun.sleep(60);
    expect(starts.filter((x) => x === 'tea please')).toHaveLength(2);
    expect(starts.filter((x) => x === 'other-fail')).toHaveLength(1);

    const d2 = device(addr2, 'ipad', kept1);
    await until(() => d2.list().some((w) => w.i === 'w3' && w.s === 'done'), 'retried wish 1 done on screen');
    expect(d2.list().some((w) => w.i === 'w1')).toBe(false); // superseded failed attempt is hidden

    // C3: after 10 minutes of waiting, wish ends with INTERNET_AWAY and does not retry later
    away = true;
    const s3 = d2.line.say('timed out wish');
    await until(() => d2.list().some((w) => w.i === 'w4' && w.s === 'wait'), 'wish 3 waiting');
    t += 9 * 60_000;
    await Bun.sleep(50);
    expect(d2.list().find((w) => w.i === 'w4')?.s).toBe('wait');
    t += 60_000;
    await until(() => d2.list().some((w) => w.i === 'w4' && w.s === 'failed' && w.why === INTERNET_AWAY), 'wish 3 timed out with INTERNET_AWAY');
    away = false;
    await Bun.sleep(60);
    expect(starts.filter((x) => x === 'timed out wish')).toHaveLength(1);
  });

  test('concurrent waiters start one retry from the shared ledger', async () => {
    const root = folder();
    const first = createWishWait(root), second = createWishWait(root);
    first.record({ id: 'failed-wish', device: 'tablet', sayId: 'say', text: 'wish', createdAt: 1 });
    const work: RawWork[] = [{ id: 'failed-wish', text: 'wish', status: 'failed', why: INTERNET_AWAY, start: 1, summary: '', seats: [] }];
    let starts = 0;
    const opts = { work, now: 2, isAway: async () => false, start: async () => { starts++; await Bun.sleep(25); return 'retry'; } };
    await Promise.all([first.sync(opts), second.sync(opts)]);
    expect(starts).toBe(1);
    expect(createWishWait(root).view(work)).toEqual([]);
  });
  test('separate processes start one retry from the shared ledger', async () => {
    const root = folder(), marker = join(root, 'starts');
    createWishWait(root).record({ id: 'failed-wish', device: 'tablet', sayId: 'say', text: 'wish', createdAt: 1 });
    const script = `
      import { appendFileSync } from 'node:fs';
      import { createWishWait } from './src/device-door/wish-wait.ts';
      import { INTERNET_AWAY } from './src/exec-requests/ask-model.ts';
      const work = [{ id: 'failed-wish', text: 'wish', status: 'failed', why: INTERNET_AWAY, start: 1, summary: '', seats: [] }];
      await createWishWait(Bun.argv[1]).sync({ work, now: 2, isAway: async () => false, start: async () => { appendFileSync(Bun.argv[2], 'start\\n'); await Bun.sleep(200); return 'retry'; } });
    `;
    const children = [0, 1].map(() => Bun.spawn([process.execPath, '-e', script, root, marker], { stdout: 'ignore', stderr: 'pipe' }));
    const statuses = await Promise.all(children.map((child) => child.exited));
    const errors = await Promise.all(children.map((child) => new Response(child.stderr).text()));
    expect({ statuses, errors }).toEqual({ statuses: [0, 0], errors: ['', ''] });
    expect(readFileSync(marker, 'utf8')).toBe('start\n');
  });
  test('a process cut during offline polling leaves the wish available after restart', async () => {
    const root = folder(), marker = join(root, 'polling');
    createWishWait(root).record({ id: 'failed-wish', device: 'tablet', sayId: 'say', text: 'wish', createdAt: 1 });
    const script = `
      import { writeFileSync } from 'node:fs';
      import { createWishWait } from './src/device-door/wish-wait.ts';
      import { INTERNET_AWAY } from './src/exec-requests/ask-model.ts';
      const work = [{ id: 'failed-wish', text: 'wish', status: 'failed', why: INTERNET_AWAY, start: 1, summary: '', seats: [] }];
      await createWishWait(Bun.argv[1]).sync({ work, now: 2, isAway: async () => { writeFileSync(Bun.argv[2], 'polling'); await Bun.sleep(60000); return true; }, start: async () => { throw new Error('must not start'); } });
    `;
    const child = Bun.spawn([process.execPath, '-e', script, root, marker], { stdout: 'ignore', stderr: 'pipe' });
    try {
      await until(() => { try { return readFileSync(marker, 'utf8') === 'polling'; } catch { return false; } }, 'offline poll starts');
    } finally {
      child.kill();
      await child.exited;
    }
    const wait = createWishWait(root);
    const work: RawWork[] = [{ id: 'failed-wish', text: 'wish', status: 'failed', why: INTERNET_AWAY, start: 1, summary: '', seats: [] }];
    let starts = 0;
    await wait.sync({ work, now: 3, isAway: async () => false, start: async () => { starts++; return 'retry'; } });
    await wait.sync({ work, now: 4, isAway: async () => false, start: async () => { starts++; return 'duplicate'; } });
    expect(starts).toBe(1);
  });
  test('a cut after retry submission does not submit the wish twice', async () => {
    const root = folder(), marker = join(root, 'submitted');
    createWishWait(root).record({ id: 'failed-wish', device: 'tablet', sayId: 'say', text: 'wish', createdAt: 1 });
    const work: RawWork[] = [{ id: 'failed-wish', text: 'wish', status: 'failed', why: INTERNET_AWAY, start: 1, summary: '', seats: [] }];
    await expect(createWishWait(root).sync({ work, now: 2, isAway: async () => false, start: async () => {
      writeFileSync(marker, 'submitted');
      throw new Error('cut after submission');
    } })).rejects.toThrow('cut after submission');
    let duplicate = 0;
    await createWishWait(root).sync({ work, now: 3, isAway: async () => false, start: async () => { duplicate++; return 'duplicate'; } });
    expect(readFileSync(marker, 'utf8')).toBe('submitted');
    expect(duplicate).toBe(0);
  });
  test('recording another wish during a retry preserves both records', async () => {
    const root = folder();
    const first = createWishWait(root), second = createWishWait(root);
    first.record({ id: 'first', device: 'tablet', sayId: 'a', text: 'first', createdAt: 1 });
    let enter!: () => void, release!: () => void;
    const entered = new Promise<void>((resolve) => { enter = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const work: RawWork[] = [{ id: 'first', text: 'first', status: 'failed', why: INTERNET_AWAY, start: 1, summary: '', seats: [] }];
    const pending = first.sync({ work, now: 2, isAway: async () => false, start: async () => { enter(); await gate; return 'retry'; } });
    await entered;
    second.record({ id: 'second', device: 'tablet', sayId: 'b', text: 'second', createdAt: 2 });
    release();
    await pending;
    const more: RawWork = { id: 'second', text: 'second', status: 'failed', why: INTERNET_AWAY, start: 2, summary: '', seats: [] };
    await second.sync({ work: [...work, more], now: 3, isAway: async () => true, start: async () => { throw new Error('must not start'); } });
    expect(second.view([more])[0]?.status).toBe('planning');
  });
  test('completed history cap does not discard more than fifty pending wishes', async () => {
    const wait = createWishWait(folder());
    const work: RawWork[] = [];
    for (let i = 0; i < 51; i++) {
      const id = `pending-${i}`;
      wait.record({ id, device: 'tablet', sayId: id, text: id, createdAt: 1 });
      work.push({ id, text: id, status: 'failed', why: INTERNET_AWAY, start: 1, summary: '', seats: [] });
    }
    await wait.sync({ work, now: 2, isAway: async () => true, start: async () => { throw new Error('must not start'); } });
    expect(wait.view(work).filter((entry) => entry.status === 'planning')).toHaveLength(51);
  });
  test('unread waiting-wishes ledger throws instead of pretending empty', () => {
    const dir = folder();
    mkdirSync(join(dir, 'device-door'), { recursive: true });
    writeFileSync(join(dir, 'device-door', 'waiting-wishes.json'), '{broken', { mode: 0o600 });
    const ww = createWishWait(dir);
    expect(() => ww.view([])).toThrow();
    expect(ww.hasPending()).toBe(true);
  });

  test('reports a Windows computer shortage after two feature waits exceed one day', async () => {
    const dir = folder();
    const base = Date.parse('2026-12-30T10:00:00.000Z');
    const wait = createWishWait(dir);
    const work: RawWork[] = [
      { id: 'feature-a', text: 'feature-a', status: 'failed', why: INTERNET_AWAY, start: base, summary: '', seats: [] },
      { id: 'feature-b', text: 'feature-b', status: 'failed', why: INTERNET_AWAY, start: base, summary: '', seats: [] },
    ];
    wait.record({ id: 'feature-a', device: 'Windows computer', sayId: 'a', text: 'feature-a', createdAt: base });
    wait.record({ id: 'feature-b', device: 'Windows computer', sayId: 'b', text: 'feature-b', createdAt: base });
    await wait.sync({ work, now: base, isAway: async () => true, start: async () => { throw new Error('must not retry'); } });

    // source: 내부 문서 `MANUAL-time-and-windows-2026-08-02`
    const afterMoreThanDay = base + 24 * 60 * 60_000 + 1;
    const visible = wait.view(work, afterMoreThanDay);
    const notification = visible.find((item) => item.id === 'device-shortage-windows');
    expect(notification?.text).toBe('Windows computer shortage: at least two features have waited more than 24 hours, and no Windows computer is registered.');
  });
});
