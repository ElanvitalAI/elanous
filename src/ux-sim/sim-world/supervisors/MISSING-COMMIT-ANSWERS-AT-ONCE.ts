import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { objectPresence } from '../../../kit/git-control/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MISSING-COMMIT-ANSWERS-AT-ONCE', title: 'A partial clone answers locally and a separate fetch brings a commit',
  async run(ctx) {
    try {
      const source = join(ctx.universeRoot, 'source'), clone = join(ctx.universeRoot, 'clone');
      mkdirSync(source);
      const git = (cwd: string, ...args: string[]) => {
        const r = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 10000 });
        assert.equal(r.status, 0, r.stderr); return r.stdout.trim();
      };
      git(source, 'init', '-q');
      git(source, 'config', 'user.name', 'test'); git(source, 'config', 'user.email', 'test@test');
      git(source, 'config', 'uploadpack.allowFilter', 'true');
      writeFileSync(join(source, 'file'), String(ctx.seed)); git(source, 'add', '.'); git(source, 'commit', '-qm', 'first');
      git(ctx.universeRoot, 'clone', '-q', '--filter=blob:none', `file://${source}`, clone);
      assert.equal(git(clone, 'config', '--get', 'remote.origin.promisor'), 'true');
      const first = git(source, 'rev-parse', 'HEAD');
      writeFileSync(join(source, 'file'), 'second'); git(source, 'commit', '-qam', 'second');
      const second = git(source, 'rev-parse', 'HEAD');
      const start = Date.now(); const present = objectPresence(clone, `${first}^{commit}`);
      const missing = objectPresence(clone, `${second}^{commit}`); const absent = objectPresence(clone, `${'a'.repeat(40)}^{commit}`);
      const durationMs = Date.now() - start;
      ctx.recorder.event('probes', { present, missing, absent, durationMs });
      assert.equal(present, 'there'); assert.equal(missing, 'not there'); assert.equal(absent, 'not there');
      assert.ok(durationMs < 3000, `probes took ${durationMs}ms`);
      git(clone, 'fetch', '-q', '--no-tags', 'origin', second);
      assert.equal(objectPresence(clone, `${second}^{commit}`), 'there');
      return { ok: true };
    } catch (e) { return { ok: false, diff: String(e) }; }
  },
}];
