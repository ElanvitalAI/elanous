import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PULSE-SELF-BEAT-VERIFY-1129',
  title: 'Pulse beats are verified from the actual mailbox',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'state');
    const home = join(ctx.universeRoot, 'home');
    mkdirSync(home, { recursive: true });
    const options = { mode: 'spawn' as const, stateRoot: root, configRoot: root, env: { HOME: home, ELANOUS_SEAT_STATE: join(root, 'seats') }, allowPaths: [['msg', 'post'], ['pulse', 'verify']] };
    const window = `SYN-${new Date().toISOString()}`;
    const run = (args: string[]) => simCli(args, options);
    const missing = await run(['pulse', 'verify', '--window', window]);
    const wake = await run(['msg', 'post', '--from', 'OP', '--to', 'OP', '--kind', 'info', '--body', `[pulse ${window}] reminder`, '--json']);
    const wakeOnly = await run(['pulse', 'verify', '--window', window]);
    const self = await run(['msg', 'post', '--from', 'OP', '--to', 'OP', '--kind', 'beat', '--no-needs-reply', '--body', `[pulse ${window}] self`, '--json']);
    const selfVerified = await run(['pulse', 'verify', '--window', window]);
    const leader = await run(['msg', 'post', '--from', 'OP', '--to', 'TC', '--kind', 'beat', '--no-needs-reply', '--body', `[pulse ${window}] leader`, '--json']);
    const duplicate = await run(['msg', 'post', '--from', 'OP', '--to', 'OP', '--kind', 'beat', '--no-needs-reply', '--body', `[pulse ${window}] self`, '--json']);
    const verified = await run(['pulse', 'verify', '--window', window]);
    const leaderWindow = `SYN-${new Date(Date.parse(window.slice(4)) - 3600000).toISOString()}`;
    const other = await run(['pulse', 'verify', '--window', leaderWindow]);
    const leaderOnly = await run(['msg', 'post', '--from', 'OP', '--to', 'TC', '--kind', 'beat', '--no-needs-reply', '--body', `[pulse ${leaderWindow}] leader`, '--json']);
    const leaderVerified = await run(['pulse', 'verify', '--window', leaderWindow]);
    const parallelWindow = `SYN-${new Date(Date.parse(window.slice(4)) - 1000).toISOString()}`;
    const parallelPost = ['msg', 'post', '--from', 'OP', '--to', 'OP', '--kind', 'beat', '--no-needs-reply', '--body', `[pulse ${parallelWindow}] concurrent`, '--json'];
    const spawned = { ...options, mode: 'spawn' as const };
    const concurrent = await Promise.all([simCli(parallelPost, spawned), simCli(parallelPost, spawned)]);
    const restarted = await simCli(['pulse', 'verify', '--window', parallelWindow], spawned);
    const broken = join(ctx.universeRoot, 'broken');
    mkdirSync(broken, { recursive: true });
    writeFileSync(join(broken, 'msg'), 'not a directory');
    const brokenOptions = { ...options, stateRoot: broken, configRoot: broken };
    const writeFailed = await simCli(['msg', 'post', '--from', 'OP', '--to', 'OP', '--kind', 'beat', '--body', `[pulse ${window}] self`], brokenOptions);
    const readFailed = await simCli(['pulse', 'verify', '--window', window], brokenOptions);
    unlinkSync(join(broken, 'msg'));
    const afterWriteFailure = await simCli(['pulse', 'verify', '--window', window], brokenOptions);
    const observations = { window, missing, wake, wakeOnly, self, selfVerified, leader, duplicate, verified, other, leaderOnly, leaderVerified, concurrent, restarted, writeFailed, readFailed, afterWriteFailure };
    ctx.recorder.event('pulse-self-beat-verify', observations);
    const receipt = (stdout: string): { id?: number; deduped?: boolean } => {
      try { return JSON.parse(stdout); } catch { return {}; }
    };
    const selfReceipt = receipt(self.stdout);
    const leaderReceipt = receipt(leaderOnly.stdout);
    const duplicateReceipt = receipt(duplicate.stdout);
    const concurrentReceipts = concurrent.map(result => receipt(result.stdout));
    const ok = missing.exitCode === 3 && wake.exitCode === 0 && wake.stdout.includes('self-wake') && wakeOnly.exitCode === 3
      && self.exitCode === 0 && typeof selfReceipt.id === 'number' && selfVerified.exitCode === 0 && selfVerified.stdout.includes(`#${selfReceipt.id}→OP`) && !/→TC/.test(selfVerified.stdout)
      && leader.exitCode === 0 && duplicate.exitCode === 0 && leaderOnly.exitCode === 0
      && typeof leaderReceipt.id === 'number' && leaderVerified.exitCode === 0 && leaderVerified.stdout.includes(`#${leaderReceipt.id}→TC`) && !/→OP/.test(leaderVerified.stdout)
      && typeof selfReceipt.id === 'number' && duplicateReceipt.id === selfReceipt.id && duplicateReceipt.deduped === true
      && verified.exitCode === 0 && (verified.stdout.match(/→OP/g) ?? []).length === 1 && (verified.stdout.match(/→TC/g) ?? []).length === 1
      && other.exitCode === 3 && concurrent.every(result => result.exitCode === 0)
      && typeof concurrentReceipts[0]?.id === 'number' && concurrentReceipts[0].id === concurrentReceipts[1]?.id
      && concurrentReceipts.some(result => result.deduped === true)
      && restarted.exitCode === 0 && (restarted.stdout.match(/→OP/g) ?? []).length === 1
      && writeFailed.exitCode !== 0 && readFailed.exitCode !== 0 && afterWriteFailure.exitCode === 3;
    return ok ? { ok: true } : { ok: false, reason: 'pulse mailbox verification mismatch', diff: JSON.stringify(observations) };
  },
}];
