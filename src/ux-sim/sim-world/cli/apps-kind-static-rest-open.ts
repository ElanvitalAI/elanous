import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { loadNexusAppHost } from '../../../nexus/apps/app-host.js';
import { createGeneratedAppPublisher, createGeneratedAppPublishRoute, listenOnAppHost } from '../../../nexus/apps/generated-app-publish.js';
import { spawnElanousBun } from '../../../instance/spawn-elanous.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-KIND-STATIC-REST-OPEN',
  title: 'Static folder add through the CLI',
  async run(ctx) {
    const root = join(ctx.universeRoot, `static-rest-${ctx.seed}`);
    const site = join(root, 'site');
    mkdirSync(join(site, 'private'), { recursive: true });
    writeFileSync(join(site, 'index.html'), '<p>hello</p>');
    writeFileSync(join(site, 'private', 'signing.key'), 'fixture');
    const key = spawnElanousBun(['app', 'add', './site'], { cwd: root, stateDir: root, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
    key.stdin.end();
    const [keyOut, keyErr, keyCode] = await Promise.all([new Response(key.stdout).text(), new Response(key.stderr).text(), key.exited]);
    if (keyCode === 0 || !keyErr.includes('private/signing.key')) return simWorldFailure('key refusal names private/signing.key', `exit ${keyCode}, stdout ${keyOut}, stderr ${keyErr}`);
    ctx.recorder.event('key-refused', { filename: 'private/signing.key' });

    const missingFolder = join(root, 'missing');
    mkdirSync(missingFolder);
    writeFileSync(join(missingFolder, 'one.html'), '<p>one</p>');
    const missing = spawnElanousBun(['app', 'add', './missing'], { cwd: root, stateDir: root, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
    missing.stdin.end();
    const [missingOut, missingErr, missingCode] = await Promise.all([new Response(missing.stdout).text(), new Response(missing.stderr).text(), missing.exited]);
    if (missingCode === 0 || !missingErr.includes('Missing index.html') || !missingErr.includes('one page that lists the files') || existsSync(join(missingFolder, 'index.html'))) return simWorldFailure('missing index offer without consent', `exit ${missingCode}, stdout ${missingOut}, stderr ${missingErr}`);
    ctx.recorder.event('missing-index-offer', {});

    // A prompt is the real door: send consent only after the CLI has begun reading.
    const create = spawnElanousBun(['app', 'add', './missing'], { cwd: root, stateDir: root, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
    const createErr = new Response(create.stderr).text();
    const createOut = new Response(create.stdout).text();
    create.stdin.write('yes\n');
    create.stdin.end();
    const [createdOut, createdErr, createdCode] = await Promise.all([createOut, createErr, create.exited]);
    if (!existsSync(join(missingFolder, 'index.html')) || !readFileSync(join(missingFolder, 'index.html'), 'utf8').includes('<a href="one.html">one.html</a>')) return simWorldFailure('confirmed listing links one.html', `exit ${createdCode}, stdout ${createdOut}, stderr ${createdErr}`);
    ctx.recorder.event('listing-created', {});

    const nexus = join(root, 'nexus');
    const apps = join(nexus, 'apps');
    mkdirSync(apps, { recursive: true });
    const host = loadNexusAppHost(apps, undefined, { key: randomBytes(32).toString('hex'), dir: join(nexus, 'auth'), databaseDirectory: join(nexus, 'db') }).appHost;
    const publisher = createGeneratedAppPublisher({ artifactRoot: nexus, appsRoot: apps, appHost: host,
      databaseDirectory: join(nexus, 'db'), sessionDirectory: join(nexus, 'auth'),
      listen: async (appHost, slug, previous) => listenOnAppHost(appHost, slug, '127.0.0.1', true, previous) });
    const route = createGeneratedAppPublishRoute(publisher, async request => request.headers.get('authorization') === 'Bearer aps_synthetic' ? 'member-a' : null);
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
      if (new URL(request.url).pathname === '/v1/members/owner') return request.headers.get('authorization') === 'Bearer aps_synthetic' ? Response.json({ memberId: 'member-a' }) : new Response(null, { status: 401 });
      return await route(request) ?? new Response(null, { status: 404 });
    } });
    try {
      writeFileSync(join(root, 'member-session.json'), JSON.stringify({ nexusUrl: server.url.origin, sessionToken: 'aps_synthetic', expiresAt: '2099-01-01T00:00:00.000Z' }), { mode: 0o600 });
      const good = join(root, 'good');
      mkdirSync(good);
      writeFileSync(join(good, 'index.html'), '<p>ready</p>');
      writeFileSync(join(good, 'other.html'), '<p>other</p>');
      const add = spawnElanousBun(['--config-dir', root, 'app', 'add', './good'], { cwd: root, stateDir: root, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
      add.stdin.write('yes\n');
      add.stdin.end();
      const [out, err, code] = await Promise.all([new Response(add.stdout).text(), new Response(add.stderr).text(), add.exited]);
      const preview = /^Preview: (http:\/\/[^\s]+)$/m.exec(out)?.[1];
      const live = /^Live: (http:\/\/[^\s]+)$/m.exec(out)?.[1];
      if (code !== 0 || !preview || !live) return simWorldFailure('preview and live addresses after yes', `exit ${code}, stdout ${out}, stderr ${err}`);
      const [p, l, asset] = await Promise.all([fetch(preview), fetch(live), fetch(new URL('other.html', live))]);
      if (p.status !== 200 || !(await p.text()).includes('<p>ready</p>')) return simWorldFailure('preview serves the index');
      if (l.status !== 200 || !(await l.text()).includes('<p>ready</p>')) return simWorldFailure('live site serves the index');
      if (asset.status !== 200 || !(await asset.text()).includes('<p>other</p>')) return simWorldFailure('live site serves other files');
      return { ok: true };
    } finally { server.stop(true); publisher.close(); host.close(); }
  },
}];
