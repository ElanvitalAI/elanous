// 12-31: the product took a new package, and 21 servers and Macs checked it with the packages of an older lock file until somebody looked. The shipped script in a real shell,
// with real folders, a real commit and a real process at work; only `bun` is made up: it writes the version the lock file names.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { renewCheckPackages } from '../../../kit/stage-ledger/check-packages.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'CHECK-FOLDER-GETS-TODAYS-PACKAGES', title: 'The hourly install renews the packages of the check folders from the frozen lock file, never while a check works with them', async run(ctx) {
  const workers: ReturnType<typeof spawn>[] = [];
  try {
    const home = realpathSync(mkdtempSync(join(ctx.universeRoot, 'server-'))), at = (...p: string[]): string => join(home, ...p), put = (path: string, text: string): void => { mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, text); };
    const env = { ...process.env, HOME: home, PATH: `${at('bin')}:${process.env.PATH}` }, sh = (argv: readonly string[]): string => execFileSync(argv[0]!, argv.slice(1), { cwd: home, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    put(at('bin/bun'), '#!/bin/sh\n[ "$*" = "install --frozen-lockfile" ] || exit 9\nv=$(cat bun.lock)\n[ "$v" = broken ] && { echo "lockfile had changes"; exit 1; }\nmkdir -p node_modules && echo "$v" > node_modules/version\nmkdir -p node_modules/node-pty\n'); chmodSync(at('bin/bun'), 0o755);
    // The terminal of the new packages: it starts unless the lock file says so. It is asked from the prepared folder, and once more in place.
    put(at('bin/node'), '#!/bin/sh\ncase "$PWD" in */.packages-new*) ;; *) [ "$(cat node_modules/version)" != not-in-place ] || exit 8 ;; esac\n[ "$(cat node_modules/version)" != no-terminal ]\n'); chmodSync(at('bin/node'), 0o755);
    const edge = at('source/edge'), git = (...a: string[]): string => sh(['git', '-C', edge, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a]);
    const commit = (root: string, page = 'page-1'): void => { put(join(edge, 'package.json'), '{}'); put(join(edge, 'bun.lock'), root); put(join(edge, 'apps/pwa/package.json'), '{}'); put(join(edge, 'apps/pwa/bun.lock'), page); git('add', '-A'); git('commit', '-qm', root); };
    mkdirSync(edge, { recursive: true }); sh(['git', 'init', '-q', edge]); commit('v2');
    const shared = at('source/shared'), has = (sub = ''): string => readFileSync(join(shared, sub, 'node_modules/version'), 'utf8').trim(), kept = (): boolean => existsSync(join(shared, 'node_modules.before'));
    const renew = (free = 0): Promise<string> => renewCheckPackages(async argv => sh(argv), 'source/edge', 'source/shared', free, 'server');
    put(join(shared, 'node_modules/version'), 'v1'); put(join(shared, 'apps/pwa/node_modules/version'), 'page-0');

    assert.equal(await renew(), 'no checks here', 'a machine without checks is left alone'); assert.equal(has(), 'v1');
    mkdirSync(at('mb-check/t/s1/src'), { recursive: true }); symlinkSync(join(shared, 'node_modules'), at('mb-check/t/s1/node_modules'));
    const work = async (cwd: string): Promise<ReturnType<typeof spawn>> => { const w = spawn('/bin/sleep', ['60'], { cwd, stdio: 'ignore' }); workers.push(w); await Bun.sleep(150); return w; };
    const end = async (w: ReturnType<typeof spawn>): Promise<void> => { const gone = new Promise(r => w.once('exit', r)); w.kill('SIGKILL'); await gone; };

    // A check stands two folders below the link to these packages: they stay as they are, and the answer names the server's reason. The pages have their own packages.
    const check = await work(at('mb-check/t/s1/src'));
    assert.match(await renew(), /^root: behind, a check works with it: .*s1/u); assert.equal(has(), 'v1'); assert.equal(has('apps/pwa'), 'page-1');
    await end(check);
    assert.match(await renew(1e6), /not enough disk/u); assert.equal(has(), 'v1');
    assert.match(await renew(), /^root: renewed/u); assert.equal(has(), 'v2'); assert.equal(kept(), false, 'the old packages are gone, nothing keeps the server from leaving'); assert.equal(readFileSync(at('mb-check/t/s1/node_modules/version'), 'utf8').trim(), 'v2');
    assert.match(await renew(), /^root: today's/u);
    // Packages whose terminal helper cannot be started never take the place of working ones.
    commit('no-terminal'); assert.match(await renew(), /^root: behind, no terminal starts with the new packages/u); assert.equal(has(), 'v2'); assert.equal(kept(), false);
    // It starts beside, but not in its place: the working ones come back.
    commit('not-in-place'); assert.match(await renew(), /^root: behind, no terminal starts in place, the old ones are back/u); assert.equal(has(), 'v2'); assert.equal(kept(), false);
    // A lock file that cannot be installed changes nothing, and the install of the product is not told to fail.
    commit('broken'); assert.match(await renew(), /^root: behind, the install failed: lockfile had changes/u); assert.equal(has(), 'v2'); assert.equal(existsSync(join(shared, '.packages-new')), false);
    assert.match(await renewCheckPackages(async () => { throw new Error('the host did not answer'); }, 'a', 'b', 0, 'server'), /^behind: /u);
    return { ok: true };
  } catch (error) { return { ok: false, reason: 'the check folders keep old packages, or lose them under a check', diff: String((error as Error)?.stack ?? error).slice(0, 1200) }; }
  finally { for (const w of workers) w.kill('SIGKILL'); }
} }];
