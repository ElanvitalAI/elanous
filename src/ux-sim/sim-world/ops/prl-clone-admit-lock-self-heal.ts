// PRL-CLONE-ADMIT-LOCK-SELF-HEAL (0.4.23 · P1 · #47932) — the per-VM admission lock on the Parallels carrier survives a runner that died abnormally.
// 관측 = the carrier's lock directory (owner token ⊕ `<host>:<pid>`) after a real child process acquired it and was SIGKILLed.
// 판단 근거 = reclaim only when the lock is older than ttl ∧ its recorded owner (this host) is a dead pid; everything else stays fail-closed.
// 수복과 인계 = dead owner → the next run gets the VM (no `prl-lock-stale` for two hours · no hand `rm -rf`); doubtful owner → `prl-lock-stale` → OP.
import { strict as assert } from 'node:assert';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as real from '../../../land-graph/win-scenario-prlctl-transport.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type Transport = Pick<typeof real, 'prlVmLock' | 'prlVmLockScript'>;
const UUID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const DIR = '.eln-prl-locks';
const TTL = 3600;
const MODULE = join(import.meta.dir, '../../../land-graph/win-scenario-prlctl-transport.ts');

/** Drives `prlVmLock` against a carrier shell in a private HOME. `t` is the product module (the mutation test passes broken copies). */
export async function exerciseLockSelfHeal(root: string, t: Transport = real) {
  let n = 0;
  const fresh = () => {   // one private carrier HOME per case
    const home = join(root, `carrier-${n++}`);
    mkdirSync(home, { recursive: true });
    const env = { NODE_ENV: 'test' as const, PATH: process.env.PATH, HOME: home };
    const sh: real.CarrierSh = cmd => { const r = spawnSync('sh', ['-c', cmd], { encoding: 'utf8', env, cwd: home }); return { status: r.status, stdout: r.stdout ?? '' }; };
    const lockDir = join(home, DIR, UUID);
    const age = () => { const old = new Date(Date.now() - 2 * TTL * 1000); utimesSync(lockDir, old, old); };
    return { home, env, sh, lockDir, age, o: { run: () => ({ status: 0, stdout: `ID: {${UUID.toUpperCase()}}\n` }), sh, dir: DIR, ttlSec: TTL } };
  };
  // A real runner process: takes the lock, then dies without releasing (SIGKILL = the «abnormal runner termination» of #47932).
  const dieHolding = (c: ReturnType<typeof fresh>) => new Promise<number>((done, fail) => {
    const code = `import { prlVmLock } from ${JSON.stringify(MODULE)};
      const sh = cmd => { const r = Bun.spawnSync(['sh', '-c', cmd], { env: ${JSON.stringify(c.env)} }); return { status: r.exitCode, stdout: String(r.stdout) }; };
      const l = prlVmLock({ vm: 'v' }, { run: () => ({ status: 0, stdout: 'ID: {${UUID}}\\n' }), sh, dir: ${JSON.stringify(DIR)}, ttlSec: ${TTL} });
      console.log('unlock' in l ? 'held' : 'refused'); process.kill(process.pid, 'SIGKILL');`;
    const child = spawn(process.execPath, ['-e', code], { env: { ...process.env, ...c.env } });
    let out = ''; child.stdout.on('data', d => { out += d; }); child.on('error', fail);
    child.on('close', () => out.trim() === 'held' ? done(child.pid!) : fail(new Error(`child lock: ${out}`)));
  });
  const word = (r: ReturnType<Transport['prlVmLock']>) => 'unlock' in r ? 'got' : r.reason;
  const out: Record<string, unknown> = {};

  // C1 · the owner died holding the lock, the lock is past ttl → the next asker gets the VM (reclaimed), then it is a normal lock again.
  const a = fresh();
  const deadPid = await dieHolding(a);
  out.recordedOwner = readFileSync(join(a.lockDir, 'pid'), 'utf8').replace(/^.*:/, '') === String(deadPid);
  a.age();
  const healed = t.prlVmLock({ vm: 'v' }, a.o);
  out.healed = word(healed);
  out.secondAsker = word(t.prlVmLock({ vm: 'v' }, a.o));   // the new holder is respected
  if ('unlock' in healed) healed.unlock();
  out.afterUnlock = existsSync(a.lockDir) ? 'present' : 'gone';
  out.leftovers = readdirSync(join(a.home, DIR));

  // E1 · boundaries — every one of these must NOT be reclaimed.
  const b = fresh(); await dieHolding(b);   // dead owner but younger than ttl = a run that may still be winding down
  out.deadButYoung = word(t.prlVmLock({ vm: 'v' }, b.o));
  const c = fresh();   // live owner (this process) past ttl: a long run, never stolen
  const live = t.prlVmLock({ vm: 'v' }, c.o); assert('unlock' in live);
  c.age();
  out.liveOwner = word(t.prlVmLock({ vm: 'v' }, c.o));
  out.liveOwnerToken = readFileSync(join(c.lockDir, 'owner'), 'utf8').length;
  const d = fresh();   // owner never recorded (older lock format / crash between mkdir and write)
  assert.equal(d.sh(t.prlVmLockScript(DIR, UUID, '00000000-0000-4000-8000-000000000001', TTL)).stdout.trim(), 'got');
  d.age();
  out.unrecordedOwner = word(t.prlVmLock({ vm: 'v' }, d.o));
  const e = fresh(); const pid = await dieHolding(e);   // recorded on ANOTHER host: this host cannot tell whether it is dead
  writeFileSync(join(e.lockDir, 'pid'), `other-host.example:${pid}`); e.age();
  out.foreignHost = word(t.prlVmLock({ vm: 'v' }, e.o));
  const f = fresh(); await dieHolding(f);   // an owner file that is not a plain token is never interpolated into a shell
  writeFileSync(join(f.lockDir, 'owner'), 'x;touch${IFS}$HOME/pwned'); f.age();
  out.tamperedOwner = word(t.prlVmLock({ vm: 'v' }, f.o));
  out.tamperedSideEffect = existsSync(join(f.home, 'pwned')) || existsSync(join(f.lockDir, 'pwned'));
  return out;
}

export const EXPECTED = {
  recordedOwner: true, healed: 'got', secondAsker: 'vm-busy', afterUnlock: 'gone', leftovers: [],
  deadButYoung: 'vm-busy', liveOwner: 'prl-lock-stale', liveOwnerToken: 36, unrecordedOwner: 'prl-lock-stale',
  foreignHost: 'prl-lock-stale', tamperedOwner: 'prl-lock-stale', tamperedSideEffect: false,
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PRL-CLONE-ADMIT-LOCK-SELF-HEAL',
    title: 'Parallels VM lock self-heals after the owner runner dies',
    async run(ctx) {
      const seen = await exerciseLockSelfHeal(ctx.universeRoot);
      ctx.recorder.event('lock-self-heal', seen);
      try { assert.deepEqual(seen, EXPECTED); } catch {
        return simWorldFailure(`lock self-heal observation differs: ${JSON.stringify(seen)}`, 'prl-lock-stale: a dead owner still blocks the VM');
      }
      return { ok: true };
    },
  },
];
