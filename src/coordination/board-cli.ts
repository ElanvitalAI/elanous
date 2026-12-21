// `eln fed board` — the whole board (board@1 · CORE4-COUNCIL-WHOLE-BOARD): stages ⊕ host ledgers ⊕ lease/spot decisions ⊕ Rx owners ⊕
// KPI tree ⊕ contradictions ⊕ bottleneck — read twice when contradictions appear (판 전체 재확인) · --write keeps the snapshot and the
// core four's cards (the COS council · GUARDIAN · TC loops and the OP audit read the same id).
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { seatStateRoot } from '../loop-agent/bodies/run-lifecycle-shared.js';
import { core4Agents, readBoardChecked, writeBoard } from './board-live.js';

export async function runFedBoardCli(opts: { json?: boolean; write?: boolean }): Promise<number> {
  const stateRoot = elanousStateRoot();
  const r = await readBoardChecked({ stateRoot, seatState: seatStateRoot(), now: new Date() });
  if (opts.write) { const w = writeBoard(stateRoot, r, core4Agents(r.policy)); process.stderr.write(`board → ${w.path} · cards ${w.cards.length}\n`); }
  if (opts.json) { process.stdout.write(`${JSON.stringify({ ...r.board, recheck: { confirmed: r.confirmed, transient: r.transient }, core4: r.tick }, null, 1)}\n`); return 0; }
  const b = r.board;
  const out = [`판 ${b.line}`, `원천 ${b.sources.filter(s => s.ok).length}/${b.sources.length}${b.sources.some(s => !s.ok) ? ` · 못 읽음 ${b.sources.filter(s => !s.ok).map(s => s.id).join(',')}` : ''}`];
  for (const s of b.stages) out.push(`  ${s.state === 'short' ? '🔴' : s.state === 'blind' ? '⚪' : '🟢'} ${s.id}→${s.owner ?? '?'}${s.ownerAlive === false ? '(몸 없음)' : ''} · 수요 ${s.demand ?? '?'} · 실행 ${s.running ?? '?'} · 데스크 여유 ${s.deskRoom ?? '?'} · 상한 ${s.cap ?? '?'} · 레인 ${s.laneRoom ?? '?'}${s.blocked ? ` · 막힘 ${s.blocked}` : ''}`);
  for (const m of b.hosts.mismatches.slice(0, 12)) out.push(`  ◇ ${m.host} — ${m.why}`);
  for (const c of b.contradictions) out.push(`  ⚡ ${c.kind}${c.stage ? `@${c.stage}` : ''} → ${c.owner}${r.confirmed.includes(c.key) ? ' (재확인 확정)' : r.transient.includes(c.key) ? ' (재확인에서 사라짐)' : ''} — ${c.why}`);
  out.push(`카운슬 ${r.tick.line}`);
  for (const e of r.tick.escalations) out.push(`  ↑ ${e.organ} ← ${e.why}`);
  for (const c of r.tick.conflicts) out.push(`  ≠ ${c}`);
  process.stdout.write(`${out.join('\n')}\n`);
  return 0;
}
