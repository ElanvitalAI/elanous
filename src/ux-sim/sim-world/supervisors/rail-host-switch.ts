import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readlinkSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultPruneVersions, installDevBuild } from '../../../cli/self-update.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { nodePlace, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { spawnElanousBun, spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { canaryLedger, hostFence, installingHost } from '../../../worker/fleet-canary-ledger.js';
import { simCellContract } from '../fleet/cell-contract.js';
import { rig } from '../fleet/spot-edge-conductor.js';
import type { SimWorldScenario } from '../types.js';

const sha = 'b'.repeat(40), old = 'old-aaaaaaaaaaaa', next = 'new-' + sha.slice(0, 12);
function writePackage(pkg: string, name: string) {
  mkdirSync(join(pkg, 'bin'), { recursive: true });
  mkdirSync(join(pkg, 'apps/pwa/out'), { recursive: true });
  writeFileSync(join(pkg, 'bin/elanous.mjs'), 'console.log(' + JSON.stringify(name) + ')');
  writeFileSync(join(pkg, 'apps/pwa/out/index.html'), '<html>ready</html>');
}

function fixture(root: string) {
  const versions = join(root, 'versions'), current = join(root, 'current');
  function stage(name: string, receipt: string, commit: string) {
    const pkg = join(versions, name, 'node_modules/elanous');
    writePackage(pkg, name);
    writeFileSync(receipt, JSON.stringify({ versionDir: 'versions/' + name, commit }));
  }
  stage(old, join(root, 'install.json'), 'a'.repeat(40));
  symlinkSync('versions/' + old, current);
  function serve() { return spawnElanousSync([], { stateDir: root, bin: join(current, 'node_modules/elanous/bin/elanous.mjs') }).stdout.toString().trim(); }
  const install = (during = () => {}) => installDevBuild(root, sha, { installRoot: root, runInstaller(token) {
    stage(next, join(root, '.stage-' + token + '.json'), sha);
    during();
    return { status: 0, stderr: '' };
  } });
  return { versions, current, install, serve };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GOAL-RAIL-HOST-SWITCH-WITHOUT-FENCE-PROOF', title: 'Place on the installing host before publication',
    async run(ctx) {
      const root = ctx.universeRoot, f = fixture(root), id = 'SIM-READY', host = 'worker-' + ctx.seed;
      const r = rig(join(root, 'loops/fleet'), id, () => false);
      r.hosts = [host];
      const d = r.d(new Date()), ledger = readLedger(d), contract = simCellContract(id);
      Object.assign(ledger.goals[id]!, { contract, goal: id + '\n\n' + contractDocumentBlock(contract) });
      writeFileSync(join(d.dir, 'ledger.json'), JSON.stringify(ledger));
      // Exercise the checkout's actual installer with a dependency-free local package.
      const pkg = join(root, 'package'), archive = join(root, 'candidate.tgz');
      writePackage(pkg, next);
      mkdirSync(join(pkg, 'src/version'), { recursive: true });
      writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'elanous', version: '1.0.0' }));
      writeFileSync(join(pkg, 'src/version/packed-revision.json'), JSON.stringify({ commit: sha }));
      assert.equal(spawnSync('tar', ['-czf', archive, '-C', root, 'package']).status, 0);
      await installingHost(root, id, host, async () => installDevBuild(root, sha, {
        installRoot: root, runInstaller(token) {
          const result = spawnSync('bash', [join(import.meta.dir, '../../../../scripts/install.sh'),
            '--yes', '--no-setup', '--no-install-deps', '--no-modify-path', '--no-bootstrap-bun',
            '--prefix', root, '--source', archive], { encoding: 'utf8', cwd: root,
            env: { ...process.env, HOME: root, ELANOUS_DEV_STAGE: token } });
          assert.equal(result.status, 0, result.stderr);
          assert.equal(nodePlace(d).host, host);
          assert.equal(r.launches.length, 1);
          assert.equal(f.serve(), old);
          return result;
        },
      }));
      assert.equal(f.serve(), next);
      ctx.recorder.event('placed', { host, old, next });
      return { ok: true };
    } },
  { id: 'RAIL-HOST-KILLED', title: 'SIGKILL before publication leaves old entry and releases writer',
    async run(ctx) {
      const root = ctx.universeRoot, f = fixture(root);
      const bin = join(root, 'installer.ts');
      writeFileSync(bin, `
        import { installDevBuild } from ${JSON.stringify(require.resolve('../../../cli/self-update.ts'))};
        installDevBuild('.', '${sha}', { installRoot: process.cwd(), runInstaller() {
          console.log('staging'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
        } });`);
      const child = spawnElanousBun([], { bin, cwd: root, stateDir: root, stdout: 'pipe', stderr: 'pipe' });
      try {
        assert.equal((await child.stdout.getReader().read()).done, false);
        assert.throws(() => f.install(), /update is in progress/);
        hostFence(root, 'dead', 'worker-' + ctx.seed, true);
      } finally { child.kill('SIGKILL'); await child.exited; }
      const db = canaryLedger(root);
      try {
        const row = db.query("SELECT expires FROM fences WHERE request='dead'").get() as { expires: number };
        assert(row.expires - Date.now() <= 10000);
      } finally { db.close(); }
      assert.equal(child.signalCode, 'SIGKILL');
      assert.equal(f.serve(), old);
      f.install();
      assert.equal(f.serve(), next);
      ctx.recorder.event('recovered', { signal: child.signalCode });
      return { ok: true };
    } },
  { id: 'RAIL-HOST-RACE', title: 'Overlapping writers publish one verified tree',
    async run(ctx) {
      const root = ctx.universeRoot, f = fixture(root);
      assert.throws(() => installDevBuild(root, sha, { installRoot: root, runInstaller(token) {
        writeFileSync(join(root, '.stage-' + token + '.json'), JSON.stringify({ commit: 'c'.repeat(40) }));
        return { status: 0, stderr: '' };
      } }), /commit mismatch/);
      assert.equal(f.serve(), old);
      let refused = false;
      f.install(() => {
        assert.throws(() => installDevBuild(root, 'c'.repeat(40), { installRoot: root,
          runInstaller() { throw Error('second writer entered'); } }), /update is in progress/);
        refused = true;
      });
      assert(refused);
      assert.equal(readlinkSync(f.current), 'versions/' + next);
      assert.equal(JSON.parse(readFileSync(join(root, 'install.json'), 'utf8')).commit, sha);
      assert.equal(f.serve(), next);
      ctx.recorder.event('published', { refused, sha });
      return { ok: true };
    } },
  { id: 'RAIL-HOST-LEASE', title: 'Old CLI lease protects its tree until exit',
    async run(ctx) {
      const f = fixture(ctx.universeRoot), dir = join(f.versions, old);
      const pkg = join(dir, 'node_modules/elanous');
      mkdirSync(join(pkg, 'src/platform'), { recursive: true });
      symlinkSync(join(import.meta.dir, '../../../version'), join(pkg, 'src/version'));
      symlinkSync(join(import.meta.dir, '../../../instance'), join(pkg, 'src/instance'));
      mkdirSync(join(pkg, 'src/nexus'), { recursive: true });
      symlinkSync(join(import.meta.dir, '../../../nexus/install'), join(pkg, 'src/nexus/install'));
      copyFileSync(join(import.meta.dir, '../../../../bin/elanous.mjs'), join(pkg, 'bin/elanous.mjs'));
      writeFileSync(join(pkg, 'src/platform/windows-child-hide.ts'),
        "export function installWindowsChildHide() { console.log('ready'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0); }");
      const child = spawnElanousBun([], { stateDir: ctx.universeRoot, stdout: 'pipe', stderr: 'pipe',
        bin: join(f.current, 'node_modules/elanous/bin/elanous.mjs') });
      const prune = () => defaultPruneVersions({ current: next, daemonSha: sha, keep: 1 }, f.versions);
      try {
        assert.equal((await child.stdout.getReader().read()).done, false);
        utimesSync(dir, 1, 1);
        f.install();
        assert(prune().kept.includes(old) && existsSync(dir));
      } finally { child.kill(); await child.exited; }
      assert(prune().removed.includes(old) && !existsSync(dir));
      ctx.recorder.event('pruned', { old });
      return { ok: true };
    } },
];
