import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { spawnElanousBun } from '../../../instance/spawn-elanous.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-CLI-LS-RM-UNDO',
  title: 'List member apps from the command line',
  async run(ctx) {
    const root = join(ctx.universeRoot, `member-apps-${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'acp-token'), 'fixture-only', { mode: 0o600 });
    const tools = join(root, 'tools');
    mkdirSync(tools, { recursive: true });
    const opened = join(root, 'opened');
    for (const name of ['open', 'xdg-open', 'rundll32.exe']) writeFileSync(join(tools, name), `#!/bin/sh\nprintf '%s' "$*" > '${opened}'\n`, { mode: 0o755 });
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(req) {
      if (req.headers.get('authorization') !== 'Bearer fixture-only') return new Response(null, { status: 401 });
      if (new URL(req.url).pathname === '/v1/my-apps/page%3Aalpha') return Response.json({ app: { id: 'page:alpha', address: 'https://alpha.example' } });
      if (new URL(req.url).pathname !== '/v1/my-apps') return new Response(null, { status: 404 });
      return Response.json({ apps: [
        { title: 'Alpha', kind: 'page', state: 'live', liveVersion: '3', address: 'https://alpha.example', runtimeLocation: 'home' },
        { title: 'Beta', kind: 'worker', state: 'stopped', liveVersion: '2', address: null, runtimeLocation: null },
      ] });
    } });
    try {
      const child = spawnElanousBun(['app', 'ls'], { stateDir: root, env: { ...process.env, ELANOUS_NEXUS_URL: `http://127.0.0.1:${server.port}` }, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
      const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      const expected = 'NAME\tKIND\tSTATE\tVERSION\tADDRESS\tWHERE\nAlpha\tpage\tlive\t3\thttps://alpha.example\thome\nBeta\tworker\tstopped\t2\t-\t-\n';
      if (code !== 0 || out !== expected) return simWorldFailure('expected both app rows and exit 0', `observed exit ${code}, stdout ${JSON.stringify(out)}, stderr ${JSON.stringify(err)}`);
      ctx.recorder.event('app-list', { count: 2 });
      const opening = spawnElanousBun(['app', 'open', 'page:alpha', '--json'], { stateDir: root, env: { ...process.env, PATH: `${tools}${delimiter}${process.env.PATH ?? ''}`, ELANOUS_NEXUS_URL: `http://127.0.0.1:${server.port}` }, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
      const [openOut, openErr, openCode] = await Promise.all([new Response(opening.stdout).text(), new Response(opening.stderr).text(), opening.exited]);
      let launched = ''; try { launched = readFileSync(opened, 'utf8'); } catch { /* no launch */ }
      if (openCode !== 0 || launched !== 'https://alpha.example/' || !openOut.includes('\"ok\":true')) return simWorldFailure('expected the app address opened and exit 0', `observed exit ${openCode}, browser ${JSON.stringify(launched)}, stdout ${JSON.stringify(openOut)}, stderr ${JSON.stringify(openErr)}`);
      ctx.recorder.event('app-open', { opened: true });
      return { ok: true };
    } finally { server.stop(true); }
  },
}];
