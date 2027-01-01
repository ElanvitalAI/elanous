import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { instantAppsPolicy } from '../instant-apps/abilities.js';
import { createInstantAppStore } from '../instant-apps/store.js';
import type { AppCardSources } from './list.js';
import { createAppGitRepo, installAppCommitHook, onAppCommit } from './on-commit.js';
import { handleMyApps } from './routes.js';

async function gitAsync(cwd: string, args: readonly string[]): Promise<string> {
  return await new Promise((resolve, reject) => {
    const child = spawn('git', [...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += String(chunk); });
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    child.on('error', reject);
    child.on('close', code => {
      if (code !== 0) reject(new Error(`git ${args.join(' ')} failed: ${stderr || stdout}`));
      else resolve(stdout.trim());
    });
  });
}

test('refuses to install hook in a repository Elanous did not create', async () => {
  const root = mkdtempSync(join(tmpdir(), 'on-commit-foreign-'));
  try {
    const foreign = join(root, 'foreign');
    mkdirSync(foreign, { recursive: true });
    await gitAsync(foreign, ['init', '-q', '-b', 'main']);
    const res = await createAppGitRepo({ repoDir: foreign, notifyUrl: 'http://127.0.0.1:1234/v1/my-apps/page%3Ademo/commit' });
    expect(res.created).toBe(false);
    expect(res.hookInstalled).toBe(false);
    expect(existsSync(join(foreign, '.git', 'hooks', 'post-commit'))).toBe(false);
    expect(() => installAppCommitHook(foreign, 'http://127.0.0.1:1234/v1/my-apps/page%3Ademo/commit')).toThrow(
      'Cannot install hook in a repository Elanous did not create',
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('onAppCommit builds previews on main and branches, and records failed builds without publishing', async () => {
  const root = mkdtempSync(join(tmpdir(), 'on-commit-unit-'));
  try {
    const store = createInstantAppStore(join(root, 'instant-apps'), instantAppsPolicy());
    expect(store.save('demo', 'Demo', '<html><body>Live v1</body></html>').ok).toBe(true);
    const sources: AppCardSources = {
      root,
      host: { slugs: [], getManifest: () => undefined },
      lifecycles: () => [],
      versions: () => ({ list: () => [], get: () => null, checkpoint: () => { throw new Error('unexpected'); }, close: () => {} }),
    };

    const repoDir = join(root, 'apps', 'demo');
    const repo = await createAppGitRepo({ repoDir, notifyUrl: 'http://127.0.0.1:1234/v1/my-apps/page%3Ademo/commit' });
    expect(repo.created).toBe(true);
    expect(repo.hookInstalled).toBe(true);

    writeFileSync(join(repoDir, 'index.html'), '<html><body>Main v2</body></html>');
    await gitAsync(repoDir, ['add', 'index.html']);
    await gitAsync(repoDir, ['-c', 'user.name=Dev', '-c', 'user.email=dev@example.invalid', 'commit', '-q', '-m', 'main']);
    const sha1 = await gitAsync(repoDir, ['rev-parse', 'HEAD']);

    const r1 = await onAppCommit({ appId: 'page:demo', repoDir, branch: 'main', commitSha: sha1 }, sources);
    expect(r1.status).toBe('preview');
    expect(r1.published).toBe(false);
    expect(r1.versionId).toBe('2');
    expect(r1.previewAddress).toBe('/app/apps/run/?app=demo&version=2');
    expect(store.read('demo')?.current).toBe(1);

    await gitAsync(repoDir, ['checkout', '-q', '-b', 'feat/card']);
    writeFileSync(join(repoDir, 'index.html'), '<html><body>Branch v3</body></html>');
    await gitAsync(repoDir, ['add', 'index.html']);
    await gitAsync(repoDir, ['-c', 'user.name=Dev', '-c', 'user.email=dev@example.invalid', 'commit', '-q', '-m', 'branch']);
    const sha2 = await gitAsync(repoDir, ['rev-parse', 'HEAD']);

    const r2 = await onAppCommit({ appId: 'page:demo', repoDir, branch: 'feat/card', commitSha: sha2 }, sources);
    expect(r2.status).toBe('preview');
    expect(r2.published).toBe(false);
    expect(r2.versionId).toBe('3');
    expect(r2.previewAddress).toBe('/app/apps/run/?app=demo&branch=feat-card&version=3');
    expect(store.read('demo')?.current).toBe(1);

    writeFileSync(join(repoDir, 'index.html'), '<html><body>Broken');
    await gitAsync(repoDir, ['add', 'index.html']);
    await gitAsync(repoDir, ['-c', 'user.name=Dev', '-c', 'user.email=dev@example.invalid', 'commit', '-q', '-m', 'broken']);
    const sha3 = await gitAsync(repoDir, ['rev-parse', 'HEAD']);

    const r3 = await onAppCommit({ appId: 'page:demo', repoDir, branch: 'feat/card', commitSha: sha3 }, sources);
    expect(r3.status).toBe('failed');
    expect(r3.published).toBe(false);
    expect(r3.versionId).toBe('4');
    expect(r3.previewAddress).toBeNull();
    expect(r3.buildLog).toContain('Build check failed');
    expect(store.read('demo')?.current).toBe(1);

    const logRes = await handleMyApps(new Request('http://localhost/v1/my-apps/page%3Ademo/build-log?version=4'), sources);
    expect(logRes.status).toBe(200);
    const logBody = await logRes.json() as { build: { status: string; buildLog: string } };
    expect(logBody.build.status).toBe('failed');
    expect(logBody.build.buildLog).toContain('Build check failed');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('commit preview address and retained preview versions coexist on the app card', async () => {
  const root = mkdtempSync(join(tmpdir(), 'commit-card-'));
  try {
    const store = createInstantAppStore(join(root, 'instant-apps'), instantAppsPolicy());
    expect(store.save('demo', 'Demo', '<html>live</html>').ok).toBe(true);
    expect(store.preview('demo', '<html>other preview</html>', 1).ok).toBe(true);
    const sources: AppCardSources = { root, linkDir: join(root, 'links'), host: { slugs: [], getManifest: () => undefined },
      lifecycles: () => [], versions: () => ({ list: () => [], get: () => null, checkpoint: () => { throw new Error('unexpected'); }, close: () => {} }) };
    const repoDir = join(root, 'apps', 'demo');
    await createAppGitRepo({ repoDir, notifyUrl: 'http://127.0.0.1:1234/v1/my-apps/page%3Ademo/commit' });
    writeFileSync(join(repoDir, 'index.html'), '<html><body>branch preview</body></html>');
    await gitAsync(repoDir, ['add', 'index.html']);
    await gitAsync(repoDir, ['-c', 'user.name=Dev', '-c', 'user.email=dev@example.invalid', 'commit', '-q', '-m', 'preview']);
    const commitSha = await gitAsync(repoDir, ['rev-parse', 'HEAD']);
    const build = await onAppCommit({ appId: 'page:demo', repoDir, branch: 'feat/card', commitSha }, sources);
    expect(build.status).toBe('preview');
    const response = await handleMyApps(new Request('http://localhost/v1/my-apps/page%3Ademo'), sources);
    expect(response.status).toBe(200);
    const { app } = await response.json() as { app: { previewAddress: string; previewVersions: Array<{ version: number; address: string }> } };
    expect(app.previewAddress).toBe('http://localhost/app/apps/run/?app=demo&branch=feat-card&version=3');
    expect(app.previewVersions.map(v => [v.version, v.address])).toEqual([
      [2, 'http://localhost/app/apps/run/?app=demo&version=2'],
      [3, 'http://localhost/app/apps/run/?app=demo&version=3'],
    ]);
    expect(store.page('demo')).toBe('<html>live</html>');
    expect(store.page('demo', 2)).toBe('<html>other preview</html>');
    expect(store.page('demo', 3)).toBe('<html><body>branch preview</body></html>');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// ── the commit's own build steps run only in the closed place ──
import { readFileSync as readText, realpathSync as realPath } from 'node:fs';
import { runClosedStep, STEP_NOT_RUN_FORM, STEP_NOT_RUN_NO_CLOSED_PLACE } from './on-commit.js';

const closedPlaceHere = process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec');

test('a step that is not «bun <file of the app>» never runs, on any system', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'closed-step-form-'));
  try {
    writeFileSync(join(dir, 'package.json'), '{}');
    for (const script of ['sh build.sh', 'npm run build', 'bun build.js && curl example.test', 'bun ../outside.js', 'bun -e "1"', 'node build.js', 'bun build.js; rm -rf x', 'bun $(pwd)/build.js']) {
      expect(await runClosedStep(dir, script, 5_000)).toEqual({ ok: false, output: STEP_NOT_RUN_FORM, ran: false });
    }
    expect(existsSync(join(dir, 'x'))).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('where there is no closed place nothing runs and the log says so', async () => {
  if (closedPlaceHere) return; // measured by the next test on a Mac
  const dir = mkdtempSync(join(tmpdir(), 'closed-step-none-'));
  try {
    writeFileSync(join(dir, 'package.json'), '{}');
    writeFileSync(join(dir, 'build.js'), "require('node:fs').writeFileSync('ran.txt', 'ran');");
    expect(await runClosedStep(dir, 'bun build.js', 5_000)).toEqual({ ok: false, output: STEP_NOT_RUN_NO_CLOSED_PLACE, ran: false });
    expect(existsSync(join(dir, 'ran.txt'))).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('in the closed place a step writes its scratch folder only, sees no environment and no file outside', async () => {
  if (!closedPlaceHere) return; // not measured here: no closed place on this system
  const dir = realPath(mkdtempSync(join(tmpdir(), 'closed-step-run-')));
  const outside = realPath(mkdtempSync(join(tmpdir(), 'closed-step-outside-')));
  try {
    writeFileSync(join(outside, 'kept.txt'), 'a made-up line outside the scratch folder');
    writeFileSync(join(dir, 'package.json'), '{}');
    writeFileSync(join(dir, 'build.js'), [
      "const fs = require('node:fs');",
      "const seen = { env: Object.keys(process.env).sort(), outsideRead: 'no', outsideWrite: 'no' };",
      `try { fs.readFileSync(${JSON.stringify(join(outside, 'kept.txt'))}, 'utf8'); seen.outsideRead = 'yes'; } catch {}`,
      `try { fs.writeFileSync(${JSON.stringify(join(outside, 'written.txt'))}, 'x'); seen.outsideWrite = 'yes'; } catch {}`,
      "fs.mkdirSync('out', { recursive: true });",
      "fs.writeFileSync('out/index.html', '<html>' + JSON.stringify(seen) + '</html>');",
    ].join('\n'));
    process.env.CLOSED_STEP_MADE_UP_VALUE = 'must-not-be-seen';
    const res = await runClosedStep(dir, 'bun build.js', 20_000);
    delete process.env.CLOSED_STEP_MADE_UP_VALUE;
    expect(res.ran).toBe(true);
    expect(res.ok).toBe(true);
    const seen = JSON.parse(readText(join(dir, 'out/index.html'), 'utf8').replace(/<\/?html>/gu, '')) as { env: string[]; outsideRead: string; outsideWrite: string };
    expect(seen.env).toEqual(['HOME', 'PATH', 'TEMP', 'TMP', 'TMPDIR']);
    expect(seen.outsideRead).toBe('no');
    expect(seen.outsideWrite).toBe('no');
    expect(existsSync(join(outside, 'written.txt'))).toBe(false);
  } finally {
    delete process.env.CLOSED_STEP_MADE_UP_VALUE;
    rmSync(dir, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

// ── links, the hook's key, and the service stays free while a build runs ──
import { symlinkSync } from 'node:fs';
import { COMMIT_KEY_FILE, commitKeyMatches, linkLeaving, readCommitKey } from './on-commit.js';

test('a link that leaves the folder is found at any depth; one that stays inside is not', () => {
  const dir = realPath(mkdtempSync(join(tmpdir(), 'link-leaving-')));
  const outside = realPath(mkdtempSync(join(tmpdir(), 'link-outside-')));
  try {
    writeFileSync(join(outside, 'kept.txt'), 'made-up');
    mkdirSync(join(dir, 'out'), { recursive: true });
    writeFileSync(join(dir, 'real.html'), '<html></html>');
    symlinkSync(join(dir, 'real.html'), join(dir, 'inside.html'));
    expect(linkLeaving(dir)).toBeNull();
    symlinkSync(join(outside, 'kept.txt'), join(dir, 'out', 'index.html'));
    expect(linkLeaving(dir)).toBe(join('out', 'index.html'));
    rmSync(join(dir, 'out', 'index.html'));
    symlinkSync(join(dir, 'no-such-file'), join(dir, 'dangling'));
    expect(linkLeaving(dir)).toBe('dangling');
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test('the folder Elanous makes gets a key only its hook can send', async () => {
  const root = mkdtempSync(join(tmpdir(), 'commit-key-'));
  try {
    const repoDir = join(root, 'apps', 'demo');
    await createAppGitRepo({ repoDir, notifyUrl: 'http://127.0.0.1:1234/v1/my-apps/page%3Ademo/commit' });
    const key = readCommitKey(repoDir);
    expect(key).toMatch(/^[0-9a-f]{64}$/u);
    expect(commitKeyMatches(repoDir, key)).toBe(true);
    expect(commitKeyMatches(repoDir, 'f'.repeat(64))).toBe(false);
    expect(commitKeyMatches(repoDir, '')).toBe(false);
    expect(commitKeyMatches(repoDir, null)).toBe(false);
    expect(commitKeyMatches(join(root, 'apps', 'no-such-app'), key)).toBe(false);
    const hook = readText(join(repoDir, '.git', 'hooks', 'post-commit'), 'utf8');
    expect(hook).toContain(COMMIT_KEY_FILE);
    expect(hook).not.toContain(key!);
    // a second install keeps the key
    installAppCommitHook(repoDir, 'http://127.0.0.1:1234/v1/my-apps/page%3Ademo/commit');
    expect(readCommitKey(repoDir)).toBe(key);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the commit door takes neither a folder nor a time limit from the request, and no call without a key', async () => {
  const root = mkdtempSync(join(tmpdir(), 'commit-door-'));
  try {
    const sources = { root, host: { slugs: [], getManifest: () => undefined }, lifecycles: () => [],
      versions: () => ({ list: () => [], get: () => null, checkpoint: () => { throw new Error('unexpected'); }, close: () => {} }) } as unknown as AppCardSources;
    const elsewhere = join(root, 'elsewhere');
    await createAppGitRepo({ repoDir: elsewhere, notifyUrl: 'http://127.0.0.1:1234/v1/my-apps/page%3Ademo/commit' });
    const call = (headers: Record<string, string>, body: unknown, id = 'page%3Ademo') => handleMyApps(new Request(`http://127.0.0.1/v1/my-apps/${id}/commit`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }), sources);
    // the key of another folder, offered together with that folder's path: the door looks only at the app's own folder
    const res = await call({ 'x-elanous-commit-key': readCommitKey(elsewhere)! }, { branch: 'main', commitSha: 'abcdef1', repoDir: elsewhere, buildTimeoutMs: 1 });
    expect(res.status).toBe(401);
    expect((await call({}, { branch: 'main', commitSha: 'abcdef1' })).status).toBe(401);
    expect((await call({ origin: 'http://127.0.0.1', 'sec-fetch-site': 'same-origin' }, { branch: 'main', commitSha: 'abcdef1' })).status).toBe(401);
    expect((await call({}, { branch: 'main', commitSha: 'abcdef1' }, encodeURIComponent('../x'))).status).toBe(400);
    const log = await handleMyApps(new Request(`http://127.0.0.1/v1/my-apps/${encodeURIComponent('../instant-apps/x')}/build-log`), sources);
    expect(log.status).toBe(400);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
