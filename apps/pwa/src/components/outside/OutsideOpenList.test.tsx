import { afterEach, expect, test } from 'bun:test';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import Page from '@/app/outside/page';
import { openPlaces } from '@/lib/notices';
import { OUTSIDE_OPEN_KO } from '@/lib/words/outside-open';
import type { OutsideOpen } from './OutsideOpenList';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const had = Object.getOwnPropertyDescriptor(globalThis, 'document');
let tree: ReactTestRenderer | undefined;
afterEach(async () => { if (tree) await act(async () => tree!.unmount()); tree = undefined; if (had) Object.defineProperty(globalThis, 'document', had); else Reflect.deleteProperty(globalThis, 'document'); });
const row = (id: string, more: Partial<OutsideOpen> = {}): OutsideOpen => ({ id, since: 1_798_700_000_000, endsAt: 1_798_707_200_000, computer: 'Windows · Chrome', typing: false, ...more });
const textOf = (n: ReactTestInstance | string): string => typeof n === 'string' ? n : n.children.map(textOf).join(' ');

async function page(open: OutsideOpen[], how: { reads?: boolean; ends?: boolean } = {}) {
  Object.defineProperty(globalThis, 'document', { configurable: true, value: Object.assign(new EventTarget(), { hidden: false }) });
  const home = { open, reads: how.reads ?? true, ends: how.ends ?? true, asked: [] as unknown[] };
  const client = { fetchJson: async (path: string, init?: RequestInit) => {
    if (init?.method === 'POST') { expect(path).toBe('/v1/outside-terminal/end'); const body = JSON.parse(String(init.body)) as { id?: string }; home.asked.push(body); if (!home.ends) throw new Error('no'); const before = home.open.length; home.open = body.id ? home.open.filter((one) => one.id !== body.id) : []; return { ok: true, ended: before - home.open.length }; }
    expect(path).toBe('/v1/outside-terminal'); if (!home.reads) throw new Error('offline'); return { on: true, open: home.open };
  } };
  await act(async () => { tree = create(<DaemonContext.Provider value={{ client } as never}><Page /></DaemonContext.Provider>); });
  const root = tree!.root, all = () => textOf(root), button = (word: string) => root.findAllByType('button').filter((one) => textOf(one) === word);
  return { home, all, button, press: (word: string, n = 0) => act(async () => { await button(word)[n]!.props.onClick(); }) };
}

test('it shows what is open; one ends alone and «End all» ends the rest, and only then nothing is open', async () => {
  const p = await page([row('a'), row('b', { computer: '', typing: true })]);
  expect(openPlaces()).toContain('outside-terminal'); expect(p.all()).toContain('Windows · Chrome'); expect(p.all()).toContain('Unknown computer'); expect(p.all()).toContain('Can type');
  await p.press('End this one', 1); expect(p.home.asked).toEqual([{ id: 'b' }]); expect(p.all()).not.toContain('Unknown computer'); expect(p.button('End this one')).toHaveLength(0);
  await p.press('End all'); expect(p.home.asked[1]).toEqual({}); expect(p.all()).toContain('Nothing is open from outside.'); expect(p.button('End all')).toHaveLength(0);
});
test('a computer that cannot be asked is never shown as «nothing is open», and the button stays', async () => {
  const p = await page([row('a')], { reads: false }); expect(p.all()).toContain('could not be read'); expect(p.all()).not.toContain('Nothing is open');
  await p.press('End all'); expect(p.home.asked).toEqual([{}]);
});
test('what could not be ended is said and stays in the list', async () => {
  const p = await page([row('a')], { ends: false }); await p.press('End all'); expect(p.all()).toContain('may still be open'); expect(p.all()).toContain('Windows · Chrome');
  p.home.ends = true; await p.press('End all'); expect(p.all()).toContain('Nothing is open from outside.'); expect(p.all()).not.toContain('may still be open');
});
test('no button lies under the round buttons of the phone app', async () => {
  const p = await page([row('a')]); let at: ReactTestInstance | null = p.button('End all')[0]!; const around: string[] = [];
  while (at) { around.push(String(at.props.className ?? '')); at = at.parent; }
  expect(around.join(' ')).toContain('var(--phone-side');
});
test('every sentence has its Korean', () => { for (const [english, korean] of Object.entries(OUTSIDE_OPEN_KO)) { expect(korean).toMatch(/[가-힣]/); expect((korean.match(/\{\w+\}/g) ?? []).sort()).toEqual((english.match(/\{\w+\}/g) ?? []).sort()); } });
