// The fixed places of the door where a rule of the house is asked: through real sockets, with made-up rules.
import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateDaemonKeyPair } from '../relay/channel.js';
import { createDeviceList } from './device-list.js';
import { deviceLine, type LineNews } from './device-line.js';
import { createDeviceDoor, type DoorSources } from './door.js';
import { doorRules, type House, type MakeDoorRule } from './door-rules.js';
import type { RawWork } from './what-it-sees.js';

const undo: (() => void)[] = [];
afterEach(() => { for (const f of undo.splice(0).reverse()) f(); });
const folder = (): string => { const d = mkdtempSync(join(tmpdir(), 'door-rules-')); undo.push(() => rmSync(d, { recursive: true, force: true })); return d; };
async function until<T>(f: () => T | undefined | null | false, what: string): Promise<T> { for (let n = 0; n < 300; n++) { const v = f(); if (v) return v; await Bun.sleep(10); } throw new Error(`not within 3 s: ${what}`); }
const WORK: RawWork = { id: 'w1', text: '고래 그림', status: 'running', start: 1000, summary: '', seats: [] };

async function house(rules: Record<string, MakeDoorRule>) {
  const dir = folder(), started: string[] = [], sources: DoorSources = { work: async () => [WORK], asks: async () => [], start: async (text) => { started.push(text); return `n${started.length}`; }, answer: async () => 'done' };
  const door = createDeviceDoor({ keys: await generateDaemonKeyPair(), devices: createDeviceList(dir), sources, lookMs: 20, root: dir, rules }), address = `127.0.0.1:${door.listen('127.0.0.1', 0)}`; undo.push(() => door.close());
  const knock = () => { const news: LineNews[] = [], raw = news as unknown as Record<string, unknown>[], line = deviceLine({ address, kind: 'lg', name: '거실', news: (m) => news.push(m) }); undo.push(line.stop); return { news, raw, line, last: (k: string) => raw.filter((m) => m.k === k).at(-1), heard: (id: string) => until(() => raw.find((m) => (m.k === 'ok' || m.k === 'no') && m.id === id), id) }; };
  const join1 = async (may: ('see' | 'say' | 'decide')[]) => { const d = knock(), digits = (await until(() => d.last('digits'), 'digits')).digits as string, got = door.accept(digits, { may, titles: true, answers: true }); if (!got.ok) throw new Error(got.why); await until(() => d.last('work'), 'work'); return { ...d, id: got.id }; };
  return { door, started, dir, knock, join: join1 };
}

test('a rule answers a sentence itself, the next sentence starts work as always', async () => {
  let asked = 0;
  const h = await house({ pause: () => ({ says: (text) => { asked++; return text === '쉬자' ? { ok: true } : text === '아니' ? { why: 'paused', text: '잠시 쉽니다' } : undefined; } }) }), d = await h.join(['see', 'say']);
  expect(await d.heard(d.line.say('쉬자'))).toMatchObject({ k: 'ok' }); expect(await d.heard(d.line.say('아니'))).toMatchObject({ k: 'no', why: 'paused', text: '잠시 쉽니다' }); expect(h.started).toEqual([]);
  expect(await d.heard(d.line.say('고래 그려 줘'))).toMatchObject({ k: 'ok', i: 'n1' }); expect(h.started).toEqual(['고래 그려 줘']); expect(asked).toBe(3);
});

test('a rule adds to the welcome but cannot change who the device is, and keeps a stranger out', async () => {
  let shut = false; const h = await house({ words: () => ({ welcome: () => ({ examples: ['고래 그려 줘'], may: ['decide'], name: '남' }) }), broken: () => ({ welcome: () => { throw new Error('x'); } }), knock: () => ({ knock: () => shut ? '지금은 새 기기를 받지 않습니다.' : undefined }) });
  const d = await h.join(['see']); expect(d.last('welcome')).toMatchObject({ examples: ['고래 그려 줘'], may: ['see'], name: '거실' });
  shut = true; const stranger = h.knock(); expect(await until(() => stranger.last('no'), 'no')).toMatchObject({ text: '지금은 새 기기를 받지 않습니다.' }); expect(stranger.last('digits')).toBeUndefined(); expect(h.door.waiting()).toEqual([]);
});

test('what a screen gets passes the rules; when one of them breaks, the screen keeps what it had', async () => {
  let how: 'all' | 'none' | 'broken' = 'none';
  const h = await house({ hide: () => ({ sees: (list) => { if (how === 'broken') throw new Error('x'); return how === 'none' ? [] : list; } }) }), d = await h.join(['see']); expect(d.last('work')).toMatchObject({ list: [] });
  how = 'broken'; const before = d.news.length; await h.door.look(); await Bun.sleep(80); expect(d.raw.slice(before).filter((m) => m.k === 'work')).toEqual([]);
  how = 'all'; expect(await until(() => (d.last('work')!.list as { i: string }[])[0]?.i, 'the work is back')).toBe('w1');
});

test('a rule speaks to who may see, and hears every look', async () => {
  let at: House | undefined, looks = 0, ticks = 0; const h = await house({ count: (house) => { at = house; return { ticked: () => { ticks++; throw new Error('x'); }, looked: ({ work }) => { looks += work.length; } }; } }), d = await h.join(['see']), blind = await (async () => { const b = h.knock(), digits = (await until(() => b.last('digits'), 'digits')).digits as string; const got = h.door.accept(digits, { may: ['say'] }); if (!got.ok) throw new Error(got.why); return { ...b, id: got.id }; })();
  expect(at!.root).toBe(h.dir); expect(at!.here().map((x) => x.id).sort()).toEqual([d.id, blind.id].sort());
  at!.tellAll({ k: 'house', inside: 3 }); expect(await until(() => d.last('house'), 'house')).toMatchObject({ inside: 3 }); expect(at!.tell(blind.id, { k: 'house' })).toBe(false); await Bun.sleep(40); expect(blind.last('house')).toBeUndefined();
  await until(() => looks > 1, 'looks'); d.line.stop(); blind.line.stop(); await until(() => at!.here().length === 0, 'nobody'); const from = ticks; await until(() => ticks > from + 1, 'the clock goes on with nobody here');
});

test('a message of a rule needs its right, counts once, and no rule takes a message of the door', async () => {
  const done: string[] = [], down: MakeDoorRule = () => ({ acts: { down: { needs: 'decide', do: async (m, d) => { done.push(`${d.id} ${String(m.i)}`); await Bun.sleep(5); return { ok: true }; } } } }), dir = folder(), devices = createDeviceList(dir), id = devices.add('손목', 'ipad', { may: ['see', 'decide'], shared: false, titles: true, answers: true })!.id;
  const world = { sources: {} as DoorSources, now: Date.now, here: () => [], tell: () => true, tellAll: () => {}, look: () => {} }, rules = doorRules(world, { down }), who = devices.get(id)!, m = { k: 'down', i: 'w1' };
  expect(rules.act('down')!.needs).toBe('decide'); await Promise.all([rules.did('a', 'down', m, who), rules.did('a', 'down', m, who)]); await rules.did('b', 'down', m, who); expect(done).toEqual([`${id} w1`, `${id} w1`]);
  expect(() => doorRules(world, { down, other: down })).toThrow('belongs to somebody else'); expect(() => doorRules(world, { bad: () => ({ acts: { say: { needs: 'see', do: () => ({ ok: true }) } } }) })).toThrow('belongs to somebody else');
});

for (const [name, path] of [['the door', 'src/device-door/door-rules-list.ts'], ['the plain wishes', 'src/exec-requests/plain-wishes-list.ts']] as const) test(`two neighbours in the list of ${name} are written at the same time without a clash`, () => {
  const dir = folder(), base = readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8'), names = [...base.matchAll(/^\/\/ ([A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+)$/gmu)].map((m) => m[1]!); expect(new Set(names).size).toBe(names.length); if (names.length < 2) return; // all are written
  const own = (id: string): string => base.replace(`// ${id}\n`, `// ${id}\nexport { ${id.toLowerCase().replaceAll('-', '_')} } from './x.js';\n`), put = (file: string, text: string): string => { const p = join(dir, file); writeFileSync(p, text); return p; };
  for (let n = 1; n < names.length; n++) { const merged = spawnSync('git', ['merge-file', '-p', put('a', own(names[n - 1]!)), put('o', base), put('b', own(names[n]!))], { encoding: 'utf8' }); expect(`${names[n]} ${merged.status}`).toBe(`${names[n]} 0`); expect(merged.stdout.match(/from '\.\/x\.js'/gu)).toHaveLength(2); }
});
