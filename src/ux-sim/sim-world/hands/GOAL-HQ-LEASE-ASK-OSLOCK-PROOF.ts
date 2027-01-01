// Real remote-hand wrappers against fake arbiter and transport in an isolated HOME.
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { remoteHandWrapper } from '../../../kit/remote-hand/index.js';
import { hostPath, hostPathAbsolute } from '../../../worker/host-layout.js';
import type { SimWorldScenario } from '../types.js';

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-HQ-LEASE-ASK-OSLOCK-PROOF',
  title: 'OS lock, suspended holder and stale lock artifacts',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'oslock');
    const bin = join(home, '.local/share/elanous/bin'); const fakeBin = join(home, 'bin');
    mkdirSync(bin, { recursive: true }); mkdirSync(fakeBin, { recursive: true });
    const asks = join(home, 'asks'); const mode = join(home, 'mode');
    writeFileSync(join(bin, 'eln'), `#!/bin/sh\necho ask >> "$HOME/asks"\ncase "$(cat "$HOME/mode")" in\n  slow) mkdir "$HOME/in-ask" 2>/dev/null || touch "$HOME/overlap"; sleep 1; rmdir "$HOME/in-ask" 2>/dev/null;;\n  hang) exec sleep 30;;\n  held) touch "$HOME/entered"; while [ ! -e "$HOME/release" ]; do sleep 0.1; done;;\n  moved) echo '{"ok":true,"expired":false,"record":{"holder":"hq-c"}}'; exit;;\nesac\necho '{"ok":true,"expired":false,"record":{"holder":"hq-b"}}'\n`, { mode: 0o755 });
    writeFileSync(join(fakeBin, 'ssh'), '#!/bin/sh\nfor arg do previous=$last; last=$arg; done\necho "$previous" >> "$HOME/routes"\nexit 0\n', { mode: 0o755 });
    const wrapper = join(home, 'wrapper');
    writeFileSync(wrapper, remoteHandWrapper('hq-a', 'HAND-17', '/tmp/seats')); chmodSync(wrapper, 0o755);
    const cache = hostPathAbsolute(hostPath('hq', { id: 'holder' }), home);
    mkdirSync(dirname(cache), { recursive: true });
    const env = { NODE_ENV: 'test' as const, HOME: home, PATH: `${fakeBin}:/usr/bin:/bin`, ELANOUS_HQ_GATE_OFF: '1', ELANOUS_HQ_HOLDER_TTL: '0', ELANOUS_HQ_LEASE_ASK_CAP: '1' };
    const oldDead = `${cache}.ask.lock.dead.old`; const oldReap = `${cache}.ask.lock.reap.old`;
    const freshDead = `${cache}.ask.lock.dead.fresh`; const freshReap = `${cache}.ask.lock.reap.fresh`;
    for (const f of [oldDead, oldReap, freshDead, freshReap]) mkdirSync(f);
    for (const f of [oldDead, oldReap]) utimesSync(f, 1, 1);
    writeFileSync(mode, 'ok');
    const first = spawnSync(wrapper, ['msg', 'list'], { env, encoding: 'utf8', timeout: 20000 });
    const observed = [existsSync(oldDead), existsSync(oldReap), existsSync(freshDead), existsSync(freshReap)];
    ctx.recorder.event('hq.oslock.residue', { rc: first.status, observed });
    if (first.status !== 0 || observed.join(',') !== 'false,false,true,true') return { ok: false, reason: 'stale artifacts were not selectively cleaned', diff: `rc=${first.status} residue=${observed.join(',')}` };
    const count = () => existsSync(asks) ? readFileSync(asks, 'utf8').trim().split('\n').filter(Boolean).length : 0;
    const start = (cap: string) => {
      const child = spawn(wrapper, ['msg', 'list'], { env: { ...env, ELANOUS_HQ_LEASE_ASK_CAP: cap }, stdio: 'ignore' });
      return { child, done: new Promise<number | null>(resolve => child.on('exit', resolve)) };
    };
    writeFileSync(mode, 'slow'); let before = count();
    const race = await Promise.all(Array.from({ length: 6 }, () => start('5').done));
    const raced = count() - before;
    if (race.some(rc => rc !== 0) || raced < 2 || raced > 6 || existsSync(join(home, 'overlap'))) return { ok: false, reason: 'expired-cache asks were not serialized with a re-ask', diff: `rc=${race.join(',')} asks=${raced} overlap=${existsSync(join(home, 'overlap'))}` };
    // A contending expired-cache caller must not use the peer's pre-move answer.
    writeFileSync(join(fakeBin, 'flock'), '#!/bin/sh\n/usr/bin/flock "$@"\nrc=$?\n[ "$rc" -eq 0 ] || touch "$HOME/contended"\nexit "$rc"\n', { mode: 0o755 });
    writeFileSync(mode, 'held'); before = count();
    const peer = start('10');
    try {
      for (let i = 0; i < 100 && !existsSync(join(home, 'entered')); i++) await pause(50);
      if (!existsSync(join(home, 'entered'))) return { ok: false, reason: 'peer ask did not start', diff: 'expected peer ask entry; no entry marker observed' };
      const contender = start('10');
      for (let i = 0; i < 100 && !existsSync(join(home, 'contended')); i++) await pause(50);
      const contended = existsSync(join(home, 'contended'));
      writeFileSync(mode, 'moved'); writeFileSync(join(home, 'release'), '');
      const results = await Promise.all([peer.done, contender.done]);
      if (!contended) return { ok: false, reason: 'contender did not encounter the held lock', diff: 'expected lock contention; no contention marker observed' };
      const routes = readFileSync(join(home, 'routes'), 'utf8').trim().split('\n').slice(-2).sort();
      const movedAsks = count() - before;
      ctx.recorder.event('hq.oslock.move', { results, asks: movedAsks, routes });
      if (results.some(rc => rc !== 0) || movedAsks !== 2 || routes.join(',') !== 'hq-b,hq-c') return { ok: false, reason: 'expired-cache contender did not re-ask after the move', diff: `rc=${results.join(',')} asks=${movedAsks} routes=${routes.join(',')}` };
    } finally { writeFileSync(join(home, 'release'), ''); await peer.done; }
    // Isolate the transport rate limit from the preceding six-client experiment.
    rmSync(`${cache}.gate/fallback.log`, { force: true });
    writeFileSync(mode, 'hang'); before = count();
    const holder = start('1');
    try {
      for (let i = 0; i < 100 && count() === before; i++) await pause(50);
      if (count() !== before + 1 || !holder.child.kill('SIGSTOP')) return { ok: false, reason: 'holder did not start', diff: `asks=${count() - before}` };
      const cacheBefore = readFileSync(cache, 'utf8'); const mtimeBefore = statSync(cache).mtimeMs;
      await pause(15000); // CAP 1 + GRACE 3 + 10 = STALE 14 seconds.
      const peers = await Promise.all(Array.from({ length: 6 }, () => start('1').done));
      const extra = count() - before;
      const unchanged = readFileSync(cache, 'utf8') === cacheBefore && statSync(cache).mtimeMs === mtimeBefore;
      ctx.recorder.event('hq.oslock.stopped', { peers, asks: extra, unchanged });
      if (peers.some(rc => rc !== 0) || extra !== 1 || !unchanged) return { ok: false, reason: 'stopped holder lost its lock', diff: `rc=${peers.join(',')} asks=${extra} unchanged=${unchanged}` };
    } finally { holder.child.kill('SIGCONT'); holder.child.kill('SIGTERM'); await holder.done; }
    return { ok: true };
  },
}];
