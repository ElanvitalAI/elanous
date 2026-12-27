import { expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './fu-main-8f4979a8706489dddb72.js';

test('GOAL-FU-MAIN-8F4979A8706489DDDB72-PROOF runs the recorded scenario', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'backup-recovery-proof-'));
  try {
    const ctx = { universeRoot, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60000);

// #54051 replaced copy.reap.gc with advisory-lock serialization. Legacy GC
// directories are still possible after an upgrade: never displace their owner,
// and recover an interrupted reaper without relying on the obsolete GC path.
test('legacy gc artifacts survive interrupted recovery and a waiting backup completes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'backup-legacy-gc-'));
  const script = resolve(import.meta.dir, '../../../../scripts/hq-survival-backup.sh');
  const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  try {
    for (const gcOwner of ['live', 'dead']) {
      const home = join(root, gcOwner);
      const src = join(home, 'source'); const work = join(home, 'work');
      const state = join(work, 'state'); const lock = join(state, 'copy.lock');
      const reap = join(state, 'copy.reap'); const gc = join(state, 'copy.reap.gc');
      const bin = join(home, 'bin'); const marker = join(home, 'paused');
      mkdirSync(src, { recursive: true }); mkdirSync(lock, { recursive: true });
      mkdirSync(gc, { recursive: true }); mkdirSync(bin);
      writeFileSync(join(src, 'data'), 'fixture data\n');
      const graph = join(home, 'graph.json');
      writeFileSync(graph, JSON.stringify([{ host: 'fixture', path: 'data', tags: ['backup', 't2', 'path'] }]));
      const dead = spawn('/bin/sleep', ['30']);
      const deadExit = new Promise<void>(resolve => dead.on('close', () => resolve()));
      dead.kill('SIGKILL'); await deadExit;
      const gcPid = String(gcOwner === 'live' ? process.pid : dead.pid);
      writeFileSync(join(gc, 'pid'), gcPid);
      writeFileSync(join(lock, 'pid'), String(dead.pid));
      const shim = join(bin, 'rm');
      writeFileSync(shim, `#!/bin/bash\ncase "$*" in *'/copy.lock') if [ -f '${reap}/pid' ] && [ ! -f '${marker}' ]; then owner=$PPID; echo "$owner" > '${marker}'; kill -STOP "$owner"; while kill -0 "$owner" 2>/dev/null; do sleep .05; done; exit 1; fi ;; esac\nexec /bin/rm "$@"\n`);
      chmodSync(shim, 0o755);
      const env = { ...process.env, HOME: home, HQ_BACKUP_SRC: src, HQ_BACKUP_HQ: join(home, 'hq'), HQ_BACKUP_GRAPH_FILE: graph, HQ_BACKUP_LOCAL_MODE: '1', HQ_BACKUP_WORK: work, HQ_BACKUP_STANDBY_ROOT: join(home, 'standby') };
      const holder = spawn('/bin/bash', [script, 't2'], { env: { ...env, PATH: `${bin}:${process.env.PATH}` }, stdio: 'ignore' });
      const holderExit = new Promise<number | null>(resolve => holder.on('close', resolve));
      let contender: ReturnType<typeof spawn> | undefined;
      try {
        const deadline = Date.now() + 10000;
        while (!existsSync(marker) && Date.now() < deadline && holder.exitCode === null) await pause(50);
        expect(existsSync(marker)).toBe(true);
        expect(existsSync(join(reap, 'pid'))).toBe(true);
        contender = spawn('/bin/bash', [script, 't2'], { env, stdio: 'ignore' });
        const contenderExit = new Promise<number | null>(resolve => contender!.on('close', resolve));
        await pause(1500);
        expect(contender.exitCode).toBeNull();
        expect(readFileSync(join(gc, 'pid'), 'utf8')).toBe(gcPid);
        process.kill(Number(readFileSync(marker, 'utf8')), 'SIGKILL');
        const holderCode = await Promise.race([holderExit, pause(10000).then(() => null)]);
        expect(holderCode).not.toBeNull();
        expect(holderCode).not.toBe(0);
        expect(await Promise.race([contenderExit, pause(15000).then(() => null)])).toBe(0);
        expect(readFileSync(join(gc, 'pid'), 'utf8')).toBe(gcPid);
        expect(existsSync(reap)).toBe(false);
        expect(existsSync(lock)).toBe(false);
        expect(readFileSync(join(home, 'standby/t2/latest/elanous/data'), 'utf8')).toBe('fixture data\n');
      } finally {
        if (existsSync(marker)) { try { process.kill(Number(readFileSync(marker, 'utf8')), 'SIGKILL'); } catch {} }
        holder.kill('SIGKILL'); contender?.kill('SIGKILL');
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60000);
