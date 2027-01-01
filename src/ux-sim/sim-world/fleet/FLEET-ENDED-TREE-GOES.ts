import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { liveHandWtAgeDeps, loadHandWtAgePolicy, type HandWtAgeReceipt } from '../../../kit/reap/hand-wt-age.js';
import { handWorktreeAgeGc } from '../../../kit/hand-workspace/cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-ENDED-TREE-GOES', title: 'Ended fleet worktrees are saved and removed only after a safe listing',
  async run(ctx) {
    let child: ReturnType<typeof spawn> | undefined;
    const oldPath = process.env.PATH;
    try {
      const base = ctx.universeRoot, home = join(base, 'home'), fleet = join(home, 'fleet-work');
      const repo = join(base, 'repo'), origin = join(base, 'origin.git'), state = join(home, '.elanous');
      const policy = loadHandWtAgePolicy();
      mkdirSync(repo, { recursive: true }); mkdirSync(fleet, { recursive: true });
      const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
      git(repo, 'init', '-q', '-b', 'main'); git(repo, 'config', 'user.name', 'Scene'); git(repo, 'config', 'user.email', 'scene@example.invalid');
      writeFileSync(join(repo, '.gitignore'), '.elanous/\n.elanous-test/\nlog/\nunknown/\n*.tsbuildinfo\n');
      mkdirSync(join(repo, 'catalog', 'signing'), { recursive: true });
      writeFileSync(join(repo, 'catalog', 'signing', 'catalog-signing-public.pem'), 'public certificate');
      writeFileSync(join(repo, '.env.example'), 'example');
      writeFileSync(join(repo, 'base'), 'base\n'); git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'base');
      git(repo, 'clone', '-q', '--bare', repo, origin); git(repo, 'remote', 'add', 'origin', origin);
      git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
      const put = (tree: string, name: string, text: string) => { const p = join(tree, name); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); };
      const capsule = (name: string, pid = 99999999) => {
        const batch = join(fleet, `fc-${name}`), tree = join(batch, 'tree'); mkdirSync(batch);
        git(repo, 'worktree', 'add', '-q', '-b', `scene-${name}`, tree);
        writeFileSync(join(batch, 'launch.pid'), String(pid));
        for (const file of ['receipt.json', 'result.md', 'prompt.txt', 'launch.log']) writeFileSync(join(batch, file), file === 'receipt.json' ? '{"status":"running"}' : file);
        return tree;
      };
      const saved = capsule('saved'), unsaved = capsule('unsaved'), dirty = capsule('dirty'), merge = capsule('merge');
      const key = capsule('key'), ignoredKey = capsule('ignored-key'), unknown = capsule('unknown');
      const live = capsule('live', process.pid), busy = capsule('busy'), changed = capsule('changed');
      const unanswered = capsule('unanswered'), unwritable = capsule('unwritable'), existing = capsule('existing');
      git(unanswered, 'commit', '--allow-empty', '-qm', 'HQ was not asked');
      const heldAtHq = git(repo, 'rev-parse', 'HEAD');
      const trackedKey = capsule('tracked-key'), indexed = capsule('indexed');
      const changedRecord = capsule('changed-record'), mended = capsule('mended');
      const missingPid = capsule('missing-pid'); rmSync(join(dirname(missingPid), 'launch.pid'));
      const oversized = capsule('oversized');
      const corrupt = capsule('corrupt'); put(corrupt, '.elanous/record', 'must survive');
      const mainUnreadable = capsule('main-unreadable'), env = capsule('env'), secretLink = capsule('secret-link');
      const envLocal = capsule('env-local'), appleKey = capsule('apple-key'), p12 = capsule('p12'), credential = capsule('credential');
      const rebase = capsule('rebase'), rebaseApply = capsule('rebase-apply');
      const cherry = capsule('cherry'), revert = capsule('revert');
      const tar = execFileSync('which', ['tar'], { encoding: 'utf8' }).trim();
      const bin = join(base, 'bin'); mkdirSync(bin);
      writeFileSync(join(bin, 'tar'), `#!/bin/sh\ncase "$*" in *fc-corrupt/tree*) printf 'invalid archive'; exit 0;; esac\nexec '${tar}' "$@"\n`, { mode: 0o755 });
      const hqAsked = join(base, 'hq-asked');
      // Fake the SSH boundary: HQ is reachable by name but does not answer the hold inquiry.
      writeFileSync(join(bin, 'ssh'), `#!/bin/sh\ncase " $* " in *' scene-hq '*) printf scene-hq > ${JSON.stringify(hqAsked)};; esac\nexit 1\n`, { mode: 0o755 });
      process.env.PATH = `${bin}:${oldPath ?? ''}`;
      put(saved, '.elanous/record.json', '{"ok":true}'); put(saved, 'log/run.log', 'run log');
      symlinkSync('run.log', join(saved, 'log', 'latest'));
      put(saved, 'apps/pwa/tsconfig.test.tsbuildinfo', 'rebuild');
      put(env, '.elanous/x/.env', 'secret'); put(secretLink, '.elanous/auth.json', 'target');
      put(envLocal, '.elanous/x/.env.local', 'secret'); put(appleKey, '.elanous/key.p8', 'secret');
      put(p12, '.elanous/key.p12', 'secret'); put(credential, '.elanous/client-credentials.txt', 'secret');
      rmSync(join(secretLink, '.elanous/auth.json')); symlinkSync('target', join(secretLink, '.elanous/auth.json'));
      put(changedRecord, '.elanous/record.json', 'old');
      put(oversized, '.elanous/large', ''); truncateSync(join(oversized, '.elanous/large'), policy.salvageMaxMb * 1024 * 1024 + 1);
      put(unsaved, 'new-commit', 'not pushed'); git(unsaved, 'add', '.'); git(unsaved, 'commit', '-qm', 'unsaved');
      put(dirty, 'untracked', 'work'); put(key, 'id_ed25519', 'key'); put(ignoredKey, '.elanous/auth.json', 'secret');
      put(unknown, 'unknown/private', 'keep');
      put(trackedKey, 'secret.pem', 'secret'); git(trackedKey, 'add', '.'); git(trackedKey, 'commit', '-qm', 'tracked key');
      git(trackedKey, 'push', '-q', 'origin', 'HEAD:refs/heads/tracked-key');
      mkdirSync(join(state, 'agent-missions'), { recursive: true });
      writeFileSync(join(state, 'agent-missions', 'running.json'), JSON.stringify({ cwd: indexed, status: 'running', updatedAt: new Date().toISOString() }));
      const mergeHead = git(merge, 'rev-parse', '--git-path', 'MERGE_HEAD');
      writeFileSync(mergeHead.startsWith('/') ? mergeHead : join(merge, mergeHead), `${git(merge, 'rev-parse', 'HEAD')}\n`);
      for (const [tree, name] of [[rebase, 'rebase-merge'], [rebaseApply, 'rebase-apply'], [cherry, 'CHERRY_PICK_HEAD'], [revert, 'REVERT_HEAD']]) {
        const raw = git(tree!, 'rev-parse', '--git-path', name!), path = raw.startsWith('/') ? raw : join(tree!, raw);
        if (name!.startsWith('rebase-')) mkdirSync(path); else writeFileSync(path, `${git(tree!, 'rev-parse', 'HEAD')}\n`);
      }
      // Somebody mended an ended body and pushed it: a file two folders down changed a moment before the pass, everything is saved.
      put(mended, 'src/kit/fix.ts', 'mended'); git(mended, 'add', '.'); git(mended, 'commit', '-qm', 'mended'); git(mended, 'push', '-q', 'origin', 'HEAD:refs/heads/mended');
      child = spawn('sh', ['-c', 'exec sleep 120'], { cwd: busy, stdio: 'ignore' });
      const now = Date.now() + (policy.missionIdleHours + 1) * 3_600_000;
      let clock = now;
      utimesSync(join(mended, 'src/kit/fix.ts'), new Date(now), new Date(now));
      const deps = { ...liveHandWtAgeDeps, now: () => new Date(clock), freeMb: () => policy.pressure.freeMbBelow + 1,
        busyPaths: () => [busy], heldAtHq: (_: string, id: string) => id === heldAtHq, hqHost: () => null, git: (args: readonly string[], cwd: string, timeout?: number, env?: Readonly<Record<string, string>>) => {
          if (args[0] === 'remote') return { status: 0, stdout: cwd === unanswered ? 'https://github.com/scene/unanswered.git' : 'https://github.com/scene/saved.git' };
          if (cwd === unanswered && args[0] === 'ls-remote') return { status: 1, stdout: '' };
          if (cwd === mainUnreadable && args[0] === 'ls-tree') return { status: 1, stdout: '' };
          return liveHandWtAgeDeps.git(args, cwd, timeout, env);
        } };
      const pass = async (): Promise<HandWtAgeReceipt> => {
        const write = process.stdout.write; let output = '';
        process.stdout.write = ((s: string | Uint8Array) => { output += String(s); return true; }) as typeof process.stdout.write;
        try {
          await handWorktreeAgeGc({ json: true, apply: true, allowedBy: 'host-room.yaml#clean=1', hqHost: 'scene-hq' }, { home, root: join(home, 'hands'), host: 'scene-worker', deps,
            source: { openHeads: () => new Set(), cwds: () => [] }, removedCwd: { ps: () => '' } });
        } finally { process.stdout.write = write; }
        return JSON.parse(output) as HandWtAgeReceipt;
      };
      const first = await pass();
      assert.equal(first.removed.length, 0); assert.ok(first.waiting?.includes(saved));
      put(changed, 'new-work', 'appeared after listing');
      put(changedRecord, '.elanous/record.json', 'new');
      const blockedArchive = join(dirname(existing), 'kept-logs.tgz'); mkdirSync(blockedArchive);
      chmodSync(dirname(unwritable), 0o500);
      clock += (policy.listedForMin + 1) * 60_000;
      const second = await pass();
      chmodSync(dirname(unwritable), 0o700);
      assert.equal(readFileSync(hqAsked, 'utf8'), 'scene-hq', 'the real HQ inquiry reached the no-answer transport');
      assert.ok(second.kept['hq-no-answer'], 'unanswered HQ retains unpublished trees');
      assert.deepEqual(second.removed, [saved]); assert.equal(existsSync(saved), false);
      assert.ok(second.waiting?.includes(changedRecord));
      assert.equal(second.kept['archive-failed'], 2); // 출처: unwritable and corrupt archive fixtures
      assert.equal(second.kept['fleet-merge-unfinished'], 5); // 출처: merge, two rebases, cherry-pick and revert fixtures
      assert.equal(existsSync(join(dirname(corrupt), 'kept-logs.tgz')), false, 'a failed copy would keep this tree for ever');
      assert.ok(existsSync(blockedArchive), 'a copy made by somebody else stays');
      const archive = join(dirname(saved), 'kept-logs.tgz');
      assert.equal(execFileSync('tar', ['-xOzf', archive, '.elanous/record.json'], { encoding: 'utf8' }), '{"ok":true}');
      assert.equal(execFileSync('tar', ['-xOzf', archive, 'log/run.log'], { encoding: 'utf8' }), 'run log');
      const members = execFileSync('tar', ['-tzf', archive], { encoding: 'utf8' });
      assert.ok(!members.includes('log/latest') && !members.includes('tsbuildinfo'));
      for (const tree of [mended, unsaved, dirty, merge, key, ignoredKey, unknown, live, busy, changed, changedRecord, unanswered, unwritable, existing, trackedKey, indexed, missingPid, oversized, corrupt, mainUnreadable, env, envLocal, appleKey, p12, credential, secretLink, rebase, rebaseApply, cherry, revert]) assert.ok(existsSync(tree), tree);
      for (const file of ['receipt.json', 'result.md', 'prompt.txt', 'launch.log']) assert.ok(existsSync(join(dirname(saved), file)));
      assert.equal(readFileSync(join(dirname(saved), 'receipt.json'), 'utf8'), '{"status":"running"}');
      for (const why of ['recent', 'hq-no-answer', 'fleet-checkout-dirty', 'fleet-merge-unfinished', 'login or key file', 'ignored-files', 'busy', 'fleet-pid-in-use', 'fleet-main-unreadable', 'archive-exists', 'archive-failed', 'mission-running', 'fleet-pid-unreadable', 'salvage-too-large']) assert.ok(second.kept[why], `${why}: ${JSON.stringify(second.kept)}`);
      const third = await pass();   // the saved batch has no tree now: it is not counted as one that cannot be read
      assert.equal(third.kept['fleet-tree-unreadable'] ?? 0, 0);
      ctx.recorder.event('fleet.ended.tree', { removed: second.removed.length, kept: second.kept });
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { child?.kill(); process.env.PATH = oldPath; }
  },
}];
