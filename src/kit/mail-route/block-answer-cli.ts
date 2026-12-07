// `eln work answer` (BLOCK-AUTO-ANSWER ③ · 대표 11-29 20:3x) — the awaited seat answers its open `work block` rows in a batch.
//   no args                    → list my open, unanswered blocks by the mail steward's pattern (A · B · C · D) and the rest
//                                (crown stakes · no rule = the real decisions left for me)
//   --pattern <A|B|C|D> --all  → answer every block of that pattern with the table's answer (answer rows · resume for release ·
//                                one mail per hand) — the same path the steward tick runs, by my hand
//   <cell…> --text "<answer>"  → my own answer: a ledger row bound to the block (survives later cell changes) ⊕ one mail to
//                                the hand (from my seat) · --release sends the cell to the pool
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { appendBlockAnswer, blockAnswersPath } from '../work-pull/block-answers.js';
import { finishBlockRelease } from './block-answer.js';
import { liveApplyDeps, liveBlockAnswerSweep, liveOpenBlocks, type SweepRow } from './block-answer-live.js';

export interface WorkAnswerOpts { toMe?: boolean; pattern?: string; all?: boolean; text?: string; release?: boolean; seat?: string; json?: boolean }

const label = (r: SweepRow): string => (r.decision.verdict === 'answer' ? r.decision.pattern : r.decision.verdict === 'crown' ? `crown(${r.decision.why})` : 'decision');

/** Group rows by pattern for the listing. Pure. */
export function answerListing(rows: readonly SweepRow[]): { counts: Record<string, number>; lines: string[] } {
  const counts: Record<string, number> = {};
  for (const r of rows) counts[label(r)] = (counts[label(r)] ?? 0) + 1;
  const lines = rows.map((r) => `${label(r).padEnd(10)} ${r.block.version} ${r.block.cell} · by ${r.block.by} · since ${r.block.at.slice(11, 16)}Z · ${(r.block.kind ?? 'question')}${r.block.about ? `/${r.block.about}` : ''} · ${(r.block.reason ?? '').slice(0, 90)}`);
  return { counts, lines };
}

export async function runWorkAnswerCli(cells: readonly string[], opts: WorkAnswerOpts): Promise<number> {
  const { resolveSeatId } = await import('../../tui/seat-mail-boot.js');
  const seat = (opts.seat ?? process.env.ELANOUS_TRACK ?? resolveSeatId(process.cwd()) ?? '').trim().toUpperCase();
  if (!seat) { console.error('work answer: no seat (run from seats/<SEAT>, set ELANOUS_TRACK, or pass --seat)'); return 2; }
  const now = new Date();
  // Manual answer: <cell…> --text.
  if (cells.length) {
    const text = (opts.text ?? '').replace(/\s+/g, ' ').trim();
    if (!text) { console.error('work answer: <cell…> needs --text "<answer>" (or use --pattern <A|B|C|D> --all for the table answer)'); return 2; }
    const open = liveOpenBlocks(now.getTime()).filter((b) => cells.includes(b.cell) && b.on.toUpperCase() === seat);
    if (!open.length) { console.error(`work answer: no open block on ${seat} for ${cells.join(' ')}`); return 5; }
    const root = effectiveInstanceRoot();
    const release = opts.release ? liveApplyDeps(now, seat, false, 'work-answer', root) : null;
    const { MsgStore } = await import('../../msg/msg-store.js');
    const store = release ? null : new MsgStore();
    const done: string[] = [];
    try {
      for (const b of open) {
        if (release) {
          const notice = { to: b.by, body: `[${seat} 회신 · ${b.version}] ${b.cell} — ${text}\n칸 ${b.cell} 은 풀로 갔다.`, voice: seat };
          if (release.answer(b, { pattern: 'manual', action: 'release', text, releaseNotice: notice })
            && finishBlockRelease(b, 'manual', notice, release)) {
            done.push(b.cell);
          } else {
            console.error(`work answer: pool release for ${b.cell} could not be completed`);
          }
          continue;
        }
        appendBlockAnswer(blockAnswersPath(root), { op: 'answer', at: now.toISOString(), version: b.version, cell: b.cell, blockAt: b.at, on: seat, by: seat,
          pattern: 'manual', action: 'proceed', auto: false, source: 'work-answer', text: text.slice(0, 600) });
        try {
          store?.appendWithProvenance({ from: seat, to: b.by.toUpperCase(), kind: 'reply', intent: 'request', refs: [`cell:${b.cell}`, `blocked-on:${seat}`],
            body: `[${seat} 회신 · ${b.version}] ${b.cell} — ${text}\n칸 ${b.cell} 은 너에게 먼저 돌아간다 — eln work next 로 다시 잡고 진행.` },
          `work-answer:${b.version}:${b.cell}:${b.at}`);
        } catch { /* the answer row stands; the hand reads it at work next */ }
        done.push(b.cell);
      }
    } finally { store?.close(); release?.close(); }
    if (opts.json) console.log(JSON.stringify({ answered: done }));
    else console.log(`answered ${done.length}: ${done.join(' · ')}`);
    return done.length === open.length ? 0 : 1;
  }
  // Batch by pattern.
  const pattern = opts.pattern?.trim().toUpperCase();
  if (pattern && !['A', 'B', 'C', 'D', 'E', 'F'].includes(pattern)) { console.error('work answer: --pattern is one of A · B · C · D · E · F'); return 2; }
  if (pattern && opts.all) {
    const rows = liveBlockAnswerSweep({ on: seat, pattern, anyRecipient: true, by: seat, source: 'work-answer', now });
    const n = rows.filter((r) => r.written).length;
    if (opts.json) console.log(JSON.stringify({ pattern, answered: n, cells: rows.map((r) => r.block.cell) }));
    else console.log(`answered ${n} block(s) of pattern ${pattern} on ${seat}${rows.length ? `: ${rows.map((r) => r.block.cell).join(' · ')}` : ''}`);
    return 0;
  }
  // Listing (every open block on me, decided by the table · nothing written).
  const rows = liveBlockAnswerSweep({ on: seat, anyRecipient: true, listOnly: true, now, ...(pattern ? { pattern } : {}) });
  const { counts, lines } = answerListing(rows);
  if (opts.json) { console.log(JSON.stringify({ seat, counts, blocks: rows.map((r) => ({ ...r.block, decision: r.decision })) })); return 0; }
  const order = Object.entries(counts).sort((a, b) => a[0].localeCompare(b[0])).map(([k, v]) => `${k} ${v}`).join(' · ');
  console.log(`${seat} 앞 열린 block ${rows.length}${order ? ` — ${order}` : ''}`);
  for (const l of lines) console.log(`  ${l}`);
  if (rows.some((r) => r.decision.verdict === 'answer')) console.log('→ 꼴 답 일괄: eln work answer --pattern <A–F> --all · 남은 결정: eln work answer <칸> --text "<결정>"');
  return 0;
}
