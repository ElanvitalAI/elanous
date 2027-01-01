import { afterEach, expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { SettingsBrokenNote } from './SettingsBrokenNote';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let tree: ReactTestRenderer | undefined;
afterEach(async () => { if (tree) await act(async () => tree!.unmount()); tree = undefined; });

async function words(answer: () => Promise<object>): Promise<string> {
  await act(async () => { tree = create(<DaemonContext.Provider value={{ client: { fetchJson: answer } } as never}><SettingsBrokenNote /></DaemonContext.Provider>); });
  return JSON.stringify(tree!.toJSON());
}

test('settings that are whole, and a computer of an older version, show nothing', async () => {
  expect(await words(async () => ({ unreadable: false, brokenAt: null }))).toBe('null');
  await act(async () => tree!.unmount());
  expect(await words(async () => { throw new Error('404'); })).toBe('null');
});

test('a damaged file is said with its time', async () => {
  expect(await words(async () => ({ unreadable: false, brokenAt: Date.UTC(2026, 11, 31, 3) }))).toContain('found damaged on Dec 31, 2026');
});

test('with no earlier text it says that the defaults are in use', async () => {
  expect(await words(async () => ({ unreadable: true, brokenAt: null }))).toContain('there is no earlier copy');
});
