import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { handleImageEdit } from '../src/nexus/api/image-generate.js';

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'elanous-masked-edit-')); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

async function png(bytes: number[], width = 3): Promise<Buffer> {
  return sharp(Buffer.from(bytes), { raw: { width, height: 1, channels: 4 } }).png().toBuffer();
}

test('masked edit preserves every unpainted pixel in the saved image', async () => {
  const source = await png([10, 20, 30, 255, 40, 50, 60, 255, 70, 80, 90, 255]);
  const mask = await png([0, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 255]);
  const edited = await png([200, 201, 202, 255, 203, 204, 205, 255, 206, 207, 208, 255]);
  const res = await handleImageEdit(new Request('http://localhost/v1/image/edit', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: 'paint center', sourceBase64: source.toString('base64'), maskBase64: mask.toString('base64') }),
  }), {
    vault: { root, label: 'test', isSimulated: true }, openaiApiKey: () => 'test-key',
    fetchFn: (async () => Response.json({ data: [{ b64_json: edited.toString('base64') }] })) as unknown as typeof fetch,
  });
  expect(res.status).toBe(201);
  const body = await res.json() as { knowledgeId: string };
  const pixels = await sharp(readFileSync(join(root, body.knowledgeId))).ensureAlpha().raw().toBuffer();
  expect([...pixels]).toEqual([10, 20, 30, 255, 203, 204, 205, 255, 70, 80, 90, 255]);
});

test('masked edit preserves transparent unpainted pixel channels', async () => {
  const source = await png([25, 50, 75, 0, 40, 50, 60, 255], 2);
  const mask = await png([0, 0, 0, 255, 0, 0, 0, 0], 2);
  const edited = await png([200, 201, 202, 255, 203, 204, 205, 255], 2);
  const res = await handleImageEdit(new Request('http://localhost/v1/image/edit', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: 'paint', sourceBase64: source.toString('base64'), maskBase64: mask.toString('base64') }),
  }), {
    vault: { root, label: 'test', isSimulated: true }, openaiApiKey: () => 'test-key',
    fetchFn: (async () => Response.json({ data: [{ b64_json: edited.toString('base64') }] })) as unknown as typeof fetch,
  });
  expect(res.status).toBe(201);
  const body = await res.json() as { knowledgeId: string };
  const pixels = await sharp(readFileSync(join(root, body.knowledgeId))).ensureAlpha().raw().toBuffer();
  expect([...pixels]).toEqual([25, 50, 75, 0, 203, 204, 205, 255]);
});

test('masked edit preserves 16-bit unpainted source samples', async () => {
  const source = await sharp(new Uint16Array([0x1234, 0x5678, 0x9abc, 0xffff, 1, 2, 3, 0xffff]), {
    raw: { width: 2, height: 1, channels: 4 },
  }).toColourspace('rgb16').png().toBuffer();
  const mask = await png([0, 0, 0, 255, 0, 0, 0, 0], 2);
  const edited = await png([10, 20, 30, 255, 40, 50, 60, 255], 2);
  const res = await handleImageEdit(new Request('http://localhost/v1/image/edit', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: 'paint', sourceBase64: source.toString('base64'), maskBase64: mask.toString('base64') }),
  }), {
    vault: { root, label: 'test', isSimulated: true }, openaiApiKey: () => 'test-key',
    fetchFn: (async () => Response.json({ data: [{ b64_json: edited.toString('base64') }] })) as unknown as typeof fetch,
  });
  expect(res.status).toBe(201);
  const body = await res.json() as { knowledgeId: string };
  const saved = readFileSync(join(root, body.knowledgeId));
  expect((await sharp(saved).metadata()).bitsPerSample).toBe(16);
  const pixels = await sharp(saved).toColourspace('rgb16').raw({ depth: 'ushort' }).toBuffer();
  expect([...new Uint16Array(pixels.buffer, pixels.byteOffset, pixels.byteLength / 2)].slice(0, 4)).toEqual([
    0x1234, 0x5678, 0x9abc, 0xffff,
  ]);
  const painted = await sharp(saved).toColourspace('srgb').ensureAlpha().raw().toBuffer();
  expect([...painted.subarray(4, 8)]).toEqual([40, 50, 60, 255]);
});

test('masked edit preserves Display P3 unpainted samples', async () => {
  const source = await sharp(Buffer.from([255, 0, 0, 255, 0, 255, 0, 255]), { raw: { width: 2, height: 1, channels: 4 } }).withIccProfile('p3').png().toBuffer();
  const mask = await png([0, 0, 0, 255, 0, 0, 0, 0], 2);
  const edited = await png([10, 20, 30, 255, 40, 50, 60, 255], 2);
  const res = await handleImageEdit(new Request('http://localhost/v1/image/edit', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: 'paint', sourceBase64: source.toString('base64'), maskBase64: mask.toString('base64') }),
  }), {
    vault: { root, label: 'test', isSimulated: true }, openaiApiKey: () => 'test-key',
    fetchFn: (async () => Response.json({ data: [{ b64_json: edited.toString('base64') }] })) as unknown as typeof fetch,
  });
  expect(res.status).toBe(201);
  const body = await res.json() as { knowledgeId: string };
  const saved = readFileSync(join(root, body.knowledgeId));
  expect((await sharp(saved).metadata()).hasProfile).toBe(true);
  const pixels = await sharp(saved).keepIccProfile().ensureAlpha().raw().toBuffer();
  expect([...pixels.subarray(0, 4)]).toEqual([234, 51, 34, 255]);
});

test('masked edit preserves 16-bit Display P3 unpainted samples', async () => {
  const source = await sharp(new Uint16Array([0x1234, 0x5678, 0x9abc, 0xffff, 1, 2, 3, 0xffff]), {
    raw: { width: 2, height: 1, channels: 4 },
  }).toColourspace('rgb16').withIccProfile('p3').png().toBuffer();
  const mask = await png([0, 0, 0, 255, 0, 0, 0, 0], 2);
  const edited = await png([10, 20, 30, 255, 40, 50, 60, 255], 2);
  const res = await handleImageEdit(new Request('http://localhost/v1/image/edit', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: 'paint', sourceBase64: source.toString('base64'), maskBase64: mask.toString('base64') }),
  }), {
    vault: { root, label: 'test', isSimulated: true }, openaiApiKey: () => 'test-key',
    fetchFn: (async () => Response.json({ data: [{ b64_json: edited.toString('base64') }] })) as unknown as typeof fetch,
  });
  expect(res.status).toBe(201);
  const body = await res.json() as { knowledgeId: string };
  const saved = readFileSync(join(root, body.knowledgeId));
  const metadata = await sharp(saved).metadata();
  expect(metadata.hasProfile).toBe(true);
  expect(metadata.bitsPerSample).toBe(16);
  const pixels = await sharp(saved).toColourspace('rgb16').keepIccProfile().raw({ depth: 'ushort' }).toBuffer();
  expect([...new Uint16Array(pixels.buffer, pixels.byteOffset, pixels.byteLength / 2)].slice(0, 4)).toEqual([0x1234, 0x5678, 0x9abc, 0xffff]);
});

test('empty mask is refused without invoking the provider', async () => {
  let called = false;
  const res = await handleImageEdit(new Request('http://localhost/v1/image/edit', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: 'paint', sourceBase64: 'AA==', maskBase64: '' }),
  }), {
    vault: { root, label: 'test', isSimulated: true }, openaiApiKey: () => 'test-key',
    fetchFn: (async () => { called = true; throw new Error('unexpected provider call'); }) as unknown as typeof fetch,
  });
  expect(res.status).toBe(400);
  expect(called).toBe(false);
  expect(readdirSync(root)).toEqual([]);
});

test('mismatched mask dimensions fail without invoking the provider or saving an edited image', async () => {
  let calls = 0;
  const source = await png([10, 20, 30, 255, 40, 50, 60, 255, 70, 80, 90, 255]);
  const mask = await png([0, 0, 0, 0], 1);
  const res = await handleImageEdit(new Request('http://localhost/v1/image/edit', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: 'paint', sourceBase64: source.toString('base64'), maskBase64: mask.toString('base64') }),
  }), {
    vault: { root, label: 'test', isSimulated: true }, openaiApiKey: () => 'test-key',
    fetchFn: (async () => { calls++; return Response.json({ data: [{ b64_json: source.toString('base64') }] }); }) as unknown as typeof fetch,
  });
  expect(res.status).toBe(400);
  expect(calls).toBe(0);
  expect((await res.json() as { error: string }).error).toBe('image_mask_composite_failed');
  expect(readdirSync(root)).toEqual([]);
});

test('1600x900 source with 1536x1024 answer produces 1600x900 unchanged outside the mark', async () => {
  const w = 1600;
  const h = 900;
  const srcRaw = Buffer.alloc(w * h * 4);
  const maskRaw = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const off = (y * w + x) * 4;
      srcRaw[off] = 12; srcRaw[off + 1] = 34; srcRaw[off + 2] = 56; srcRaw[off + 3] = 255;
      maskRaw[off + 3] = (x >= 200 && x < 300 && y >= 150 && y < 250) ? 0 : 255;
    }
  }
  const ansRaw = Buffer.alloc(1536 * 1024 * 4);
  for (let i = 0; i < 1536 * 1024; i++) {
    const off = i * 4;
    ansRaw[off] = 200; ansRaw[off + 1] = 210; ansRaw[off + 2] = 220; ansRaw[off + 3] = 255;
  }
  const [source, mask, answer] = await Promise.all([
    sharp(srcRaw, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer(),
    sharp(maskRaw, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer(),
    sharp(ansRaw, { raw: { width: 1536, height: 1024, channels: 4 } }).png().toBuffer(),
  ]);
  const res = await handleImageEdit(new Request('http://localhost/v1/image/edit', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: 'paint', sourceBase64: source.toString('base64'), maskBase64: mask.toString('base64'), size: '1536x1024' }),
  }), {
    vault: { root, label: 'test', isSimulated: true }, openaiApiKey: () => 'test-key',
    fetchFn: (async () => Response.json({ data: [{ b64_json: answer.toString('base64') }] })) as unknown as typeof fetch,
  });
  expect(res.status).toBe(201);
  const body = await res.json() as { knowledgeId: string };
  const saved = readFileSync(join(root, body.knowledgeId));
  const meta = await sharp(saved).metadata();
  expect(meta.width).toBe(1600);
  expect(meta.height).toBe(900);
  const out = await sharp(saved).ensureAlpha().raw().toBuffer();
  expect([...out.subarray((10 * w + 10) * 4, (10 * w + 10) * 4 + 4)]).toEqual([12, 34, 56, 255]);
  expect([...out.subarray((200 * w + 250) * 4, (200 * w + 250) * 4 + 4)]).toEqual([200, 210, 220, 255]);
});

test('failed joining keeps the paid answer and sends no second request', async () => {
  const maskRaw = Buffer.alloc(64 * 64 * 4);
  for (let i = 0; i < maskRaw.length; i++) maskRaw[i] = (i * 131) & 0xff;
  const [source, validMask, paidAnswer] = await Promise.all([
    sharp(Buffer.alloc(64 * 64 * 4, 20), { raw: { width: 64, height: 64, channels: 4 } }).png().toBuffer(),
    sharp(maskRaw, { raw: { width: 64, height: 64, channels: 4 } }).png().toBuffer(),
    sharp(Buffer.alloc(64 * 64 * 4, 210), { raw: { width: 64, height: 64, channels: 4 } }).png().toBuffer(),
  ]);
  const corruptMask = Buffer.from(validMask);
  corruptMask[Math.floor(corruptMask.length / 2)] ^= 0xff;
  let calls = 0;
  const res = await handleImageEdit(new Request('http://localhost/v1/image/edit', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: 'paint', sourceBase64: source.toString('base64'), maskBase64: corruptMask.toString('base64') }),
  }), {
    vault: { root, label: 'test', isSimulated: true }, openaiApiKey: () => 'test-key',
    fetchFn: (async () => { calls++; return Response.json({ data: [{ b64_json: paidAnswer.toString('base64') }] }); }) as unknown as typeof fetch,
  });
  expect(res.status).toBe(201);
  expect(calls).toBe(1);
  const body = await res.json() as { ok: boolean; knowledgeId: string; composited?: boolean; compositeError?: string };
  expect(body.ok).toBe(true);
  expect(body.composited).toBe(false);
  expect(typeof body.compositeError).toBe('string');
  expect(readFileSync(join(root, body.knowledgeId)).equals(paidAnswer)).toBe(true);
});

test('damaged paid answer leaves vault untouched and returns an error saying so', async () => {
  const [source, mask] = await Promise.all([
    png([10, 20, 30, 255, 40, 50, 60, 255], 2),
    png([0, 0, 0, 255, 0, 0, 0, 0], 2),
  ]);
  let calls = 0;
  const res = await handleImageEdit(new Request('http://localhost/v1/image/edit', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: 'paint', sourceBase64: source.toString('base64'), maskBase64: mask.toString('base64') }),
  }), {
    vault: { root, label: 'test', isSimulated: true }, openaiApiKey: () => 'test-key',
    fetchFn: (async () => { calls++; return Response.json({ data: [{ b64_json: Buffer.from('corrupt').toString('base64') }] }); }) as unknown as typeof fetch,
  });
  expect(res.status).toBe(400);
  expect(calls).toBe(1);
  const body = await res.json() as { ok: boolean; error: string; reason: string };
  expect(body.ok).toBe(false);
  expect(body.error).toBe('image_mask_composite_failed');
  expect(body.reason).toContain('damaged');
  expect(readdirSync(root)).toEqual([]);
});
