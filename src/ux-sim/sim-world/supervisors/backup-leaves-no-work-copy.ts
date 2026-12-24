import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const script = resolve(import.meta.dir, '../../../../scripts/hq-survival-backup.sh');
const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BACKUP-LEAVES-NO-WORK-COPY',
  title: 'Backup clears only stale work copies',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'stale-work');
    const work = join(root, 'work'), src = join(root, 'source'), outside = join(root, 'outside');
    const bin = join(root, 'bin'), marker = join(root, 'copy-started');
    for (const dir of [src, outside, bin, join(work, 't2-young'), join(work, 'other')]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(src, 'data'), 'fixture');
    writeFileSync(join(outside, 'keep'), 'safe');
    symlinkSync(outside, join(work, 'daily-link'));
    const old = new Date(Date.now() - 7 * 3600_000);
    utimesSync(join(work, 'other'), old, old);
    const graph = join(root, 'graph.json');
    writeFileSync(graph, JSON.stringify([{ host: 'fixture', path: 'data', tags: ['backup', 't2', 'path'] }]));
    // Fake the external copy device so the real backup can be cut while its stage exists.
    writeFileSync(join(bin, 'rsync'), '#!/bin/sh\ntouch "$HOME/copy-started"\nsleep 2\nexit 0\n');
    chmodSync(join(bin, 'rsync'), 0o755);
    const env = { ...process.env, HOME: root, HQ_BACKUP_SRC: src, HQ_BACKUP_HQ: join(root, 'hq'), HQ_BACKUP_GRAPH_FILE: graph, HQ_BACKUP_LOCAL_MODE: '1', HQ_BACKUP_WORK: work, HQ_BACKUP_STANDBY_ROOT: join(root, 'standby') };
    const child = spawn('bash', [script, 't2'], { env: { ...env, HQ_BACKUP_TAG: 'cut', PATH: `${bin}:${process.env.PATH}` }, stdio: 'ignore' });
    const ended = new Promise<number | null>(resolve => child.on('close', resolve));
    let cutCode: number | null = null;
    let wasRunningWithWork = false;
    const cutStage = join(work, 't2-cut');
    try {
      for (let i = 0; i < 200 && !existsSync(marker) && child.exitCode === null; i++) await pause(50);
      const pidFile = join(work, 'state/copy-t2.lock/pid');
      wasRunningWithWork = existsSync(marker) && existsSync(cutStage) && existsSync(pidFile) && child.exitCode === null;
      if (!wasRunningWithWork) return { ok: false, reason: 'backup did not reach the interrupted copy', diff: JSON.stringify({ marker: existsSync(marker), stage: existsSync(cutStage), pidFile: existsSync(pidFile), exitCode: child.exitCode }) };
      const pid = Number(readFileSync(pidFile, 'utf8').trim());
      if (!Number.isSafeInteger(pid) || pid <= 1) return { ok: false, reason: 'invalid backup lock owner', diff: String(pid) };
      process.kill(pid, 'SIGKILL');
      cutCode = await Promise.race([ended, pause(10000).then(() => null)]);
      if (cutCode === null || cutCode === 0 || !existsSync(cutStage)) return { ok: false, reason: 'hard cut did not leave the work copy', diff: JSON.stringify({ cutCode, stage: existsSync(cutStage) }) };
      // Advance only the synthetic fixture's age; do not wait six real hours.
      utimesSync(cutStage, old, old);
      const result = spawnSync('bash', [script, 't2'], { encoding: 'utf8', timeout: 30000, env: { ...env, HQ_BACKUP_TAG: 'next' } });
      const checks = {
        interruptedWhileCopying: wasRunningWithWork && cutCode === 137,
        backupCompleted: result.status === 0,
        oldRemoved: !existsSync(cutStage),
        youngRetained: existsSync(join(work, 't2-young')),
        otherRetained: existsSync(join(work, 'other')),
        linkRetained: existsSync(join(work, 'daily-link')) && readFileSync(join(outside, 'keep'), 'utf8') === 'safe',
        ledgerRecordsRemoval: existsSync(join(work, 'LEDGER.tsv')) && readFileSync(join(work, 'LEDGER.tsv'), 'utf8').includes('removed=1'),
      };
      ctx.recorder.event('backup.work-cleanup', checks);
      return Object.values(checks).every(Boolean) ? { ok: true } : { ok: false, reason: 'stale work cleanup did not preserve the required paths', diff: JSON.stringify({ checks, cutCode, stderr: result.stderr }) };
    } finally {
      if (child.exitCode === null) child.kill('SIGKILL');
    }
  },
}];
