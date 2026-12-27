import { expect, test } from 'bun:test';
import { RelayFileChunker } from './relay-file-chunker.js';

test('coalesces irregular binary input without changing order or dropping the tail', async () => {
  const chunker = new RelayFileChunker(4);
  const output: number[][] = [];
  const emit = async (piece: Uint8Array) => { output.push([...piece]); };
  await chunker.write(new Uint8Array([0, 1, 2]), emit);
  await chunker.write(new Uint8Array([3, 4, 5, 6, 7, 8]), emit);
  await chunker.finish(emit);
  expect(output).toEqual([[0, 1, 2, 3], [4, 5, 6, 7], [8]]);
  await expect(chunker.write(new Uint8Array([9]), emit)).rejects.toThrow('not writable');
});

test('does not reuse a piece before its receiver grants progress', async () => {
  const chunker = new RelayFileChunker(2);
  let resume!: () => void;
  const emitted: number[][] = [];
  const pending = chunker.write(new Uint8Array([1, 2, 3, 4]), async piece => {
    emitted.push([...piece]);
    if (emitted.length === 1) await new Promise<void>(resolve => { resume = resolve; });
  });
  await Promise.resolve();
  expect(emitted).toEqual([[1, 2]]);
  resume();
  await pending;
  await chunker.finish(async piece => { emitted.push([...piece]); });
  expect(emitted).toEqual([[1, 2], [3, 4]]);
});


test('a failed send cannot leave a full buffer reusable', async () => {
  const chunker = new RelayFileChunker(2);
  await expect(chunker.write(new Uint8Array([1, 2]), async () => { throw new Error('send failed'); })).rejects.toThrow('send failed');
  await expect(chunker.write(new Uint8Array([3]), async () => {})).rejects.toThrow('not writable');
});
