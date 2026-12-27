import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import * as realNavigation from 'next/navigation';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { FEATURE_CLOSED_EVENT, parseFeatureOpenLine } from '../../../../../src/maturity/desktop-features';

const navigation = { ...realNavigation };
const went: string[] = [];
let here = '/settings';
mock.module('next/navigation', () => ({ ...navigation, usePathname: () => here, useRouter: () => ({ push: (route: string) => { went.push(route); } }) }));
afterAll(() => mock.module('next/navigation', () => navigation));
const { StudioSwitcher } = await import('./StudioSwitcher');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let tree: ReactTestRenderer | undefined;
afterEach(async () => { if (tree) await act(async () => tree!.unmount()); tree = undefined; });

test('shows missing packs, retries after a failure, and never installs anything', async () => {
  const calls: string[] = [];
  let fail = true;
  const client = { fetchResponse: async (path: string) => {
    calls.push(path);
    if (fail) return new Response('failed', { status: 500 });
    return Response.json({ studios: [{ id: 'sample', name: { en: 'Sample' }, missingPacks: ['missing-pack'] }] });
  } };
  await act(async () => { tree = create(<DaemonContext.Provider value={{ client } as never}><StudioSwitcher /></DaemonContext.Provider>); });
  expect(JSON.stringify(tree!.toJSON())).toContain('Could not load studios');
  fail = false;
  await act(async () => { tree!.root.findByType('details').props.onToggle({ currentTarget: { open: true } }); });
  const result = JSON.stringify(tree!.toJSON());
  expect(result).toContain('Sample');
  expect(result).toContain('This studio needs a pack that is not installed');
  expect(result).toContain('missing-pack');
  expect(calls).toEqual(['/v1/studios', '/v1/studios']);
});

test('the list speaks Korean on a Korean device and English elsewhere', async () => {
  const own = Object.getOwnPropertyDescriptor(navigator, 'language');
  const client = { fetchResponse: async () => Response.json({ studios: [{ id: 'sample', name: { en: 'Sample' }, missingPacks: ['missing-pack'] }] }) };
  const shown = async (language: string) => {
    Object.defineProperty(navigator, 'language', { configurable: true, value: language });
    try {
      await act(async () => { tree = create(<DaemonContext.Provider value={{ client } as never}><StudioSwitcher /></DaemonContext.Provider>); });
      const text = JSON.stringify(tree!.toJSON());
      await act(async () => tree!.unmount()); tree = undefined;
      return text;
    } finally { if (own) Object.defineProperty(navigator, 'language', own); else Reflect.deleteProperty(navigator, 'language'); }
  };
  const korean = await shown('ko-KR'), english = await shown('en-US');
  expect(korean).toContain('"스튜디오"');
  expect(korean).toContain('이 스튜디오에 필요한 팩이 아직 없습니다');
  expect(korean).not.toContain('This studio');
  expect(english).toContain('"Studios"');
  expect(english).not.toMatch(/[가-힣]/);
});

test('a press opens the studio in the app, basic goes to the chat, and a missing one goes to the marketplace', async () => {
  const saved = { info: console.info, window: Object.getOwnPropertyDescriptor(globalThis, 'window'), agent: Object.getOwnPropertyDescriptor(navigator, 'userAgent') };
  const page = new EventTarget();
  Object.defineProperty(globalThis, 'window', { configurable: true, value: page });
  const agent = (value: string) => Object.defineProperty(navigator, 'userAgent', { configurable: true, value });
  const opened: string[] = [];
  // The desktop main: it has a window for Atelier and none for the other.
  console.info = (line: string) => {
    const asked = parseFeatureOpenLine(line);
    if (!asked) return;
    opened.push(asked.feature);
    const result = asked.feature === 'atelier' ? { ok: true } : { ok: false, code: 'unknown-feature', message: '' };
    page.dispatchEvent(new CustomEvent(FEATURE_CLOSED_EVENT, { detail: { n: asked.n, result } }));
  };
  const client = { fetchResponse: async () => Response.json({ studios: [
    { id: 'basic', name: { en: 'Basic' }, missingPacks: [] }, { id: 'atelier', name: { en: 'Atelier', ko: '아뜰리에' }, missingPacks: [] },
    { id: 'garden', name: { en: 'Garden' }, missingPacks: [] }, { id: 'sample', name: { en: 'Sample' }, missingPacks: ['p'] },
  ] }) };
  const press = (id: string) => act(async () => { tree!.root.findByProps({ 'data-studio': id }).props.onClick(); });
  const alert = () => tree!.root.findAllByProps({ role: 'alert' }).map((node) => String(node.props.children));
  try {
    agent('Mozilla/5.0 Electron/31.0.0');
    await act(async () => { tree = create(<DaemonContext.Provider value={{ client } as never}><StudioSwitcher /></DaemonContext.Provider>); });
    await press('atelier'); await press('atelier');
    expect([opened, alert()]).toEqual([['atelier', 'atelier'], []]);
    await press('basic'); await press('sample');
    expect(went).toEqual(['/chat/?mode=chat', '/space/market']);
    // On the page the chat shares with the terminal the address stays the same, so the side is switched there.
    const sides: unknown[] = [];
    page.addEventListener('elanous:select-desktop-mode', (event) => sides.push((event as CustomEvent).detail));
    here = '/chat/';
    await act(async () => { tree!.update(<DaemonContext.Provider value={{ client: { ...client } } as never}><StudioSwitcher /></DaemonContext.Provider>); });
    await press('basic');
    expect([sides, went.length]).toEqual([['chat'], 2]);
    await press('garden');
    expect(alert()).toEqual(['This version of the app has no Garden screen yet.']);
    agent('Mozilla/5.0 Chrome/140');
    await press('atelier');
    expect(alert()).toEqual(['Atelier opens in the Elanous desktop app.']);
    expect(opened).toEqual(['atelier', 'atelier', 'garden']);
  } finally {
    await act(async () => tree!.unmount()); tree = undefined; // while its window is still there
    console.info = saved.info;
    if (saved.window) Object.defineProperty(globalThis, 'window', saved.window); else Reflect.deleteProperty(globalThis, 'window');
    if (saved.agent) Object.defineProperty(navigator, 'userAgent', saved.agent); else Reflect.deleteProperty(navigator, 'userAgent');
  }
});
