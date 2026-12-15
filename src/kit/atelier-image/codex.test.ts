import { expect, test } from 'bun:test';
import { access, readFile } from 'node:fs/promises';
import { bindPanelImageRequest, createCodexImageEngine, type ImageSessionPort } from './codex.js';
import { imagePolicy } from './registry.js';

for (const status of ['missing', 'login'] as const) {
  test(`Codex ${status} reports a login requirement`, async () => {
    const engine = createCodexImageEngine(async () => ({ status }));
    expect(await engine.generateImage('panel', imagePolicy.panelSize)).toEqual({ status: 'unavailable', need: 'login' });
  });
}

test('Codex receives the prompt and size and rejects a corrupt result', async () => {
  const size = imagePolicy.panelSize;
  const engine = createCodexImageEngine(async (prompt) => {
    expect(prompt).toContain('back wall');
    expect(prompt).toContain(String(size.width));
    expect(prompt).toContain(String(size.height));
    return { status: 'ready', bytes: new Uint8Array([1]) };
  });
  expect(await engine.generateImage('back wall', size)).toEqual({ status: 'failed' });
});

test('Codex edit exposes the input image only for the duration of the call', async () => {
  const bytes = Buffer.from('89504e470d0a1a0a01', 'hex');
  let source = '';
  const engine = createCodexImageEngine(async prompt => {
    source = JSON.parse(/The source image is at ("(?:[^"\\]|\\.)*")/.exec(prompt)![1]!);
    expect(await readFile(source)).toEqual(bytes);
    expect(prompt).toContain('change the colour');
    return { status: 'ready', bytes };
  });
  expect(await engine.editImage({ bytes, mime: 'image/png' }, 'change the colour')).toEqual({
    status: 'ready', image: { bytes, mime: 'image/png' },
  });
  await expect(access(source)).rejects.toMatchObject({ code: 'ENOENT' });
});

test('the image session accepts only its main frame and rejects requests after close', async () => {
  const controller = new AbortController();
  let request!: Parameters<ImageSessionPort['handleGenerate']>[0];
  const session: ImageSessionPort = {
    handleGenerate(handler) { request = handler; },
  };
  const calls: unknown[] = [];
  bindPanelImageRequest(session, controller.signal, async prompt => {
    calls.push(prompt);
    return { status: 'failed' };
  });

  expect(await request(false, 'subframe')).toEqual({ status: 'failed' });
  await request(true, 'panel');
  controller.abort();
  expect(await request(true, 'after close')).toEqual({ status: 'failed' });
  expect(calls).toEqual(['panel']);
});
