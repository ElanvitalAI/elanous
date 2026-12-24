import { afterEach, expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { StudioSwitcher } from './StudioSwitcher';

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
