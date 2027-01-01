import { afterAll, expect, test } from 'bun:test';
import { act, create } from 'react-test-renderer';
import { SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { ChatOfAddress } from './ChatOfAddress';

const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
const previous = env.IS_REACT_ACT_ENVIRONMENT;
env.IS_REACT_ACT_ENVIRONMENT = true;
afterAll(() => { env.IS_REACT_ACT_ENVIRONMENT = previous; });

test('a press inside the app opens the conversation its address names, and a later choice stays', async () => {
  let open = 'the one that was open';
  const page = (address: string) => <SearchParamsContext.Provider value={new URLSearchParams(address)}>
    <DaemonContext.Provider value={{ sessionId: open, setSessionId: (id: string) => { open = id; } } as never}><ChatOfAddress /></DaemonContext.Provider></SearchParamsContext.Provider>;
  let tree!: ReturnType<typeof create>;
  await act(async () => { tree = create(page('session=asked')); });
  expect(open).toBe('asked');
  open = 'picked from the list';
  await act(async () => { tree.update(page('session=asked&other=1')); });
  expect(open).toBe('picked from the list');
  await act(async () => { tree.update(page('session=second')); });
  expect(open).toBe('second');
  await act(async () => { tree.update(page('')); });
  expect(open).toBe('second');
  await act(async () => { tree.unmount(); });
});
