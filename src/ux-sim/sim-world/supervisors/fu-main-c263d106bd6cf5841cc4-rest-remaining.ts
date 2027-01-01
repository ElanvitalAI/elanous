import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { XMLParser } from 'fast-xml-parser';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { STATIC_TOOLS } from '../../../cli/doctor-static-tools.js';

const id = 'FU-MAIN-C263D106BD6CF5841CC4-REST-REMAINING';
const testName = 'installs a working elanous and records nonempty metadata without leaving its isolated home';
const root = resolve(import.meta.dir, '../../../..');

export function namedPass(report: string): boolean {
  try {
    const parsed = new XMLParser({ ignoreAttributes: false, isArray: tag => tag === 'testsuite' || tag === 'testcase' }).parse(report);
    const collect = (suite: any): any[] => [
      ...(suite.testcase ?? []),
      ...(suite.testsuite ?? []).flatMap(collect),
    ];
    const found = parsed.testsuites.testsuite.flatMap(collect).filter((item: any) => item['@_name'] === testName && item['@_classname'] === 'scripts/install.sh');
    return found.length === 1 && found[0].skipped === undefined && found[0].failure === undefined
      && found[0].error === undefined && Number(found[0]['@_assertions']) > 0;
  } catch { return false; }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'A working isolated install keeps its metadata and cache fallback',
  async run(ctx) {
    const dir = mkdtempSync(join(tmpdir(), 'fu-c263-install-'));
    try {
      const home = join(dir, 'home');
      const cache = join(home, '.bun', 'install', 'cache');
      const blocked = join(dir, 'not-a-directory');
      writeFileSync(blocked, 'file');
      const requested = join(blocked, 'cache');
      const fallback = spawnSync('/bin/bash', [join(root, 'scripts/install.sh'), '--prefix', join(dir, 'prefix')], {
        cwd: root, encoding: 'utf8', timeout: 30_000,
        env: { HOME: home, PATH: '/usr/local/bin:/usr/bin:/bin', BUN_INSTALL: join(home, '.bun'), BUN_INSTALL_CACHE_DIR: requested, ELANOUS_INSTALL_LANG: 'en', ELANOUS_INSTALL_INTERACTIVE: '0', NODE_ENV: 'test' },
      });
      if (fallback.error || fallback.signal || fallback.status !== 1 || !existsSync(cache)
          || !fallback.stderr.includes('Installation not started: consent required')
          || !fallback.stderr.includes(`Bun cache is not writable at ${requested}; using ${cache}.`)) {
        return simWorldFailure('The installer must use its isolated writable cache when the requested cache is unusable', `${fallback.error ?? fallback.signal ?? fallback.status}: ${fallback.stderr}`);
      }
      // Pack the real checkout without network or prepack side effects. Only bun's
      // dependency download is simulated; the installer and CLI remain real.
      const packed = spawnSync(process.execPath, ['pm', 'pack', '--ignore-scripts', '--destination', dir], {
        cwd: root, encoding: 'utf8', timeout: 180_000, maxBuffer: 32 * 1024 * 1024,
      });
      const archives = readdirSync(dir).filter(name => name.endsWith('.tgz'));
      if (packed.error || packed.signal || packed.status !== 0 || archives.length !== 1) {
        return simWorldFailure('Could not pack the real application', `${packed.error ?? packed.signal ?? packed.status}: ${packed.stderr}`);
      }
      const bin = join(dir, 'bin');
      mkdirSync(bin);
      const helper = join(dir, 'add.cjs');
      writeFileSync(helper, `const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const args=process.argv.slice(2); if(args[0]!=='add'||args[1]!=='--no-save'||args[2]!=='--ignore-scripts') process.exit(64);
const archive=args.at(-1), dest=path.join(process.cwd(),'node_modules');
fs.mkdirSync(dest,{recursive:true}); const r=cp.spawnSync('tar',['-xzf',archive,'-C',dest]); if(r.error||r.status!==0) process.exit(65);
fs.renameSync(path.join(dest,'package'),path.join(dest,'elanous'));
for(const name of fs.readdirSync(process.env.SCENE_DEPS)) if(name!=='elanous') fs.symlinkSync(path.join(process.env.SCENE_DEPS,name),path.join(dest,name),'dir');
`);
      const quote = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;
      writeFileSync(join(bin, 'bun'), `#!/bin/sh\nif [ "$1" = add ]; then exec ${quote(process.execPath)} ${quote(helper)} "$@"; fi\nexec ${quote(process.execPath)} "$@"\n`, { mode: 0o755 });
      const doctorBin = join(dir, 'doctor-bin');
      mkdirSync(doctorBin);
      symlinkSync('/usr/bin/git', join(doctorBin, 'git'));
      symlinkSync(process.execPath, join(doctorBin, 'bun'));
      for (const [name, output] of [['gh', `gh version ${STATIC_TOOLS.gh.version}`], ['rg', 'ripgrep 14.0.0'], ['codex', `codex ${STATIC_TOOLS.codex.version}`]]) {
        writeFileSync(join(doctorBin, name!), `#!/bin/sh\nif [ "$1" = auth ] && [ "$2" = status ]; then exit 1; fi\necho ${quote(output!)}\n`, { mode: 0o755 });
      }
      const prefix = join(dir, 'installed');
      const archive = join(dir, archives[0]!);
      // Do not inherit a fleet capsule's brain, state, credentials or proxy settings.
      // This install is a fresh user's isolated home, not the invoking worker.
      const env: NodeJS.ProcessEnv = { HOME: home, XDG_CONFIG_HOME: join(home, '.config'), XDG_CACHE_HOME: join(home, '.cache'), BUN_INSTALL: join(home, '.bun'), BUN_INSTALL_CACHE_DIR: cache,
        PATH: `${bin}:${doctorBin}:/usr/local/bin:/usr/bin:/bin`, SCENE_DEPS: join(root, 'node_modules'), ELANOUS_INSTALL_LANG: 'en',
        NODE_ENV: 'test', ELANOUS_STATE_DIR: join(dir, 'state'), ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_TEST_BIN_PATH_CANDIDATES: doctorBin,
        ELANOUS_INSTALL_INTERACTIVE: '0', ELANOUS_OWN_BUN: '0' };
      const run = spawnSync('/bin/bash', [join(root, 'scripts/install.sh'), '--yes', '--prefix', prefix,
        '--source', archive, '--pwa-optional', '--no-modify-path', '--no-setup'], { cwd: root, env, encoding: 'utf8', timeout: 180_000 });
      if (run.error || run.signal || run.status !== 0) {
        return simWorldFailure('The isolated installation did not finish', `${run.error ?? run.signal ?? run.status}: ${run.stdout.slice(-4000)}\n${run.stderr.slice(-4000)}`);
      }
      let metadata: { version?: string; source?: string; installedAt?: string };
      try { metadata = JSON.parse(readFileSync(join(prefix, 'install.json'), 'utf8')); }
      catch { return simWorldFailure('Installation metadata is missing or broken', 'install.json could not be read'); }
      const packageVersion = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
      const version = spawnSync(join(prefix, 'bin', 'elanous'), ['--version'], { cwd: dir, env, encoding: 'utf8', timeout: 60_000 });
      if (metadata.version !== packageVersion || metadata.source !== archive || !metadata.installedAt
          || version.error || version.signal || version.status !== 0 || !version.stdout.includes(packageVersion)) {
        return simWorldFailure('The installed CLI and its metadata must agree', `${version.error ?? version.signal ?? version.status}: ${version.stderr}`);
      }
      ctx.recorder.event('isolated-install-recovery', { test: testName, pass: 1, fail: 0, cacheFallback: true });
      return { ok: true };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  },
}];
