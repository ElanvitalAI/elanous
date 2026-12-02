// kit/work-pull/pregate-report-live — the live ports of HAND-DONE-AUTO-REPORT (pregate-report.ts) and the one CLI door the
// pregate tool calls when it ends: `eln work pregate-done --pr N --head SHA --host H --status S [--receipt P --fail F]`.
// Every port reuses an existing kit: the working board ⊕ own-PR cells (work-next live deps · seat-wip ownPrCells) · the msg
// store · the msg wake · the fed facts ledger · the checklist evidence append. The caller seat = --seat ⊕ ELANOUS_TRACK ⊕
// ELANOUS_ACTOR ⊕ the seat of the cwd (the hand that ran the pregate tool).
// 세 얼굴: 관측 = the one stdout line ⊕ debug log `work.pregate-done` · 판단 근거 = pregate-report.ts · 수복과 인계 = fail-open:
//   an unreadable board / store skips that part, exit stays 0 (the gate verdict never depends on the report).
import { debug } from '../../debug/log.js';
import { pregateEnd, type HandCellFacts, type PregateReportPorts } from './pregate-report.js';

const up = (s: string): string => s.trim().toUpperCase();
const ownerSeat = (owner: string | undefined): string => up((owner ?? '').split('/')[0] ?? '');

export function livePregateReportPorts(nowMs: number): PregateReportPorts {
  return {
    cellFacts(seat, pr): HandCellFacts | null {
      const { liveWorkingVersion } = require('../../release-loop/working-version.js') as typeof import('../../release-loop/working-version.js');
      const { liveWorkNextContext } = require('./board-walk-live.js') as typeof import('./board-walk-live.js');
      const { liveWorkNextDeps } = require('../../steward/space/work-next-cli.js') as typeof import('../../steward/space/work-next-cli.js');
      const { prNamesCell } = require('../../steward/space/cell-wait.js') as typeof import('../../steward/space/cell-wait.js');
      const { declaresCell } = require('./index.js') as typeof import('./index.js');
      const v = liveWorkingVersion({ nowMs }).version;
      const ctx = liveWorkNextContext(nowMs);
      const deps = liveWorkNextDeps(seat, { version: v, ctx });
      let ownPrCells: HandCellFacts['ownPrCells'] = [];
      try { ownPrCells = deps.ownPrCells?.() ?? []; } catch { ownPrCells = []; }
      const held = ctx.cells(v).filter((c) => c.status === 'yellow' && (ownerSeat(c.owner) === seat || up(c.writer?.seat ?? '') === seat)).map((c) => c.id);
      let namedByPr: string[] = [];
      let prKnown = false;
      try {
        const p = ctx.openPrs().find((x) => x.number === pr);
        if (p) { prKnown = true; namedByPr = held.filter((id) => prNamesCell(p, id) || declaresCell(p.body, id)); }
      } catch { namedByPr = []; }
      return { version: v, ownPrCells, held, namedByPr, prKnown };
    },
    post(input) {
      const { openMsgStore } = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
      const store = openMsgStore();
      try { return store.post({ ...input, door: 'pregate:report' }).id; } finally { store.close(); }
    },
    wake: async (seat, mailId, from) => {
      const { wakeRecipient } = require('../../loops/msg-wake.js') as typeof import('../../loops/msg-wake.js');
      const w = await wakeRecipient(seat, mailId, { from, kind: 'report' });
      return `wake ${w.result}`;
    },
    fact(row) {
      const { recordFact } = require('../../fed-state/ledger.js') as typeof import('../../fed-state/ledger.js');
      recordFact(row as Parameters<typeof recordFact>[0]);
    },
    evidence(v, cell, line, by) {
      const { appendEvidenceLine } = require('../../release-loop/checklist.js') as typeof import('../../release-loop/checklist.js');
      const ok = appendEvidenceLine(v, cell, line, by);
      try {
        const { fileLeaseStore, recordLeaseReceipt } = require('../../nexus/cell-writer-lease.js') as typeof import('../../nexus/cell-writer-lease.js');
        const { effectiveInstanceRoot } = require('../../instance/resolve.js') as typeof import('../../instance/resolve.js');
        recordLeaseReceipt(fileLeaseStore(require('node:path').join(effectiveInstanceRoot(), 'nexus', 'cell-writer-leases.jsonl')), { version: v, cell, seat: by, receipt: line.slice(0, 160), nowMs });
      } catch { /* receipt update never blocks report */ }
      return ok;
    },
  };
}

export interface PregateDoneCliOpts { pr?: string; head?: string; host?: string; status?: string; receipt?: string; fail?: string; seat?: string; json?: boolean }

/** `eln work pregate-done` — exit 0 on a well-formed call · 2 = missing arguments (the report never fails the gate). */
export async function runPregateDoneCli(opts: PregateDoneCliOpts): Promise<number> {
  const pr = Number(opts.pr);
  const head = (opts.head ?? '').trim();
  const host = (opts.host ?? '').trim();
  if (!(pr > 0) || !/^[0-9a-f]{7,40}$/i.test(head) || !host || !(opts.status ?? '').trim()) { console.error('work pregate-done: --pr <N> --head <sha> --host <host> --status <status> are required'); return 2; }
  const { resolveSeatId } = await import('../../tui/seat-mail-boot.js');
  const seat = up(opts.seat ?? process.env.ELANOUS_TRACK ?? process.env.ELANOUS_ACTOR ?? resolveSeatId(process.cwd()) ?? '');
  let r: Awaited<ReturnType<typeof pregateEnd>>;
  try {
    r = await pregateEnd({ seat, pr, head, host, status: opts.status!.trim(), ...(opts.receipt ? { receipt: opts.receipt } : {}), ...(opts.fail ? { fail: opts.fail } : {}) }, livePregateReportPorts(Date.now()));
  } catch (error) {
    r = { acted: false, line: `pregate-done: ${(error instanceof Error ? error.message : String(error)).slice(0, 160)}` };
  }
  debug.log('work', 'pregate-done', { seat, pr, head: head.slice(0, 12), acted: r.acted, cell: r.cell, pass: r.pass, mailId: r.mailId });
  console.log(opts.json ? JSON.stringify({ seat, pr, ...r }) : `PREGATE_HAND_REPORT ${r.line}`);
  return 0;
}
