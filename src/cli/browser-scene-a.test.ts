import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../ux-sim/in-process-cli.js';

test('shipped scene-a requires fresh observations bound to the packaged desktop launch', async () => {
  const home = mkdtempSync(join(tmpdir(), 'scene-a-'));
  const launch = 'a-launch';
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => Response.json({ ok: true, packaged: true, launch }) });
  try {
    const dir = join(home, '.elanous', 'desktop');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'browser-bridge.json'), JSON.stringify({ port: server.port, token: 'test' }));
    const path = join(home, 'observation.json');
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, ELANOUS_SCENE_A_OBSERVATIONS: path };
    delete env.ELANOUS_CAPSULE_PROD_DISPATCH;
    async function run() {
      const result = await simCli(['browser', 'scene-a', '--json'], { mode: 'spawn', stateRoot: home, env, allowPaths: [['browser', 'scene-a']] });
      return { status: result.exitCode, value: JSON.parse(result.stdout) };
    }
    expect((await run()).status).not.toBe(0);
    const obs = { launch, observedAt: Date.now(), completed: true, canaries: 0, seconds: 17, taps: 2, handleVerified: true };
    writeFileSync(path, JSON.stringify(obs));
    expect(await run()).toEqual({ status: 0, value: { completed: true, canaries: 0, seconds: 17, taps: 2, handleVerified: true } });
    for (const bad of [{ ...obs, observedAt: Date.now() - 301_000 }, { ...obs, observedAt: Date.now() + 60_000 }, { ...obs, launch: 'other' }, { ...obs, taps: -1 }, { ...obs, canaries: null }]) {
      writeFileSync(path, JSON.stringify(bad));
      expect((await run()).status).not.toBe(0);
    }
    writeFileSync(path, '{');
    expect((await run()).status).not.toBe(0);
  } finally {
    server.stop(true);
    rmSync(home, { recursive: true, force: true });
  }
}, 60000);
