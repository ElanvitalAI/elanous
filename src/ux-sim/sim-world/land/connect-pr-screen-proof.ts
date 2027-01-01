import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dispatchOpenPullRequest } from '../../../tool-runtime/git-pr-runtime.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CONNECT-PR-SCREEN-PROOF',
  title: 'A pull request includes its changed screen when a camera is available',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'screen-proof-'));
    const git = (...args: string[]) => {
      const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout.trim();
    };
    git('init', '-b', 'main');
    mkdirSync(join(root, 'apps', 'web'), { recursive: true });
    writeFileSync(join(root, 'apps', 'web', 'page.html'), '<h1>Before</h1>');
    git('add', '.');
    git('-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-m', 'base');
    git('switch', '-c', 'feature');
    writeFileSync(join(root, 'apps', 'web', 'page.html'), '<h1>After</h1>');
    git('add', '.');
    git('-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-m', 'change page');
    const commit = git('rev-parse', 'HEAD');
    let sent = '';
    let remoteHead = commit;
    let privateRepo = true;
    let repoStatus = 0;
    const runner = (_cmd: string, argv: string[], stdin: string) => {
      if (argv[0] === 'repo') return { status: repoStatus, stdout: JSON.stringify({ nameWithOwner: 'example/example', isPrivate: privateRepo }), stderr: '' };
      if (argv[0] === 'api') return { status: 0, stdout: JSON.stringify({ sha: remoteHead }), stderr: '' };
      assert.deepEqual(argv.slice(0, 2), ['pr', 'create']);
      sent = stdin;
      return { status: 0, stdout: 'https://github.com/example/example/pull/42', stderr: '' };
    };
    const unavailable = dispatchOpenPullRequest({ title: 'Change a page', body: 'A made-up page.' }, { cwd: root, runner });
    assert.equal(unavailable.url, 'https://github.com/example/example/pull/42');
    assert.equal(sent.includes('Automatic screen capture is unavailable; no automatic picture was attached.'), true);
    let captured = '';
    const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lX0AAAAASUVORK5CYII=', 'base64');
    dispatchOpenPullRequest({ title: 'Change a page', body: 'A made-up page.' }, {
      cwd: root, runner,
      screenProofDevice: {
        syntheticDataOnly: true,
        captureAtCommit(at) {
          assert.equal(git('show', `${at}:apps/web/page.html`), '<h1>After</h1>');
          captured = at;
          return { fromCommit: at, bytes: image.length, tags: [] };
        },
        publishPrivate() {
          writeFileSync(join(root, 'fake-picture.png'), image);
          return 'https://github.com/example/example/raw/artifacts/screen.png';
        },
      },
    });
    assert.equal(captured, commit);
    assert.deepEqual(readFileSync(join(root, 'fake-picture.png')), image);
    assert.equal(sent.includes(`![screen proof](https://github.com/example/example/raw/artifacts/screen.png) — taken at ${commit}`), true);

    let publications = 0;
    let tag = 'secret';
    let pictureCommit = commit;
    let cameraFailure = false;
    const device = {
      syntheticDataOnly: true as const,
      captureAtCommit() {
        if (cameraFailure) throw new Error('camera unavailable');
        return { fromCommit: pictureCommit, bytes: image.length, tags: [tag] };
      },
      publishPrivate() {
        publications++;
        return 'https://github.com/example/example/raw/artifacts/screen.png';
      },
    };
    const attempt = () => dispatchOpenPullRequest({ title: 'Change a page', body: 'A made-up page.' }, { cwd: root, runner, screenProofDevice: device });
    attempt();
    assert.equal(publications, 0, 'sensitive images are never published');
    assert.equal(sent.includes('Automatic screen capture is unavailable; no automatic picture was attached.'), true);
    tag = 'safe';
    pictureCommit = 'old-commit';
    attempt();
    assert.equal(publications, 0, 'an old picture is never published');
    pictureCommit = commit;
    remoteHead = 'different-commit';
    attempt();
    assert.equal(publications, 0, 'a different remote head is never published');
    remoteHead = commit;
    privateRepo = false;
    attempt();
    assert.equal(publications, 0, 'a public repository never receives a picture');
    privateRepo = true;
    repoStatus = 1;
    attempt();
    assert.equal(publications, 0, 'a failed repository read never publishes a picture');
    repoStatus = 0;
    cameraFailure = true;
    sent = '';
    let failureUrl = '';
    try {
      failureUrl = attempt().url;
    } catch {
      // An escaped camera failure is observed as a PR that was never opened.
    }
    assert.equal(failureUrl, 'https://github.com/example/example/pull/42', 'camera failure must not prevent PR creation');
    assert.equal(sent.includes('Automatic screen capture is unavailable; no automatic picture was attached.'), true);
    return { ok: true };
  },
}];
