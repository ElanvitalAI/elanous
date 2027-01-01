// The page and the real door behind it: a device joins by the digits it shows, gets what was chosen, and is worth nothing once ended.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { act, create, type ReactTestInstance } from 'react-test-renderer';
import { createElement } from 'react';
import { DaemonContext } from '../providers/DaemonProvider';
import { HouseDevicesCard } from './HouseDevicesCard';
import { HOUSE_DEVICES_KO } from '../../lib/words/house-devices';
import { DecisionLedger } from '../../../../../src/decisions/decision-ledger';
import { deviceLine, type LineNews } from '../../../../../src/device-door/device-line';
import { createDeviceList, DEVICES_MOST, rightsFor } from '../../../../../src/device-door/device-list';
import { guestsOff, guestsOn } from '../../../../../src/device-door/guest-day';
import { createHouseDevices } from '../../../../../src/device-door/house-devices';
import { ExecRequestRunner } from '../../../../../src/exec-requests/runner';
import { ExecRequestStore } from '../../../../../src/exec-requests/store';

const freePort = (): Promise<number> => new Promise((done) => { const s = createServer().listen(0, '127.0.0.1', () => { const at = (s.address() as { port: number }).port; s.close(() => done(at)); }); });
const textOf = (n: ReactTestInstance | string): string => typeof n === 'string' ? n : n.children.map(textOf).join(' ');

async function page(offered = true, before = 0) {
  const home = mkdtempSync(join(tmpdir(), 'house-card-')), port = await freePort(), had = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { visibilityState: 'visible', querySelector: () => null } });
  const runner = new ExecRequestRunner({ root: home, store: new ExecRequestStore(home), graphs: async () => [], plan: async () => [] });
  const house = createHouseDevices({ dir: home, root: home, runner: () => runner, ledger: new DecisionLedger({ stateDir: home }), federation: () => !offered, platform: 'darwin', port, network: async () => ({ id: 'home', address: '127.0.0.1' }) });
  const list = createDeviceList(home); for (let n = 1; n <= before; n++) list.add(`기기 ${n}`, 'ipad', rightsFor('ipad'));
  const client = { fetchResponse: (path: string, init?: RequestInit) => house.handle(new Request(`http://127.0.0.1${path}`, init)) };
  let tree!: ReturnType<typeof create>;
  await act(async () => { tree = create(createElement(DaemonContext.Provider, { value: { config: { baseUrl: '', token: '' }, client } as never, children: createElement(HouseDevicesCard, { lookMs: 50 }) })); });
  const all = () => textOf(tree.root), wait = async (what: RegExp) => { for (let n = 0; n < 500; n++) { if (what.test(all())) return; await act(async () => { await Bun.sleep(10); }); } throw new Error(`not there: ${what} in ${all()}`); };
  const press = (props: Record<string, unknown>) => act(async () => { await tree.root.findAll((n) => typeof n.type === 'string' && Object.entries(props).every(([k, v]) => n.props[k] === v))[0]!.props.onClick(); });
  return { tree, all, wait, press, port, house, home, end: async () => { await act(async () => tree.unmount()); house.stop(); rmSync(home, { recursive: true, force: true }); if (had) Object.defineProperty(globalThis, 'document', had); else Reflect.deleteProperty(globalThis, 'document'); } };
}

test('switched on, a television joins by its six digits as chosen; disconnected it is out at once', async () => {
  const p = await page(); let line: ReturnType<typeof deviceLine> | undefined;
  try {
    await p.wait(/A screen, a watch or glasses/); expect(p.all()).not.toContain('Type this address');
    await act(async () => { p.tree.root.findByProps({ role: 'switch' }).props.onChange(); }); await p.wait(/Type this address on the device/); expect(p.all()).toContain('127.0.0.1'); expect(p.all()).toContain('No device yet.');
    const news: LineNews[] = []; line = deviceLine({ address: `127.0.0.1:${p.port}`, kind: 'lg', name: '거실', news: (m) => news.push(m) });
    await p.wait(/거실 wants to connect/); const digits = (news.find((m) => m.k === 'digits') as { digits: string }).digits, form = () => p.tree.root.findByProps({ 'data-joining': true });
    const type = (d: string) => act(async () => { p.tree.root.findByProps({ 'data-digits': true }).props.onChange({ target: { value: d } }); }), send = () => act(async () => { await form().props.onSubmit({ preventDefault() {} }); });
    // A shared screen starts with the smallest rights: it only looks, and shows no words.
    expect(form().findByProps({ 'data-level': 'look' }).props['aria-pressed']).toBe(true); expect(form().findByProps({ type: 'checkbox' }).props.checked).toBe(false);
    await type(digits === '000000' ? '000001' : '000000'); await send(); await p.wait(/The digits are not the same/);
    await p.press({ 'data-level': 'decide' }); expect(form().findByProps({ type: 'checkbox' }).props).toMatchObject({ checked: true, disabled: true }); await type(`${digits.slice(0, 3)} ${digits.slice(3)}`); await send();
    await p.wait(/LG screen · Look, start and decide · Shows the work and its results · last used just now/); expect(news.find((m) => m.k === 'welcome')).toMatchObject({ may: ['see', 'say', 'decide'], titles: true, answers: true });
    await p.press({ 'data-end': true }); await p.press({ 'data-end-yes': true }); await p.wait(/No device yet\./); await p.wait(/./); for (let n = 0; n < 200 && !news.some((m) => m.k === 'ended'); n++) await Bun.sleep(10); expect(news.some((m) => m.k === 'ended')).toBe(true);
  } finally { line?.stop(); await p.end(); }
});
test('two wait: the person says which one, and its digits and rights stay together', async () => {
  const p = await page(); const lines: ReturnType<typeof deviceLine>[] = [];
  try {
    await p.wait(/A screen, a watch or glasses/); await act(async () => { p.tree.root.findByProps({ role: 'switch' }).props.onChange(); }); await p.wait(/Type this address on the device/);
    const at = (kind: 'lg' | 'watch', name: string) => { const news: LineNews[] = []; lines.push(deviceLine({ address: `127.0.0.1:${p.port}`, kind, name, news: (m) => news.push(m) })); return news; };
    const watch = at('watch', '손목'); await p.wait(/손목 wants to connect/); const tv = at('lg', '거실'); await p.wait(/2 devices want to connect.*Which one do you connect/);
    const form = () => p.tree.root.findByProps({ 'data-joining': true }), field = () => form().findByProps({ 'data-digits': true }), digits = (news: LineNews[]) => (news.find((m) => m.k === 'digits') as { digits: string }).digits;
    const type = (d: string) => act(async () => { field().props.onChange({ target: { value: d } }); }), send = () => act(async () => { await form().props.onSubmit({ preventDefault() {} }); });
    expect(field().props.disabled).toBe(true); expect(form().findByProps({ type: 'submit' }).props.disabled).toBe(true);
    // The watch came first, but the television is meant: it gets the small rights of a shared screen, and shows no words.
    await p.press({ 'data-waits': 'lg' }); expect(form().findByProps({ 'data-level': 'look' }).props['aria-pressed']).toBe(true); expect(form().findByProps({ type: 'checkbox' }).props.checked).toBe(false);
    await type(digits(watch)); await send(); await p.wait(/These are the digits of another device/); await type(digits(tv)); await send(); await p.wait(/손목 wants to connect/);
    for (let n = 0; n < 200 && !tv.some((m) => m.k === 'welcome'); n++) await Bun.sleep(10); expect(tv.find((m) => m.k === 'welcome')).toMatchObject({ may: ['see'], titles: false, answers: false }); expect(watch.some((m) => m.k === 'joined' as never || m.k === 'keep')).toBe(false);
    expect(form().findByProps({ 'data-level': 'start' }).props['aria-pressed']).toBe(true); await type(digits(watch)); await send(); for (let n = 0; n < 200 && !watch.some((m) => m.k === 'welcome'); n++) await Bun.sleep(10); expect(watch.find((m) => m.k === 'welcome')).toMatchObject({ may: ['see', 'say'] });
  } finally { for (const l of lines) l.stop(); await p.end(); }
});
test('the card counts the places; a full list says how to make room, and ending one there makes it', async () => {
  const p = await page(true, DEVICES_MOST); try {
    await p.wait(new RegExp(`${DEVICES_MOST} of ${DEVICES_MOST} places used`)); expect(p.all()).toContain('Disconnect a device you no longer use');
    await p.press({ 'data-end': true }); await p.press({ 'data-end-yes': true });
    await p.wait(new RegExp(`${DEVICES_MOST - 1} of ${DEVICES_MOST} places used`)); expect(p.all()).not.toContain('Disconnect a device you no longer use');
  } finally { await p.end(); }
});
test('glasses: no switch without a relay line, a yes of their own, a link worth once that leaves the page when it is switched off', async () => {
  const p = await page(); const named: number[] = [], glasses = () => p.tree.root.findByProps({ 'data-outside-switch': true });
  try {
    await p.wait(/not connected to elanous\.app now/); expect(p.tree.root.findAllByProps({ 'data-outside-switch': true })).toHaveLength(0);
    p.house.relay({ serverId: 'a'.repeat(64), takesDeviceTickets: true, nameDeviceTickets: (t) => { named.push(t.length); return true; } });
    await act(async () => { p.tree.root.findAllByProps({ role: 'switch' })[0]!.props.onChange(); }); await p.wait(/Everything is sealed/); expect(glasses().props.checked).toBe(false); expect(named).toEqual([]);
    await act(async () => { glasses().props.onChange(); }); await p.wait(/Connect new glasses/); expect(glasses().props.checked).toBe(true);
    await p.press({ 'data-invite': true }); await p.wait(/Good once, for five minutes/); const shown = p.tree.root.findAll((n) => typeof n.props['data-link'] === 'string')[0]!;
    expect(shown.props['data-link']).toMatch(/^https:\/\/elanous-glass\.vercel\.app\/#t=edt_[\w-]{43}&c=a{64}$/u); expect(shown.findByType('img').props.src).toStartWith('data:image/png'); expect(named.at(-1)).toBe(1);
    await act(async () => { glasses().props.onChange(); }); await p.wait(/Everything is sealed/); for (let n = 0; n < 200 && glasses().props.checked; n++) await act(async () => { await Bun.sleep(10); });
    expect(p.tree.root.findAll((n) => typeof n.props['data-link'] === 'string')).toHaveLength(0); expect(named.at(-1)).toBe(0);
  } finally { await p.end(); }
});
test('a server or a company computer has no switch, and says where to go', async () => {
  const p = await page(false); try { await p.wait(/Connect devices to your own Mac or Windows PC/); expect(p.tree.root.findAllByProps({ role: 'switch' })).toHaveLength(0); } finally { await p.end(); }
});
test('every sentence of the card has its Korean', () => { for (const [en, ko] of Object.entries(HOUSE_DEVICES_KO)) if (!['Apple TV', 'iPad'].includes(en)) expect(ko, en).toMatch(/[가-힣]/u); });

test('Settings opens guest-day admission for one device', async () => {
  const p = await page(); const lines: ReturnType<typeof deviceLine>[] = [];
  try {
    await p.wait(/A screen, a watch or glasses/);
    await act(async () => { p.tree.root.findByProps({ role: 'switch' }).props.onChange(); });
    await p.wait(/Type this address on the device/); guestsOn(p.home, 'Guests');
    await p.wait(/Allow one new device for two minutes/);
    const button = p.tree.root.findAll(n => n.type === 'button' && textOf(n).includes('Allow one new device for two minutes'))[0]!;
    await act(async () => { button.props.onClick(); });
    const news: LineNews[] = []; lines.push(deviceLine({ address: `127.0.0.1:${p.port}`, kind: 'phone', name: 'Tablet', news: m => news.push(m) }));
    await p.wait(/Tablet wants to connect/); expect(news.some(m => m.k === 'digits')).toBe(true);
    const other: LineNews[] = []; lines.push(deviceLine({ address: `127.0.0.1:${p.port}`, kind: 'phone', name: 'Other', news: m => other.push(m) }));
    for (let n = 0; n < 300 && !other.some(m => m.k === 'no'); n++) await Bun.sleep(10);
    expect(other.find(m => m.k === 'no')).toMatchObject({ text: '지금은 새 기기를 받지 않습니다' });
  } finally { for (const line of lines) line.stop(); await p.end(); }
});

test('an unread device list does not claim there are no devices', async () => {
  const p = await page();
  try {
    await act(async () => { p.tree.root.findByProps({ role: 'switch' }).props.onChange(); });
    await p.wait(/No device yet\./);
    writeFileSync(join(p.home, 'devices.json'), '{broken', { mode: 0o600 });
    await p.wait(/Your devices could not be read/);
    expect(p.all()).not.toContain('No device yet.');
  } finally { await p.end(); }
});

test('A guest file that broke: the card says how to mend it, and the door keeps its guest limits', async () => {
  const p = await page();
  try {
    await p.wait(/A screen, a watch or glasses/); expect(textOf(p.tree.root)).not.toContain('guest settings file');
    await act(async () => { p.tree.root.findByProps({ role: 'switch' }).props.onChange(); });
    await p.wait(/Type this address on the device/);
    mkdirSync(join(p.home, 'device-door'), { recursive: true }); writeFileSync(join(p.home, 'device-door', 'can-do.json'), '{broken');
    await p.wait(/guest settings file could not be read.*eln guests off/); await p.wait(/Allow one new device for two minutes/);
    guestsOff(p.home);
    for (let n = 0; n < 600 && textOf(p.tree.root).includes('guest settings file'); n++) await act(async () => { await Bun.sleep(10); });
    expect(textOf(p.tree.root)).not.toContain('guest settings file');
  } finally { await p.end(); }
}, 20_000);
