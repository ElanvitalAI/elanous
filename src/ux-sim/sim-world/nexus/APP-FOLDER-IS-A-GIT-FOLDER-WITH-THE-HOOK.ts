import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInstantAppStore } from '../../../instant-apps/store.js';
import { instantAppsPolicy } from '../../../instant-apps/abilities.js';
import { readAppCommitBuilds } from '../../../app-card/on-commit.js';
import { createAppLifecycleStore } from '../../../nexus/apps/app-db.js';
import { loadNexusAppHost } from '../../../nexus/apps/app-host.js';
import { openAppVersionStore } from '../../../nexus/apps/app-versions.js';
import { createObjectStore } from '../../../storage/object-store.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { startNexusHttpServer } from '../../../nexus/api/http-server.js';
import type { SimWorldScenario } from '../types.js';

async function git(dir: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', chunk => { out += String(chunk); });
    child.stderr.on('data', chunk => { err += String(chunk); });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve(out.trim()) : reject(new Error(`git failed: ${err}`)));
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APP-FOLDER-IS-A-GIT-FOLDER-WITH-THE-HOOK',
  title: 'A grown app is committed and builds through the Nexus gate',
  async run(ctx) {
    const root = ctx.universeRoot;
    const previousRoot = getTestStateRoot();
    setTestStateRoot(root);
    mkdirSync(join(root, 'nexus'), { recursive: true });
    const appsDir = join(root, 'apps');
    mkdirSync(appsDir, { recursive: true });
    const loaded = loadNexusAppHost(appsDir, undefined, { dir: join(root, 'auth'), databaseDirectory: join(root, 'databases'), key: 'simulation-signing-key-01234567890123456789' });
    const state = createNexusState({ nexusVersion: 'test', phase: 'test' });
    const eventBus = new NexusEventBus();
    state.bus = eventBus;
    const server = startNexusHttpServer({ state, eventBus, registry: new TabRegistry(state), startPort: 0, portRange: 1,
      appCatalogRoot: root, appHost: loaded.appHost,
      appLifecycleSnapshots: () => { const db = createAppLifecycleStore(); try { return db.snapshots(); } finally { db.close(); } },
      appVersionStore: () => openAppVersionStore(join(root, 'nexus'), createObjectStore({ provider: 'local', localDir: join(root, 'objects'), bucket: '', publicBucket: '', prefix: '' })),
      metaApi: { bearerToken: 'simulation-owner', noAuth: false },
      execRequests: {} as never,
    });
    const origin = server.url;
    const owner = { authorization: 'Bearer simulation-owner', 'content-type': 'application/json' };
    const store = createInstantAppStore(join(root, 'instant-apps'), instantAppsPolicy());
    const grow = (slug: string) => fetch(`${origin}/v1/my-apps/change`, { method: 'POST', headers: owner,
      body: JSON.stringify({ sentence: 'Store bookings', appName: slug, confirmGrow: true }) });
    try {
      const slug = 'booking';
      if (!store.save(slug, 'Booking', '<html><body>Original</body></html>').ok) throw new Error('seed failed');
      const before = readFileSync(join(root, 'instant-apps', slug, 'app.json'), 'utf8');
      const response = await grow(slug);
      if (response.status !== 201) throw new Error(`growth failed: ${response.status} ${await response.text()}`);
      const dir = join(appsDir, slug);
      if (!existsSync(join(dir, '.git', '.elanous-managed')) || !existsSync(join(dir, '.git', 'hooks', 'post-commit')) || !existsSync(join(dir, '.git', 'elanous-commit-key'))) throw new Error('C1 marker, hook or key missing');
      const committed = await git(dir, ['show', 'HEAD:out/index.html']);
      if (committed !== '<html><body>Original</body></html>' || !(await git(dir, ['show', 'HEAD:app.yaml'])).includes('slug: booking')) throw new Error('C1 first state not committed');
      if (readFileSync(join(root, 'instant-apps', slug, 'app.json'), 'utf8') !== before) throw new Error('instant app changed on growth');
      const hook = readFileSync(join(dir, '.git', 'hooks', 'post-commit'), 'utf8');
      if (!hook.includes(`${origin}/v1/my-apps/hosted%3Abooking/commit`)) throw new Error('C1 hook endpoint wrong');
      const bad = await fetch(`${origin}/v1/my-apps/hosted%3Abooking/commit`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-elanous-commit-key': 'wrong' }, body: JSON.stringify({ branch: 'main', commitSha: 'abcdef0' }) });
      if (bad.status !== 401) throw new Error(`C2 wrong key accepted: ${bad.status}`);
      writeFileSync(join(dir, 'out', 'index.html'), '<html><body>Hand edit</body></html>');
      await git(dir, ['add', 'out/index.html']);
      await git(dir, ['-c', 'user.name=Developer', '-c', 'user.email=dev@example.invalid', 'commit', '-q', '-m', 'Manual edit']);
      const builds = readAppCommitBuilds(root, slug);
      const build = builds[0];
      if (builds.length !== 1 || build?.status !== 'preview' || build.published !== false || build.previewAddress !== '/app/apps/run/?app=booking&version=2' || !build.buildLog.includes('Validated app.yaml')) throw new Error(`C2 missing unpublished preview and log: ${JSON.stringify(build)}`);
      if (store.read(slug)?.current !== 1 || store.page(slug) !== '<html><body>Original</body></html>' || store.page(slug, 2) !== '<html><body>Hand edit</body></html>') throw new Error('C2 preview or live page incorrect');
      if (!store.save('racing', 'Racing', '<html>Race</html>').ok) throw new Error('race seed failed');
      const raceRequest = () => new Promise<string>((resolve, reject) => {
        const child = spawn('curl', ['-sS', '-o', '/dev/null', '-w', '%{http_code}', '-X', 'POST',
          '-H', 'authorization: Bearer simulation-owner', '-H', 'content-type: application/json',
          '--data', JSON.stringify({ sentence: 'Store bookings', appName: 'racing', confirmGrow: true }),
          `${origin}/v1/my-apps/change`], { stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '', err = '';
        child.stdout.on('data', chunk => { out += String(chunk); });
        child.stderr.on('data', chunk => { err += String(chunk); });
        child.on('error', reject);
        child.on('close', code => code === 0 ? resolve(out) : reject(new Error(`race request failed: ${err}`)));
      });
      const races = await Promise.all([raceRequest(), raceRequest()]);
      if (races.filter(status => status === '201').length !== 1) throw new Error(`concurrent growth did not create exactly one app: ${races.join(',')}`);
      const raceDir = join(appsDir, 'racing');
      if (await git(raceDir, ['rev-list', '--count', 'HEAD']) !== '1' ||
          await git(raceDir, ['show', 'HEAD:out/index.html']) !== '<html>Race</html>') {
        throw new Error('concurrent growth lost or duplicated the initial state');
      }
      if (!store.save('workers', 'Workers', '<html>Workers</html>').ok) throw new Error('workers seed failed');
      const worker = (slug: string, env = process.env) => spawn(process.execPath, [new URL('./app-growth-worker.ts', import.meta.url).pathname, root, slug, origin], { env, stdio: ['ignore', 'pipe', 'pipe'] });
      const waitWorker = (child: ReturnType<typeof spawn>) => new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
        let stdout = '', stderr = '';
        child.stdout!.on('data', chunk => { stdout += String(chunk); });
        child.stderr!.on('data', chunk => { stderr += String(chunk); });
        child.on('error', reject);
        child.on('close', code => resolve({ code, stdout, stderr }));
      });
      const workers = await Promise.all([waitWorker(worker('workers')), waitWorker(worker('workers'))]);
      if (workers.filter(result => result.code === 0 && result.stdout === 'grown').length !== 1 ||
          await git(join(appsDir, 'workers'), ['rev-list', '--count', 'HEAD']) !== '1') throw new Error(`separate growth processes: ${JSON.stringify(workers)}`);
      if (!store.save('cut', 'Cut', '<html>Cut</html>').ok) throw new Error('cut seed failed');
      const fakeBin = join(root, 'blocked-bin');
      mkdirSync(fakeBin);
      const fakeGit = join(fakeBin, 'git');
      writeFileSync(fakeGit, '#!/bin/sh\nkill -STOP "$PPID"\nexec /bin/true\n');
      chmodSync(fakeGit, 0o755);
      const cut = worker('cut', { ...process.env, PATH: fakeBin });
      const cutResult = waitWorker(cut);
      // source: src/app-card/on-commit.ts GIT_TIMEOUT_MS; wait until the child is actually stopped inside git init.
      const deadline = Date.now() + 20_000;
      let stopped = false;
      while (Date.now() < deadline) {
        try { stopped = readFileSync(`/proc/${cut.pid}/status`, 'utf8').includes('State:\tT'); } catch { break; }
        if (stopped) break;
        // Wait for the worker to reach the controlled git boundary, not for a guessed startup duration.
        await Bun.sleep(10);
      }
      if (!stopped) { cut.kill('SIGKILL'); await cutResult; throw new Error('worker did not reach git boundary'); }
      cut.kill('SIGKILL');
      await cutResult;
      const cutDir = join(appsDir, 'cut');
      const savedManifest = readFileSync(join(cutDir, 'app.yaml'), 'utf8');
      const retry = await waitWorker(worker('cut'));
      if (retry.code === 0 || readFileSync(join(cutDir, 'app.yaml'), 'utf8') !== savedManifest || existsSync(join(cutDir, '.git'))) throw new Error(`interrupted growth adopted on retry: ${JSON.stringify(retry)}`);
      // A cut after a folder was made leaves it indistinguishable from someone else's folder.
      // Retrying must not adopt or overwrite that partial state.
      for (const existing of ['foreign-folder', 'foreign-repo', 'interrupted-folder']) {
        if (!store.save(existing, existing, '<html>Original</html>').ok) throw new Error('seed failed');
        const path = join(appsDir, existing);
        mkdirSync(path);
        writeFileSync(join(path, 'personal.txt'), 'personal');
        if (existing === 'foreign-repo') await git(path, ['init', '-q']);
        const refused = await grow(existing);
        if (refused.status === 201 || existsSync(join(path, 'app.yaml')) || existsSync(join(path, '.git', 'hooks', 'post-commit')) || existsSync(join(path, '.git', 'elanous-commit-key')) || readFileSync(join(path, 'personal.txt'), 'utf8') !== 'personal') throw new Error(`C3 modified ${existing}`);
        if (existing === 'foreign-repo') {
          let hasHead = true;
          try { await git(path, ['rev-parse', '--verify', 'HEAD']); } catch { hasHead = false; }
          if (hasHead) throw new Error('C3 existing repository was committed');
        }
      }
      if (!store.save('no-git', 'No Git', '<html>No Git</html>').ok) throw new Error('seed failed');
      const oldPath = process.env.PATH;
      let noGit: Response;
      try {
        process.env.PATH = join(root, 'no-executables');
        noGit = await grow('no-git');
      } finally {
        if (oldPath === undefined) delete process.env.PATH; else process.env.PATH = oldPath;
      }
      const noGitBody = await noGit.json() as { result?: { app?: { reason?: string } } };
      if (noGit.status !== 201 || !noGitBody.result?.app?.reason?.includes('manual commits cannot trigger builds')) throw new Error(`E1 missing Git warning or growth failed: ${noGit.status} ${JSON.stringify(noGitBody)}`);
      const cards = await fetch(`${origin}/v1/my-apps`, { headers: owner });
      const listed = await cards.json() as { apps: { id: string; reason?: string }[] };
      if (!listed.apps.find(card => card.id === 'hosted:no-git')?.reason?.includes('manual commits cannot trigger builds')) throw new Error('E1 warning not retained on card');
      return { ok: true };
    } finally {
      server.stop();
      loaded.appHost.close();
      setTestStateRoot(previousRoot ?? null);
    }
  },
}];
