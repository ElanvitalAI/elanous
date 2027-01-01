import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { createAppGitRepo, type AppCommitBuildRecord } from '../../../app-card/on-commit.js';
import type { AppCardSources } from '../../../app-card/list.js';
import { handleMyApps } from '../../../app-card/routes.js';
import { instantAppsPolicy } from '../../../instant-apps/abilities.js';
import { createInstantAppStore } from '../../../instant-apps/store.js';
import type { SimWorldScenario } from '../types.js';

const cell = 'APPS-BUILD-ON-PUSH';
const { fixture } = parse(readFileSync(new URL(
  '../../worlds/packs/nexus/APPS-BUILD-ON-PUSH.yaml', import.meta.url,
), 'utf8')) as {
  fixture: {
    main_branch: string;
    feature_branch: string;
    broken_branch: string;
    build_timeout_ms: number;
    poll_ms: number;
  };
};

async function runGit(cwd: string, args: readonly string[]): Promise<string> {
  return await new Promise((resolve, reject) => {
    const child = spawn('git', [...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += String(chunk); });
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    child.on('error', reject);
    child.on('close', code => {
      if (code !== 0) reject(new Error(`git ${args.join(' ')} failed in ${cwd}: ${stderr || stdout}`));
      else resolve(stdout.trim());
    });
  });
}

function fail(step: string, expected: unknown, observed: unknown): { ok: false; diff: string } {
  return {
    ok: false,
    diff: `${step}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`,
  };
}

async function waitForBuildCount(
  origin: string,
  appId: string,
  expectedCount: number,
  timeoutMs: number,
  pollMs: number,
): Promise<readonly AppCommitBuildRecord[] | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    const res = await fetch(`${origin}/v1/my-apps/${encodeURIComponent(appId)}/build-log`);
    if (res.status === 200) {
      const body = await res.json() as { builds?: AppCommitBuildRecord[] };
      if ((body.builds?.length ?? 0) >= expectedCount) {
        return body.builds!;
      }
    }
    await Bun.sleep(pollMs);
  }
  return null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: cell,
  title: 'A hand commit to an app repository builds a preview with a log without publishing, and broken branch commits keep the live version',
  async run(ctx) {
    const slug = `booking-${ctx.seed}`;
    const appId = `page:${slug}`;
    const store = createInstantAppStore(join(ctx.universeRoot, 'instant-apps'), instantAppsPolicy());
    const liveHtml = `<html><body>Live booking seed ${ctx.seed}</body></html>`;
    const savedLive = store.save(slug, 'Booking', liveHtml);
    if (!savedLive.ok) return fail('seed-live-app', { ok: true }, savedLive);

    const sources: AppCardSources = {
      root: ctx.universeRoot,
      host: { slugs: [], getManifest: () => undefined },
      lifecycles: () => [],
      versions: () => ({
        list: () => [],
        get: () => null,
        checkpoint: () => { throw new Error('unexpected checkpoint'); },
        close: () => {},
      }),
    };

    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: req => handleMyApps(req, sources),
    });

    try {
      const origin = `http://127.0.0.1:${server.port}`;
      const notifyUrl = `${origin}/v1/my-apps/${encodeURIComponent(appId)}/commit`;

      // 1. No hook in a repository Elanous did not create.
      const foreignRepo = join(ctx.universeRoot, 'foreign-repo');
      mkdirSync(foreignRepo, { recursive: true });
      await runGit(foreignRepo, ['init', '-q', '-b', fixture.main_branch]);
      const foreignResult = await createAppGitRepo({
        repoDir: foreignRepo,
        notifyUrl,
        mainBranch: fixture.main_branch,
      });
      if (foreignResult.created || foreignResult.hookInstalled || existsSync(foreignResult.hookPath)) {
        return fail('no-hook-in-foreign-repo', { created: false, hookInstalled: false, hookExists: false }, {
          created: foreignResult.created,
          hookInstalled: foreignResult.hookInstalled,
          hookExists: existsSync(foreignResult.hookPath),
        });
      }

      // 2. Create the app's repository via Elanous; it gets the post-commit hook.
      const repoDir = join(ctx.universeRoot, 'apps', slug);
      const repoResult = await createAppGitRepo({
        repoDir,
        notifyUrl,
        mainBranch: fixture.main_branch,
      });
      if (!repoResult.created || !repoResult.hookInstalled || !existsSync(repoResult.hookPath)) {
        return fail('create-app-repo-hook', { created: true, hookInstalled: true, hookExists: true }, {
          created: repoResult.created,
          hookInstalled: repoResult.hookInstalled,
          hookExists: existsSync(repoResult.hookPath),
        });
      }

      // 3. C1 + U1: Developer commits a valid change by hand on main.
      const mainHtml = `<html><body>Main preview seed ${ctx.seed}</body></html>`;
      writeFileSync(join(repoDir, 'index.html'), mainHtml);
      await runGit(repoDir, ['add', 'index.html']);
      await runGit(repoDir, ['-c', 'user.name=Developer', '-c', 'user.email=dev@example.invalid', 'commit', '-q', '-m', 'hand edit on main']);
      const mainSha = await runGit(repoDir, ['rev-parse', 'HEAD']);

      const afterMain = await waitForBuildCount(origin, appId, 1, fixture.build_timeout_ms, fixture.poll_ms);
      if (!afterMain) return fail('main-commit-build-arrived', { count: 1 }, { count: 0 });
      const mainBuild = afterMain[0]!;
      const expectedMainPreview = `/app/apps/run/?app=${encodeURIComponent(slug)}&version=2`;
      if (
        mainBuild.status !== 'preview' ||
        mainBuild.published !== false ||
        mainBuild.versionId !== '2' ||
        mainBuild.commitSha !== mainSha ||
        mainBuild.previewAddress !== expectedMainPreview ||
        mainBuild.durationMs > fixture.build_timeout_ms ||
        !mainBuild.buildLog.includes('Checked index.html')
      ) {
        return fail('main-commit-build', {
          status: 'preview', published: false, versionId: '2', commitSha: mainSha,
          previewAddress: expectedMainPreview, maxDurationMs: fixture.build_timeout_ms,
        }, mainBuild);
      }

      // Verify build-log endpoint and that live version stayed 1 (nothing published).
      const mainLogRes = await fetch(`${origin}/v1/my-apps/${encodeURIComponent(appId)}/build-log?version=2`);
      if (mainLogRes.status !== 200) return fail('main-build-log-http', 200, mainLogRes.status);
      if (store.read(slug)?.current !== 1 || store.page(slug) !== liveHtml) {
        return fail('live-stays-after-main-commit', { current: 1, page: liveHtml }, {
          current: store.read(slug)?.current, page: store.page(slug),
        });
      }

      // 4. Commit on another branch makes a preview named after the branch.
      await runGit(repoDir, ['checkout', '-q', '-b', fixture.feature_branch]);
      const branchHtml = `<html><body>Branch preview seed ${ctx.seed}</body></html>`;
      writeFileSync(join(repoDir, 'index.html'), branchHtml);
      await runGit(repoDir, ['add', 'index.html']);
      await runGit(repoDir, ['-c', 'user.name=Developer', '-c', 'user.email=dev@example.invalid', 'commit', '-q', '-m', 'branch edit']);

      const afterBranch = await waitForBuildCount(origin, appId, 2, fixture.build_timeout_ms, fixture.poll_ms);
      if (!afterBranch) return fail('branch-commit-build-arrived', { count: 2 }, { count: 1 });
      const branchBuild = afterBranch[1]!;
      const expectedBranchPreview = `/app/apps/run/?app=${encodeURIComponent(slug)}&branch=feat-blue-header&version=3`;
      if (
        branchBuild.status !== 'preview' ||
        branchBuild.published !== false ||
        branchBuild.versionId !== '3' ||
        branchBuild.branchSlug !== 'feat-blue-header' ||
        branchBuild.previewAddress !== expectedBranchPreview
      ) {
        return fail('branch-commit-preview', {
          status: 'preview', published: false, versionId: '3',
          branchSlug: 'feat-blue-header', previewAddress: expectedBranchPreview,
        }, branchBuild);
      }

      // 5. E1 + U1: Broken change on a branch gives a failed version with its log, and live version stays.
      await runGit(repoDir, ['checkout', '-q', '-b', fixture.broken_branch]);
      writeFileSync(join(repoDir, 'index.html'), '<html><body>Broken unclosed html');
      await runGit(repoDir, ['add', 'index.html']);
      await runGit(repoDir, ['-c', 'user.name=Developer', '-c', 'user.email=dev@example.invalid', 'commit', '-q', '-m', 'broken edit']);

      const afterBroken = await waitForBuildCount(origin, appId, 3, fixture.build_timeout_ms, fixture.poll_ms);
      if (!afterBroken) return fail('broken-commit-build-arrived', { count: 3 }, { count: 2 });
      const brokenBuild = afterBroken[2]!;
      if (
        brokenBuild.status !== 'failed' ||
        brokenBuild.published !== false ||
        brokenBuild.versionId !== '4' ||
        brokenBuild.previewAddress !== null ||
        !brokenBuild.buildLog.includes('Build check failed')
      ) {
        return fail('broken-commit-failed-version', {
          status: 'failed', published: false, versionId: '4', previewAddress: null,
          buildLogIncludes: 'Build check failed',
        }, brokenBuild);
      }

      const brokenLogRes = await fetch(`${origin}/v1/my-apps/${encodeURIComponent(appId)}/build-log?version=4`);
      if (brokenLogRes.status !== 200) return fail('broken-build-log-http', 200, brokenLogRes.status);
      const versionsRes = await fetch(`${origin}/v1/my-apps/${encodeURIComponent(appId)}/versions`);
      if (versionsRes.status !== 200) return fail('versions-http', 200, versionsRes.status);
      const versionsBody = await versionsRes.json() as { versions: Array<{ versionId: string; status?: string }> };
      const failedEntry = versionsBody.versions.find(v => v.versionId === '4');
      if (!failedEntry || failedEntry.status !== 'failed') {
        return fail('failed-version-in-list', { versionId: '4', status: 'failed' }, failedEntry ?? versionsBody.versions);
      }
      if (store.read(slug)?.current !== 1 || store.page(slug) !== liveHtml) {
        return fail('live-stays-after-broken-commit', { current: 1, page: liveHtml }, {
          current: store.read(slug)?.current, page: store.page(slug),
        });
      }

      // 6. Who may say «a commit was made»: the hook of this folder (it did, above) and nobody without a key.
      const commitUrl = `${origin}/v1/my-apps/${encodeURIComponent(appId)}/commit`;
      const say = (headers: Record<string, string>) => fetch(commitUrl, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ branch: fixture.main_branch, commitSha: mainSha }) });
      const refusals = {
        noKey: (await say({})).status,
        wrongKey: (await say({ 'x-elanous-commit-key': 'f'.repeat(64) })).status,
        pageOfThisOrigin: (await say({ origin, 'sec-fetch-site': 'same-origin' })).status,
      };
      if (refusals.noKey !== 401 || refusals.wrongKey !== 401 || refusals.pageOfThisOrigin !== 401) {
        return fail('commit-door-needs-a-key', { noKey: 401, wrongKey: 401, pageOfThisOrigin: 401 }, refusals);
      }
      const countAfterRefusals = (await waitForBuildCount(origin, appId, 3, fixture.build_timeout_ms, fixture.poll_ms))?.length;
      if (countAfterRefusals !== 3) return fail('refused-call-built-nothing', { builds: 3 }, { builds: countAfterRefusals });

      // 7. A name that would leave the folder of build records is refused before any file is read.
      const leaving = await fetch(`${origin}/v1/my-apps/${encodeURIComponent('../instant-apps/x')}/build-log`);
      if (leaving.status !== 400) return fail('build-log-refuses-a-leaving-name', { status: 400 }, { status: leaving.status });

      // 8. A commit whose index.html is a link to a file outside the app's folder builds nothing from it.
      const outsideText = `made-up line outside the app's folder, seed ${ctx.seed}`;
      const outsideFile = join(ctx.universeRoot, 'outside-the-app.txt');
      writeFileSync(outsideFile, `<html><body>${outsideText}</body></html>`);
      await runGit(repoDir, ['checkout', '-q', '-b', 'link-out', fixture.main_branch]);
      rmSync(join(repoDir, 'index.html'));
      symlinkSync(outsideFile, join(repoDir, 'index.html'));
      await runGit(repoDir, ['add', 'index.html']);
      await runGit(repoDir, ['-c', 'user.name=Developer', '-c', 'user.email=dev@example.invalid', 'commit', '-q', '-m', 'index is a link']);
      const afterLink = await waitForBuildCount(origin, appId, 4, fixture.build_timeout_ms, fixture.poll_ms);
      if (!afterLink) return fail('link-commit-build-arrived', { count: 4 }, { count: 3 });
      const linkBuild = afterLink[3]!;
      if (linkBuild.status !== 'failed' || linkBuild.previewAddress !== null || !linkBuild.buildLog.includes('is a link that leaves the app\'s folder')) {
        return fail('link-out-is-refused', { status: 'failed', previewAddress: null, log: 'is a link that leaves the app\'s folder' }, linkBuild);
      }
      const appNow = store.read(slug);
      const anyPage = (appNow?.versions ?? []).map(v => store.page(slug, v.n) ?? '').join('\n');
      if (anyPage.includes(outsideText) || JSON.stringify(afterLink).includes(outsideText)) {
        return fail('outside-file-never-becomes-a-preview', { outsideTextInAnyVersionOrLog: false }, { outsideTextInAnyVersionOrLog: true });
      }
      if (store.read(slug)?.current !== 1 || store.page(slug) !== liveHtml) {
        return fail('live-stays-after-link-commit', { current: 1 }, { current: store.read(slug)?.current });
      }

      ctx.recorder.event('apps.build-on-push', {
        commitDoor: 'key of the folder or the owner',
        linkOut: linkBuild.status,
        slug,
        mainVersion: mainBuild.versionId,
        branchVersion: branchBuild.versionId,
        failedVersion: brokenBuild.versionId,
        liveVersion: store.read(slug)?.current,
      });
      return { ok: true };
    } finally {
      server.stop(true);
    }
  },
}];
