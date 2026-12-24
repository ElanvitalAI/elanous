import { expect, test } from 'bun:test';
import { createRequire } from 'node:module';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { FileAttachButton } from './FileAttachButton';

const require = createRequire(import.meta.url);
const react = require('react') as { createElement: (type: unknown, props?: unknown, ...children: unknown[]) => unknown };
const renderer = require('react-test-renderer') as {
  act: (callback: () => void | Promise<void>) => Promise<void>;
  create: (element: unknown) => { root: { findByType: (type: string) => { props: Record<string, unknown> } }; unmount: () => void };
};

/** A file input as the browser has it: one live list that is emptied together with the value. */
function browserInput(files: File[]) {
  const live = [...files];
  return { files: live, get value() { return live[0]?.name ?? ''; }, set value(next: string) { if (next === '') live.length = 0; } };
}

test('CHAT-ATTACH-PICKED-FILE · files picked with the attach button reach the conversation', async () => {
  const got: string[] = [];
  let view!: ReturnType<typeof renderer.create>;
  await renderer.act(() => {
    view = renderer.create(react.createElement(DaemonContext.Provider, { value: { config: { baseUrl: '', token: '' } } as never },
      react.createElement(FileAttachButton, { chatLimits: true, onLocalFiles: (files: File[]) => got.push(...files.map(file => file.name)) })));
  });
  const input = browserInput([new File(['a'], 'one.txt'), new File(['b'], 'two.txt')]);
  const change = view.root.findByType('input').props.onChange as (event: { target: typeof input }) => Promise<void>;
  await renderer.act(() => change({ target: input }));
  expect(got).toEqual(['one.txt', 'two.txt']);
  expect(input.files).toHaveLength(0);
  await renderer.act(() => view.unmount());
});
