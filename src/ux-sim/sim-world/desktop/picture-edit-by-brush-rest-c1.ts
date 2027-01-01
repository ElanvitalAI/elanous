import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PICTURE-EDIT-BY-BRUSH-REST-C1',
  title: 'Masked edit preserves unpainted pixels',
  async run(ctx) {
    const png = (pixels: number[]) => sharp(Buffer.from(pixels), { raw: { width: 3, height: 1, channels: 4 } }).png().toBuffer();
    const source = await png([10, 20, 30, 255, 40, 50, 60, 255, 70, 80, 90, 255]);
    const mask = await png([0, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 255]);
    const edited = await png([200, 201, 202, 255, 203, 204, 205, 255, 206, 207, 208, 255]);
    // Masked requests are padded to a square before the provider sees them.
    // Return a matching square, with the edited pixels in the original row;
    // an unpadded 3×1 answer would be stretched and cropped by the real route.
    const paddedEdited = await sharp(edited).extend({ top: 1, bottom: 1, left: 0, right: 0, background: { r: 0, g: 0, b: 0, alpha: 1 } }).png().toBuffer();
    const calls: boolean[] = [];
    const fetchFn = (async (_url: unknown, init?: RequestInit) => {
      const masked = (init?.body as FormData).has('mask');
      calls.push(masked);
      return Response.json({ data: [{ b64_json: (masked ? paddedEdited : edited).toString('base64') }] });
    }) as unknown as typeof fetch;
    const state = createNexusState({ nexusVersion: 'sim', phase: 'test' });
    const opts = { state, registry: new TabRegistry(state), eventBus: new NexusEventBus(), metaApi: { bearerToken: 'sim-token', noAuth: false }, imageGenerate: { vault: { root: ctx.universeRoot, label: 'sim', isSimulated: true }, openaiApiKey: () => 'sim-key', fetchFn } };
    const edit = async (masked: boolean, input = source) => {
      const response = await routeRequest(new Request('http://localhost/v1/image/edit', {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer sim-token' },
        body: JSON.stringify({ prompt: 'paint center', sourceBase64: input.toString('base64'), ...(masked ? { maskBase64: mask.toString('base64') } : {}) }),
      }), opts, {} as never, null, createDevProxyRuntimeRef());
      if (!response) throw new Error('image edit route returned no response');
      if (response.status !== 201) throw new Error(`image edit returned ${response.status}: ${await response.text()}`);
      const body = await response.json() as { knowledgeId: string };
      return readFile(join(ctx.universeRoot, body.knowledgeId));
    };
    const masked = [...await sharp(await edit(true)).ensureAlpha().raw().toBuffer()];
    const unmasked = [...await sharp(await edit(false)).ensureAlpha().raw().toBuffer()];
    const transparentSource = await png([25, 50, 75, 0, 40, 50, 60, 255, 70, 80, 90, 255]);
    const transparent = [...await sharp(await edit(true, transparentSource)).ensureAlpha().raw().toBuffer()];
    const source16 = await sharp(new Uint16Array([
      0x1234, 0x5678, 0x9abc, 0xffff, 1, 2, 3, 0xffff, 0x2345, 0x6789, 0xabcd, 0xffff,
    ]), { raw: { width: 3, height: 1, channels: 4 } }).toColourspace('rgb16').png().toBuffer();
    const output16 = await edit(true, source16);
    const pixels16 = await sharp(output16).toColourspace('rgb16').raw({ depth: 'ushort' }).toBuffer();
    const samples16 = [...new Uint16Array(pixels16.buffer, pixels16.byteOffset, pixels16.byteLength / 2)];
    const sourceP3 = await sharp(Buffer.from([255, 0, 0, 255, 0, 255, 0, 255, 255, 0, 0, 255]), {
      raw: { width: 3, height: 1, channels: 4 },
    }).withIccProfile('p3').png().toBuffer();
    const outputP3 = await edit(true, sourceP3);
    const profileP3 = (await sharp(outputP3).metadata()).hasProfile;
    const pixelsP3 = await sharp(outputP3).keepIccProfile().ensureAlpha().raw().toBuffer();
    const checks = [
      ['C1 masked pixels', masked, [10, 20, 30, 255, 203, 204, 205, 255, 70, 80, 90, 255]],
      ['C1 transparent pixel channels', transparent, [25, 50, 75, 0, 203, 204, 205, 255, 70, 80, 90, 255]],
      ['E1 unmasked edit', unmasked, [200, 201, 202, 255, 203, 204, 205, 255, 206, 207, 208, 255]],
      ['C1 16-bit unpainted pixels', [...samples16.slice(0, 4), ...samples16.slice(8, 12)], [0x1234, 0x5678, 0x9abc, 0xffff, 0x2345, 0x6789, 0xabcd, 0xffff]],
      ['C1 Display P3 unpainted pixels', [...pixelsP3.subarray(0, 4), ...pixelsP3.subarray(8, 12)], [234, 51, 34, 255, 234, 51, 34, 255]],
      ['Display P3 profile', [profileP3], [true]],
      ['provider mask forwarding', calls, [true, false, true, true, true]],
    ] as const;
    for (const [label, actual, expected] of checks) {
      ctx.recorder.event('image-edit.check', { label, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) return simWorldFailure(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
    }
    return { ok: true };
  },
}];
