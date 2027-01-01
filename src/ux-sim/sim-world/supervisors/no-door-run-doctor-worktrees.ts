// Partial evidence: the existing OP worktree sweep must not treat a failed process scan as no active processes.
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { liveOwnInboxPass } from '../../../loop-agent/own-inbox-pass.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { join } from 'node:path';
import { readSeatWorktrees } from '../../../kit/op-decide/live.js';
import { actOwner } from '../../../msg/order-doors.js';
import { loadOrderRoutes } from '../../../msg/order-routes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'NO-DOOR-RUN-DOCTOR-WORKTREES',
  title: 'Worktree cleanup refuses unreadable process facts',
  async run(ctx) {
    const route = loadOrderRoutes().symptoms.worktrees;
    if (!route?.act || route.cell !== undefined || !actOwner(route.act)) {
      return simWorldFailure('order-routes.yaml must name an owned act for worktrees', JSON.stringify(route));
    }
    const owner = actOwner(route.act);
    if (owner !== 'GUARDIAN' || route.act !== 'worktree-reclaim') {
      return simWorldFailure('expected GUARDIAN worktree-reclaim route', JSON.stringify({ owner, act: route.act }));
    }
    // Give the live act its own empty bare repository, never the operator's repository.
    const hq = join(ctx.universeRoot, 'reclaim-hq');
    const stateRoot = join(hq, 'seat-state');
    mkdirSync(hq, { recursive: true });
    const init = spawnSync('git', ['init', '--bare', join(hq, 'repo.git')], { encoding: 'utf8' });
    if (init.status !== 0) return simWorldFailure('expected isolated git repository', String(init.stderr));
    const store = new MsgStore(':memory:');
    const priorSeatState = process.env.ELANOUS_SEAT_STATE;
    process.env.ELANOUS_SEAT_STATE = stateRoot;
    try {
      const mail = store.post({ from: 'OP', to: owner, kind: 'request', intent: 'request', needsAck: true,
        body: 'Reclaim worktrees', refs: [`act:${route.act}`] }).id;
      let voice = false;
      const pass = await liveOwnInboxPass('guardian', {
        stateRoot, now: new Date(), fallback: { address: 'GUARDIAN', l0: 'OP' },
        openStore: () => ({ store, close() {} }),
        voice: async () => { voice = true; return { reply: 'voice fallback', refs: [], folded: false }; },
      });
      const replies = store.listReplies(mail).map(m => ({ from: m.from, body: m.body }));
      let ledger = '';
      try { ledger = readFileSync(join(stateRoot, 'loop-agents/guardian/worktree-reclaim.jsonl'), 'utf8'); } catch { /* no act recorded */ }
      const observed = { pass, replies, voice, ledger };
      ctx.recorder.event('worktree-order', observed);
      if (voice || replies.length !== 1 || replies[0]?.from !== owner || !replies[0]?.body.startsWith('worktree-reclaim: worktrees ') || !ledger) {
        return simWorldFailure('expected worktree-reclaim act execution and GUARDIAN receipt, without voice or refusal', JSON.stringify(observed));
      }
    } finally {
      if (priorSeatState === undefined) delete process.env.ELANOUS_SEAT_STATE; else process.env.ELANOUS_SEAT_STATE = priorSeatState;
      store.close();
    }
    const bin = join(ctx.universeRoot, 'bin');
    mkdirSync(bin, { recursive: true });
    mkdirSync(join(ctx.universeRoot, 'seats/OP/.claude/wt'), { recursive: true });
    for (const [name, body] of [['lsof', 'exit 1'], ['ps', 'echo active']] as const) {
      const path = join(bin, name);
      writeFileSync(path, `#!/bin/sh\n${body}\n`);
      chmodSync(path, 0o755);
    }
    const prior = process.env.PATH;
    process.env.PATH = bin;
    try {
      const result = readSeatWorktrees(ctx.universeRoot, 'seats', '.claude/wt', 'OP',
        { budgetMs: 5000, unusedMin: 60, want: 1, nowMs: Date.now() });
      if (result !== null) return simWorldFailure('failed lsof accepted as an empty process scan', JSON.stringify(result));
      ctx.recorder.event('worktree-process-scan-refused', { result: 'unreadable' });
      return { ok: true };
    } finally {
      if (prior === undefined) delete process.env.PATH; else process.env.PATH = prior;
    }
  },
}];
