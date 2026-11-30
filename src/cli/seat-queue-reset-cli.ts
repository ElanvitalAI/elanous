// ── `eln seat queue reset <seat>` (SEAT-QUEUE-RESET · 대표 11-30 06:0x «외부에서 막힌 대기열·메시지 리셋 장치») ──────────────────
//   seat queue reset <seat> [--keep crown,p0,p1,hand-raise,decision] [--dry-run] [--by <seat>] [--json]
// One outside door. The seat's unread ledger mail outside the keep classes folds into ONE card (msg clear receipt ·
// `eln msg clear --undo <receipt>` reverts). The TUI drops the folded mails at its next turn boundary and writes the
// before/after outcome (`<instance>/seat-control/queue-reset-<SEAT>.done.json`). Who: the seat itself · its coordinator · OP ·
// CLAUDE-OP · the mail steward (COS · old address STEWARD-MAIL · its automatic run). Logic: src/msg/seat-queue-reset.ts.
import type { Command } from 'commander';
import { canonicalMessageAddress, defaultMsgStorePath, openMsgStore, type MsgStore } from '../msg/msg-store.js';
import { mayClear } from './msg-clear-cli.js';

export interface SeatQueueResetCliDeps {
  openStore?: () => MsgStore;
  instanceRoot?: () => string;
  now?: () => Date;
  sender?: () => string | null;
  out?: Pick<Console, 'log' | 'error'>;
  setExitCode?: (code: number) => void;
}

export function registerSeatQueueCommand(seatCmd: Command, deps: SeatQueueResetCliDeps = {}): void {
  const out = deps.out ?? console;
  const setExitCode = deps.setExitCode ?? ((code: number) => { process.exitCode = code; });
  const queue = seatCmd.command('queue').description('A seat TUI mail queue from outside (reset)');
  queue.command('reset <seat>').description('Fold a seat\'s unread mail outside the keep classes into one card (ledger kept · undo receipt); the TUI drops them at its next turn boundary')
    .option('--keep <classes>', 'classes that stay (crown,p0,p1,hand-raise,decision · default all five)')
    .option('--dry-run', 'show the plan only')
    .option('--by <seat>', 'acting seat (default: this tab\'s seat)')
    .option('--json')
    .action(async (seatArg: string, opts: { keep?: string; dryRun?: boolean; by?: string; json?: boolean }) => {
      const lib = await import('../msg/seat-queue-reset.js');
      const fail = (line: string): void => { out.error(line); setExitCode(1); };
      let keep: ReturnType<typeof lib.parseKeepClasses>;
      try { keep = lib.parseKeepClasses(opts.keep); } catch (error) { return fail(`seat queue reset: ${(error as Error).message}`); }
      const seat = canonicalMessageAddress(seatArg);
      const by = opts.by ?? deps.sender?.() ?? (() => {
        try { return (require('../seat/seat-boot-preamble.js') as typeof import('../seat/seat-boot-preamble.js')).detectSeatTui(process.cwd())?.seat ?? null; } catch { return null; }
      })();
      if (!by) return fail('seat queue reset: --by <seat> is required outside a seat folder');
      const ladder = (() => { try { return (require('../msg/hand-raise-ladder.js') as typeof import('../msg/hand-raise-ladder.js')).loadFederationLadder(); } catch { return null; } })();
      if (!mayClear(by, seat, ladder) && !['COS', 'STEWARD-MAIL'].includes(canonicalMessageAddress(by))) return fail(`seat queue reset: ${by} may not reset ${seat}`);
      const instanceRoot = deps.instanceRoot?.() ?? (require('../instance/resolve.js') as typeof import('../instance/resolve.js')).effectiveInstanceRoot();
      const store = (deps.openStore ?? (() => openMsgStore(defaultMsgStorePath())))();
      try {
        const r = lib.runSeatQueueReset(store, { seat, keep, by, now: deps.now?.() ?? new Date(), apply: opts.dryRun !== true, instanceRoot });
        const row = { seat: r.seat, dryRun: r.dryRun, before: r.before, after: r.after, folded: r.folded,
          kept: r.kept.map((k) => ({ id: k.id, class: k.cls, from: k.from })), receipt: r.receiptPath, cardId: r.receipt?.cardId ?? null, signal: r.signalPath,
          undo: r.receiptPath ? `eln msg clear --undo ${r.receiptPath} --by ${canonicalMessageAddress(by)}` : null };
        if (opts.json) { out.log(JSON.stringify(row)); return; }
        out.log(`${r.dryRun ? 'DRY-RUN · ' : ''}${r.seat} · unread ${r.before} → ${r.after} · fold ${r.folded} into one card · keep ${r.kept.length}`);
        for (const k of r.kept) out.log(`  keep #${k.id} · ${k.cls} · ${k.from}`);
        if (r.receiptPath) out.log(`receipt ${r.receiptPath} · card #${r.receipt?.cardId ?? '-'} · the TUI drops them at its next turn boundary (${r.signalPath}) · undo: ${row.undo}`);
      } catch (error) { fail(`seat queue reset: ${(error as Error).message}`); }
      finally { store.close(); }
    });
}
