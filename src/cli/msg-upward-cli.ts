// ── `eln msg upward-kpi` (UPWARD-MAIL-SUBCOORD-FIRST ④) ─────────────────────────────────────────────────
//   upward-kpi [--minutes 60] [--json] [--record]
//     per sub-coordinator: «위로 올린 수 / 자기 영역에서 닫은 수» · per hand: non-urgent direct mail to the HQ (target 0) ·
//     the HQ's inbound per hour. `--record` appends the reading to the KPI ledger (<state>/msg/<upward-mail.yaml kpi.ledger>).
// Read-only over the msg ledger (the record line is the only write). Modules load inside the action — `msg post` stays light.
import type { Command } from 'commander';
import type { MsgStore } from '../msg/msg-store.js';

export interface MsgUpwardCliDeps {
  openStore: () => MsgStore;
  out?: Pick<Console, 'log' | 'error'>;
  setExitCode?: (code: number) => void;
  now?: () => Date;
}

export function registerMsgUpwardCommand(msg: Command, deps: MsgUpwardCliDeps): void {
  const out = deps.out ?? console;
  const setExitCode = deps.setExitCode ?? ((code: number) => { process.exitCode = code; });
  msg.command('upward-kpi').description('Upward mail KPI: per sub-coordinator «mail sent up to the HQ / closed in its own area» · hands\' direct non-urgent HQ mail (target 0) · HQ inbound per hour (graphs/policies/upward-mail.yaml)')
    .option('--minutes <n>', 'window in minutes', '60')
    .option('--record', 'append this reading to the KPI ledger')
    .option('--json')
    .action(async (opts: { minutes: string; record?: boolean; json?: boolean }) => {
      try {
        const windowMin = Number(opts.minutes);
        if (!Number.isFinite(windowMin) || windowMin <= 0 || windowMin > 7 * 24 * 60) throw new Error('--minutes must be 1..10080');
        const { readUpwardMailPolicy, liveUpwardLadder } = await import('../kit/mail-route/upward-mail.js');
        const { readUpwardKpi, upwardKpiLines } = await import('../kit/mail-route/upward-kpi.js');
        const policy = readUpwardMailPolicy();
        if (!policy) throw new Error('graphs/policies/upward-mail.yaml is missing or refused — the upward door is off');
        const { dirname, join } = await import('node:path');
        const { readBus } = await import('../op-context-bus/bus.js');
        const store = deps.openStore();
        try {
          const root = dirname(dirname(store.storePath));
          const busStatusOf = (seat: string, sinceIso: string): number => readBus(root, seat)
            .filter((i) => i.type === 'status' && i.at >= sinceIso && i.refs.some((r) => r.startsWith('upward-from-mail:'))).length;
          const kpi = readUpwardKpi(store.db, policy, { nowMs: deps.now ? deps.now().getTime() : Date.now(), windowMin, ladder: liveUpwardLadder(), busStatusOf });
          if (opts.record) {
            const { appendFileSync, mkdirSync } = await import('node:fs');
            const file = join(root, 'msg', policy.kpiLedger);
            mkdirSync(dirname(file), { recursive: true });
            appendFileSync(file, `${JSON.stringify(kpi)}\n`);
          }
          if (opts.json) out.log(JSON.stringify(kpi));
          else for (const line of upwardKpiLines(kpi)) out.log(line);
        } finally { store.close(); }
      } catch (error) {
        out.error(`msg upward-kpi: ${error instanceof Error ? error.message : String(error)}`);
        setExitCode(2);
      }
    });
}
