import { afterEach, expect, test } from 'bun:test';
import { createRequire } from 'node:module';
import { createReactHookHarness } from '@/lib/testing/react-hook-harness';
import { useMarkdownFile, type MarkdownFilePort } from './use-markdown-file';

const harness = createReactHookHarness(createRequire(import.meta.url)('react'));
afterEach(() => { harness.unmount(); });

async function open(port: MarkdownFilePort) {
  const seen = { file: undefined as unknown as ReturnType<typeof useMarkdownFile>, dirty: [] as boolean[] }, onDirty = (on: boolean) => { seen.dirty.push(on); };
  harness.render((() => { seen.file = useMarkdownFile(port, { onDirty }); return null; }) as never);
  await harness.settle();
  return seen;
}

test('words typed while the file is written are still not saved; a changed file is not written over', async () => {
  let text = 'one', done = () => {};
  const wrote: unknown[] = [];
  const seen = await open({ read: async () => ({ ok: true, text: 'one', version: 1 }), write: async (now, version) => { wrote.push([now, version]); if (version === 2) return { ok: false, reason: 'changed' }; await new Promise<void>((go) => { done = go; }); return { ok: true, version: 2 }; } });
  expect(seen.file.save).toBe('clean'); expect(await seen.file.settled()).toBe(true); expect(wrote).toEqual([]);
  seen.file.now.current = () => text; text = 'one two'; seen.file.touched(); expect(seen.file.save).toBe('dirty');
  const first = seen.file.store(); text = 'one two three'; seen.file.touched(); done();
  expect(await first).toBe(false); await harness.settle(); expect(seen.file.save).toBe('dirty'); expect(seen.dirty.at(-1)).toBe(true);
  expect(await seen.file.settled()).toBe(false); await harness.settle(); expect(seen.file.save).toBe('conflict'); expect(wrote).toEqual([['one two', 1], ['one two three', 2]]);
  seen.file.takeOther(); await harness.settle(); expect(seen.file.save).toBe('clean'); expect(seen.file.opened).toEqual({ state: 'ready', text: 'one', round: 2 });
});

test('a draft comes back; typed on an older file it asks; a file read in part is never written', async () => {
  let kept: { text: string; version: string } | null = { text: 'mine', version: '1' };
  const draft = { read: () => kept, keep: (text: string, version: string) => { kept = { text, version }; return true; }, drop: () => { kept = null; } }, write = async () => { throw new Error('no'); };
  const same = await open({ read: async () => ({ ok: true, text: 'one', version: '1' }), write, draft });
  expect(same.file.opened).toMatchObject({ text: 'mine' }); expect(same.file.save).toBe('dirty');
  same.file.now.current = () => 'one'; same.file.keep(); expect(kept).toBeNull(); expect(same.file.save).toBe('clean');
  harness.unmount(); kept = { text: 'mine', version: '0' };
  expect((await open({ read: async () => ({ ok: true, text: 'one', version: '1' }), write, draft })).file.save).toBe('conflict');
  harness.unmount();
  const cut = await open({ read: async () => ({ ok: true, text: 'one', version: 1, cut: true }), write });
  cut.file.touched(); expect(await cut.file.store()).toBe(false);
});

test('a server-transformed save updates the editor without discarding later typing', async () => {
  let done = () => {};
  const writes: string[] = [];
  const seen = await open({ read: async () => ({ ok: true, text: 'approved', version: 'a' }), write: async (text) => { writes.push(text); await new Promise<void>((resolve) => { done = resolve; }); return { ok: true, version: 'b', text: 'review' }; } });
  seen.file.now.current = () => 'edited'; seen.file.touched();
  const save = seen.file.store(); done();
  expect(await save).toBe(true); await harness.settle();
  expect(seen.file.opened).toMatchObject({ state: 'ready', text: 'review' });
  expect(writes).toEqual(['edited']);
});
