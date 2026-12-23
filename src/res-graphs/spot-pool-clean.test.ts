// SPOT-WARM-POOL-LEND-CLEAN-RETURN: the real host script in its own process, mount and host-name space, with a home of its own and a job's
// traces in it. The script deletes a home, so nothing here may run outside that space.
import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const script = join(import.meta.dir, '../../scripts/res/spot-pool-clean.sh');
const space = ['-Urmu', '--pid', '--fork', '--mount-proc'];
const boxed = process.platform === 'linux' && spawnSync('unshare', [...space, 'sh', '-c', 'mount -t tmpfs none /mnt && hostname spot-test && command -v rsync']).status === 0;

const run = (steps: string) => {
  const r = spawnSync('unshare', [...space, 'bash', '-c', `set -e; code=$(cat "$SCRIPT")   # read before /tmp is replaced: the checkout may be there
    for d in /tmp /var/tmp /dev/shm /mnt; do mount -t tmpfs none $d; done
    hostname spot-test; export HOME=/mnt/home; cd /
    mkdir -p /mnt/bin $HOME/.cache $HOME/.bun/install/cache $HOME/.ssh $HOME/.elanous/spot $HOME/.local/share/elanous/versions/1/node_modules/elanous $HOME/.local/share/elanous/bin
    printf '#!/bin/sh\\nsort /mnt/boxes\\n' > /mnt/bin/docker; echo image > /mnt/boxes
    printf '#!/bin/sh\\ncase $1 in -l) cat /mnt/cron;; -r) : > /mnt/cron;; *) cat "$1" > /mnt/cron;; esac\\n' > /mnt/bin/crontab; : > /mnt/cron
    chmod +x /mnt/bin/*; PATH=/mnt/bin:$PATH
    mkdir -m 1777 /tmp/service; echo l > /tmp/service/log; echo first > '/tmp/two words'; echo first > /tmp/image; echo keep > $HOME/.profile; echo big > $HOME/.bun/pkg; echo old > $HOME/.bun/install/cache/i.npm; echo hq > $HOME/.ssh/authorized_keys; ln -s versions/1 $HOME/.local/share/elanous/current; app=$HOME/.local/share/elanous/current/node_modules; echo app > $app/elanous/app; echo pkg > $app/pkg
    git init -q --bare $HOME/store.git; git init -q $HOME/checkout; cd $HOME/checkout; git -c user.name=t -c user.email=t@t commit -q --allow-empty -m one; cd /
    SEAL=
    ask() {
      r=$(bash -s elanous-spot-test "$1" "$SEAL" <<< "$code" | tail -1); [ -n "$r" ] || return 0
      [ "$1" != first ] || SEAL=$(sed -n 's/.*"seal":"\\([0-9a-f]*\\)".*/\\1/p' <<< "$r"); sed 's/,"seal":"[0-9a-f]*"//' <<< "$r"
    }
    ${steps}`], { encoding: 'utf8', timeout: 60_000, env: { PATH: process.env.PATH, SCRIPT: script } });
  return r.stdout.trim().split('\n');
};
const clean = '{"left":0,"keys":0}';
const dirty = expect.stringMatching(/^{"left":[1-9]\d*,"keys":0[,}]/);

test.skipIf(!boxed)('processes, files, branches, git settings, hooks, timetable and key of a job are gone', () => {
  expect(run(`ask first
    echo secret > $HOME/.cache/elanous_brain_relay_token; echo x > $HOME/left; echo changed > $HOME/.profile; echo t > /tmp/job; echo t > /dev/shm/job
    echo '* * * * * job' > /mnt/cron
    cd $HOME/checkout; git checkout -q -b job; echo w > w; git add w; git -c user.name=t -c user.email=t@t commit -q -m job; echo u > untracked
    for g in $HOME/checkout/.git $HOME/store.git; do git -C $g config remote.x.url https://key@example.invalid; echo 'exit 0' > $g/hooks/pre-push; echo h > $g/FETCH_HEAD; done
    git push -q $HOME/store.git job; cd /
    setsid sleep 300 & setsid bash -c 'trap "" TERM; while :; do sleep 1; done' &
    sleep 0.3 # both have to be running
    ask stop; ask clean
    ls -d $HOME/left $HOME/.cache/* /tmp/job /dev/shm/job $HOME/*/hooks/pre-push $HOME/*/.git/hooks/pre-push $HOME/*/FETCH_HEAD $HOME/checkout/w $HOME/checkout/untracked 2>/dev/null || true
    grep -r example.invalid $HOME || true; git -C $HOME/store.git for-each-ref; git -C $HOME/checkout branch | wc -l | tr -d ' '
    cat $HOME/.profile /mnt/cron; ps -eo args= | grep -c '^sleep 300' || true`))
    .toEqual([clean, '{"procs":0}', clean, '1', 'keep', '0']);
});

test.skipIf(!boxed)('what is only compared drops the spot when a job changed it', () => {
  for (const act of ['echo job >> $HOME/.ssh/authorized_keys', 'touch -r $app/elanous/app /mnt/t; echo apX > $app/elanous/app; touch -r /mnt/t $app/elanous/app', 'echo job >> $app/pkg', 'echo x > $HOME/.elanous/spot/spot-notice-watch.sh', 'echo job >> $HOME/.bun/pkg', 'rm $HOME/.bun/pkg', 'echo job >> /var/tmp/elanous-pool-base/home/.profile', 'rm /var/tmp/elanous-pool-base/caches',
    'echo job >> /mnt/boxes', 'echo x >> /tmp/service/log', 'echo changed > /tmp/image', 'rm /tmp/image',
    'mkdir $HOME/held; mount -t tmpfs none $HOME/held; touch $HOME/held/x'])
    expect([act, run(`ask first; ${act}; ask clean`)]).toEqual([act, [clean, dirty]]);
  // The name space knows one user, so here the script is told it is another: then all that lies in /tmp is somebody else's.
  const other = "printf '#!/bin/sh\\necho 1\\n' > /mnt/bin/id; chmod +x /mnt/bin/id";
  expect(run(`${other}; ask first; echo x > /tmp/service/new; ask clean; cat /tmp/service/new`)).toEqual([clean, dirty, 'x']);
});

test.skipIf(!boxed)('an install does not drop the spot: added packages are deleted and the index files are put back', () => {
  expect(run('ask first; mkdir $HOME/.bun/install/cache/new; echo x > $HOME/.bun/install/cache/new/x; echo n > $HOME/.bun/install/cache/n.npm; echo newer > $HOME/.bun/install/cache/i.npm; ask clean; find $HOME/.bun -type f | wc -l | tr -d " "; cat $HOME/.bun/install/cache/i.npm'))
    .toEqual([clean, clean, '2', 'old']);
});

test.skipIf(!boxed)('it touches nothing on a machine HQ did not mean, on a home it never remembered, or on a second first', () => {
  expect(run(`for m in first stop clean; do bash -s elanous-other $m <<< "$code" || echo "refused $?"; done; ls /var/tmp; cat $HOME/.profile`)).toEqual(['refused 3', 'refused 3', 'refused 3', 'keep']);
  expect(run(`rm -r $HOME/.elanous; bash -s elanous-spot-test clean <<< "$code" || echo "refused $?"`)).toEqual(['refused 3']);
  expect(run('echo x > $HOME/x; ask stop; ask clean; cat $HOME/x')).toEqual(['x']);
  expect(run('ask first; mkdir /tmp/job /tmp/service/job; echo j > /tmp/job/x; echo j > "/tmp/two"; ask clean; find /tmp -type f | sort')).toEqual([clean, clean, '/tmp/image', '/tmp/service/log', '/tmp/two words']);
  expect(run('ask first; echo job > $HOME/x; ask first; ask clean; ls $HOME/x 2>/dev/null || echo gone')).toEqual([clean, clean, 'gone']);
});
