// Partial evidence: the existing OP worktree sweep must not treat a failed process scan as no active processes.
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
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
