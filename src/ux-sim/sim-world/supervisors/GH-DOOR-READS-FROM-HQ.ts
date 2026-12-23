// GH-DOOR-READS-FROM-HQ — the shared gh door, called from the places where HQ really runs it: `/` (the nexus), an install folder (every tick),
// somebody else's repository, and a machine without an HQ repository. Each case is a process of its own with a gh that says where it stood.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const CELL = 'GH-DOOR-READS-FROM-HQ', DOOR = resolve(import.meta.dir, '../../../git-fs/gh-cli.ts');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'A gh read without a repository is asked from the HQ repository; a write, another repository and a machine without HQ stay as they are',
  async run(ctx) {
    const at = (...p: string[]) => { const d = join(ctx.universeRoot, ...p); mkdirSync(d, { recursive: true }); return realpathSync(d); };
    const bin = join(at('bin'), 'gh'); writeFileSync(bin, '#!/bin/sh\npwd -P\n'); chmodSync(bin, 0o755);
    const home = at('home'), hq = at('home', 'elanous-hq', 'repo.git'), customer = at('customer'), install = at('home', 'share', 'node_modules', 'elanous'), other = at('other-project', 'src');
    mkdirSync(join(hq, 'objects')); writeFileSync(join(hq, 'HEAD'), 'ref: refs/heads/main\n'); at('other-project', '.git');
    const stood = (cwd: string, args: string[], over: { home?: string; env?: Record<string, string> } = {}) => {
      const r = spawnSync(process.execPath, ['-e', `const m = await import(${JSON.stringify(DOOR)}); const a = ${JSON.stringify(args)}; const s = m.runGhCliWithResult(a, { bin: ${JSON.stringify(bin)} }); process.stdout.write('AT ' + s.stdout.toString().trim() + ' END'); process.exit(0);`],
        { cwd, encoding: 'utf8', timeout: 60_000, env: { PATH: process.env.PATH ?? '', TMPDIR: at('tmp'), HOME: over.home ?? home, ELANOUS_STATE_DIR: at('state'), ELANOUS_STATE_DIR_SOURCE: 'explicit', ...over.env } });
      const where = /AT (.*) END/u.exec(r.stdout)?.[1]; ctx.recorder.event('stood', { cwd, args, where, err: r.stderr.slice(0, 300) }); return where;
    };
    const view = ['pr', 'view', '7', '--json', 'state'];
    // C1 the two places HQ calls it from
    assert.equal(stood('/', view), hq); assert.equal(stood(install, view), hq);
    assert.equal(stood('/', ['api', 'repos/{owner}/{repo}/pulls/7']), hq);
    // E1 inside another repository the question stays there, in a folder of it too
    assert.equal(stood(other, view), other);
    // E2 a call that writes is not sent anywhere: it fails as before, where it stood
    for (const write of [['pr', 'merge', '7'], ['pr', 'comment', '7', '--body', 'x'], ['pr', 'close', '7'], ['api', '-X', 'POST', 'repos/{owner}/{repo}/issues'], ['api', 'repos/{owner}/{repo}/issues', '-f', 'title=x'], ['label', 'create', 'x']])
      assert.equal(stood('/', write), '/', write.join(' '));
    // E3 a machine without an HQ repository, and a call that names its repository itself
    assert.equal(stood('/', view, { home: customer }), '/');
    assert.equal(stood('/', [...view, '--repo', 'a/b']), '/'); assert.equal(stood('/', view, { env: { GH_REPO: 'a/b' } }), '/');
    return { ok: true };
  },
}];
