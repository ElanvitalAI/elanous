// Run the shipped backup in local mode, with real rsync and isolated temporary data.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { waitWithScene } from '../wait-with-scene.js';

const script = resolve(import.meta.dir, '../../../../scripts/hq-survival-backup.sh');
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const assert: (condition: unknown, message: string) => asserts condition = (condition, message) => { if (!condition) throw new Error(message); };
type Running = { child: ChildProcess; done: Promise<{ code: number | null; output: string }> };

class Fixture {
  readonly root: string;
  readonly env: NodeJS.ProcessEnv;
  readonly active: Running[] = [];
  serial = 0;
  constructor(root: string) {
    this.root = root;
    for (const d of ['source', 'standby', 'work', 'hq', 'bin']) mkdirSync(join(root, d), { recursive: true });
    writeFileSync(join(root, 'source/small'), 'small-fresh');
    writeFileSync(join(root, 'source/large-a'), 'old-a');
    writeFileSync(join(root, 'source/large-b'), 'old-b');
    writeFileSync(join(root, 'graph.json'), JSON.stringify([
      { host: 'fixture', path: 'small', tags: ['backup', 't1', 'path'] },
      { host: 'fixture', path: 'large-a', tags: ['backup', 't2', 'path'] },
      { host: 'fixture', path: 'large-b', tags: ['backup', 't2', 'path'] },
    ]));
    const real = spawnSync('bash', ['-c', 'type -P rsync'], { encoding: 'utf8' }).stdout.trim();
    assert(real.startsWith('/'), 'real rsync is required');
    writeFileSync(join(root, 'bin/rsync'), `#!/bin/bash\ncase "$*" in *"$SLOW_MATCH"*) if [ -n "$SLOW_MATCH" ]; then touch "$SLOW_MARK"; ${waitWithScene('"$SLOW_RELEASE"', '"$SLOW_SCENE"')}; fi;; esac\nexec '${real}' "$@"\n`, { mode: 0o700 });
    // The large copy may list facts of the machine. In a scene those programs answer at once.
    for (const file of ['bin/eln', 'bin/tailscale']) writeFileSync(join(root, file), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
    this.env = { ...process.env, HOME: root, PATH: `${join(root, 'bin')}:${process.env.PATH}`, NODE_ENV: 'test',
      HQ_BACKUP_SUPERVISED: '1', HQ_FORCE_APPLY_MIRROR: '1', HQ_BACKUP_LOCAL_MODE: '1', HQ_BACKUP_PEER: 'fixture',
      HQ_BACKUP_SRC: join(root, 'source'), HQ_BACKUP_HQ: join(root, 'hq'), HQ_BACKUP_GRAPH_FILE: join(root, 'graph.json'),
      HQ_BACKUP_WORK: join(root, 'work'), HQ_BACKUP_STANDBY_ROOT: join(root, 'standby'), HQ_BACKUP_MIRROR: join(root, 'mirror'),
      HQ_BACKUP_STANDBY_SEAT_STATE: '', HQ_BACKUP_LEDGER: join(root, 'work/LEDGER.tsv'), SLOW_MATCH: '', SLOW_SCENE: String(process.pid) };
  }
  start(cmd: 't1' | 't2' | 'full', extra: NodeJS.ProcessEnv = {}): Running {
    const tag = `snapshot-${++this.serial}`;
    const child = spawn('bash', [script, cmd], { env: { ...this.env, HQ_BACKUP_TAG: tag, ...extra }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout?.on('data', b => { output += b; }); child.stderr?.on('data', b => { output += b; });
    const done = new Promise<{ code: number | null; output: string }>((resolve, reject) => {
      child.on('error', reject); child.on('close', code => resolve({ code, output }));
    });
    const run = { child, done }; this.active.push(run); return run;
  }
  async result(run: Running, expected: number) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([run.done, new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('backup timed out')), 45000);
      })]);
      assert(result.code === expected, `expected exit ${expected}, got ${result.code}: ${result.output}`);
      return result;
    } finally { if (timer) clearTimeout(timer); }
  }
  slow(match: string, name: string) {
    const mark = join(this.root, `${name}.mark`), release = join(this.root, `${name}.release`);
    return { mark, release, env: { SLOW_MATCH: match, SLOW_MARK: mark, SLOW_RELEASE: release } };
  }
  async wait(path: string) {
    for (let n = 0; n < 600; n++) { if (existsSync(path)) return; await sleep(50); }
    throw new Error(`timed out waiting for ${path}`);
  }
  unlock(path: string) { writeFileSync(path, 'go'); }
  lock(name: string, pid: number, tier?: string) {
    const dir = join(this.root, 'work/state', name); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'pid'), `${pid}\n`); if (tier) writeFileSync(join(dir, 'tier'), `${tier}\n`);
    return dir;
  }
  async stillRunning(run: Running) {
    const running = await Promise.race([run.done.then(() => false), sleep(1500).then(() => true)]);
    assert(running, 'contending backup must remain waiting');
  }
  async stop() {
    for (const r of this.active) if (r.child.exitCode === null && r.child.signalCode === null && r.child.pid) {
      try { process.kill(-r.child.pid, 'SIGTERM'); } catch { /* already exited */ }
    }
    await Promise.all(this.active.map(r => r.done.catch(() => undefined)));
  }
}

async function exercise(root: string) {
  const fixtures: Fixture[] = [];
  const make = (name: string) => { const f = new Fixture(join(root, name)); fixtures.push(f); return f; };
  const seen: Record<string, unknown> = {};
  try {
    // t2 is held after it has opened .incoming; t1 must complete and apply its mirror.
    {
      const f = make('overlap'), gate = f.slow('/t2/.incoming/', 't2');
      const large = f.start('t2', gate.env); await f.wait(gate.mark);
      const small = await f.result(f.start('t1'), 0);
      assert(readFileSync(join(f.root, 'mirror/small'), 'utf8') === 'small-fresh', 'mirror is not fresh');
      f.unlock(gate.release); await f.result(large, 0);
      seen.overlap = { small: small.code, large: 0, mirrorFresh: true };
    }
    {
      const f = make('same-t1'), gate = f.slow('/t1/.incoming/', 't1');
      const one = f.start('t1', gate.env); await f.wait(gate.mark);
      await f.result(f.start('t1'), 75); f.unlock(gate.release); await f.result(one, 0);
      assert(readdirSync(join(f.root, 'standby/t1')).filter(x => x.startsWith('snapshot-')).length === 1, 'two t1 snapshots');
      seen.sameT1 = 'one 75, one snapshot';
    }
    {
      const f = make('same-t2'), gate = f.slow('/t2/.incoming/', 't2');
      const one = f.start('t2', gate.env); await f.wait(gate.mark);
      const two = f.start('t2'); await f.stillRunning(two);
      assert(readdirSync(join(f.root, 'standby/t2')).filter(x => x === '.incoming').length === 1, 'incoming not exclusive');
      f.unlock(gate.release); await f.result(one, 0); await f.result(two, 0);
      assert(readdirSync(join(f.root, 'standby/t2')).filter(x => x.startsWith('snapshot-')).length === 2, 't2 retry missing');
      seen.sameT2 = 'serialized';
    }
    {
      const f = make('full-against-t1'), gate = f.slow('/t1/.incoming/', 't1');
      const one = f.start('t1', gate.env); await f.wait(gate.mark); await f.result(f.start('full'), 75);
      f.unlock(gate.release); await f.result(one, 0);
      const g = make('t1-against-full'), hold = g.slow('/t2/.incoming/', 'full');
      const full = g.start('full', hold.env); await g.wait(hold.mark); await g.result(g.start('t1'), 75);
      g.unlock(hold.release); await g.result(full, 0); seen.full = 'both directions excluded';
    }
    {
      const f = make('legacy-recovery');
      const lock = f.lock('copy.lock', 99999999);
      const ready = join(f.root, 'legacy.ready'), release = join(f.root, 'legacy.release');
      const advisory = join(f.root, 'work/state/copy.advisory.lock');
      const child = spawn('python3', ['-c', 'import fcntl,os,sys,time; scene=os.getppid(); f=open(sys.argv[1],"a+"); fcntl.flock(f,fcntl.LOCK_EX); open(sys.argv[2],"w").close(); exec("while not os.path.exists(sys.argv[3]) and os.getppid()==scene:\\n time.sleep(.02)")', advisory, ready, release], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let output = '';
      child.stdout?.on('data', b => { output += b; }); child.stderr?.on('data', b => { output += b; });
      const done = new Promise<{ code: number | null; output: string }>((resolve, reject) => {
        child.on('error', reject); child.on('close', code => resolve({ code, output }));
      });
      const old = { child, done }; f.active.push(old);
      await f.wait(ready);
      await f.result(f.start('t1'), 75);
      assert(existsSync(lock), 't1 reaped legacy directory while old advisory lock was held');
      f.unlock(release); await f.result(old, 0);
      await f.result(f.start('t1'), 0);
      assert(!existsSync(lock), 't1 failed to recover stale legacy directory after release');
      seen.legacyRecovery = 'deferred while old kernel lock held, then recovered';
    }
    {
      const f = make('dead'); f.lock('copy.lock', 99999999); await f.result(f.start('t1'), 0);
      f.lock('copy-t2.lock', 99999999); await f.result(f.start('t2'), 0);
      seen.dead = 'both recovered';
    }
    {
      const f = make('eperm');
      // PID 1 ordinarily belongs to another user; on a root runner inject the same
      // bash kill diagnostic, without signalling or modifying that process.
      const probe = spawnSync('bash', ['-c', 'kill -0 1'], { encoding: 'utf8' });
      const extra = probe.stderr.includes('Operation not permitted') ? {} : {
        'BASH_FUNC_kill%%': '() { echo "kill: ($2) - Operation not permitted" >&2; return 1; }',
      };
      const lock = f.lock('copy.lock', 1); await f.result(f.start('t1', extra), 75);
      assert(existsSync(lock), 'EPERM t1 lock was reaped');
      rmSync(lock, { recursive: true });
      const lock2 = f.lock('copy-t2.lock', 1); const two = f.start('t2', extra); await f.stillRunning(two);
      assert(existsSync(lock2), 'EPERM t2 lock was reaped'); rmSync(lock2, { recursive: true }); await f.result(two, 0);
      seen.eperm = 'both locks retained';
    }
    {
      const f = make('pinned'); await f.result(f.start('t2'), 0);
      const gate = f.slow('/t2/snapshot-1/elanous/', 'mirror');
      const small = f.start('t1', gate.env); await f.wait(gate.mark);
      writeFileSync(join(f.root, 'source/large-a'), 'new-a'); writeFileSync(join(f.root, 'source/large-b'), 'new-b');
      // A t2 waits while a t1 holds the copy lock, so the mirror gets one whole generation and the new t2 comes after it.
      const next = f.start('t2'); await f.stillRunning(next); f.unlock(gate.release); await f.result(small, 0); await f.result(next, 0);
      assert(readFileSync(join(f.root, 'mirror/large-a'), 'utf8') === 'old-a', 'first file mixed');
      assert(readFileSync(join(f.root, 'mirror/large-b'), 'utf8') === 'old-b', 'second file mixed');
      seen.pinned = 'one old generation throughout';
    }
    {
      const f = make('old-lock'), lock = f.lock('copy.lock', process.pid);
      await f.result(f.start('t1'), 75); const two = f.start('t2'); await f.stillRunning(two);
      assert(existsSync(lock), 'old live lock removed'); rmSync(lock, { recursive: true }); await f.result(two, 0);
      seen.legacy = 't1 refused; t2 waited';
    }
    {
      const f = make('cut'), gate = f.slow('/t2/.incoming/', 'cut');
      const run = f.start('t2', gate.env); await f.wait(gate.mark);
      assert(run.child.pid, 'no child pid'); process.kill(-run.child.pid, 'SIGTERM'); await run.done;
      assert(existsSync(join(f.root, 'standby/t2/.incoming')), 'missing interrupted incoming');
      assert(!readdirSync(join(f.root, 'standby/t2')).some(x => x.startsWith('snapshot-')), 'interrupted snapshot published');
      seen.cut = 'incoming only';
    }
    {
      // A killed scene never writes the release file. The copy must end by itself, and must not go on as if it was released.
      const f = make('scene-gone'), gate = f.slow('/t1/.incoming/', 't1');
      const scene = spawn('sleep', ['60'], { stdio: 'ignore' }), gone = new Promise(resolve => scene.once('close', resolve));
      const left = f.start('t1', { ...gate.env, SLOW_SCENE: String(scene.pid) });
      try { await f.wait(gate.mark); await f.stillRunning(left); } finally { scene.kill('SIGKILL'); await gone; }
      const code = await Promise.race([left.done.then(r => r.code), sleep(15000).then(() => 'still waiting')]);
      assert(typeof code === 'number' && code !== 0, `the copy of a scene that is gone: ${code}`);
      assert(!readdirSync(join(f.root, 'standby/t1')).some(x => x.startsWith('snapshot-')), 'the unreleased copy was published');
      seen.sceneGone = 'the waiting copy ended';
    }
    return seen;
  } finally { await Promise.all(fixtures.map(f => f.stop())); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-MIRROR-SMALL-COPY-GOES-ON',
  title: 'Small standby copy continues while the large copy runs',
  async run(ctx) {
    try { const seen = await exercise(ctx.universeRoot); ctx.recorder.event('small-copy', seen); return { ok: true }; }
    catch (error) { const diff = error instanceof Error ? error.stack ?? error.message : String(error); ctx.recorder.event('small-copy-failed', { diff }); return { ok: false, reason: 'backup concurrency failed', diff }; }
  },
}];
