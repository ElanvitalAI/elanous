import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../ux-sim/in-process-cli.js';

test('shipped device-lane state command reads rehearsal identity from the desktop bridge', async () => {
  const home = mkdtempSync(join(tmpdir(), 'browser-device-state-'));
  const seen: unknown[] = [];
  const state = { ok: true, packaged: true, version: '1.0.0', platform: 'win32', arch: 'arm64', launch: 'launch', device: 'device' };
  let response: object = state;
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', async fetch(req) {
    seen.push({ path: new URL(req.url).pathname, authorization: req.headers.get('authorization'), body: await req.json() });
    return Response.json(response);
  } });
  try {
    const dir = join(home, '.elanous', 'desktop');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'browser-bridge.json'), JSON.stringify({ port: server.port, token: 'test-token' }));
    const env: Record<string, string | undefined> = { ...process.env, HOME: home };
    delete env.ELANOUS_CAPSULE_PROD_DISPATCH;
    const run = () => simCli(['browser', 'device-lane', 'state', '--json'], { mode: 'spawn', stateRoot: home, env, allowPaths: [['browser', 'device-lane', 'state']] });
    const first = await run();
    expect({ status: first.exitCode, stderr: first.exitCode ? first.stderr : '' }).toEqual({ status: 0, stderr: '' });
    expect(JSON.parse(first.stdout)).toEqual(state);
    expect(seen).toEqual([{ path: '/v1/browser/state', authorization: 'Bearer test-token', body: { rehearsal: true } }]);
    response = { ok: false, reason: 'desktop unavailable' };
    const failed = await run();
    const failureStatus = failed.exitCode, failureOutput = failed.stdout;
    expect(failureStatus).toBe(1);
    expect(JSON.parse(failureOutput)).toMatchObject(response);
  } finally {
    server.stop(true);
    rmSync(home, { recursive: true, force: true });
  }
}, 30000);
