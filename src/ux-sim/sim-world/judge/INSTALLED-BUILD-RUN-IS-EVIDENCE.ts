// INSTALLED-BUILD-RUN-IS-EVIDENCE — an installed-build receipt is a durable cell proof, not a PR receipt.
// The fixture uses a real git repository and the shipped cell-proof store. Every assertion observes an output or a hash;
// no result is injected into the scene.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { installedRunCanProve, installedRunReceiptHolds, readInstalledRunReceipt, writeProofRecord, type InstalledRunReceipt } from '../../../kit/cell-proof/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID = 'INSTALLED-BUILD-RUN-IS-EVIDENCE';
const sha = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const put = (root: string, path: string, text: string) => { mkdirSync(join(root, path, '..'), { recursive: true }); writeFileSync(join(root, path), text); };
const treeHash = (root: string): string => {
  const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });
  return sha(walk(root).sort().map(path => `${path.slice(root.length)}:${sha(readFileSync(path))}`).join('\n'));
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID,
  title: 'A sealed installed-build run proves a landed cell across unrelated main movement and refuses stale evidence',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'installed-build-proof');
    const repo = join(root, 'repo');
    const state = join(root, 'test-state');
    const operating = join(root, 'operating-state');
    mkdirSync(repo, { recursive: true }); mkdirSync(state, { recursive: true }); mkdirSync(operating, { recursive: true });
    const cell = 'INSTALLED-CELL';
    const scene = 'src/ux-sim/sim-world/judge/fixture-scene.ts';
    const product = 'src/product.ts';
    const log = join(state, 'installed-run.log');
    try {
      git(repo, 'init', '-qb', 'main'); git(repo, 'config', 'user.name', 'scene'); git(repo, 'config', 'user.email', 'scene@example.invalid');
      put(repo, product, 'export const product = "landed";\n');
      put(repo, scene, 'export const scene = "green";\n');
      git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'base');
      const base = git(repo, 'rev-parse', 'HEAD');
      // The installed build is exactly the landing that contains the product and scene.
      git(repo, 'commit', '--allow-empty', '-qm', 'land cell (#123)');
      const landing = git(repo, 'rev-parse', 'HEAD');
      git(repo, 'update-ref', 'refs/remotes/origin/main', landing);
      const sceneHash = sha(readFileSync(join(repo, scene)));
      const productHash = sha(readFileSync(join(repo, product)));
      writeFileSync(log, 'installed build ran scene with seed 17\ninstalled build ran scene with seed 29\nPASS\n');
      const receipt: InstalledRunReceipt = { v: 1, kind: 'installed-run', cell, buildCommit: landing,
        scenes: { [scene]: sceneHash }, productFiles: { [product]: productHash }, seeds: [17, 29], result: 'pass',
        at: new Date().toISOString(), logSha256: sha(readFileSync(log)), log };
      writeProofRecord(state, receipt);
      const before = treeHash(operating);
      assert.equal(readInstalledRunReceipt(state, cell)?.buildCommit, landing, 'receipt build');
      assert.deepEqual(readInstalledRunReceipt(state, cell)?.seeds, [17, 29], 'receipt seeds');
      assert.deepEqual(installedRunReceiptHolds(state, repo, receipt, landing), { ok: true }, 'receipt holds');
      assert.deepEqual(installedRunCanProve(state, repo, landing, cell, [{ pr: 123, landedHead: landing }]), { ok: true, why: installedRunCanProve(state, repo, landing, cell, [{ pr: 123, landedHead: landing }]).why }, 'can prove');

      // Twenty unrelated main moves do not invalidate the receipt: ancestry and the named bytes are what matter.
      for (let i = 0; i < 20; i++) { put(repo, `unrelated-${i}.txt`, `${i}\n`); git(repo, 'add', '.'); git(repo, 'commit', '-qm', `main moves ${i}`); }
      const movedMain = git(repo, 'rev-parse', 'HEAD'); git(repo, 'update-ref', 'refs/remotes/origin/main', movedMain);
      assert.equal(installedRunCanProve(state, repo, movedMain, cell, [{ pr: 123, landedHead: landing }]).ok, true);

      // A product edit after the build invalidates the same receipt.
      put(repo, product, 'export const product = "changed after install";\n'); git(repo, 'add', product); git(repo, 'commit', '-qm', 'product changed');
      const changedMain = git(repo, 'rev-parse', 'HEAD');
      assert.equal(installedRunReceiptHolds(state, repo, receipt, changedMain).ok, false);
      assert.equal(installedRunCanProve(state, repo, changedMain, cell, [{ pr: 123, landedHead: landing }]).ok, false);

      // A build before the landing is refused by ancestry, while each damaged evidence axis names itself.
      const oldState = join(root, 'old-state'); mkdirSync(oldState, { recursive: true });
      writeFileSync(join(oldState, 'old.log'), 'old build\n');
      const old: InstalledRunReceipt = { ...receipt, buildCommit: base, log: join(oldState, 'old.log'), logSha256: sha(readFileSync(join(oldState, 'old.log'))) };
      writeProofRecord(oldState, old);
      assert.match(installedRunCanProve(oldState, repo, landing, cell, [{ pr: 123, landedHead: landing }]).why, /older than landing/u);
      const redState = join(root, 'red-state'); mkdirSync(redState, { recursive: true });
      writeFileSync(join(redState, 'red.log'), 'seed 29 failed\n');
      writeProofRecord(redState, { ...receipt, result: 'fail', log: join(redState, 'red.log'), logSha256: sha(readFileSync(join(redState, 'red.log'))) });
      assert.equal(installedRunReceiptHolds(redState, repo, readInstalledRunReceipt(redState, cell)!, landing).reason, 'red-seed');
      rmSync(log); assert.equal(readInstalledRunReceipt(state, cell), null);

      // The run's state is private; the operating state remains byte-for-byte unchanged.
      assert.equal(treeHash(operating), before);
      ctx.recorder.event('installed-run.receipt', { cell, build: landing, seeds: receipt.seeds, movedMain, productChangeRefused: true, operatingStateUnchanged: true });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(`installed-build scene failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
