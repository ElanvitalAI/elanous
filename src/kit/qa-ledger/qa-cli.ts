// `eln qa ledger [--since 4h] [--json] [--cause <c>] [--source <s>] [--count]` — the question ⊕ answer ledger (a VIEW over ✋ ·
// blocks · mail · judge · land ledgers · read-only) · `eln qa retro [--since 4h]` — the retro page for that window, printed only
// (the page that is written and mailed is the graph body's: `eln loop body qa-retro tick`). QA-LEDGER-3H-RETRO.
import type { Command } from 'commander';

export interface QaLedgerCliOpts { since?: string; until?: string; json?: boolean; cause?: string; source?: string; count?: boolean }

export async function runQaLedgerCli(opts: QaLedgerCliOpts, out: Pick<Console, 'log' | 'error'> = console): Promise<number> {
  const { parseSince } = await import('./ledger.js');
  const { readQaRetroPolicy } = await import('./policy.js');
  const live = await import('./ledger-live.js');
  const now = Date.now();
  let since: number; let until: number;
  try { since = parseSince(opts.since ?? '4h', now); until = opts.until ? parseSince(opts.until, now) : now; }
  catch (e) { out.error(e instanceof Error ? e.message : String(e)); return 2; }
  const policy = readQaRetroPolicy();
  const deps = await live.openLiveLedgerDeps();
  try {
    const l = live.liveLedger(policy, since, until, deps);
    const rows = l.rows.filter(r => (!opts.cause || r.cause === opts.cause) && (!opts.source || r.source === opts.source));
    if (opts.count) { out.log(String(rows.length)); return 0; }
    if (opts.json) { out.log(JSON.stringify({ ...l, rows })); return 0; }
    out.log(`질문 ${rows.length} · ${l.since} → ${l.until} · 출처 ${l.sources.map(s => `${s.source} ${s.rows}${s.error ? `(오류 ${s.error})` : ''}`).join(' · ')}`);
    for (const r of rows.slice(-200)) {
      const a = r.answer ? `${r.answer.subject}:${r.answer.by} ${r.answer.how} +${r.waitMin}m` : r.closedWithout ? `무답종결:${r.closedWithout}` : '미답';
      out.log(`${r.at.slice(5, 16)} ${r.id} ${r.from}→${r.to} ${r.cause}${r.cell ? ` ${r.cell}` : ''}${r.pr ? ` #${r.pr}` : ''} — ${a} · ${r.text.slice(0, 80)}`);
    }
    if (rows.length > 200) out.log(`… ${rows.length - 200} 줄 더 (--json)`);
    return 0;
  } finally { deps.close(); }
}

export async function runQaRetroCli(opts: { since?: string; json?: boolean }, out: Pick<Console, 'log' | 'error'> = console): Promise<number> {
  const { parseSince } = await import('./ledger.js');
  const { readQaRetroPolicy } = await import('./policy.js');
  const live = await import('./ledger-live.js');
  const { buildRetro, renderRetro, slotName } = await import('./retro.js');
  const now = new Date();
  const policy = readQaRetroPolicy();
  let since: number;
  try { since = parseSince(opts.since ?? `${policy.retro.windowH}h`, now.getTime()); } catch (e) { out.error(e instanceof Error ? e.message : String(e)); return 2; }
  const deps = await live.openLiveLedgerDeps();
  try {
    const ledger = live.liveLedger(policy, since, now.getTime(), deps);
    const rt = buildRetro({ ledger, lands: live.liveLandCount(policy, deps.stateRoot, since, now.getTime()), promotedRules: 0, policy, slot: slotName(now), hq: policy.retro.cardTo, now });
    out.log(opts.json ? JSON.stringify(rt) : renderRetro(rt));
    return 0;
  } finally { deps.close(); }
}

export function registerQaCommands(program: Command): void {
  const qa = program.command('qa').description('Question ⊕ answer ledger (✋ · blocks · mail · judge · land — read-only view) and its retro');
  qa.command('ledger').description('Every question in the window with who asked whom · shape (cause) · cell/PR · who answered (seat/COS/DOC/auto) · wait · unanswered')
    .option('--since <w>', '4h · 90m · 1d · ISO', '4h').option('--until <w>', 'window end (default now)').option('--cause <c>', 'only this shape')
    .option('--source <s>', 'hand · block · mail · judge · land').option('--count', 'print the row count only').option('--json', 'JSON output')
    .action(async (opts: QaLedgerCliOpts) => { process.exitCode = await runQaLedgerCli(opts); });
  qa.command('retro').description('The retro page (L4 shapes · L5 leverage · L6 hypotheses · proposals · OP 체계 회의 입력) for the window — printed only')
    .option('--since <w>', 'window (default the policy window_h)').option('--json', 'JSON output')
    .action(async (opts: { since?: string; json?: boolean }) => { process.exitCode = await runQaRetroCli(opts); });
}
