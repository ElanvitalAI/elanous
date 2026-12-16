import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { serveStudioStdio } from '../../../apps/desktop/src/studio-mcp/entry.js';
import { runStudioImage, studioFixture } from '../../ux-sim/sim-world/desktop/atelier-mcp-surface-min.js';
import { createStudioRegistry } from './registry.js';
import { createSeatImageRunner } from './runner-image.js';
import { createSeatGen3dRunner } from './runner-seat.js';
import { createStudioServer } from './server.js';

test('stdio image saves the relay PNG and returns credit, absent and expired seats never call HTTP', runStudioImage);

const command = createStudioRegistry().get('image')!;

test('invalid prompt, dimensions and workspace escapes fail before the runner', () => studioFixture(async ({ cwd }) => {
  const workspace = join(cwd, 'workspace');
  await mkdir(workspace);
  await symlink(cwd, join(workspace, 'escape'), 'junction');
  let calls = 0;
  const ctx = {
    cwd: workspace, runner: createSeatGen3dRunner({ seatsPath: join(cwd, 'missing') }),
    imageRunner: { async run() { calls++; return { refused: 'engine-unavailable' as const }; } },
  };
  for (const args of [{ prompt: '' }, { prompt: ' ' }, { prompt: 'x', width: 1024 },
    { prompt: 'x', width: 1536, height: 1536 }, { prompt: 'x', size: '1024x1024' }]) {
    expect(await command.run(ctx, args)).toMatchObject({ code: 'bad-prompt' });
  }
  for (const out_dir of ['..', cwd, 'escape/new', '']) {
    expect(await command.run(ctx, { prompt: 'x', out_dir })).toMatchObject({ code: 'bad-path' });
  }
  expect(calls).toBe(0);
}));

test('reject a truncated PNG, discard relay details and keep a valid PNG without a trusted balance', () => studioFixture(async ({ cwd, image }) => {
  const seatsPath = join(cwd, 'seats.json');
  const token = 'synthetic-private-value';
  await writeFile(seatsPath, JSON.stringify({ seats: [{ grant: 'grant_0123456789ab', jobs: [], llm: {}, token, relay: '' }] }));
  let bytes = Buffer.from('89504e47', 'hex');
  const imageRunner = createSeatImageRunner({ seatsPath, fetch: async (_url, init) => {
    if (init?.method === 'GET') return Response.json({ badge: { left: token } });
    return Response.json({ data: [{ b64_json: bytes.toString('base64') }] });
  } });
  const ctx = { cwd, runner: createSeatGen3dRunner({ seatsPath }), imageRunner };
  const args = { prompt: 'paper', out_dir: 'art' };
  expect(await command.run(ctx, args)).toMatchObject({ code: 'engine-unavailable' });
  expect(await readdir(join(cwd, 'art'))).toEqual([]);
  bytes = await readFile(image);
  const result = await command.run(ctx, args);
  expect(result).not.toHaveProperty('left');
  expect(JSON.stringify(result).includes(token)).toBe(false);
  expect(await readFile(String(result.png_path))).toEqual(bytes);
}));

test('runner-image searches multiple seatsPaths in order and runs on the first file with an active LLM seat', () => studioFixture(async ({ cwd, image }) => {
  const emptySeats = join(cwd, 'desktop-seats.json');
  const expiredSeats = join(cwd, 'expired-seats.json');
  const atelierSeats = join(cwd, 'atelier-seats.json');
  const activeToken = 'egs_synthetic_atelier_image_token';
  const expiredToken = 'egs_synthetic_expired_image_token';
  const now = Date.parse('2027-01-04T01:00:00Z');
  await writeFile(expiredSeats, JSON.stringify({
    seats: [{ grant: 'grant_0123456789ab', jobs: [], llm: {}, token: expiredToken, relay: 'http://relay.test', until: '2026-01-01T00:00:00Z' }],
  }));
  await writeFile(atelierSeats, JSON.stringify({
    seats: [{ grant: 'grant_0123456789ac', jobs: [], llm: {}, token: activeToken, relay: 'http://relay.test', until: '2027-01-04T14:59:59Z' }],
  }));
  const bytes = await readFile(image);
  const authHeaders: string[] = [];
  const fetchImpl = async (_url: string, init?: RequestInit) => {
    authHeaders.push(new Headers(init?.headers).get('authorization') ?? '');
    if (init?.method === 'GET') return Response.json({ badge: { left: '$2.50' } });
    return Response.json({ data: [{ b64_json: bytes.toString('base64') }] });
  };

  // First file absent, second expired, third active → picks third file.
  const runner = createSeatImageRunner({
    seatsPaths: [emptySeats, expiredSeats, atelierSeats],
    fetch: fetchImpl,
    now: () => now,
  });
  const ctx = { cwd, runner: createSeatGen3dRunner({ seatsPaths: [emptySeats, atelierSeats] }), imageRunner: runner };
  const ok = await command.run(ctx, { prompt: 'paper lantern', out_dir: 'art' });
  expect(ok.left).toBe('$2.50');
  expect(await readFile(String(ok.png_path))).toEqual(bytes);
  expect(authHeaders).toEqual([`Bearer ${activeToken}`, `Bearer ${activeToken}`]);

  // Only absent + expired files → seat-ended with 0 HTTP calls.
  const callsBefore = authHeaders.length;
  const endedRunner = createSeatImageRunner({
    seatsPaths: [emptySeats, expiredSeats],
    fetch: fetchImpl,
    now: () => now,
  });
  const ended = await command.run({ ...ctx, imageRunner: endedRunner }, { prompt: 'paper lantern', out_dir: 'art' });
  expect(ended).toMatchObject({ code: 'seat-ended' });
  expect(authHeaders.length).toBe(callsBefore);
}));

function seatRecord(id: string, token: string, relay = 'http://relay.test') {
  return {
    relay,
    grant: `grant-${id}`,
    seat: `seat-${id}`,
    token,
    from: `class-${id}`,
    jobs: ['llm-key'],
    until: '2027-01-04T14:59:59.000Z',
    redeemedAt: '2027-01-04T00:00:00.000Z',
    llm: { provider: 'fixture', envKey: '', profile: '', providerId: '', model: '' },
  };
}

test('reads seats once so a swap between pick and run never queries another seat badge', () => studioFixture(async ({ cwd, image }) => {
  const seatsPath = join(cwd, 'seats.json');
  const png = await readFile(image);
  const now = () => Date.parse('2027-01-04T01:00:00Z');
  const seatA = seatRecord('a', 'synthetic-token-a');
  const seatB = seatRecord('b', 'synthetic-token-b');
  await writeFile(seatsPath, JSON.stringify({ seats: [seatA], pending: [] }));

  const balances: Record<string, string> = {
    [`Bearer ${seatA.token}`]: '$1.11',
    [`Bearer ${seatB.token}`]: '$2.22',
  };
  const seen: { runAuth: string | null; badgeAuth: string | null } = { runAuth: null, badgeAuth: null };
  const fakeFetch = async (url: string, init?: RequestInit) => {
    const auth = new Headers(init?.headers).get('authorization');
    if (init?.method === 'GET' && url.endsWith('/v1/grant/me')) {
      seen.badgeAuth = auth;
      return Response.json({ badge: { left: balances[auth ?? ''] ?? '$0.00' } });
    }
    seen.runAuth = auth;
    return Response.json({ data: [{ b64_json: png.toString('base64') }] });
  };

  let seatsPathReads = 0;
  let swapped = false;
  const options = {
    get seatsPath() {
      seatsPathReads++;
      if (seatsPathReads === 2 && !swapped) {
        swapped = true;
        // Simulate another process replacing seats.json between two reads.
        writeFileSync(seatsPath, JSON.stringify({ seats: [seatB], pending: [] }));
      }
      return seatsPath;
    },
    fetch: fakeFetch,
    now,
  };

  const imageRunner = createSeatImageRunner(options);
  const ctx = { cwd, runner: createSeatGen3dRunner({ seatsPath }), imageRunner };
  const result = await command.run(ctx, { prompt: 'paper crane', out_dir: 'art' });
  expect(seatsPathReads).toBe(1);
  expect(seen.runAuth).toBe(`Bearer ${seatA.token}`);
  expect(seen.badgeAuth).toBe(seen.runAuth);
  expect(result.left).toBe('$1.11');
  expect(JSON.stringify(result)).not.toContain(seatA.token);
  expect(JSON.stringify(result)).not.toContain(seatB.token);
  expect(await readFile(String(result.png_path))).toEqual(png);
}));

test('U1: two runs against a seats file swapped by the fake relay between calls report each run seat balance', () => studioFixture(async ({ cwd, image }) => {
  const seatsPath = join(cwd, 'seats.json');
  const png = await readFile(image);
  const now = () => Date.parse('2027-01-04T01:00:00Z');
  const seatA = seatRecord('a', 'synthetic-swap-token-a');
  const seatB = seatRecord('b', 'synthetic-swap-token-b');
  await writeFile(seatsPath, JSON.stringify({ seats: [seatA], pending: [] }));

  const balances: Record<string, string> = {
    [`Bearer ${seatA.token}`]: '$4.00',
    [`Bearer ${seatB.token}`]: '$9.00',
  };
  const calls: { method: string; auth: string | null }[] = [];
  let postCount = 0;
  const fakeFetch = async (url: string, init?: RequestInit) => {
    const auth = new Headers(init?.headers).get('authorization');
    const method = init?.method ?? 'GET';
    calls.push({ method, auth });
    if (method === 'GET' && url.endsWith('/v1/grant/me')) {
      return Response.json({ badge: { left: balances[auth ?? ''] ?? '$0.00' } });
    }
    postCount++;
    if (postCount === 1) {
      await writeFile(seatsPath, JSON.stringify({ seats: [seatB], pending: [] }));
    }
    return Response.json({ data: [{ b64_json: png.toString('base64') }] });
  };

  const imageRunner = createSeatImageRunner({ seatsPath, fetch: fakeFetch, now });
  const ctx = { cwd, runner: createSeatGen3dRunner({ seatsPath }), imageRunner };

  const first = await command.run(ctx, { prompt: 'first crane', out_dir: 'art' });
  expect(first.left).toBe('$4.00');
  expect(JSON.stringify(first)).not.toContain(seatA.token);
  expect(JSON.stringify(first)).not.toContain(seatB.token);
  expect(await readFile(String(first.png_path))).toEqual(png);

  const second = await command.run(ctx, { prompt: 'second crane', out_dir: 'art' });
  expect(second.left).toBe('$9.00');
  expect(JSON.stringify(second)).not.toContain(seatA.token);
  expect(JSON.stringify(second)).not.toContain(seatB.token);
  expect(await readFile(String(second.png_path))).toEqual(png);

  expect(calls).toEqual([
    { method: 'POST', auth: `Bearer ${seatA.token}` },
    { method: 'GET', auth: `Bearer ${seatA.token}` },
    { method: 'POST', auth: `Bearer ${seatB.token}` },
    { method: 'GET', auth: `Bearer ${seatB.token}` },
  ]);
}));

test('omits left and keeps the PNG without retrying when result has no seat or badge lookup fails', () => studioFixture(async ({ cwd, image }) => {
  const seatsPath = join(cwd, 'seats.json');
  const png = await readFile(image);
  const now = () => Date.parse('2027-01-04T01:00:00Z');
  const seatA = seatRecord('a', 'synthetic-edge-token-a');
  await writeFile(seatsPath, JSON.stringify({ seats: [seatA], pending: [] }));

  // 1) Result without a seat → omit left, keep PNG, never call badge or retry.
  let noSeatFetchCalls = 0;
  let noSeatRunCalls = 0;
  const noSeatRunner = createSeatImageRunner({
    seatsPath,
    now,
    fetch: async () => {
      noSeatFetchCalls++;
      return Response.json({ badge: { left: '$5.00' } });
    },
    runImage: async (opts) => {
      noSeatRunCalls++;
      await mkdir(opts.outDir, { recursive: true });
      const path = join(opts.outDir, 'no-seat.png');
      await writeFile(path, png);
      return { ok: true as const, path, bytes: png.length };
    },
  });
  const noSeatCtx = { cwd, runner: createSeatGen3dRunner({ seatsPath }), imageRunner: noSeatRunner };
  const noSeatRes = await command.run(noSeatCtx, { prompt: 'origami', out_dir: 'no-seat' });
  expect(noSeatRes).not.toHaveProperty('left');
  expect(noSeatFetchCalls).toBe(0);
  expect(noSeatRunCalls).toBe(1);
  expect(await readFile(String(noSeatRes.png_path))).toEqual(png);

  // 2) Badge returns HTTP 500 after PNG is saved → omit left, keep PNG, no retry.
  let http500Posts = 0;
  const http500Runner = createSeatImageRunner({
    seatsPath,
    now,
    fetch: async (url, init) => {
      if (init?.method === 'GET' && url.endsWith('/v1/grant/me')) {
        return new Response('server error', { status: 500 });
      }
      http500Posts++;
      return Response.json({ data: [{ b64_json: png.toString('base64') }] });
    },
  });
  const http500Ctx = { cwd, runner: createSeatGen3dRunner({ seatsPath }), imageRunner: http500Runner };
  const http500Res = await command.run(http500Ctx, { prompt: 'origami', out_dir: 'badge-500' });
  expect(http500Res).not.toHaveProperty('left');
  expect(http500Posts).toBe(1);
  expect(JSON.stringify(http500Res)).not.toContain(seatA.token);
  expect(await readFile(String(http500Res.png_path))).toEqual(png);

  // 3) Badge fetch throws after PNG is saved → omit left, keep PNG, no retry.
  let throwPosts = 0;
  const throwRunner = createSeatImageRunner({
    seatsPath,
    now,
    fetch: async (url, init) => {
      if (init?.method === 'GET' && url.endsWith('/v1/grant/me')) {
        throw new Error('badge unreachable');
      }
      throwPosts++;
      return Response.json({ data: [{ b64_json: png.toString('base64') }] });
    },
  });
  const throwCtx = { cwd, runner: createSeatGen3dRunner({ seatsPath }), imageRunner: throwRunner };
  const throwRes = await command.run(throwCtx, { prompt: 'origami', out_dir: 'badge-throw' });
  expect(throwRes).not.toHaveProperty('left');
  expect(throwPosts).toBe(1);
  expect(JSON.stringify(throwRes)).not.toContain(seatA.token);
  expect(await readFile(String(throwRes.png_path))).toEqual(png);
}));

test('seat token returned by runImageOnSeat never appears in runner result, logs, or MCP responses', () => studioFixture(async ({ cwd, image }) => {
  const seatsPath = join(cwd, 'seats.json');
  const png = await readFile(image);
  const now = () => Date.parse('2027-01-04T01:00:00Z');
  const secretToken = 'egs_SYNTHETIC_SECRET_IMAGE_SEAT_TOKEN_9f8e7d6c';
  const seat = seatRecord('secret', secretToken);
  await writeFile(seatsPath, JSON.stringify({ seats: [seat], pending: [] }));

  const capturedLogs: string[] = [];
  const origLog = console.log;
  const origWarn = console.warn;
  const origError = console.error;
  const capture = (...args: unknown[]) => { capturedLogs.push(args.map((a) => String(a)).join(' ')); };
  console.log = capture;
  console.warn = capture;
  console.error = capture;
  try {
    let mode: 'ok' | 'relay-error' | 'badge-throw' | 'badge-leaks-token' = 'ok';
    const fakeFetch = async (url: string, init?: RequestInit) => {
      if (init?.method === 'GET' && url.endsWith('/v1/grant/me')) {
        if (mode === 'badge-throw') throw new Error(`badge failed for Bearer ${secretToken}`);
        if (mode === 'badge-leaks-token') return Response.json({ badge: { left: secretToken } });
        return Response.json({ badge: { left: '$3.25' } });
      }
      if (mode === 'relay-error') {
        return Response.json({ error: { code: 'seat-revoked', message: `revoked ${secretToken}` } }, { status: 403 });
      }
      return Response.json({ data: [{ b64_json: png.toString('base64') }] });
    };

    const imageRunner = createSeatImageRunner({ seatsPath, fetch: fakeFetch, now });
    const ctx = { cwd, runner: createSeatGen3dRunner({ seatsPath }), imageRunner };
    const server = createStudioServer(createStudioRegistry(), ctx);

    // 1. Direct runner.run() on success: seat object and token must not leak.
    const directOut = join(cwd, 'direct-art');
    const directResult = await imageRunner.run({ prompt: 'blue lantern', outDir: directOut }, new AbortController().signal);
    expect('refused' in directResult).toBe(false);
    expect('seat' in directResult).toBe(false);
    expect(JSON.stringify(directResult)).not.toContain(secretToken);

    // 2. Full MCP JSON-RPC + stdio response on success.
    const mcpOk = await server({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'image', arguments: { prompt: 'blue lantern', out_dir: 'mcp-ok' } },
    });
    expect(JSON.stringify(mcpOk)).not.toContain(secretToken);
    const okPayload = mcpOk?.result as { isError: boolean; structuredContent: { png_path: string; left?: string } };
    expect(okPayload.isError).toBe(false);
    expect(okPayload.structuredContent.left).toBe('$3.25');
    expect((await readFile(okPayload.structuredContent.png_path)).includes(secretToken)).toBe(false);

    let stdioOut = '';
    const stdioReqs = [
      { jsonrpc: '2.0', id: 1, method: 'initialize' },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'image', arguments: { prompt: 'blue lantern', out_dir: 'stdio-ok' } } },
    ];
    await serveStudioStdio(
      Readable.from(stdioReqs.map((r) => `${JSON.stringify(r)}\n`)),
      new Writable({ write(chunk, _enc, done) { stdioOut += chunk.toString(); done(); } }),
      ctx,
    );
    expect(stdioOut).not.toContain(secretToken);

    // 3. Relay error echoing the token.
    mode = 'relay-error';
    const directRefused = await imageRunner.run({ prompt: 'blue lantern', outDir: directOut }, new AbortController().signal);
    expect(directRefused).toEqual({ refused: 'seat-ended' });
    expect(JSON.stringify(directRefused)).not.toContain(secretToken);
    const mcpRefused = await server({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'image', arguments: { prompt: 'blue lantern', out_dir: 'mcp-err' } },
    });
    expect(JSON.stringify(mcpRefused)).not.toContain(secretToken);

    // 4. Badge lookup throwing an Error containing the token.
    mode = 'badge-throw';
    const mcpBadgeThrow = await server({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'image', arguments: { prompt: 'blue lantern', out_dir: 'mcp-badge-throw' } },
    });
    expect(JSON.stringify(mcpBadgeThrow)).not.toContain(secretToken);
    expect((mcpBadgeThrow?.result as { structuredContent: { left?: string } }).structuredContent).not.toHaveProperty('left');

    // 5. Badge lookup echoing the token in badge.left.
    mode = 'badge-leaks-token';
    const mcpBadgeLeak = await server({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'image', arguments: { prompt: 'blue lantern', out_dir: 'mcp-badge-leak' } },
    });
    expect(JSON.stringify(mcpBadgeLeak)).not.toContain(secretToken);
    expect((mcpBadgeLeak?.result as { structuredContent: { left?: string } }).structuredContent).not.toHaveProperty('left');

    expect(capturedLogs.join('\n')).not.toContain(secretToken);
  } finally {
    console.log = origLog;
    console.warn = origWarn;
    console.error = origError;
  }
}));
