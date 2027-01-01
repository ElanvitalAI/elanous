import { expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../../ux-sim/sim-world/kernel.js';
import { inspectTailscaleServeMount } from '../../cli/tailscale-serve.js';
import { openVisitorDoor, VISITOR_DOOR_PATH, visitorDoorAnswers, visitorDoorPort, visitorServer } from './visitor-door.js';

test('the two doors never share a port and need no administrator', () => {
  expect([1_500, 11_023, 11_024, 31_415, 31_999].map(visitorDoorPort)).toEqual([11_500, 21_023, 1_024, 21_415, 21_999]);
});

test('a visitor has no address, the rest of the server is the same', () => {
  const real = { port: 7, requestIP: () => ({ address: '127.0.0.1' }), upgrade() { return this === real; } };
  const seen = visitorServer(real);
  expect(seen.requestIP?.(new Request('http://x/'))).toBeNull();
  expect(seen.visitors).toBe(true);
  expect(seen.upgrade(new Request('http://x/'))).toBe(true);
});

test('a door that is still held opens as soon as it is free', async () => {
  const port = 41_000 + (process.pid % 9_000);
  const before = Bun.serve({ port: visitorDoorPort(port), hostname: '127.0.0.1', fetch: () => new Response('old') });
  const door = openVisitorDoor(port, async () => new Response(), {});
  try {
    expect(await visitorDoorAnswers(port)).toBe(false);
    await before.stop(true);
    for (let i = 0; i < 40 && !await visitorDoorAnswers(port); i++) await Bun.sleep(100); // wait-reason: the door tries again every two seconds
    expect(await visitorDoorAnswers(port)).toBe(true);
  } finally { door.stop(); }
}, 15_000);

test('sharing starts only toward this door: another listener does not count', async () => {
  const asked: string[] = [];
  const says = (body: unknown, status = 200) => async (url: string) => { asked.push(url); return Response.json(body, { status }); };
  expect(await visitorDoorAnswers(31_415, says({ for: 31_415 }))).toBe(true);
  expect(asked).toEqual([`http://127.0.0.1:21415${VISITOR_DOOR_PATH}`]);
  expect(await visitorDoorAnswers(31_415, says({ for: 31_416 }))).toBe(false);
  expect(await visitorDoorAnswers(31_415, says({ ok: true }))).toBe(false);
  expect(await visitorDoorAnswers(31_415, says({ for: 31_415 }, 404))).toBe(false);
  expect(await visitorDoorAnswers(31_415, async () => { throw new Error('refused'); })).toBe(false);
});

test('status says shared for the door and for a mount an older version left', async () => {
  const status = (target: string) => inspectTailscaleServeMount({ port: 31_415, serveCmdFn: async () => ({ exitCode: 0, stderr: '',
    stdout: JSON.stringify({ TCP: { '31415': { TerminateTLS: 'example.ts.net', TCPForward: target } } }) }) });
  expect(await status('localhost:21415')).toBe('mounted');
  expect(await status('localhost:31415')).toBe('mounted');
  expect(await status('localhost:9999')).toBe('unmounted');
});

test.each(['SHARE-NEEDS-THE-KEY', 'PHONE-KEY-OF-ITS-OWN', 'PHONE-KEY-BOUND-AT-HEADQUARTERS', 'PHONE-NOTICE-FROM-HEADQUARTERS', 'DECISION-RINGS-ITS-OWNER-ONCE', 'NIGHT-IS-WHERE-THE-PHONE-IS', 'ANSWER-RINGS-THE-PHONE-THAT-ASKED', 'RESULT-STAYS-IN-THE-PHONE-APP', 'SHARE-LEAVES-A-HEADQUARTERS-ITS-GATE'])('%s', async (only) => {
  const root = mkdtempSync(join(tmpdir(), 'visitor-door-'));
  try {
    const summary = await runSimWorlds({ worldId: 'nexus', only, stateRoot: root, runId: 'share', seed: 1, engine: 'legacy', expectBaseFile: null, isolate: 'inline' });
    expect(summary.scenarios.map((s) => [s.scenario, s.diffFirstLine ?? ''])).toEqual([[only, '']]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('sharing leads to the door for visitors, and nowhere while that door is shut', async () => {
  // Sharing runs only in the operating universe, so a process of its own with an empty home asks for it; `tailscale` writes down what it is told.
  const home = mkdtempSync(join(tmpdir(), 'visitor-share-')), told = join(home, 'told'), tailscale = join(home, 'tailscale');
  try {
    writeFileSync(tailscale, `#!/bin/sh\necho "$@" >> '${told}'\n`); chmodSync(tailscale, 0o755); writeFileSync(told, '');
    const at = (path: string) => JSON.stringify(join(import.meta.dir, path));
    writeFileSync(join(home, 'ask.ts'), `
      const { openVisitorDoor } = await import(${at('visitor-door.ts')});
      const { autoServe } = await import(${at('../onboarding/pwa-share-prompt.ts')});
      const port = 41000 + (process.pid % 9000), ask = async () => (await autoServe(${JSON.stringify(tailscale)}, port)).exitCode;
      const shut = await ask();
      const door = openVisitorDoor(port, async () => new Response(), {});
      console.log(JSON.stringify([shut, await ask(), port])); door.stop(); process.exit(0);`);
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('ELANOUS_')));
    const child = Bun.spawn([process.execPath, join(home, 'ask.ts')], { cwd: home, env: { ...env, HOME: home }, stdout: 'pipe', stderr: 'ignore' });
    const [shut, open, port] = JSON.parse((await new Response(child.stdout).text()).trim().split('\n').at(-1)!) as number[];
    expect([shut, open]).toEqual([1, 0]);
    expect(readFileSync(told, 'utf8').trim()).toBe(`serve --bg --tls-terminated-tcp ${port} tcp://localhost:${port! - 10_000}`);
  } finally { rmSync(home, { recursive: true, force: true }); }
}, 30_000);
