// HQ-LEASE-ASK-CAP ⊕ HQ-LEASE-ASK-OSLOCK (0.4.18 P1 · 0.4.19 P2 pulled in by OP 12-16 21:0x) — the remote hand wrapper's arbiter
// ask (`eln hq lease status --json`) has a wall clock and one asker per host. 12-16 20:04 KST a remote hand host had 23~40 such
// children alive at once, some 17 min+, load 180: every federation verb that missed the holder cache cold-started the ask with
// no time limit and no overlap guard. No shadow mode — each row runs the wrapper the hand door writes (remoteHandWrapper) as
// real bash processes against a fake arbiter, in this universe's own HOME.
// OS lock (flock(2) on fd 9 · `flock -n` or perl — whichever this host has):
//   U1 healthy → the holder named, remembered, lock free · C1 a hung ask stopped at the cap, last holder seen · E1 lock free,
//   child gone · C2 an ask in flight → no second cold start · C3 six callers at once → one ask · C4 an arbiter deaf to SIGTERM
//   killed after the grace · C5 the wrapper terminated mid-ask → child gone, lock free · C6 the owner SIGSTOPped past STALE →
//   callers never take over (no ask), the lock frees when it resumes · E3 leading-zero cap · E4 a failed hop during an ask in
//   flight waits for its answer
// no lock tool: N1 the host never asks the arbiter, uses the last holder seen, and leaves one «os-lock-unavailable» line
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { remoteHandWrapper } from '../../../kit/remote-hand/index.js';
import type { SimWorldScenario } from '../types.js';

type Row = { readonly id: string; readonly ok: boolean; readonly got: string };
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
const pause = (ms: number) => new Promise(r => setTimeout(r, ms));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-HQ-LEASE-ASK-CAP-PROOF',
  title: 'Remote hand wrapper: the arbiter ask is capped, single-flight per host (OS lock), and cleaned up with the wrapper',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'hq-lease-ask-cap');
    const bin = join(dir, 'bin'); const real = join(dir, '.local', 'share', 'elanous', 'bin'); const seat = join(dir, 'seats', 'HAND-17', '.hq-bin');
    for (const d of [bin, real, seat]) mkdirSync(d, { recursive: true });
    const asks = join(dir, 'asks.log'); const hops = join(dir, 'hops.log'); const mode = join(dir, 'mode'); const pidf = join(dir, 'ask.pid');
    const frozen = join(dir, 'frozen-hosts'); const cache = join(dir, '.elanous-hq-holder'); const lockf = `${cache}.ask.lock`;
    // mode: ok · hang (exec sleep) · deaf (ignores SIGTERM) · slow (answers after 1 s)
    writeFileSync(join(real, 'eln'), [
      '#!/bin/sh', '[ "$1 $2 $3" = "hq lease status" ] || exit 0', `echo ask >> '${asks}'`, `echo $$ > '${pidf}'`,
      `m=$(cat '${mode}' 2>/dev/null)`,
      'case "$m" in hang) exec sleep 30 ;; deaf) trap "" TERM; exec sleep 30 ;; slow) sleep 1 ;; esac',
      `echo '{"ok": true, "record": {"holder": "hq-b", "generation": 5}, "expired": false}'`, ''].join('\n'));
    chmodSync(join(real, 'eln'), 0o755);
    writeFileSync(join(bin, 'ssh'), `#!/bin/sh\nfor a in "$@"; do case "$a" in -o) skip=1;; *) if [ -n "$skip" ]; then skip=; elif [ -z "$h" ]; then h="$a"; fi;; esac; done\nif grep -qx "$h" '${frozen}' 2>/dev/null; then echo "$h freeze" >> '${hops}'; exit 75; fi\necho "$h" >> '${hops}'\n`);
    chmodSync(join(bin, 'ssh'), 0o755);
    // the wrapper's 10 s re-resolve pause runs as 0.3 s here; every other sleep is real
    writeFileSync(join(bin, 'sleep'), '#!/bin/sh\ncase "$1" in 10) exec /bin/sleep 0.3 ;; esac\nexec /bin/sleep "$@"\n');
    chmodSync(join(bin, 'sleep'), 0o755);
    // another process holding the same OS lock (perl flock — interoperates with flock(1)): <secs> then optional <cmd> while held
    const holder = join(dir, 'holder');
    writeFileSync(holder, `#!/bin/bash\nexec 9>>'${lockf}'\nperl -MFcntl=:flock -e 'open(my $f, ">&=", 9) or exit 70; flock($f, LOCK_EX | LOCK_NB) or exit 75; exit 0' || exit 75\n/bin/sleep "$1"\n[ -n "$2" ] && /bin/sh -c "$2"\nexit 0\n`);
    chmodSync(holder, 0o755);
    // own env for every helper process — other suites in the same runner may have moved PATH/HOME
    const hEnv: NodeJS.ProcessEnv = { NODE_ENV: 'test', PATH: '/usr/bin:/bin', HOME: dir };
    const lockFree = () => spawnSync(holder, ['0'], { encoding: 'utf8', env: hEnv }).status === 0;
    // the hand door's wrapper under a neutral file name (its behaviour never reads $0)
    const wrapper = join(seat, 'hand-wrapper');
    writeFileSync(wrapper, remoteHandWrapper('hq-a', 'HAND-17', '/Users/x/hq/seats')); chmodSync(wrapper, 0o755);
    const env = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({ NODE_ENV: 'test', PATH: `${bin}:/usr/bin:/bin`, HOME: dir, ELANOUS_HQ_WAIT_SECONDS: '100', ELANOUS_HQ_HOLDER_TTL: '0', ELANOUS_HQ_LEASE_ASK_CAP: '1', ...extra });
    const call = (extra: Record<string, string> = {}, pre = '') => spawnSync('/bin/sh', ['-c', `${pre}${wrapper} msg list --to HAND-17`], { encoding: 'utf8', env: env(extra), timeout: 40_000 });
    const start = (extra: Record<string, string> = {}) => {
      const ch = spawn(wrapper, ['msg', 'list', '--to', 'HAND-17'], { env: env(extra), stdio: 'ignore' });
      return { ch, done: new Promise<number | null>(res => ch.on('exit', code => res(code))) };
    };
    const lines = (f: string) => existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').filter(Boolean) : [];
    const setMode = (m: string) => writeFileSync(mode, m);
    const waitPid = async () => { for (let i = 0; i < 80 && !existsSync(pidf); i++) await pause(100); return existsSync(pidf) ? Number(readFileSync(pidf, 'utf8')) : 0; };
    const rows: Row[] = [];
    const row = (id: string, ok: boolean, got: string) => { rows.push({ id, ok, got }); ctx.recorder.event('hq.lease-ask-cap', { case: id, ok, got }); };
    let before = 0;

    // ── OS lock ──
    setMode('ok');
    const u1 = call();
    row('U1', u1.status === 0 && lines(hops).at(-1) === 'hq-b' && lockFree(), `rc=${u1.status} hop=${lines(hops).at(-1)} free=${lockFree()}`);

    setMode('hang');
    let t0 = Date.now(); const c1 = call(); let took = Date.now() - t0;
    row('C1', c1.status === 0 && took < 10_000 && c1.stderr.includes('arbiter ask over 1 s — stopped (HQ-LEASE-ASK-CAP)') && lines(hops).at(-1) === 'hq-b',
      `rc=${c1.status} took=${took}ms hop=${lines(hops).at(-1)}`);
    row('E1', lockFree() && !alive(Number(readFileSync(pidf, 'utf8'))), `free=${lockFree()}`);

    setMode('ok'); before = lines(asks).length;
    const held = spawn(holder, ['3'], { stdio: 'ignore', env: hEnv }); const heldDone = new Promise(res => held.on('exit', res));
    await pause(400);
    const c2 = call();
    row('C2', c2.status === 0 && lines(asks).length === before && lines(hops).at(-1) === 'hq-b', `rc=${c2.status} asks=${lines(asks).length - before}`);
    await heldDone;

    setMode('slow'); before = lines(asks).length;
    const race = await Promise.all(Array.from({ length: 6 }, () => start({ ELANOUS_HQ_LEASE_ASK_CAP: '5' }).done));
    row('C3', race.every(c => c === 0) && lines(asks).length - before === 1 && lockFree(), `rcs=${race.join(',')} asks=${lines(asks).length - before}`);

    setMode('deaf'); t0 = Date.now(); const c4 = call(); took = Date.now() - t0;
    const deafPid = Number(readFileSync(pidf, 'utf8'));
    row('C4', c4.status === 0 && took < 15_000 && !alive(deafPid) && lockFree(), `rc=${c4.status} took=${took}ms child=${alive(deafPid)} free=${lockFree()}`);

    setMode('hang'); rmSync(pidf, { force: true });
    const w5 = start({ ELANOUS_HQ_LEASE_ASK_CAP: '20' });
    let askPid = await waitPid(); await pause(300);
    w5.ch.kill('SIGTERM'); await w5.done;
    for (let i = 0; i < 60 && askPid && alive(askPid); i++) await pause(100);
    row('C5', askPid > 0 && !alive(askPid) && lockFree(), `askPid=${askPid} child=${askPid ? alive(askPid) : 'none'} free=${lockFree()}`);

    // C6: the owner is SIGSTOPped mid-ask and stays stopped past STALE (CAP 1 + GRACE 3 + 10 = 14 s) — callers keep going on
    // the last holder seen and never take the lock over (no ask) · SIGCONT → the owner stops its ask at the cap and the lock frees
    setMode('hang'); rmSync(pidf, { force: true });
    const w6 = start();
    askPid = await waitPid();
    w6.ch.kill('SIGSTOP');
    await pause(15_000);
    before = lines(asks).length;
    const during = await Promise.all(Array.from({ length: 4 }, () => start().done));
    const heldWhileStopped = !lockFree();
    w6.ch.kill('SIGCONT'); const w6rc = await w6.done;
    for (let i = 0; i < 60 && askPid && alive(askPid); i++) await pause(100);
    row('C6', during.every(c => c === 0) && lines(asks).length === before && heldWhileStopped && w6rc === 0 && lockFree() && !alive(askPid),
      `rcs=${during.join(',')} asks=${lines(asks).length - before} heldWhileStopped=${heldWhileStopped} owner=${w6rc} free=${lockFree()}`);

    setMode('ok');
    const e3 = call({ ELANOUS_HQ_LEASE_ASK_CAP: '08', ELANOUS_HQ_HOLDER_TTL: '060' });
    row('E3', e3.status === 0 && !/value too great|syntax error/.test(e3.stderr), `rc=${e3.status} err=${e3.stderr.slice(0, 120)}`);

    // E4: cached holder frozen while another ask is in flight → wait for its answer (hq-c), no second ask
    writeFileSync(cache, 'hq-a\n'); writeFileSync(frozen, 'hq-a\n'); before = lines(asks).length;
    const inflight = spawn(holder, ['1', `printf 'hq-c\\n' > '${cache}.t' && mv -f '${cache}.t' '${cache}'`], { stdio: 'ignore', env: hEnv });
    const inflightDone = new Promise(res => inflight.on('exit', res));
    await pause(300);
    const e4 = call({ ELANOUS_HQ_HOLDER_TTL: '60' });
    await inflightDone;
    row('E4', e4.status === 0 && lines(hops).slice(-2).join(',') === 'hq-a freeze,hq-c' && lines(asks).length === before,
      `rc=${e4.status} hops=${lines(hops).slice(-2).join(',')} asks=${lines(asks).length - before}`);
    rmSync(frozen, { force: true }); writeFileSync(cache, 'hq-b\n');

    // ── no OS lock tool on this host (os-lock-unavailable) ──
    // N1: PATH without flock/perl → the arbiter is never asked from here; the last holder seen is used; one reason line
    const bare = join(dir, 'bare-bin'); mkdirSync(bare, { recursive: true });
    for (const t of ['bash', 'env', 'date', 'stat', 'mktemp', 'tr', 'sed', 'grep', 'head', 'mv', 'cat', 'uname', 'rm', 'mkdir', 'dirname', 'hostname', 'tail', 'chmod']) {
      const src = ['/bin', '/usr/bin'].map(d => join(d, t)).find(f => existsSync(f));
      if (src) writeFileSync(join(bare, t), `#!/bin/sh\nexec ${src} "$@"\n`, { mode: 0o755 });
    }
    for (const t of ['ssh', 'sleep']) writeFileSync(join(bare, t), readFileSync(join(bin, t)), { mode: 0o755 });
    const noTool = existsSync(join(bare, 'perl')) || existsSync(join(bare, 'flock'));
    setMode('ok'); writeFileSync(cache, 'hq-b\n'); before = lines(asks).length;
    const n1 = spawnSync(join(bare, 'bash'), [wrapper, 'msg', 'list', '--to', 'HAND-17'], { encoding: 'utf8', env: env({ PATH: bare }), timeout: 40_000 });
    const fb = `${cache}.ask.fallback`;
    const fbText = existsSync(fb) ? readFileSync(fb, 'utf8') : '';
    row('N1', !noTool && n1.status === 0 && lines(asks).length === before && lines(hops).at(-1) === 'hq-b' && fbText.includes('os-lock-unavailable'),
      `rc=${n1.status} asks=${lines(asks).length - before} hop=${lines(hops).at(-1)} fallback=${fbText.trim().slice(0, 80)} err=${n1.stderr.slice(0, 160)}`);

    const bad = rows.filter(r => !r.ok);
    return bad.length
      ? { ok: false, reason: 'the remote hand arbiter ask ran unbounded, doubled, or outlived its wrapper', diff: bad.map(r => `${r.id}: ${r.got}`).join('\n') }
      : { ok: true };
  },
}];
