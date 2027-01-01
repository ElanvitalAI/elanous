import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

async function solidPng(width: number, height: number, rgba: [number, number, number, number]): Promise<Buffer> {
  const buf = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const off = i * 4;
    buf[off] = rgba[0];
    buf[off + 1] = rgba[1];
    buf[off + 2] = rgba[2];
    buf[off + 3] = rgba[3];
  }
  return sharp(buf, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'MASKED-EDIT-KEEPS-THE-PAID-PICTURE',
    title: 'Masked edit keeps the paid picture when dimensions differ',
    async run(ctx) {
      const checks: Array<{ label: string; ok: boolean; detail: string }> = [];
      const record = (label: string, ok: boolean, detail: string) => {
        checks.push({ label, ok, detail });
        ctx.recorder.event('image-edit.check', { label, ok, detail });
      };

      const makeServer = (fetchFn: typeof fetch, root = ctx.universeRoot) => {
        const state = createNexusState({ nexusVersion: 'sim', phase: 'test' });
        const opts = {
          state,
          registry: new TabRegistry(state),
          eventBus: new NexusEventBus(),
          metaApi: { bearerToken: 'sim-token', noAuth: false },
          imageGenerate: {
            vault: { root, label: 'sim', isSimulated: true },
            openaiApiKey: () => 'sim-key',
            fetchFn,
          },
        };
        return (body: Record<string, unknown>) =>
          routeRequest(
            new Request('http://localhost/v1/image/edit', {
              method: 'POST',
              headers: { 'content-type': 'application/json', authorization: 'Bearer sim-token' },
              body: JSON.stringify(body),
            }),
            opts,
            {} as never,
            null,
            createDevProxyRuntimeRef(),
          );
      };

      // C1: 1600x900 source + 1600x900 mask + 1536x1024 paid answer -> 1600x900 unchanged outside mark
      {
        const w = 1600;
        const h = 900;
        const srcRaw = Buffer.alloc(w * h * 4);
        const maskRaw = Buffer.alloc(w * h * 4);
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const off = (y * w + x) * 4;
            srcRaw[off] = 12;
            srcRaw[off + 1] = 34;
            srcRaw[off + 2] = 56;
            srcRaw[off + 3] = 255;
            const inMark = x >= 200 && x < 300 && y >= 150 && y < 250;
            maskRaw[off] = 0;
            maskRaw[off + 1] = 0;
            maskRaw[off + 2] = 0;
            maskRaw[off + 3] = inMark ? 0 : 255;
          }
        }
        // Distinct corner pixel outside mark
        srcRaw[0] = 99;
        srcRaw[1] = 88;
        srcRaw[2] = 77;
        srcRaw[3] = 255;

        const [source1600, mask1600, answer1536] = await Promise.all([
          sharp(srcRaw, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer(),
          sharp(maskRaw, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer(),
          solidPng(1536, 1024, [200, 210, 220, 255]),
        ]);

        let calls = 0;
        let padded = false;
        const post = makeServer((async (_url: string, init?: RequestInit) => {
          calls++;
          const form = init?.body as FormData;
          const image = form.get('image') as File;
          const mask = form.get('mask') as File;
          const imageMeta = await sharp(Buffer.from(await image.arrayBuffer())).metadata();
          const maskMeta = await sharp(Buffer.from(await mask.arrayBuffer())).metadata();
          padded = imageMeta.width === 1600 && imageMeta.height === 1067 &&
            maskMeta.width === 1600 && maskMeta.height === 1067;
          return Response.json({ data: [{ b64_json: answer1536.toString('base64') }] });
        }) as unknown as typeof fetch);

        const res = await post({
          prompt: `paint mark seed-${ctx.seed}`,
          sourceBase64: source1600.toString('base64'),
          maskBase64: mask1600.toString('base64'),
          size: '1536x1024',
        });

        if (!res || res.status !== 201) {
          const text = res ? await res.text() : 'no-response';
          record('C1 1600x900 with 1536x1024 answer', false, `status=${res?.status ?? 0} body=${text}`);
        } else {
          const body = (await res.json()) as { knowledgeId: string };
          const saved = await readFile(join(ctx.universeRoot, body.knowledgeId));
          const meta = await sharp(saved).metadata();
          const outRaw = await sharp(saved).ensureAlpha().raw().toBuffer();
          const corner = [...outRaw.subarray(0, 4)];
          const outside = [...outRaw.subarray((10 * w + 10) * 4, (10 * w + 10) * 4 + 4)];
          const inside = [...outRaw.subarray((200 * w + 250) * 4, (200 * w + 250) * 4 + 4)];
          const ok =
            calls === 1 && padded &&
            meta.width === 1600 &&
            meta.height === 900 &&
            JSON.stringify(corner) === JSON.stringify([99, 88, 77, 255]) &&
            JSON.stringify(outside) === JSON.stringify([12, 34, 56, 255]) &&
            JSON.stringify(inside) === JSON.stringify([200, 210, 220, 255]);
          record(
            'C1 1600x900 with 1536x1024 answer',
            ok,
            `calls=${calls} padded=${padded} dims=${meta.width}x${meta.height} corner=${corner.join(',')} outside=${outside.join(',')} inside=${inside.join(',')}`,
          );
        }
      }

      // C2: Wrong mask size costs no request
      {
        const [source8, wrongMask] = await Promise.all([
          solidPng(8, 8, [10, 20, 30, 255]),
          solidPng(4, 4, [0, 0, 0, 0]),
        ]);
        let calls = 0;
        const post = makeServer((async () => {
          calls++;
          return Response.json({ data: [{ b64_json: source8.toString('base64') }] });
        }) as unknown as typeof fetch);

        const res = await post({
          prompt: `wrong mask seed-${ctx.seed}`,
          sourceBase64: source8.toString('base64'),
          maskBase64: wrongMask.toString('base64'),
        });
        const ok = !!res && res.status === 400 && calls === 0;
        record('C2 wrong mask size costs no request', ok, `status=${res?.status ?? 0} calls=${calls}`);
      }

      // C3: Failed joining keeps the paid answer and sends no second request
      {
        const maskRaw64 = Buffer.alloc(64 * 64 * 4);
        for (let i = 0; i < maskRaw64.length; i++) maskRaw64[i] = (i * 131) & 0xff;
        const [source64, validMask64, paidAnswer] = await Promise.all([
          solidPng(64, 64, [10, 20, 30, 255]),
          sharp(maskRaw64, { raw: { width: 64, height: 64, channels: 4 } }).png().toBuffer(),
          solidPng(64, 64, [210, 120, 30, 255]),
        ]);
        // Corrupt IDAT payload after IHDR so metadata() sees 64x64, provider is called once, and joining fails on pixel decode.
        const corruptMask = Buffer.from(validMask64);
        corruptMask[Math.floor(corruptMask.length / 2)] ^= 0xff;
        let calls = 0;
        const post = makeServer((async () => {
          calls++;
          return Response.json({ data: [{ b64_json: paidAnswer.toString('base64') }] });
        }) as unknown as typeof fetch);

        const res = await post({
          prompt: `failed joining seed-${ctx.seed}`,
          sourceBase64: source64.toString('base64'),
          maskBase64: corruptMask.toString('base64'),
        });
        if (!res || res.status !== 201) {
          const text = res ? await res.text() : 'no-response';
          record('C3 failed joining keeps paid answer', false, `status=${res?.status ?? 0} calls=${calls} body=${text}`);
        } else {
          const body = (await res.json()) as {
            ok: boolean;
            knowledgeId?: string;
            composited?: boolean;
            compositeError?: string;
          };
          const savedPath = body.knowledgeId ? join(ctx.universeRoot, body.knowledgeId) : '';
          const saved = savedPath && existsSync(savedPath) ? await readFile(savedPath) : Buffer.alloc(0);
          const ok =
            calls === 1 &&
            body.ok === true &&
            body.composited === false &&
            typeof body.compositeError === 'string' &&
            body.compositeError.length > 0 &&
            saved.equals(paidAnswer);
          record(
            'C3 failed joining keeps paid answer',
            ok,
            `calls=${calls} composited=${String(body.composited)} savedMatchesPaid=${saved.equals(paidAnswer)}`,
          );
        }
      }

      // E1: Very small source (3x1) with 1536x1024 answer
      {
        const sourceSmall = await sharp(
          Buffer.from([10, 20, 30, 255, 40, 50, 60, 255, 70, 80, 90, 255]),
          { raw: { width: 3, height: 1, channels: 4 } },
        ).png().toBuffer();
        const maskSmall = await sharp(
          Buffer.from([0, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 255]),
          { raw: { width: 3, height: 1, channels: 4 } },
        ).png().toBuffer();
        const answerBig = await solidPng(1536, 1024, [200, 210, 220, 255]);
        const post = makeServer((async () =>
          Response.json({ data: [{ b64_json: answerBig.toString('base64') }] })) as unknown as typeof fetch);

        const res = await post({
          prompt: `small source seed-${ctx.seed}`,
          sourceBase64: sourceSmall.toString('base64'),
          maskBase64: maskSmall.toString('base64'),
          size: '1536x1024',
        });
        if (!res || res.status !== 201) {
          record('E1 very small source', false, `status=${res?.status ?? 0}`);
        } else {
          const body = (await res.json()) as { knowledgeId: string };
          const saved = await readFile(join(ctx.universeRoot, body.knowledgeId));
          const meta = await sharp(saved).metadata();
          const pixels = [...(await sharp(saved).ensureAlpha().raw().toBuffer())];
          const expected = [10, 20, 30, 255, 200, 210, 220, 255, 70, 80, 90, 255];
          const ok = meta.width === 3 && meta.height === 1 && JSON.stringify(pixels) === JSON.stringify(expected);
          record('E1 very small source', ok, `dims=${meta.width}x${meta.height} pixels=${pixels.join(',')}`);
        }
      }

      // E2: Damaged answer -> original stays (no file written) and error says so
      {
        const [source8, mask8] = await Promise.all([
          solidPng(8, 8, [10, 20, 30, 255]),
          solidPng(8, 8, [0, 0, 0, 0]),
        ]);
        let calls = 0;
        const post = makeServer((async () => {
          calls++;
          return Response.json({ data: [{ b64_json: Buffer.from('damaged-not-a-png').toString('base64') }] });
        }) as unknown as typeof fetch);

        const res = await post({
          prompt: `damaged answer seed-${ctx.seed}`,
          sourceBase64: source8.toString('base64'),
          maskBase64: mask8.toString('base64'),
        });
        const body = res ? ((await res.json()) as { ok?: boolean; error?: string; reason?: string; knowledgeId?: string }) : {};
        const ok =
          !!res &&
          res.status === 400 &&
          calls === 1 &&
          body.ok === false &&
          !body.knowledgeId &&
          typeof body.reason === 'string' &&
          /damaged/i.test(body.reason);
        record('E2 damaged answer error', ok, `status=${res?.status ?? 0} calls=${calls} reason=${body.reason ?? ''}`);
      }

      // E3: Colour profile + 16 bits both kept even when answer dimensions differ
      {
        const raw16 = new Uint16Array(4 * 2 * 4);
        for (let i = 0; i < 8; i++) {
          raw16[i * 4] = 0x1234;
          raw16[i * 4 + 1] = 0x5678;
          raw16[i * 4 + 2] = 0x9abc;
          raw16[i * 4 + 3] = 0xffff;
        }
        const source16P3 = await sharp(raw16, { raw: { width: 4, height: 2, channels: 4 } })
          .toColourspace('rgb16')
          .withIccProfile('p3')
          .png()
          .toBuffer();
        const maskBuf = Buffer.alloc(4 * 2 * 4);
        for (let i = 0; i < 8; i++) {
          maskBuf[i * 4 + 3] = i === 1 ? 0 : 255;
        }
        const mask16P3 = await sharp(maskBuf, { raw: { width: 4, height: 2, channels: 4 } }).png().toBuffer();
        const answer8 = await solidPng(16, 16, [40, 50, 60, 255]);
        const post = makeServer((async () =>
          Response.json({ data: [{ b64_json: answer8.toString('base64') }] })) as unknown as typeof fetch);

        const res = await post({
          prompt: `16bit p3 seed-${ctx.seed}`,
          sourceBase64: source16P3.toString('base64'),
          maskBase64: mask16P3.toString('base64'),
        });
        if (!res || res.status !== 201) {
          record('E3 16-bit and ICC profile kept', false, `status=${res?.status ?? 0}`);
        } else {
          const body = (await res.json()) as { knowledgeId: string };
          const saved = await readFile(join(ctx.universeRoot, body.knowledgeId));
          const meta = await sharp(saved).metadata();
          const pixels16 = await sharp(saved).toColourspace('rgb16').keepIccProfile().raw({ depth: 'ushort' }).toBuffer();
          const first = [...new Uint16Array(pixels16.buffer, pixels16.byteOffset, 4)];
          const ok =
            meta.hasProfile === true &&
            meta.bitsPerSample === 16 &&
            JSON.stringify(first) === JSON.stringify([0x1234, 0x5678, 0x9abc, 0xffff]);
          record(
            'E3 16-bit and ICC profile kept',
            ok,
            `hasProfile=${String(meta.hasProfile)} bits=${meta.bitsPerSample} first=${first.join(',')}`,
          );
        }
      }

      // C4: the folder cannot be written; the finished picture still comes back, so nobody pays for it again
      {
        const blocked = join(ctx.universeRoot, `no-folder-${ctx.seed}`);
        await writeFile(blocked, 'a file stands where the folder should be');
        const [source, mask, answer] = await Promise.all([
          solidPng(8, 8, [1, 2, 3, 255]), solidPng(8, 8, [0, 0, 0, 0]), solidPng(1024, 1024, [200, 210, 220, 255]),
        ]);
        let calls = 0;
        const post = makeServer((async () => {
          calls++;
          return Response.json({ data: [{ b64_json: answer.toString('base64') }] });
        }) as unknown as typeof fetch, blocked);
        const res = await post({ prompt: `blocked seed-${ctx.seed}`, sourceBase64: source.toString('base64'), maskBase64: mask.toString('base64') });
        const body = (await res?.json()) as { error?: string; imageBase64?: string } | undefined;
        const size = body?.imageBase64 ? await sharp(Buffer.from(body.imageBase64, 'base64')).metadata() : undefined;
        record('C4 failed save brings the paid picture along', res?.status === 500 && body?.error === 'vault_write_failed' && calls === 1 && size?.width === 8 && size?.height === 8,
          `status=${res?.status ?? 0} calls=${calls} picture=${size?.width ?? 0}x${size?.height ?? 0}`);
      }

      const failed = checks.filter((c) => !c.ok);
      if (failed.length > 0) {
        return simWorldFailure(failed.map((f) => `${f.label}: ${f.detail}`).join(' | '));
      }
      ctx.recorder.event('simkit.metric', { tasks: checks.length, completed: checks.length, hints: 0, calls: 1 });
      return { ok: true };
    },
  },
];
