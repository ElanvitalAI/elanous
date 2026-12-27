// The thread of subagent-no-stall.ts: the shipped capsule lifecycle over a git that is as slow as a 20,000-file checkout.
import { appendFileSync, existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { serveHands } from '../../../worker/residence-hands-thread.js';
import { realChildHarnessHost, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';

export const SLOW_MS = 1200;
export const slowHost = (die = false, slowMs = SLOW_MS): ChildHarnessHost => ({ ...realChildHarnessHost, prExists: () => true, git(cwd, args, timeoutMs) {
  if (args[0] === 'worktree' && args[1] === 'add') {
    if (die) process.exit(7);
    const marker = process.env.NO_STALL_MARKER;
    const id = createHash('sha256').update(String(args.at(-2))).digest('hex');
    const file = marker ? join(marker, 'active', id) : undefined;
    if (marker && file) { mkdirSync(join(marker, 'active'), { recursive: true }); mkdirSync(join(marker, 'completed'), { recursive: true }); writeFileSync(file, ''); }
    try { Bun.sleepSync(slowMs); } finally { if (file && marker) renameSync(file, join(marker, 'completed', id)); }
  }
  return realChildHarnessHost.git(cwd, args, timeoutMs);
} });
export const options = { rulesGatePolicy: null, afterDone: null, shipToHqPolicy: null, spotCheckpointPolicy: null, salvagePushPolicy: null };
/** Records the pull requests the thread would open. Everything before that — commit, push hook, push — is the shipped code. */
const recordingHost = (file: string): ChildHarnessHost => ({ ...realChildHarnessHost, prExists: ref => ref.includes('77'),
  git: (cwd, args, timeoutMs) => realChildHarnessHost.git(cwd, ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], timeoutMs),
  openDraftPr: (_cwd, pr) => { appendFileSync(file, `${pr.head}\n`); return 'https://github.com/sim/repo/pull/77'; } });
const opened = process.env.NO_STALL_OPENED;
if (!Bun.isMainThread) serveHands(opened ? { ...options, salvagePushPolicy: undefined } : options, opened ? recordingHost(opened) : slowHost(existsSync(process.env.NO_STALL_DIE ?? '/nonexistent')));
