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

/** QA-RETRO-APPLY — the apply ledger's rules in force (`eln qa rules`) · release one (`eln qa revoke <shape> <why>`): a revoke row in
 *  the same ledger ⊕ the steward override rewritten at once (the next retro re-derives it too). */
export async function runQaRulesCli(opts: { json?: boolean }, out: Pick<Console, 'log' | 'error'> = console, seatState?: string): Promise<number> {
  const { readQaRetroPolicy } = await import('./policy.js');
  const { activePromotions } = await import('./apply.js');
  const p = readQaRetroPolicy();
  const rows = readApplyLedger(seatState ?? await defaultSeatState(), p.retro.retroDir, p.apply.ledgerFile);
  const active = activePromotions(rows);
  if (opts.json) { out.log(JSON.stringify({ active, rows: rows.length })); return 0; }
  out.log(`적용 중 규칙 ${active.length} · 원장 ${rows.length}행`);
  for (const r of active) out.log(`${r.cause} → ${r.rule.pattern}-${r.rule.action} when ${JSON.stringify(r.rule.when)} · ${r.slot} · ${r.count}회 ${Math.round(r.share * 100)}%`);
  return 0;
}

export async function runQaRevokeCli(cause: string, why: string, out: Pick<Console, 'log' | 'error'> = console, deps: { seatState?: string; by?: string; writePromoted?: (rules: ReturnType<typeof import('./apply.js').overlayRules>) => string | null } = {}): Promise<number> {
  const { appendFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { readQaRetroPolicy } = await import('./policy.js');
  const { activePromotions, overlayRules } = await import('./apply.js');
  if (!why.trim()) { out.error('해제 이유가 필요하다'); return 2; }
  const p = readQaRetroPolicy();
  const root = deps.seatState ?? await defaultSeatState();
  const rows = readApplyLedger(root, p.retro.retroDir, p.apply.ledgerFile);
  if (!activePromotions(rows).some(r => r.cause === cause)) { out.error(`적용 중인 규칙이 아니다: ${cause} (eln qa rules)`); return 1; }
  const by = (deps.by ?? (process.env.ELANOUS_TRACK?.trim() || process.env.ELANOUS_SEAT?.trim() || 'OP')).toUpperCase();
  const row = { op: 'revoke' as const, at: new Date().toISOString(), cause, by, why: why.trim() };
  appendFileSync(join(root, p.retro.retroDir, p.apply.ledgerFile), `${JSON.stringify(row)}\n`);
  const write = deps.writePromoted ?? (await import('../../loop-agent/v3/qa-retro-kind.js')).liveWritePromoted;
  const err = write(overlayRules([...rows, row]));
  out.log(`해제: ${cause} (${by} · ${row.why})${err ? ` · 덮어쓰기 실패 — ${err} (다음 회고가 다시 쓴다)` : ''}`);
  return 0;
}

function readApplyLedger(seatState: string, dir: string, file: string): Array<import('./apply.js').ApplyRow> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { existsSync, readFileSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { join } = require('node:path') as typeof import('node:path');
  const f = join(seatState, dir, file);
  if (!existsSync(f)) return [];
  return readFileSync(f, 'utf8').split('\n').filter(Boolean).flatMap(l => { try { return [JSON.parse(l) as import('./apply.js').ApplyRow]; } catch { return []; } });
}

async function defaultSeatState(): Promise<string> {
  const { resolveSeatStateRoot } = await import('../../loops/msg-wake.js');
  return resolveSeatStateRoot();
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
  qa.command('rules').description('Fixed-answer rules the retro promoted and applies now (apply ledger · steward override blockAnswerPromoted)')
    .option('--json', 'JSON output')
    .action(async (opts: { json?: boolean }) => { process.exitCode = await runQaRulesCli(opts); });
  qa.command('revoke <shape> <why...>').description('Release one promoted rule (a revoke row in the same ledger · the override is rewritten at once)')
    .action(async (shape: string, why: string[]) => { process.exitCode = await runQaRevokeCli(shape, why.join(' ')); });
}
