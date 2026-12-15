import { expect, test } from 'bun:test';
import type { ImageEngine } from './contract.js';
import { createImageRegistry, imagePolicy } from './registry.js';

const size = imagePolicy.panelSize;
const image = { bytes: new Uint8Array([1]), mime: 'image/png' } as const;
const ready = { status: 'ready', image } as const;

function engine(result: Awaited<ReturnType<ImageEngine['generateImage']>>, called: () => void = () => {}): ImageEngine {
  async function run() { called(); return result; }
  return { generateImage: run, editImage: run };
}

test('policy order skips unavailable engines and stops at the first connected source', async () => {
  const calls: string[] = [];
  const registry = createImageRegistry({
    codex: engine({ status: 'unavailable', need: 'login' }, () => calls.push('codex')),
    higgsfield: engine(ready, () => calls.push('higgsfield')),
    code: engine(ready, () => calls.push('code')),
  });
  expect(await registry.generateImage('panel', size)).toEqual({ ...ready, engine: 'higgsfield' });
  expect(calls).toEqual(['codex', 'higgsfield']);
});

test('provider pick can prioritize the user selection and omit ineligible sources', async () => {
  const codes = engine(ready);
  const registry = createImageRegistry({ codex: engine({ status: 'failed' }), code: codes }, {
    resolve(kind) {
      expect(kind).toBe('image');
      return ['code'];
    },
  });
  expect(await registry.editImage(image, 'make it blue')).toEqual({ ...ready, engine: 'code' });
});

test('no connected source requests connection, and generation failure does not spend on fallback', async () => {
  expect(await createImageRegistry({}).generateImage('panel', size)).toEqual({ status: 'connect' });
  const registry = createImageRegistry({
    codex: engine({ status: 'failed' }),
    higgsfield: engine(ready, () => { throw new Error('unexpected fallback'); }),
  });
  expect(await registry.generateImage('panel', size)).toEqual({ status: 'failed', engine: 'codex' });
});

test('an empty result is a failure', async () => {
  const registry = createImageRegistry({ codex: engine({ ...ready, image: { ...image, bytes: new Uint8Array() } }) });
  expect(await registry.generateImage('panel', size)).toEqual({ status: 'failed', engine: 'codex' });
});
