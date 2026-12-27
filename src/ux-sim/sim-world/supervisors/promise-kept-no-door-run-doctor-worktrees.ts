// PROMISE-KEPT-NO-DOOR-RUN-DOCTOR-WORKTREES — Worktree orders route via order-routes.yaml and run worktree-reclaim
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setElanousConfigDir } from '../../../elanous-config-dir.js';
import { loadHandWtAgePolicy } from '../../../kit/reap/hand-wt-age.js';
import { worktreeReclaimLedger, type ReclaimRun } from '../../../kit/reap/worktree-reclaim.js';
import { liveOwnInboxPass } from '../../../loop-agent/own-inbox-pass.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { actOwner } from '../../../msg/order-doors.js';
import { loadOrderRoutes, sendOrder, type OrderDoor } from '../../../msg/order-routes.js';
import { gatePost } from '../../../msg/post-gate.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function git(args: readonly string[], cwd?: string): string {
  return execFileSync('git', args, {
    ...(cwd ? { cwd } : {}),
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Sim',
      GIT_AUTHOR_EMAIL: 'sim@elanous.invalid',
      GIT_COMMITTER_NAME: 'Sim',
      GIT_COMMITTER_EMAIL: 'sim@elanous.invalid',
    },
  }).trim();
}

function backdateTree(treePath: string, mtimeMs: number): void {
  const sec = mtimeMs / 1000;
  utimesSync(treePath, sec, sec);
  try {
    const gd = /^gitdir: (.+)$/mu.exec(readFileSync(join(treePath, '.git'), 'utf8'))?.[1]?.trim();
    if (gd) {
      for (const f of ['index', 'HEAD']) {
        try { utimesSync(join(gd, f), sec, sec); } catch { /* optional */ }
      }
    }
  } catch { /* main checkout */ }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-NO-DOOR-RUN-DOCTOR-WORKTREES',
    title: 'Worktree orders route via order-routes.yaml and run worktree-reclaim',
    async run(ctx) {
      const root = ctx.universeRoot;
      const stateRoot = join(root, 'state');
      const seatState = join(root, 'seat-state');
      const repoGit = join(root, 'repo.git');
      const seedRepo = join(root, 'seed');
      const staleWt = join(root, 'seats', 'HAND-01', '.claude', 'wt', 'stale-wt');
      mkdirSync(stateRoot, { recursive: true });
      mkdirSync(seatState, { recursive: true });
      mkdirSync(join(root, 'seats', 'HAND-01', '.claude', 'wt'), { recursive: true });
      setElanousConfigDir(stateRoot);

      git(['init', '--bare', '-q', repoGit]);
      git(['init', '-q', '-b', 'main', seedRepo]);
      writeFileSync(join(seedRepo, 'README.md'), 'sim\n');
      git(['add', '-A'], seedRepo);
      git(['commit', '-qm', 'init'], seedRepo);
      git(['remote', 'add', 'origin', repoGit], seedRepo);
      git(['push', '-q', 'origin', 'main'], seedRepo);
      git(['update-ref', 'refs/remotes/origin/main', 'refs/heads/main'], repoGit);
      git(['worktree', 'add', '-q', '-b', 'feat/stale', staleWt, 'main'], repoGit);
      const canonicalStale = realpathSync(staleWt);

      const t0 = Date.parse('2026-12-25T10:00:00.000Z');
      backdateTree(staleWt, t0 - 10 * 3_600_000);

      const priorSeatState = process.env.ELANOUS_SEAT_STATE;
      const priorStateDir = process.env.ELANOUS_STATE_DIR;
      process.env.ELANOUS_SEAT_STATE = seatState;
      process.env.ELANOUS_STATE_DIR = stateRoot;

      const store = new MsgStore(join(stateRoot, 'msg.db'));
      try {
        const route = loadOrderRoutes().symptoms.worktrees;
        if (route?.act !== 'worktree-reclaim' || route.cell !== undefined) {
          return simWorldFailure('order-routes.yaml must name worktrees act: worktree-reclaim', JSON.stringify(route));
        }
        const owner = actOwner('worktree-reclaim');
        if (owner !== 'GUARDIAN') {
          return simWorldFailure('actOwner(worktree-reclaim) must be GUARDIAN', JSON.stringify(owner));
        }

        const releasedCells: string[] = [];
        const door: OrderDoor = argv => {
          if (argv[0] === 'release') {
            releasedCells.push(argv.join(' '));
            return { rc: 0, out: 'added' };
          }
          const at = (flag: string) => argv[argv.indexOf(flag) + 1] ?? '';
          const refs = argv.flatMap((a, i) => argv[i - 1] === '--ref' ? [a] : []);
          const envelope = { from: at('--from'), to: at('--to'), kind: at('--kind'), intent: 'request' as const, body: at('--body'), refs };
          const gate = gatePost({ envelope, entrance: 'cli' }, {
            divertedRoot: '/dev/null', isOrgan: () => true, pendingPassive: () => 0,
            turnsLastHour: () => 0, append: () => undefined, log: () => undefined,
          } as unknown as Parameters<typeof gatePost>[1]);
          if (gate.action === 'refuse') return { rc: 2, out: `msg: ${gate.error}` };
          store.post(envelope);
          return { rc: 0, out: 'posted' };
        };

        const orderArgv = ['msg', 'post', '--from', 'OP', '--to', 'RUN-DOCTOR', '--kind', 'request', '--body', 'worktree 정리 — stale trees'];
        const first = sendOrder(door, orderArgv, 'worktrees');
        if (first.rc !== 0 || first.routed?.to !== 'GUARDIAN' || first.routed?.act !== 'worktree-reclaim' || releasedCells.length !== 0) {
          return simWorldFailure('worktrees order did not route to GUARDIAN act worktree-reclaim', JSON.stringify({ first, releasedCells }));
        }

        const runInbox = (now: Date) => liveOwnInboxPass('guardian', {
          stateRoot, now, fallback: { address: 'GUARDIAN', l0: 'OP' }, answerOnly: true,
          openStore: () => ({ store, close() {} }),
          voice: async () => { throw Error('voice must not execute the act'); },
        });

        const t1 = new Date(t0);
        const pass1 = await runInbox(t1);
        if (pass1?.answered !== 1) {
          return simWorldFailure('first worktree-reclaim inbox pass did not answer', JSON.stringify(pass1));
        }

        const t2 = new Date(t0 + (loadHandWtAgePolicy().listedForMin + 1) * 60_000);
        const second = sendOrder(door, orderArgv, 'worktrees');
        if (second.rc !== 0 || second.routed?.act !== 'worktree-reclaim') {
          return simWorldFailure('second worktrees order failed to route', JSON.stringify(second));
        }
        const pass2 = await runInbox(t2);
        if (pass2?.answered !== 1 || existsSync(staleWt)) {
          return simWorldFailure('second worktree-reclaim pass did not remove stale worktree', JSON.stringify({ pass2, exists: existsSync(staleWt) }));
        }

        const rows = readFileSync(worktreeReclaimLedger(stateRoot), 'utf8').trim().split('\n').map(l => JSON.parse(l) as ReclaimRun);
        if (!rows.some(r => r.apply && r.removed.includes(canonicalStale))) {
          return simWorldFailure('worktree-reclaim ledger did not record removed stale worktree', JSON.stringify(rows));
        }

        // Edge: repeated order when nothing left to remove succeeds cleanly with 0 removals.
        const t3 = new Date(t2.getTime() + 60_000);
        const third = sendOrder(door, orderArgv, 'worktrees');
        const pass3 = await runInbox(t3);
        if (third.rc !== 0 || pass3?.answered !== 1) {
          return simWorldFailure('repeated worktrees order did not settle cleanly', JSON.stringify({ third, pass3 }));
        }

        // Edge: unreadable repo.git must fail closed (retried, never answered as success).
        rmSync(repoGit, { recursive: true, force: true });
        const t4 = new Date(t3.getTime() + 60_000);
        const fourth = sendOrder(door, orderArgv, 'worktrees');
        const pass4 = await runInbox(t4);
        if (fourth.rc !== 0 || pass4?.answered !== 0 || (pass4?.failed.length ?? 0) !== 1) {
          return simWorldFailure('unreadable repo.git was not retried fail-closed', JSON.stringify({ fourth, pass4 }));
        }

        ctx.recorder.event('worktrees.order', { route: 'worktree-reclaim', owner: 'GUARDIAN', removed: 1, unreadable: 'retried' });
        ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: 4 });
        return { ok: true };
      } finally {
        store.close();
        if (priorSeatState === undefined) delete process.env.ELANOUS_SEAT_STATE; else process.env.ELANOUS_SEAT_STATE = priorSeatState;
        if (priorStateDir === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = priorStateDir;
      }
    },
  },
];
