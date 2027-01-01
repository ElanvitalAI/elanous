import { expect, test } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { switchBetweenMerges } from '../../cli/self-update.js';
import { tryAdvisoryFileLock } from '../../storage/advisory-file-lock.js';
import { landMergeLocked } from './live.js';

// Regression for the actual install and train merge paths. No GitHub or live state is used.
test('the installed build remains unchanged until the in-flight merge finishes', async () => {
  const repo = resolve(import.meta.dir, '../../..');
  const root = mkdtempSync(join(tmpdir(), 'rail-merge-regression-'));
  const state = join(root, 'state');
  const install = join(root, 'install');
  const old = 'old-aaaaaaaaaaaa';
  const sha = 'b'.repeat(40);
  const current = join(install, 'current');
  const started = join(root, 'merge-started');
  const installStarted = join(root, 'install-started');
  const release = join(root, 'merge-release');
  const env = { ...process.env, HOME: root, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit' };
  let merge: ReturnType<typeof landMergeLocked> | undefined;
  try {
    mkdirSync(join(state, 'land-graph'), { recursive: true });
    mkdirSync(join(install, 'versions', old, 'node_modules/elanous/bin'), { recursive: true });
    writeFileSync(join(install, 'versions', old, 'node_modules/elanous/bin/elanous.mjs'), '');
    writeFileSync(join(install, 'install.json'), JSON.stringify({ versionDir: `versions/${old}`, commit: 'a'.repeat(40) }));
    symlinkSync(`versions/${old}`, current);
    const pkg = join(root, 'package');
    for (const dir of ['bin', 'apps/pwa/out', 'src/version']) mkdirSync(join(pkg, dir), { recursive: true });
    writeFileSync(join(pkg, 'bin/elanous.mjs'), '');
    writeFileSync(join(pkg, 'apps/pwa/out/index.html'), '<html>ready</html>');
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'elanous', version: '1.0.0' }));
    writeFileSync(join(pkg, 'src/version/packed-revision.json'), JSON.stringify({ commit: sha }));
    const archive = join(root, 'candidate.tgz');
    const tar = spawnSync('tar', ['-czf', archive, '-C', root, 'package']);
    if (tar.status !== 0) throw new Error(`The fixture archive should be created; expected status 0, observed ${tar.status}.`);
    const childFile = join(root, 'install-child.ts');
    writeFileSync(childFile, `import { installDevBuild } from ${JSON.stringify(join(repo, 'src/cli/self-update.ts'))};
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
installDevBuild(${JSON.stringify(root)}, ${JSON.stringify(sha)}, { installRoot: ${JSON.stringify(install)}, runInstaller(token) {
  writeFileSync(${JSON.stringify(installStarted)}, '');
  return spawnSync('bash', [${JSON.stringify(join(repo, 'scripts/install.sh'))}, '--yes', '--no-setup', '--no-install-deps', '--no-modify-path', '--no-bootstrap-bun', '--prefix', ${JSON.stringify(install)}, '--source', ${JSON.stringify(archive)}], { encoding: 'utf8', cwd: ${JSON.stringify(root)}, env: { ...process.env, ELANOUS_DEV_STAGE: token } });
} });`);
    merge = landMergeLocked({ lockFile: join(state, 'land-graph', 'land.lk'), argv: ['sh', '-c', 'touch "$1"; while [ ! -f "$2" ]; do sleep 0.02; done; echo "OK batch-preflight"', 'merge', started, release], env, timeoutMs: 20000, retryMs: 5 });
    for (let i = 0; i < 1000 && !existsSync(started); i++) await Bun.sleep(5);
    if (!existsSync(started)) throw new Error('The merge should begin before installation; expected started=true, observed started=false.');
    const child = spawn(process.execPath, [childFile], { cwd: root, env, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolveExit, reject) => {
      child.once('error', reject);
      child.once('exit', (code, signal) => resolveExit({ code, signal }));
    });
    for (let i = 0; i < 1000 && !existsSync(installStarted); i++) await Bun.sleep(5);
    if (!existsSync(installStarted)) throw new Error('The installer should start during the merge; expected started=true, observed started=false.');
    // The staged receipt proves installation reached publication before observing current.
    let staged = false;
    for (let i = 0; i < 1000 && !staged; i++) {
      staged = readdirSync(install).some(name => name.startsWith('.stage-') && name.endsWith('.json'));
      if (!staged) await Bun.sleep(5);
    }
    if (!staged) throw new Error(`The installer should stage its receipt while the merge runs: ${stderr}`);
    await Bun.sleep(100);
    const observed = readlinkSync(current);
    const changedWhileMerging = observed !== `versions/${old}`;
    const exitedWhileMerging = child.exitCode !== null || child.signalCode !== null;
    writeFileSync(release, '');
    const outcome = await merge;
    const result = await exited;
    if (changedWhileMerging) throw new Error(`The installed build should remain unchanged during the merge; expected versions/${old}, observed ${observed}.`);
    if (exitedWhileMerging) throw new Error(`The installer should wait for the merge; observed exit ${result.code} signal=${result.signal}: ${stderr}`);
    if (result.code !== 0) throw new Error(`The installer should succeed after the merge; expected exit 0, observed ${result.code} signal=${result.signal}: ${stderr}`);
    if (!outcome.landed) throw new Error(`The merge should land; expected landed=true, observed ${JSON.stringify(outcome)}.`);
    const final = readlinkSync(current);
    if (final !== 'versions/1.0.0') throw new Error(`The installed build should switch after the merge; expected versions/1.0.0, observed ${final}.`);
  } finally {
    writeFileSync(release, '');
    if (merge) await merge;
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

test('the train is kept out only while the switch runs, and nothing holds an install up for good', () => {
  const root = mkdtempSync(join(tmpdir(), 'switch-between-merges-'));
  const lock = join(root, 'land-graph', 'land.lk');
  try {
    let runs = 0;
    expect(switchBetweenMerges(lock, () => { runs++; })).toBe('no-train');
    expect(existsSync(lock)).toBe(false); // a customer's machine gets no train files
    tryAdvisoryFileLock(lock)!();
    expect(switchBetweenMerges(lock, () => { runs++; expect(tryAdvisoryFileLock(lock)).toBeNull(); })).toBe('between');
    const merge = tryAdvisoryFileLock(lock);
    expect(merge).not.toBeNull(); // free again at once
    expect(switchBetweenMerges(lock, () => { runs++; }, 100)).toBe('limit');
    merge!();
    expect(() => switchBetweenMerges(lock, () => { throw new Error('switch failed'); })).toThrow('switch failed');
    const after = tryAdvisoryFileLock(lock);
    expect(after).not.toBeNull();
    after!();
    expect(runs).toBe(3);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
