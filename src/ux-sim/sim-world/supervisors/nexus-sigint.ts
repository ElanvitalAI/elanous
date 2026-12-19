import { EventEmitter } from 'node:events';
import { nexusSigint } from '../../../nexus/sigint.js';
import type { SimWorldScenario } from '../types.js';

export async function signalProbe(failClose: boolean) {
  const events = new EventEmitter();
  const exits: number[] = [];
  const lines: string[] = [];
  const limits = { budgetMs: 500, stepMs: 30 };
  const handler = nexusSigint(code => exits.push(code), line => lines.push(line), limits);
  events.once('SIGINT', handler.onSignal);
  const start = performance.now();
  events.emit('SIGINT');
  let unblock!: () => void;
  const barrier = new Promise<void>(resolve => { unblock = resolve; });
  let closed = false;
  if (handler.signal.aborted) await handler.cleanup({
    clearState: () => {},
    drains: {
      supervisor: () => barrier,
      guardian: () => unblock(),
      share: () => new Promise<void>(() => {}),
    },
    closeStores: () => {
      if (failClose) throw new Error('db close failed');
      closed = true;
    },
    releaseLease: () => {},
  });
  handler.dispose();
  return { exits, closed, lines, withinBudget: performance.now() - start < limits.budgetMs };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-NEXUS-SIGINT-CLEANUP-8S-FLAKE-PROOF',
  title: 'SIGINT drains overlap and optional timeouts preserve a clean exit',
  async run(ctx) {
    const clean = await signalProbe(false);
    const failed = await signalProbe(true);
    ctx.recorder.event('sigint', { clean, failed });
    const ok = clean.exits.join() === '0' && clean.closed && clean.withinBudget
      && clean.lines.length === 1 && /warning.*supervisor=\d+ms\(ok\).*share=\d+ms\(timeout\)/.test(clean.lines[0]!)
      && failed.exits.join() === '1' && !failed.closed && failed.lines.join().includes('db close failed');
    return { ok, diff: ok ? '' : JSON.stringify({ clean, failed }), reason: 'SIGINT exit codes, overlap and timings' };
  },
}];
