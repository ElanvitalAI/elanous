// ONE-DELETE-AT-A-TIME · synthetic folders only: the real scripts/land/discard.sh under sh, with its own home and a stand-in `ps`.
// S: 12-23 msb1. Every check that ended deleted its own checkout of about 100,000 files, up to five at once.
// C: making 1,000 empty files there took 3.4 s instead of 0.3, and the checks still running waited for the disk.
// Q: does a check end at once, with one deletion running at a time and none while another check unpacks?
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const DISCARD = readFileSync(resolve(import.meta.dir, '../../../../scripts/land/discard.sh'), 'utf8');
const until = async (met: () => boolean) => { for (let i = 0; i < 200 && !met(); i++) await Bun.sleep(50); return met(); };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ONE-DELETE-AT-A-TIME-PROOF', title: 'Finished checks hand their folders to one deleter per server, which waits while another check unpacks',
  async run(ctx) {
    try {
      const world = (name: string) => {
        const root = join(ctx.universeRoot, name), bin = join(root, 'bin'), work = join(root, 'work'), home = join(root, 'home'), log = join(root, 'rm.log');
        for (const d of [bin, work, home]) mkdirSync(d, { recursive: true });
        writeFileSync(log, ''); writeFileSync(join(root, 'others'), '');
        const tool = (file: string, body: string) => { writeFileSync(join(bin, file), `#!/bin/sh\n${body}\n`); chmodSync(join(bin, file), 0o755); };
        // rm says when it starts and ends, so two at once would show; ps answers for the server's other processes
        tool('rm', `for a; do :; done\ncase "$a" in */.eln-discard/*) echo "start" >> "${log}"; /bin/sleep 0.05; /bin/rm "$@"; r=$?; echo "end" >> "${log}"; exit $r;; esac\nexec /bin/rm "$@"`);
        tool('ps', `[ "$1" = -A ] && exec cat "${join(root, 'others')}"\nexec /bin/ps "$@"`);
        tool('sleep', '/bin/sleep 0.05');
        const folder = (id: string) => { const d = join(work, id); mkdirSync(join(d, 'a/b'), { recursive: true }); writeFileSync(join(d, 'a/b/file'), id); return d; };
        const end = (...paths: string[]) => spawnSync('sh', ['-c', `${DISCARD}\ndiscard "$@"`, 'check', ...paths],
          { encoding: 'utf8', env: { ...process.env, HOME: home, ELN_DISCARD_HOME: join(home, 'd'), ELN_BOX_ROOT: root, PATH: `${bin}:${process.env.PATH}` } });
        const waiting = () => existsSync(join(work, '.eln-discard')) ? readdirSync(join(work, '.eln-discard')).length : 0;
        return { root, work, tool, home, folder, end, waiting, log: () => readFileSync(log, 'utf8').trim().split('\n').filter(Boolean),
          others: (text: string) => writeFileSync(join(root, 'others'), text), idle: () => !existsSync(join(home, 'd/lock')) };
      };

      // C1 five checks end together: each folder is gone from its place when the check ends, and one deletion runs at a time
      const five = world('five'), ended = [1, 2, 3, 4, 5].map(n => five.folder(`check-${n}`));
      for (const d of ended) { assert.equal(five.end(d).status, 0); assert.equal(existsSync(d), false); }
      assert.ok(await until(() => five.waiting() === 0 && five.idle()), 'nothing is left behind');
      const seen = five.log();
      assert.equal(seen.length, 10);
      assert.ok(seen.every((line, i) => line === (i % 2 ? 'end' : 'start')), `one at a time: ${seen.join(' ')}`);
      ctx.recorder.event('discard.done', { folders: ended.length });

      // C2 while another check unpacks a repository the deletion waits, and it goes on when that ends
      const busy = world('busy');
      busy.others('git -C /srv/repo worktree add --detach /srv/new\n');
      assert.equal(busy.end(busy.folder('done')).status, 0);
      await Bun.sleep(400);
      assert.deepEqual([busy.waiting(), busy.log().length], [1, 0]);
      busy.others('');
      assert.ok(await until(() => busy.waiting() === 0 && busy.idle()));

      // E1 an unpacking that never ends does not keep old folders for ever
      const endless = world('endless');
      endless.others('bun install\n');
      endless.end(endless.folder('done'));
      assert.ok(await until(() => endless.waiting() === 0 && endless.idle()));
      // E2 a deleter that was killed left its lock: the next check that ends takes over what it left
      const killed = world('killed');
      mkdirSync(join(killed.home, 'd/lock'), { recursive: true }); writeFileSync(join(killed.home, 'd/lock/pid'), '999999999');
      killed.end(killed.folder('done'));
      assert.ok(await until(() => killed.waiting() === 0 && killed.idle()));
      // E3 a read-only folder goes too, and what a link points at stays
      const sealed = world('sealed'), kept = sealed.folder('kept'), dir = sealed.folder('done');
      symlinkSync(kept, join(dir, 'link')); chmodSync(join(dir, 'a/b'), 0o555);
      sealed.end(dir, join(sealed.work, 'never-made'), '');
      assert.ok(await until(() => sealed.waiting() === 0 && sealed.idle()));
      assert.equal(readFileSync(join(kept, 'a/b/file'), 'utf8'), 'kept');
      // E4 someone put a link where the waiting folder should be: nothing is moved through it, the check deletes its own folder
      const link = world('link'), other = link.folder('other'), mine = link.folder('done');
      symlinkSync(other, join(link.work, '.eln-discard'));
      link.end(mine);
      assert.deepEqual([existsSync(mine), readdirSync(other)], [false, ['a']]);
      assert.ok(await until(link.idle));
      // E5 (01-01, 12 of 25 servers) the box of a check stops everything the check started, also what has a session of its own: the service
      // manager of the user starts the deleter, so it is not among them. The stand-in manager notes the name it was given.
      const boxed = world('boxed'), me = spawnSync('id', ['-un'], { encoding: 'utf8' }).stdout.trim();
      mkdirSync(join(boxed.root, 'var/lib/systemd/linger'), { recursive: true }); writeFileSync(join(boxed.root, 'var/lib/systemd/linger', me), '');
      boxed.tool('systemd-run', `printf '%s\\n' "$*" > "${join(boxed.root, 'unit')}"
while [ "$1" != -- ]; do case "$1" in --setenv=*) export "\${1#--setenv=}";; -p) shift;; esac; shift; done; shift
"$@" </dev/null >/dev/null 2>&1 &`);
      boxed.tool('nohup', `echo inside > "${join(boxed.root, 'inside')}"; exec /usr/bin/nohup "$@"`);
      assert.equal(boxed.end(boxed.folder('done')).status, 0);
      assert.ok(await until(() => boxed.waiting() === 0 && boxed.idle()), 'the deleter of the manager empties the bin');
      assert.match(readFileSync(join(boxed.root, 'unit'), 'utf8'), /^--user --quiet --collect --unit=eln-discard-\d+-\d+ /u);
      assert.equal(existsSync(join(boxed.root, 'inside')), false, 'nothing of it runs inside the check');
      // E6 the manager refuses: it starts as before, and nothing stays
      const refused = world('refused');
      mkdirSync(join(refused.root, 'var/lib/systemd/linger'), { recursive: true }); writeFileSync(join(refused.root, 'var/lib/systemd/linger', me), '');
      refused.tool('systemd-run', 'exit 1');
      refused.end(refused.folder('done'));
      assert.ok(await until(() => refused.waiting() === 0 && refused.idle()));
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error), 'scripts/land/discard.sh'); }
  },
}];
