import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnElanousBun } from '../../../instance/spawn-elanous.js';

// Only the child has a fetch stub. Its CLI resolves the kit file and token using the real config path.
export async function relayCli(state: string, args: string[], advertised: string, leased: boolean, answering = true) {
  mkdirSync(state, { recursive: true });
  const preload = join(state, 'relay-http.js');
  writeFileSync(preload, `
    globalThis.fetch = async (url, init) => {
      if (String(url) !== new URL('/v1/brain/relay/status', process.env.SIM_ENDPOINT).href ||
          init.headers.authorization !== 'Bearer sim-lease') return new Response(null, { status: 401 });
      return process.env.SIM_UP === 'true'
        ? Response.json({ enabled: true, order: [], slots: [], version: 'sim-response' })
        : new Response(null, { status: 503 });
    };
  `);
  writeFileSync(join(state, 'bunfig.toml'), 'preload = ["./relay-http.js"]\n');
  const child = spawnElanousBun(['brain', 'relay', ...args], {
    stateDir: state, cwd: state, stdin: 'pipe',
    env: { NODE_ENV: process.env.NODE_ENV ?? 'test', PATH: process.env.PATH, HOME: state, ELANOUS_CONFIG_DIR: state,
      SIM_ENDPOINT: advertised, SIM_UP: String(answering), ...(leased ? { ELANOUS_BRAIN_RELAY_TOKEN: 'sim-lease' } : {}) },
    stdout: 'pipe', stderr: 'pipe',
  });
  const [rc, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return { ok: rc === 0 && (args[0] !== 'status' || out.includes('sim-response')), detail: (err || out).trim(),
    ...(rc === 2 ? { missing: 'url' as const } : rc === 3 ? { missing: 'token' as const } : {}) };
}
