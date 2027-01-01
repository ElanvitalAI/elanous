// Exercise the actual public selection, not the private working-tree clients.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix, resolve } from 'node:path';
import ts from 'typescript';
import { loadExportConfig, selectExportFiles } from '../../../../scripts/public-export.js';
import type { SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const client = `
import { createDesktopSigninClient } from './src/members/desktop-signin-client.ts';
import { createMemberClient } from './src/members/member-client.ts';
import './src/cli/member-connect-cli.ts';
const seen = [];
const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req) {
  const path = new URL(req.url).pathname;
  const body = req.method === 'POST' ? await req.json() : null;
  seen.push({ method: req.method, path, body, authorization: req.headers.get('authorization') });
  if (path === '/v1/members/desktop/start') return Response.json({ accepted: true, binding: 'b1' });
  if (path === '/v1/members/desktop/verify') return Response.json({ sessionToken: 'eds_fake', tokenType: 'Bearer', expiresAt: '2030-01-01T00:00:00.000Z', memberId: 'm1', handle: null });
  if (path === '/v1/members/devices' && req.method === 'POST' && req.headers.get('authorization') === 'Bearer eds_fake') return Response.json({ device: { deviceId: 'd1', memberId: 'm1', name: 'Laptop', status: 'approved' } });
  return Response.json({ error: 'unexpected request' }, { status: 404 });
} });
try {
  const base = 'http://127.0.0.1:' + server.port;
  const signin = createDesktopSigninClient(base);
  const started = await signin.start({ method: 'email', email: 'person@example.test', state: 's', codeChallenge: 'c', locale: 'en', consents: {} });
  const session = await signin.verify({ binding: 'b1', code: '000000', codeVerifier: 'v', state: 's' });
  const device = await createMemberClient({ baseUrl: base, credential: () => session.sessionToken }).bind({ publicKey: 'pk', name: 'Laptop', platform: 'linux', appVersion: '1.0.0' });
  console.log(JSON.stringify({ started, session, device, seen }));
} finally { server.stop(true); }
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MEMBER-CLIENT-CONTINUITY-CHECK',
  title: 'Public client retains shared code and connects through a fake server',
  async run(ctx) {
    const listed = spawnSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
    if (listed.status !== 0) return { ok: false, diff: `git ls-files failed: ${listed.stderr}` };
    const tracked = listed.stdout.split('\0').filter(Boolean);
    const config = loadExportConfig(root);
    const selected = new Set(selectExportFiles(tracked, config, root));
    const published = new Map([...selected].map((file) => [file, file]));
    for (const [dest, source] of Object.entries(config.replace)) published.set(dest, source);
    for (const file of ['src/nexus/members/company-space-join.ts', 'src/nexus/members/space-home-contract.ts']) {
      if (!selected.has(file) || published.get(file) !== file) return { ok: false, diff: `shared client code missing from public selection: ${file}` };
    }
    const known = new Set([...tracked, ...published.keys()]);
    const base = mkdtempSync(join(tmpdir(), 'member-client-continuity-'));
    try {
      const queue = ['src/members/desktop-signin-client.ts', 'src/members/member-client.ts', 'src/cli/member-connect-cli.ts'];
      const copied = new Set<string>();
      while (queue.length) {
        const file = queue.pop()!;
        if (copied.has(file)) continue;
        const source = published.get(file);
        if (!source) return { ok: false, diff: `public client import missing: ${file}` };
        copied.add(file);
        const text = readFileSync(join(root, source), 'utf8');
        mkdirSync(dirname(join(base, file)), { recursive: true });
        writeFileSync(join(base, file), text);
        if (!/\.[cm]?[jt]sx?$/.test(file)) continue;
        for (const { fileName } of ts.preProcessFile(text, true, true).importedFiles) {
          if (!fileName.startsWith('.')) continue;
          const path = posix.normalize(posix.join(posix.dirname(file), fileName));
          const stem = path.replace(/\.[cm]?jsx?$/, '');
          const target = [`${stem}.ts`, `${stem}.tsx`, path, `${path}/index.ts`].find((candidate) => known.has(candidate));
          if (target) queue.push(target);
        }
      }
      symlinkSync(realpathSync(join(root, 'node_modules')), join(base, 'node_modules'), 'dir');
      writeFileSync(join(base, 'package.json'), '{"type":"module"}');
      writeFileSync(join(base, 'client.ts'), client);
      const result = spawnSync(process.execPath, ['client.ts'], { cwd: base, encoding: 'utf8', timeout: 60_000, env: { ...process.env, HOME: base, ELANOUS_CONFIG_DIR: join(base, 'config') } });
      if (result.status !== 0) return { ok: false, diff: `public client failed (${result.status}): ${result.stderr.slice(-1000)}` };
      let actual: unknown;
      try { actual = JSON.parse(result.stdout.trim().split('\n').at(-1)!); } catch { return { ok: false, diff: 'public client returned invalid JSON' }; }
      const expected = { started: { accepted: true, binding: 'b1' }, session: { sessionToken: 'eds_fake', tokenType: 'Bearer', expiresAt: '2030-01-01T00:00:00.000Z', memberId: 'm1', handle: null }, device: { deviceId: 'd1', memberId: 'm1', name: 'Laptop', status: 'approved' }, seen: [
        { method: 'POST', path: '/v1/members/desktop/start', body: { method: 'email', email: 'person@example.test', state: 's', codeChallenge: 'c', locale: 'en', consents: {} }, authorization: null },
        { method: 'POST', path: '/v1/members/desktop/verify', body: { binding: 'b1', code: '000000', codeVerifier: 'v', state: 's' }, authorization: null },
        { method: 'POST', path: '/v1/members/devices', body: { publicKey: 'pk', name: 'Laptop', platform: 'linux', appVersion: '1.0.0' }, authorization: 'Bearer eds_fake' },
      ] };
      if (JSON.stringify(actual) !== JSON.stringify(expected)) return { ok: false, diff: `unexpected public client result: ${JSON.stringify(actual)}` };
      ctx.recorder.event('public-client-connected', { memberId: 'm1', deviceId: 'd1' });
      return { ok: true };
    } finally { rmSync(base, { recursive: true, force: true }); }
  },
}];
