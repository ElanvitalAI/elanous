import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type RunResult = { code: number | null; out: string };

function runSnapshot(script: string, env: NodeJS.ProcessEnv, args: string[]): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn('bash', [script, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', chunk => { out += String(chunk); });
    child.stderr.on('data', chunk => { out += String(chunk); });
    child.once('error', reject);
    child.once('close', code => resolve({ code, out }));
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CRED-SNAPSHOT-STALE-LOCK',
    title: 'Credential snapshots reclaim dead locks and serialize writers',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'cred-snapshot');
      const home = join(root, 'home');
      const state = join(root, 'state');
      const bin = join(root, 'bin');
      mkdirSync(home, { recursive: true });
      mkdirSync(state, { recursive: true });
      mkdirSync(bin, { recursive: true });
      writeFileSync(join(home, 'credential.txt'), 'synthetic credential outside stdout\n');
      writeFileSync(join(state, 'cred-spec.tsv'), 'fixture\tfixture\tcred\tbundle\tcredential.txt\n');
      writeFileSync(join(state, 'cred-recipient-hq.txt'), 'recipient-hq\n');
      writeFileSync(join(state, 'cred-recipient-crown.txt'), 'recipient-crown\n');

      const age = join(bin, 'age');
      writeFileSync(age, '#!/bin/bash\nout=""\nwhile [ "$#" -gt 0 ]; do [ "$1" = "-o" ] && { out="$2"; shift 2; continue; }; shift; done\nprintf "ready\\n" > "$SIM_AGE_STARTED"\nwhile [ ! -f "$SIM_AGE_RELEASE" ]; do :; done\ncat > "$out"\n', { mode: 0o755 });
      const zstd = join(bin, 'zstd');
      writeFileSync(zstd, '#!/bin/bash\ncat\n', { mode: 0o755 });
      chmodSync(age, 0o755);
      chmodSync(zstd, 0o755);

      const script = join(process.cwd(), 'scripts/dr/cred-snapshot.sh');
      const shortHost = spawnSync('hostname', ['-s'], { encoding: 'utf8' }).stdout.trim();
      ctx.readProduct('scripts/dr/cred-snapshot.sh');
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        HOME: home,
        CRED_STATE_DIR: state,
        CRED_SPEC: join(state, 'cred-spec.tsv'),
        CRED_NO_KEYCHAIN: '1',
        PATH: `${bin}:${process.env.PATH ?? ''}`,
        SIM_AGE_STARTED: join(root, 'age-started'),
        SIM_AGE_RELEASE: join(root, 'age-release'),
      };

      const dead = spawnSync('bash', ['-c', 'exit 0']);
      if (dead.error || dead.status !== 0 || dead.pid === undefined) {
        return simWorldFailure('could not create a completed process for the dead-owner fixture');
      }
      const lock = join(state, 'cred-state', 'snapshot.lock');
      mkdirSync(lock, { recursive: true });
      writeFileSync(join(lock, 'pid'), `${dead.pid}\n`);
      writeFileSync(join(lock, 'host'), `${shortHost}\n`);
      const reclaimed = await runSnapshot(script, env, ['--class', 'cred', '--force', '--dry-run']);
      const deadOwnerTakenOver = reclaimed.code === 0 && reclaimed.out.includes('"dry_run":true') && !existsSync(lock);
      ctx.recorder.event('cred-snapshot.dead-lock', { reclaimed: deadOwnerTakenOver, rc: reclaimed.code });
      if (!deadOwnerTakenOver) {
        return simWorldFailure(`dead lock was not taken over once: rc=${String(reclaimed.code)} output=${reclaimed.out}`);
      }

      mkdirSync(lock, { recursive: true });
      writeFileSync(join(lock, 'pid'), `${process.pid}\n`);
      writeFileSync(join(lock, 'host'), `${shortHost}\n`);
      const live = await runSnapshot(script, env, ['--class', 'cred', '--force', '--dry-run']);
      const liveRefused = live.code === 10 && live.out.includes('snapshot-busy');
      ctx.recorder.event('cred-snapshot.live-lock', { refused: liveRefused, rc: live.code });
      if (!liveRefused) {
        rmSync(lock, { recursive: true, force: true });
        return simWorldFailure(`live lock was not refused with snapshot-busy: rc=${String(live.code)} output=${live.out}`);
      }
      rmSync(lock, { recursive: true, force: true });

      rmSync(join(root, 'age-started'), { force: true });
      rmSync(join(root, 'age-release'), { force: true });
      const first = runSnapshot(script, env, ['--class', 'cred', '--force', '--no-upload']);
      while (!existsSync(join(root, 'age-started'))) {
        // Wait for the first writer to hold the real lock before starting its competitor.
        await new Promise<void>(resolve => setImmediate(resolve));
      }
      const second = runSnapshot(script, env, ['--class', 'cred', '--force', '--no-upload']);
      const secondResult = await second;
      writeFileSync(join(root, 'age-release'), 'release\n');
      const firstResult = await first;
      const writers = [firstResult, secondResult].filter(result => result.code === 0).length;
      const concurrentSerialized = writers === 1
        && [firstResult, secondResult].some(result => result.code === 10 && result.out.includes('snapshot-busy'));
      ctx.recorder.event('cred-snapshot.concurrent-starts', {
        writerCount: writers,
        firstRc: firstResult.code,
        secondRc: secondResult.code,
        serialized: concurrentSerialized,
      });
      if (!concurrentSerialized) {
        return simWorldFailure(`simultaneous starts did not produce exactly one writer: ${JSON.stringify({ firstResult, secondResult, writers })}`);
      }
      return { ok: true };
    },
  },
];
