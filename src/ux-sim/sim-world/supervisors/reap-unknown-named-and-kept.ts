// REAP-UNKNOWN-NAMED-AND-KEPT — Two runs preserve receipt lines with folder names and commits, and exceeding unanswered threshold notifies guardian with all affected names
// Real: git, origin bare repo, worktrees, hand-wt-age pass, receipt JSONL log, msg-store GUARDIAN inbox. Stand-ins: clock, free space, busy paths.
import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  handWtAgeReceiptLogPath, handWtAgeReceiptPath, liveHandWtAgeDeps, loadHandWtAgePolicy,
  readHandWtAgeReceiptLog, runHandWtAge, writeHandWtAgeReceipt, type HandWtAgeDeps,
} from '../../../kit/reap/hand-wt-age.js';
import { openMsgStoreReadOnly } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'REAP-UNKNOWN-NAMED-AND-KEPT',
    title: 'Two runs preserve receipt lines with folder names and commits, and exceeding unanswered threshold notifies guardian with all affected names',
    async run(ctx) {
      const base = join(ctx.universeRoot, 'reap-unknown');
      const origin = join(base, 'origin.git');
      const src = join(base, 'src');
      const home = join(base, 'home');
      const stateRoot = join(base, 'state');
      const hands = join(home, 'hands');
      const seat = join(hands, 'TC', 'worktrees');
      mkdirSync(seat, { recursive: true });
      mkdirSync(stateRoot, { recursive: true });

      const git = (cwd: string, ...args: string[]) =>
        execFileSync('git', ['-c', 'user.email=sim@elanous.local', '-c', 'user.name=SimKit', '-c', 'init.defaultBranch=main', ...args], {
          cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
        }).trim();

      git(base, 'init', '-q', '--bare', origin);
      git(base, 'clone', '-q', origin, src);
      writeFileSync(join(src, 'work.txt'), 'base\n');
      git(src, 'add', '-A');
      git(src, 'commit', '-qm', 'base');
      git(src, 'push', '-q', 'origin', 'HEAD:main');

      const policy = loadHandWtAgePolicy();
      const day = 24 * 60 * 60_000;
      let nowMs = Date.now() + (policy.maxAgeDays + 1) * day;
      const deps: HandWtAgeDeps = {
        ...liveHandWtAgeDeps,
        now: () => new Date(nowMs),
        freeMb: () => 50_000,
        busyPaths: () => [],
      };

      const makeSavedTree = (name: string) => {
        const dir = join(seat, name);
        git(base, 'clone', '-q', origin, dir);
        git(dir, 'switch', '-q', '-c', `b-${name}`);
        writeFileSync(join(dir, 'work.txt'), `${name}\n`);
        git(dir, 'add', '-A');
        git(dir, 'commit', '-qm', name);
        git(dir, 'push', '-q', 'origin', `HEAD:refs/heads/b-${name}`);
        const sha = git(dir, 'rev-parse', 'HEAD');
        return { dir, sha };
      };

      const receiptFile = handWtAgeReceiptPath(stateRoot);
      const logFile = handWtAgeReceiptLogPath(stateRoot);

      // Run 1: clean wt-run-1 and write receipt
      const wt1 = makeSavedTree('wt-run-1');
      const r1 = runHandWtAge({ root: hands, homeDir: home, stateRoot, apply: true, policy }, deps);
      writeHandWtAgeReceipt(receiptFile, r1);

      // Run 2: advance clock, clean wt-run-2 and write receipt (must append, not overwrite Run 1)
      nowMs += 60 * 60_000;
      const wt2 = makeSavedTree('wt-run-2');
      const r2 = runHandWtAge({ root: hands, homeDir: home, stateRoot, apply: true, policy }, deps);
      writeHandWtAgeReceipt(receiptFile, r2);

      const logLines = readHandWtAgeReceiptLog(logFile);
      ctx.recorder.event('receipt-log', { count: logLines.length });
      equal(logLines.length, 2, 'two runs must leave two preserved receipt lines');
      deepStrictEqual(logLines[0]!.removedCommits, [{ folder: wt1.dir, commit: wt1.sha }]);
      deepStrictEqual(logLines[1]!.removedCommits, [{ folder: wt2.dir, commit: wt2.sha }]);

      // Check 2: unanswered folders exceeding policy.originUnaskedNotifyAbove notify GUARDIAN with all affected names
      const makeUnaskedTree = (name: string) => {
        const dir = join(seat, name);
        git(base, 'clone', '-q', origin, dir);
        return dir;
      };
      // First, 1 unanswered folder (at or below threshold) -> no guardian alert
      const single = makeUnaskedTree('unasked-single');
      renameSync(origin, `${origin}.away`);
      nowMs += 60 * 60_000;
      runHandWtAge({ root: hands, homeDir: home, stateRoot, apply: true, policy }, deps);

      // Now add enough unanswered folders to exceed policy.originUnaskedNotifyAbove
      renameSync(`${origin}.away`, origin);
      const extras: string[] = [];
      for (let i = 1; i <= policy.originUnaskedNotifyAbove; i += 1) {
        extras.push(makeUnaskedTree(`unasked-many-${i}`));
      }
      renameSync(origin, `${origin}.away`);
      const allUnasked = [single, ...extras];
      nowMs += 60 * 60_000;
      const rMany = runHandWtAge({ root: hands, homeDir: home, stateRoot, apply: true, policy }, deps);
      renameSync(`${origin}.away`, origin);

      equal(rMany.kept['origin-unasked'], allUnasked.length);
      const store = openMsgStoreReadOnly(join(stateRoot, 'msg', 'messages.db'));
      try {
        const inbox = store.listByRecipient('GUARDIAN', 0, 50, { includeAcked: true });
        ctx.recorder.event('guardian-inbox', { count: inbox.length });
        equal(inbox.length, 1, 'only the run exceeding threshold should notify guardian');
        const msg = inbox[0]!;
        for (const folder of allUnasked) {
          ok(msg.body.includes(folder), `guardian message must name unanswered folder ${folder}`);
        }
      } finally {
        store.close();
      }

      return { ok: true };
    },
  },
];
