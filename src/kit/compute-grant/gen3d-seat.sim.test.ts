// GRANT-MESHY-IN-CODEX · ATELIER-MCP-SURFACE-MIN C1 — the gen3d seat path: a photo on the device → the relay (Meshy image → 3D,
// key on the relay) → a GLB file next to the photo. 🔗 내부 문서 `COMPUTE-GRANT` §9j · No shadow mode.
import { describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'node:fs';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { downloadModel, readSeats, redeemCode, runGen3dOnSeat, runOnSeat } from './client.js';
import { parseGrantPolicy } from './policy.js';
import { meshyAdapter } from './providers.js';
import { makeGrantRelay, type GrantAuditRow } from './relay.js';
import { GrantStore } from './store.js';

const KEY = 'msy_SIMKEY0123456789abcdefINSTRUCTORSECRET';
const RELAY = 'http://relay.test';
// 출처: 내부 문서 `COMPUTE-GRANT` §9j sim fixture — the shipped image-to-3d-meshy job (30 credits ≈ $0.60 · v1 image-to-3d · GLB)
const policy = parseGrantPolicy({ relay: { redeem_per_peer_per_min: 50 }, jobs: { 'image-to-3d-meshy': { provider: 'meshy', meshy_task: 'image-to-3d', image: 'meshy-7.5', meshy_max_faces: 300_000, meshy_pbr: true, meshy_texture_resolution: '4k', max_seconds: 120, usd_per_run: 0.6, max_body_bytes: 5596504, output_fields: ['taskId', 'modelUrl', 'thumbnailUrl', 'format'] } } });
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(400, 7)]);
const GLB = Buffer.concat([Buffer.from('glTF'), Buffer.alloc(60, 1)]);

function world(perSeat = 1_200_000, jobPolicy = policy) {
  let clock = Date.parse('2027-01-04T01:00:00Z');
  const now = () => clock;
  const created: Array<{ path: string; body: any; auth: string }> = [];
  const meshyFetch = async (url: string, init: RequestInit): Promise<Response> => {
    const u = new URL(url);
    if (init.method === 'POST' && u.pathname === '/openapi/v1/image-to-3d') { created.push({ path: u.pathname, body: JSON.parse(String(init.body)), auth: new Headers(init.headers).get('authorization') ?? '' }); return Response.json({ result: `0193-img-${created.length}` }, { status: 202 }); }
    const m = /^\/openapi\/v1\/image-to-3d\/(.+)$/.exec(u.pathname);
    if (m) return Response.json({ id: m[1], status: 'SUCCEEDED', model_urls: { glb: `https://assets.meshy.test/${m[1]}/model.glb?Signature=x` }, thumbnail_url: `https://assets.meshy.test/${m[1]}/p.png` });
    return new Response('nf', { status: 404 });
  };
  const store = new GrantStore(':memory:', () => new Date(now()));
  const audit: GrantAuditRow[] = [];
  const relay = makeGrantRelay({ store, policy: () => jobPolicy, adapters: { meshy: meshyAdapter({ fetch: meshyFetch, sleep: async (ms) => { clock += ms; }, now, pollMs: 1000, apiBase: 'https://api.meshy.test' }) }, keyFor: async () => KEY, peer: () => 'p', record: (r) => audit.push(r), now });
  const downloads: Array<{ url: string; auth: string | null }> = [];
  // the device side: the relay for relay URLs · the provider's file host for the signed link
  const device = async (url: string, init?: RequestInit) => {
    if (url.startsWith(RELAY)) return relay.handle(new Request(url, init));
    downloads.push({ url, auth: new Headers(init?.headers).get('authorization') });
    return new Response(GLB, { status: 200, headers: { 'content-type': 'model/gltf-binary' } });
  };
  // 출처: 내부 문서 `COMPUTE-GRANT` §9j sim fixture — a class 3D grant ($5 budget · the seat share from the scene)
  const grant = store.createGrant({ label: 'Class 3D', provider: 'meshy', secretRef: 'meshy-class', budgetMicros: 5_000_000, perSeatMicros: perSeat, expiresAt: '2027-01-04T14:59:59.000Z', allow: ['image-to-3d-meshy'], runsPerHour: 20, concurrent: 1 });
  const code = store.share(grant.id, 5, null).code;
  const dir = mkdtempSync(join(tmpdir(), 'gen3d-seat-'));
  const work = join(dir, 'work'); mkdirSync(work);
  const photo = join(work, 'booth photo.jpg'); writeFileSync(photo, JPEG);
  const seatsPath = join(dir, 'seats.json');
  return { store, audit, grant, code, dir, work, photo, seatsPath, created, downloads, device, now };
}

describe('gen3d seat path — photo → relay (Meshy image → 3D) → GLB next to the photo', () => {
  test('one run: Meshy gets the photo as a JPEG data URI with the class model · the GLB lands in the folder · the seat pays $0.60 · no key or token leaks', async () => {
    const w = world();
    expect((await redeemCode(`${RELAY}/g/${w.code}`, { install: 'install-a-0000', name: 'a', seatsPath: w.seatsPath, fetch: w.device })).ok).toBe(true);
    const r = await runGen3dOnSeat({ seatsPath: w.seatsPath, imagePath: w.photo, job: 'image-to-3d-meshy', outDir: w.work, fetch: w.device, now: w.now });
    expect(r).toMatchObject({ ok: true, job: 'image-to-3d-meshy', left: '$0.60', glbPath: join(w.work, 'booth photo.glb') });
    expect(readFileSync((r as { glbPath: string }).glbPath).subarray(0, 4).toString()).toBe('glTF');
    expect(w.created[0]!.body).toMatchObject({ ai_model: 'meshy-7.5', should_texture: true, enable_pbr: true, texture_resolution: '4k', target_formats: ['glb'], should_remesh: true, target_polycount: 300_000 });
    expect(String(w.created[0]!.body.image_url).startsWith('data:image/jpeg;base64,/9j/')).toBe(true);
    expect(w.created[0]!.auth).toBe(`Bearer ${KEY}`);
    // the provider's signed link is fetched without the seat token (it goes only to the seat's own relay)
    expect(w.downloads[0]!.auth).toBeNull();
    const token = readSeats(w.seatsPath)[0]!.token;
    expect(JSON.stringify(r)).not.toContain(token);
    expect(JSON.stringify(w.audit)).not.toContain(KEY);
  });

  test('a second run does not overwrite the first GLB · the share used up → no-credit before Meshy is called', async () => {
    const w = world(1_200_000);
    await redeemCode(`${RELAY}/g/${w.code}`, { install: 'install-a-0000', name: 'a', seatsPath: w.seatsPath, fetch: w.device });
    const a = await runGen3dOnSeat({ seatsPath: w.seatsPath, imagePath: w.photo, job: 'image-to-3d-meshy', outDir: w.work, fetch: w.device, now: w.now });
    const b = await runGen3dOnSeat({ seatsPath: w.seatsPath, imagePath: w.photo, job: 'image-to-3d-meshy', outDir: w.work, fetch: w.device, now: w.now });
    expect((b as { glbPath: string }).glbPath).toBe(join(w.work, 'booth photo-1.glb'));
    expect(existsSync((a as { glbPath: string }).glbPath)).toBe(true);
    const c = await runGen3dOnSeat({ seatsPath: w.seatsPath, imagePath: w.photo, job: 'image-to-3d-meshy', outDir: w.work, fetch: w.device, now: w.now });
    expect(c).toMatchObject({ ok: false, refusal: 'no-credit' });
    expect(w.created).toHaveLength(2);
  });

  // review r1 (#46494): Codex and Atelier are two processes — another one can make the same name between a «does it exist?» check
  // and the write. The scene holds that window open: the name is taken while an existence check would still say «free».
  test('another app takes the same name at the same moment → this run gets the next name · the other file keeps its bytes', async () => {
    const w = world();
    await redeemCode(`${RELAY}/g/${w.code}`, { install: 'install-a-0000', name: 'a', seatsPath: w.seatsPath, fetch: w.device });
    const other = join(w.work, 'booth photo.glb');
    writeFileSync(other, 'OTHER-APP');
    const lie = spyOn(fs, 'existsSync').mockReturnValue(false);
    try {
      const r = await runGen3dOnSeat({ seatsPath: w.seatsPath, imagePath: w.photo, job: 'image-to-3d-meshy', outDir: w.work, fetch: w.device, now: w.now });
      expect(r).toMatchObject({ ok: true, glbPath: join(w.work, 'booth photo-1.glb') });
    } finally { lie.mockRestore(); }
    expect(readFileSync(other, 'utf8')).toBe('OTHER-APP');
    expect(readFileSync(join(w.work, 'booth photo-1.glb')).subarray(0, 4).toString()).toBe('glTF');
  });

  // review r1 (#46494): both ways the download can break after a paid run — the request itself, or reading its body — give a named
  // refusal; the run was paid once (Meshy made the model) and no file is left half-written next to the photo
  const seatLeft = async (w: ReturnType<typeof world>) => {
    const token = readSeats(w.seatsPath)[0]!.token;
    const me = await w.device(`${RELAY}/v1/grant/me`, { headers: { authorization: `Bearer ${token}` } });
    return ((await me.json()) as { badge: { left: string } }).badge.left;
  };
  const glbs = (dir: string) => fs.readdirSync(dir).filter((f) => f.endsWith('.glb'));
  for (const where of ['request', 'body'] as const) {
    test(`client.ts runGen3dOnSeat → downloadModel: the download breaks after the paid run (${where}) → engine-unavailable · charged once · no file`, async () => {
      const w = world();
      await redeemCode(`${RELAY}/g/${w.code}`, { install: 'install-a-0000', name: 'a', seatsPath: w.seatsPath, fetch: w.device });
      const broken = async (url: string, init?: RequestInit) => {
        if (url.startsWith(RELAY)) return w.device(url, init);
        if (where === 'request') throw new Error('connection reset');
        return { ok: true, status: 200, arrayBuffer: async () => { throw new Error('stream aborted'); } } as unknown as Response;
      };
      const r = await runGen3dOnSeat({ seatsPath: w.seatsPath, imagePath: w.photo, job: 'image-to-3d-meshy', outDir: w.work, fetch: broken, now: w.now });
      expect(r).toMatchObject({ ok: false, refusal: 'engine-unavailable' });
      expect(w.created).toHaveLength(1);
      expect(await seatLeft(w)).toBe('$0.60');
      expect(glbs(w.work)).toEqual([]);
    });
  }

  test('client.ts downloadModel itself: request rejects · body rejects · non-2xx → engine-unavailable (no throw) · the seat token only to its own relay', async () => {
    const seat = { relay: RELAY, token: 'egs_SEATTOKEN_SIM' };
    const sent: Array<string | null> = [];
    const ok = await downloadModel('https://assets.meshy.test/t/model.glb', seat, async (_u, init) => { sent.push(new Headers(init?.headers).get('authorization')); return new Response(GLB); });
    expect(ok).toMatchObject({ ok: true });
    expect((ok as { bytes: Buffer }).bytes.subarray(0, 4).toString()).toBe('glTF');
    await downloadModel(`${RELAY}/v1/grant/files/f1`, seat, async (_u, init) => { sent.push(new Headers(init?.headers).get('authorization')); return new Response(GLB); });
    expect(sent).toEqual([null, 'Bearer egs_SEATTOKEN_SIM']);
    const cases: Array<(u: string, i?: RequestInit) => Promise<Response>> = [
      async () => { throw new Error('connection reset'); },
      async () => ({ ok: true, status: 200, arrayBuffer: async () => { throw new Error('stream aborted'); } }) as unknown as Response,
      async () => new Response('gone', { status: 410 }),
    ];
    for (const f of cases) expect(await downloadModel('https://assets.meshy.test/t/model.glb', seat, f)).toMatchObject({ ok: false, refusal: 'engine-unavailable' });
  });

  // review r1 (#46494): the photo cap holds on the decoded bytes before Meshy is asked — the relay body cap alone lets a photo a few KB
  // over through (it counts base64 plus JSON)
  test('photo size boundary through the real relay handler → Meshy adapter (only the provider fetch is faked): exactly 4 MiB → provider called once · 4 MiB + 1 byte → refused, provider 0 calls, nothing charged', async () => {
    // 출처: 내부 문서 `COMPUTE-GRANT` §9j sim fixture — the shipped image-to-3d-meshy max_image_bytes (4 MiB) and its body cap
    const capped = parseGrantPolicy({ relay: { redeem_per_peer_per_min: 50 }, jobs: { 'image-to-3d-meshy': { provider: 'meshy', meshy_task: 'image-to-3d', image: 'meshy-7.5', max_seconds: 120, usd_per_run: 0.6, max_image_bytes: 4194304, max_body_bytes: 5596504, output_fields: ['taskId', 'modelUrl', 'thumbnailUrl', 'format'] } } });
    const w = world(1_200_000, capped);
    await redeemCode(`${RELAY}/g/${w.code}`, { install: 'install-a-0000', name: 'a', seatsPath: w.seatsPath, fetch: w.device });
    const jpeg = (size: number) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(size - 4, 7)]);
    // 출처: 내부 문서 `COMPUTE-GRANT` §9j sim fixture — one byte over the shipped 4 MiB photo cap
    const over = join(w.work, 'over.jpg'); writeFileSync(over, jpeg(4194304 + 1));
    // the relay handler itself (POST /v1/grant/run → hold → Meshy adapter): refused before the provider, settled at 0
    const direct = await runOnSeat(readSeats(w.seatsPath)[0]!, 'image-to-3d-meshy', { image_b64: fs.readFileSync(over).toString('base64') }, w.device);
    expect(direct.ok).toBe(false);
    expect(w.created).toHaveLength(0);
    expect(w.audit.filter((a) => a.event === 'run').at(-1)).toMatchObject({ job: 'image-to-3d-meshy', costMicros: 0 });
    const r = await runGen3dOnSeat({ seatsPath: w.seatsPath, imagePath: over, job: 'image-to-3d-meshy', outDir: w.work, fetch: w.device, now: w.now });
    expect(r).toMatchObject({ ok: false, refusal: 'bad-image' });
    expect(w.created).toHaveLength(0);
    expect(await seatLeft(w)).toBe('$1.20');
    // 출처: 내부 문서 `COMPUTE-GRANT` §9j sim fixture — exactly the shipped 4 MiB photo cap
    const exact = join(w.work, 'exact.jpg'); writeFileSync(exact, jpeg(4194304));
    const ok = await runGen3dOnSeat({ seatsPath: w.seatsPath, imagePath: exact, job: 'image-to-3d-meshy', outDir: w.work, fetch: w.device, now: w.now });
    expect(ok).toMatchObject({ ok: true, glbPath: join(w.work, 'exact.glb') });
    expect(w.created).toHaveLength(1);
  });

  test('not a photo → bad-image (no charge) · no seat for the job → no-credit · the session ended → seat-ended', async () => {
    const w = world();
    expect(await runGen3dOnSeat({ seatsPath: w.seatsPath, imagePath: w.photo, job: 'image-to-3d-meshy', outDir: w.work, fetch: w.device, now: w.now })).toMatchObject({ ok: false, refusal: 'no-credit' });
    await redeemCode(`${RELAY}/g/${w.code}`, { install: 'install-a-0000', name: 'a', seatsPath: w.seatsPath, fetch: w.device });
    const txt = join(w.work, 'notes.jpg'); writeFileSync(txt, 'hello, not an image at all — just text bytes');
    expect(await runGen3dOnSeat({ seatsPath: w.seatsPath, imagePath: txt, job: 'image-to-3d-meshy', outDir: w.work, fetch: w.device, now: w.now })).toMatchObject({ ok: false, refusal: 'bad-image' });
    expect(w.created).toHaveLength(0);
    expect(w.store.committed(w.grant.id)).toBe(0);
    w.store.revokeGrant(w.grant.id);
    expect(await runGen3dOnSeat({ seatsPath: w.seatsPath, imagePath: w.photo, job: 'image-to-3d-meshy', outDir: w.work, fetch: w.device, now: w.now })).toMatchObject({ ok: false, refusal: 'seat-ended' });
  });
});
