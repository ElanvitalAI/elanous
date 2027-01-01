import { afterEach, expect, test } from 'bun:test';
import { Command } from 'commander';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, delimiter } from 'node:path';
import { setElanousConfigDir, resetElanousConfigDir } from '../../elanous-config-dir.js';
import { registerOpen } from './open.js';

const oldEnv = { ...process.env };
afterEach(() => { resetElanousConfigDir(); process.exitCode = 0; process.env.PATH = oldEnv.PATH; if (oldEnv.ELANOUS_NEXUS_URL === undefined) delete process.env.ELANOUS_NEXUS_URL; else process.env.ELANOUS_NEXUS_URL = oldEnv.ELANOUS_NEXUS_URL; });
test('open uses the owner card and refuses missing, invalid and failed answers', async () => {
  const root = mkdtempSync(join(tmpdir(), 'app-open-'));
  const dir = join(root, 'bin'); mkdirSync(dir); writeFileSync(join(root, 'acp-token'), 'fixture');
  const trace = join(root, 'opened');
  for (const name of ['xdg-open', 'open', 'rundll32.exe']) writeFileSync(join(dir, name), `#!/bin/sh\nprintf '%s' "$*" > '${trace}'\n`, { mode: 0o755 });
  let body = JSON.stringify({ app: { id: 'page:shop', address: 'https://example.test/shop' } }); let status = 200;
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(req) {
    expect(new URL(req.url).pathname).toBe('/v1/my-apps/page%3Ashop');
    expect(req.headers.get('authorization')).toBe('Bearer fixture');
    return new Response(body, { status });
  } });
  setElanousConfigDir(root); process.env.ELANOUS_NEXUS_URL = `http://127.0.0.1:${server.port}`; process.env.PATH = dir + delimiter + oldEnv.PATH;
  const out: string[] = [], errors: string[] = [], log = console.log, error = console.error;
  console.log = (...a) => { out.push(a.join(' ')); }; console.error = (...a) => { errors.push(a.join(' ')); };
  const run = async () => { const program = new Command(); registerOpen(program); await program.parseAsync(['open', 'page:shop', '--json'], { from: 'user' }); };
  try {
    await run(); expect(process.exitCode || 0).toBe(0); expect(JSON.parse(out[0]!).ok).toBe(true); expect(readFileSync(trace, 'utf8')).toContain('https://example.test/shop');
    body = JSON.stringify({ app: { id: 'page:shop', address: 'file:///etc/passwd' } }); await run(); expect(process.exitCode).toBe(1); expect(errors.at(-1)).toContain('invalid address');
    process.exitCode = 0; body = '{}'; await run(); expect(process.exitCode).toBe(1);
    process.exitCode = 0; status = 503; await run(); expect(process.exitCode).toBe(1); expect(errors.at(-1)).toContain('503');
  } finally { console.log = log; console.error = error; server.stop(true); rmSync(root, { recursive: true, force: true }); }
});
