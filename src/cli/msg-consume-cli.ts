// ── `eln msg consume-backlog` (MAIL-INFO-AUTO-CONSUME ③ · 0.4.3 P0 · 대표 12-01 16:2x) ─────────────────────────────────────────
//   msg consume-backlog [--to <seat>]            = DRY-RUN: per seat, the unread mail that owes no ack (mail-importance.yaml consume:)
//   msg consume-backlog [--to <seat>] --yes      = mark it consumed (compat ack row) · writes one undo file
//   msg consume-backlog --undo <file>            = remove exactly those ack rows again
// One-shot: from now on the receipt writer consumes information on delivery; this clears what piled up before
// (12-01: HAND-AGY-1 163 · HAND-AGY-3 89 · HAND-CC-2 72 · HAND-CC-1 54 unacked, mostly info · report · bulletin).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Command } from 'commander';
import { canonicalMessageAddress, type MsgStore } from '../msg/msg-store.js';

export interface MsgConsumeCliDeps {
  openStore: () => MsgStore;
  out?: Pick<Console, 'log' | 'error'>;
  setExitCode?: (code: number) => void;
  now?: () => Date;
}

export interface ConsumeBacklogUndo { version: 1; kind: 'consume-backlog'; at: string; seats: Record<string, number[]> }

export function consumeUndoDir(store: MsgStore): string { return join(dirname(store.db.filename), 'clear-receipts'); }

export function registerMsgConsumeCommand(msg: Command, deps: MsgConsumeCliDeps): void {
  const out = deps.out ?? console;
  const setExitCode = deps.setExitCode ?? ((code: number) => { process.exitCode = code; });
  msg.command('consume-backlog')
    .description('One-shot: mark unread information (info · report · bulletin … — mail that owes no ack) consumed — dry-run by default, --yes applies, --undo <file> reverts')
    .option('--to <seat>', 'one inbox (default: every inbox with unread mail)')
    .option('--yes', 'apply (default is dry-run)')
    .option('--undo <file>', 'remove exactly the ack rows an earlier --yes wrote')
    .option('--json')
    .action((opts: { to?: string; yes?: boolean; undo?: string; json?: boolean }) => {
      const fail = (line: string): void => { out.error(line); setExitCode(1); };
      let store: MsgStore | undefined;
      try {
        store = deps.openStore();
        if (opts.undo) {
          if (!existsSync(opts.undo)) return fail(`msg consume-backlog: undo file not found: ${opts.undo}`);
          const undo = JSON.parse(readFileSync(opts.undo, 'utf8')) as ConsumeBacklogUndo;
          if (undo.version !== 1 || undo.kind !== 'consume-backlog' || typeof undo.seats !== 'object') return fail(`msg consume-backlog: not a consume-backlog undo file: ${opts.undo}`);
          const s = store;
          const restored = Object.entries(undo.seats).map(([seat, ids]) => ({ seat, restored: s.unconsumeBacklog(seat, ids) }));
          const total = restored.reduce((n, r) => n + r.restored, 0);
          if (opts.json) out.log(JSON.stringify({ undone: true, restored: total, seats: restored }));
          else out.log(`undo: ${total} mails unconsumed · ${restored.filter(r => r.restored > 0).map(r => `${r.seat} ${r.restored}`).join(' · ') || '-'}`);
          return;
        }
        const s = store;
        const seats = opts.to !== undefined ? [canonicalMessageAddress(opts.to)]
          : s.unread().map(r => r.recipient).filter(seat => seat !== 'ALL' && !seat.startsWith('group:'));
        const plan = seats.map(seat => ({ seat, rows: s.consumeBacklog(seat) })).filter(p => p.rows.length > 0);
        const total = plan.reduce((n, p) => n + p.rows.length, 0);
        const kinds = (rows: Array<{ sender: string; kind: string | null }>) => {
          const c = new Map<string, number>();
          for (const r of rows) { const k = `${r.sender}/${r.kind ?? '-'}`; c.set(k, (c.get(k) ?? 0) + 1); }
          return [...c.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, n]) => `${n}× ${k}`).join(' · ');
        };
        if (!opts.yes) {
          if (opts.json) out.log(JSON.stringify({ dryRun: true, total, seats: plan.map(p => ({ seat: p.seat, count: p.rows.length, top: kinds(p.rows) })) }));
          else {
            out.log(`DRY-RUN · ${total} unread mails owe no ack across ${plan.length} inboxes (mail-importance.yaml consume:)`);
            for (const p of plan) out.log(`  ${p.seat.padEnd(14)} ${String(p.rows.length).padStart(4)}  ${kinds(p.rows)}`);
            out.log('  apply with --yes (writes an undo file)');
          }
          return;
        }
        const at = (deps.now?.() ?? new Date()).toISOString();
        const undo: ConsumeBacklogUndo = { version: 1, kind: 'consume-backlog', at, seats: Object.fromEntries(plan.map(p => [p.seat, p.rows.map(r => r.id)])) };
        const dir = consumeUndoDir(s);
        mkdirSync(dir, { recursive: true });
        const undoPath = join(dir, `consume-backlog-${at.replace(/[:.]/g, '-')}.json`);
        // The undo file is written BEFORE any ack row — a failed apply leaves an undo that removes nothing extra.
        writeFileSync(undoPath, `${JSON.stringify(undo, null, 2)}\n`);
        for (const p of plan) p.rows = s.consumeBacklog(p.seat, { apply: true, only: p.rows.map(r => r.id) });
        const consumed = plan.reduce((n, p) => n + p.rows.length, 0);
        if (opts.json) out.log(JSON.stringify({ applied: true, consumed, undo: undoPath, seats: plan.map(p => ({ seat: p.seat, count: p.rows.length })) }));
        else out.log(`consumed ${consumed} mails across ${plan.length} inboxes · undo: eln msg consume-backlog --undo ${undoPath}`);
      } catch (e) {
        fail(`msg consume-backlog: ${(e as Error).message}`);
      } finally { store?.close(); }
    });
}
