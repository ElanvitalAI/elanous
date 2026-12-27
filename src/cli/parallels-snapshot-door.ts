import type { Command } from 'commander';
import { debug } from '../debug/log.js';
// Type-only: reversible-run.ts has a CLI top-level await, and land-graph-cli is require()d by src/index.ts.
import type { runReversibleScript } from '../rtcu/reversible-run.js';
import type { ReversibleCard } from '../rtcu/reversible-computer.js';

export function snapshotRows(card: ReversibleCard) {
  const state = (row?: { ok: boolean }) => row ? row.ok ? 'pass' : 'fail' : 'not-run';
  return [
    { step: 'snapshot', status: state(card.snapshot), state: card.snapshot?.state },
    { step: 'test', status: card.status === 'done' ? 'pass' : card.status === 'rolled-back' ? 'fail' :
      ['task', 'snapshot-restore'].includes(card.step) ? 'unverified' : 'not-run' },
    // An initial switch failure is not a rollback attempt.
    { step: 'restore', status: card.step === 'snapshot-switch' ? 'not-run' : state(card.restore),
      state: card.restore?.state, ms: card.restore?.ms },
  ];
}

// One public door; tests replace stdin and the carrier boundary, never the reversible runner.
export function registerParallelsSnapshotDoor(win: Command, deps: {
  readScript?: () => Promise<string>;
  runnerOptions?: Parameters<typeof runReversibleScript>[2];
  emit?: (text: string) => void;
  exit?: (code: number) => void;
} = {}) {
  win.command('snapshot-test <kind>')
    .description('Test a PowerShell script from stdin in a ledger-selected Parallels VM, then restore its base snapshot')
    .option('--json', 'print the result card with snapshot, test and restore rows')
    .action(async (kind: string, o: { json?: boolean }) => {
      const emit = deps.emit ?? console.log;
      const exit = deps.exit ?? ((code: number) => { process.exitCode = code; });
      try {
        if (!deps.readScript && process.stdin.isTTY) throw Error('Provide a PowerShell script on stdin');
        const { runReversibleScript } = await import('../rtcu/reversible-run.js');
        const card = await runReversibleScript(kind, await (deps.readScript?.() ?? Bun.stdin.text()), deps.runnerOptions);
        const rows = snapshotRows(card);
        debug.log('rtcu.snapshot-test', 'result', { ref: card.ref, status: card.status, rows });
        emit(o.json ? JSON.stringify({ ...card, rows }) : [
          `ref: ${card.ref.graph}/${card.ref.run}/${card.ref.node}`,
          ...rows.map(row => `${row.step}: ${row.status}`), card.result, card.blocked?.humanAction,
        ].filter(Boolean).join('\n'));
        exit(card.status === 'done' ? 0 : 1);
      } catch {
        // Guest scripts and transport exceptions must never reach product output or logs.
        debug.log('rtcu.snapshot-test', 'unavailable');
        emit(o.json ? JSON.stringify({ status: 'needs-human', error: 'Snapshot test unavailable. Check stdin, policy and VM connectivity.' })
          : 'Snapshot test unavailable. Check stdin, policy and VM connectivity.');
        exit(1);
      }
    });
}
